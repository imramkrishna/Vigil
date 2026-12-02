# Spec 13: Keyless GCP Access with Per-Org Service Account Impersonation

**Status:** Planned (the next step for GCP access)
**Extends:** [Spec 12: Cloud Integrations, Database Design & Live Logs](./12-multi-cloud-integrations-and-live-logs.md)
**Related:** [Spec 07: Security & Threat Model](./07-security-and-threat-model.md), [Spec 14: Log Monitoring & Automatic Incidents](./14-log-monitoring-and-auto-incidents.md) (Phase 2 push authentication)
**Fixes:**
- Customers must upload JSON key files to connect GCP. `service_account_json` is the only method today, and Vigil stores every key (encrypted).
- The obvious keyless shortcut, one shared Vigil identity for all tenants, would let one tenant read another tenant's logs. This design avoids it.

---

## 1. Problem

Vigil reads Cloud Logging for customers' Cloud Run services and GCP VMs. Today it has exactly one way to authenticate, and the obvious way to go keyless has a worse problem.

| Auth method | How it works | Problem |
| :--- | :--- | :--- |
| `service_account_json` (**today, the only method**) | The customer creates a key file and pastes it into Vigil. `createOrgIntegration` validates it and stores it AES-256-GCM encrypted. The adapter signs in with it (`getAccessToken` in `packages/core/src/logs/adapters/gcp-adapter.ts`). | We hold a long-lived secret for every tenant. If it leaks, someone else can read the customer's logs until the customer notices and deletes the key. Many companies block key creation with an org policy. |
| One shared Vigil service account (**not built; the shortcut to avoid**) | The customer grants **one shared** Vigil service account `roles/logging.viewer`, and Vigil signs in as that account. | **Cross-tenant leak.** Tenants A and B both grant the same account. Tenant A types tenant B's project ID into Vigil, Vigil reads B's logs, and GCP allows it because B did grant that account. GCP has no equivalent of AWS STS's `ExternalId` to prevent this. |

Keyless access also needs Vigil to have its own Google identity. Without one, running locally fails with `Could not load the default credentials`.

## 2. Solution: copy the Datadog model

Datadog's GCP integration uses this same model. It has three identities, and each one is allowed to act as ("impersonate") the next.

```mermaid
flowchart LR
    Base["Vigil base SA<br/>vigil-base@VIGIL_PROJECT<br/>(attached to Vigil's server)"]
    Org["Per-org Vigil principal<br/>vigil-o-&lt;orgId12&gt;@VIGIL_PROJECT<br/>(one per Vigil org, no roles)"]
    Cust["Customer's SA<br/>vigil-reader@CUSTOMER_PROJECT<br/>(customer owns it)"]
    Logs["Customer's Cloud Logging"]

    Base -- "Token Creator<br/>(we grant, in our project)" --> Org
    Org -- "Token Creator<br/>(customer grants)" --> Cust
    Cust -- "Logs Viewer<br/>(customer grants)" --> Logs
```

| Identity | Lives in | Created by | Permissions | Why it exists |
| :--- | :--- | :--- | :--- | :--- |
| **Base SA** (`vigil-base`) | Vigil's GCP project | Us, once | Can create service accounts and impersonate any SA in Vigil's project | This is Vigil's own identity. It's attached to the server, so there's no key file. |
| **Org principal** (`vigil-o-<id>`) | Vigil's GCP project | Vigil, automatically, when an org first connects GCP | None of its own | **Fixes the cross-tenant leak.** Each org gets its own identity, so tenant B's grant is useless to tenant A. |
| **Customer SA** (`vigil-reader`) | Customer's project | Customer | `roles/logging.viewer` on their project | The customer decides exactly what Vigil can read and can revoke it at any time. |

### How a log query authenticates

1. Vigil gets a token for the base SA from the environment (the metadata server on Cloud Run, or local `gcloud` ADC).
2. Vigil calls the IAM Credentials API `generateAccessToken` for the **customer SA**, with the **org principal** as a delegate. GCP checks two permissions: base SA → org principal, then org principal → customer SA.
3. GCP returns a short-lived access token (1 hour or less) for the customer SA, scoped to `logging.read`.
4. Vigil calls `logging.googleapis.com/v2/entries:list` with that token, exactly as the adapter does today.

`google-auth-library`'s `Impersonated` client does steps 2–3. Set `sourceClient` to the base client, `delegates` to `[orgPrincipalEmail]`, `targetPrincipal` to `customerSaEmail`, and `targetScopes` to `logging.read`.

### Why the leak is closed

Say tenant A enters tenant B's project ID and SA email. Vigil impersonates B's SA *through A's org principal*. B granted Token Creator only to **B's** org principal, so GCP returns 403. Vigil never chooses which org principal to use from user input. It always uses the principal derived from the authenticated org's ID.

### What we store

| Field (`org_integrations.publicConfig`) | Example | Secret? |
| :--- | :--- | :--- |
| `projectId` | `acme-prod-123` | No |
| `customerSaEmail` | `vigil-reader@acme-prod-123.iam.gserviceaccount.com` | No |
| `vigilPrincipalEmail` | `vigil-o-3f9a1c2b7d4e@vigil-prod.iam.gserviceaccount.com` | No |

`encryptedSecret` stays `NULL`. **Vigil stores no secrets for GCP tenants.**

### Naming the org principal

The account ID is `vigil-o-` followed by the first 12 hex characters of the org UUID with dashes removed, for example `vigil-o-3f9a1c2b7d4e` (20 characters). GCP requires 6–30 characters: lowercase letters, digits and hyphens, starting with a letter. Because the name is derived from the org ID, we can always recompute it, and creating it is idempotent (a `409 Already exists` means it's already there). All of an org's GCP integrations share one principal.

---

## 3. Google Cloud Console guide (no CLI needed)

The Console is crowded, but you only need four pages. Every step below starts from **console.cloud.google.com**. Use the search bar at the top: typing the page name is faster than the ☰ menu.

| You need to… | Search bar: type | Or menu path |
| :--- | :--- | :--- |
| Switch project | — | Project picker, left of the search bar |
| Turn on an API | `API Library` | ☰ → APIs & Services → Library |
| Create a service account | `Service Accounts` | ☰ → IAM & Admin → Service Accounts |
| Give an account a role on the **whole project** | `IAM` | ☰ → IAM & Admin → IAM |
| Let someone **act as** one specific service account | `Service Accounts` → click the account → **Principals with access** tab | — |

Roles can be granted in two places, and mixing them up is the most common mistake:
- **IAM page:** "this account can do X *in this project*." Use it for Logs Viewer.
- **A service account's "Principals with access" tab:** "this other account can *act as this service account*." Use it for Token Creator.

Each `gcloud` command below does the same thing as the Console steps above it, if you'd rather paste a command.

### 3A. One-time setup for Vigil's own project (you do this once)

**Step 1: Create Vigil's project**
1. Click the project picker → **New Project**.
2. Name: `vigil-prod`. Use `vigil-dev` for a separate development project. Click **Create**.
3. Note the **Project ID** shown under the name, which may differ from the name. This becomes `GCP_VIGIL_PROJECT_ID`.
4. Make sure the project picker now shows this project before continuing.

**Step 2: Turn on two APIs**
1. Search `API Library`.
2. Search **Identity and Access Management (IAM) API** → **Enable**.
3. Go back, search **IAM Service Account Credentials API** → **Enable**.

```bash
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com --project=vigil-prod
```

**Step 3: Create the base service account**
1. Search `Service Accounts` → **+ Create service account**.
2. Name: `vigil-base`. The ID fills in automatically. Click **Create and continue**.
3. Skip the "Grant this service account access" step for now. Click **Done**.
4. Copy its email: `vigil-base@vigil-prod.iam.gserviceaccount.com`.

**Do not** open the **Keys** tab or create a key. That's the whole point of this spec.

**Step 4: Give the base account its two project roles**
1. Search `IAM` → **Grant access**.
2. **New principals:** paste `vigil-base@vigil-prod.iam.gserviceaccount.com`.
3. **Select a role:** type `Service Account Admin` → select it.
4. **+ Add another role:** type `Service Account Token Creator` → select it.
5. **Save**.

These roles apply only inside Vigil's own project. The base account can create the per-org principals and act as them, and has no access to any customer project.

```bash
gcloud projects add-iam-policy-binding vigil-prod \
  --member="serviceAccount:vigil-base@vigil-prod.iam.gserviceaccount.com" --role="roles/iam.serviceAccountAdmin"
gcloud projects add-iam-policy-binding vigil-prod \
  --member="serviceAccount:vigil-base@vigil-prod.iam.gserviceaccount.com" --role="roles/iam.serviceAccountTokenCreator"
```

**Step 5: Attach the base account to the Vigil API (production)**
- **Cloud Run:** open the API service → **Edit & deploy new revision** → **Security** tab → **Service account** → choose `vigil-base` → **Deploy**.
- **Not on GCP** (AWS, VPS…): attaching isn't possible. Use Workload Identity Federation instead (search `Workload Identity Federation`). It lets your AWS role or OIDC identity act as `vigil-base` without a key. This is a separate task and not required for the first release.

**Step 6: Let yourself act as the base account (local development)**

No key file is needed on your laptop.
1. Search `Service Accounts` → click `vigil-base` → **Principals with access** tab → **Grant access**.
2. **New principals:** your own Google email.
3. **Role:** `Service Account Token Creator` → **Save**.
4. In your terminal, run once:
   ```bash
   gcloud auth application-default login \
     --impersonate-service-account=vigil-base@vigil-prod.iam.gserviceaccount.com
   ```

Locally, Vigil now behaves exactly as it does in production, with no key file. Without this step, Vigil's first request for a base token fails with `Could not load the default credentials`.

**Step 7: Quota check (later)**

A project allows 100 service accounts by default, which means 100 orgs with GCP connected. Before you reach that, search `Quotas`, filter for "Service Account Count", and request an increase. Alternatively, spread org principals across several Vigil projects.

### 3B. What the customer does (shown in Vigil's UI, written for them)

Vigil's connect wizard shows these steps with the customer's real values filled in and a **Copy** button next to each value. These are the instructions as the customer will read them:

**Step 1: Create a service account for Vigil**
1. Open console.cloud.google.com and pick **your project** in the project picker.
2. Search `Service Accounts` → **+ Create service account**.
3. Name: `vigil-reader` → **Create and continue**.

**Step 2: Let it read logs (in the same screen)**
1. Under "Grant this service account access to project", **Select a role** → type `Logs Viewer` → select **Logs Viewer**.
2. **Continue** → **Done**.

Don't pick a broader role such as Viewer or Editor. Vigil only needs logs.

**Step 3: Let Vigil act as it**
1. In the Service Accounts list, click `vigil-reader`.
2. Open the **Principals with access** tab → **Grant access**.
3. **New principals:** paste the Vigil email shown in the wizard, for example `vigil-o-3f9a1c2b7d4e@vigil-prod.iam.gserviceaccount.com`.
4. **Role:** type `Service Account Token Creator` → select it → **Save**.

**Step 4: Tell Vigil**
1. Copy `vigil-reader`'s email from the Service Accounts list.
2. Paste it, along with your Project ID, into Vigil → **Test connection**.

To revoke Vigil's access at any time, delete `vigil-reader` or remove the Vigil email from its **Principals with access** tab.

The wizard also shows this `gcloud` alternative, with values filled in:
```bash
gcloud iam service-accounts create vigil-reader --project=PROJECT_ID
gcloud projects add-iam-policy-binding PROJECT_ID \
  --member="serviceAccount:vigil-reader@PROJECT_ID.iam.gserviceaccount.com" --role="roles/logging.viewer"
gcloud iam service-accounts add-iam-policy-binding vigil-reader@PROJECT_ID.iam.gserviceaccount.com \
  --member="serviceAccount:VIGIL_ORG_PRINCIPAL" --role="roles/iam.serviceAccountTokenCreator"
```

---

## 4. Step-by-step implementation

Each phase can be merged on its own. Phases 1–4 are backend, 5 is UI, and 6 is cleanup.

### Phase 0: GCP setup
- [ ] Complete section 3A for `vigil-dev`. Production setup can come later.
- [ ] After 3A step 6, confirm that ADC works: `gcloud auth application-default print-access-token` prints a token.

### Phase 1: Types and config
1. In `packages/core/src/db/schema/integrations.ts`, add `"gcp_impersonation"` to `INTEGRATION_AUTH_METHODS`. The column is `text` with a TypeScript-only enum, so this needs **no migration**. Run `drizzle-kit generate` anyway to confirm it produces no diff.
2. In `apps/web/types/vigil.ts`, `OrgIntegrationRow` has no `authMethod` field today. Add it, and add `customerSaEmail` and `vigilPrincipalEmail` to its `publicConfig` type, so the UI can label keyless connections. `listOrgIntegrations` already returns `authMethod`.
3. Update the `publicConfig` comment in the schema (today: "`projectId` and the key's `clientEmail`") to also list `customerSaEmail` and `vigilPrincipalEmail`.
4. Add the env var `GCP_VIGIL_PROJECT_ID` (for example `vigil-dev`), and document it in the root README and `.env.example` ([Spec 10, section 2](./10-local-dev-testing-and-ci.md)).

### Phase 2: Create the org principal
1. New file `packages/core/src/integrations/gcp-principal.ts`:
   - `orgPrincipalAccountId(orgId)` returns `vigil-o-<12 hex>`. This is a pure function.
   - `orgPrincipalEmail(orgId)` returns `<accountId>@<GCP_VIGIL_PROJECT_ID>.iam.gserviceaccount.com`.
   - `ensureOrgPrincipal(orgId)`:
     - Get a base token from `GoogleAuth` (scope `cloud-platform`).
     - `POST https://iam.googleapis.com/v1/projects/{GCP_VIGIL_PROJECT_ID}/serviceAccounts` with `accountId` and a `displayName` of `Vigil org <orgId>`.
     - Treat `409` as success.
     - Return the email.
2. New endpoint `POST /api/ops/integrations/gcp/principal` (`admin` or `lead`, the same roles that can create connections). It calls `ensureOrgPrincipal(req.auth.orgId)` and returns `{ principalEmail }`. The org ID comes **only** from the session, never from the request body.
3. Newly created service accounts can take up to about 60 seconds to work. The wizard's first step calls this endpoint, so the account exists long before the customer finishes the Console steps.

### Phase 3: Token resolution in the adapter
Today the adapter takes a key string:
- `queryGcpLogs(keyJson, target, query)` and `checkGcpAccess(keyJson, projectId)` both receive one.
- `getAccessToken(keyJson)` keeps one JWT client per key, so each token is reused until shortly before it expires.
- In `packages/core/src/logs/index.ts`, `loadServiceAccountKey` decrypts the key for the connection.

Change it like this:
1. **Replace the key string with a small credentials type** with two shapes:
   - "key", carrying the key JSON
   - "impersonation", carrying the connection's `orgId` and `customerSaEmail`

   `queryGcpLogs` and `checkGcpAccess` take this type instead of `keyJson`. In `logs/index.ts`, `loadServiceAccountKey` becomes `loadGcpCredentials(orgId, integrationId)`, which builds the right shape from the connection's `authMethod`. No call site passes fields it doesn't use.
2. **Add the impersonation branch** in `getAccessToken`:
   - Compute the org principal from the connection's **`org_id` column**, never from `publicConfig`.
   - Build `Impersonated` with:
     - `sourceClient` set to the base ADC client (`GoogleAuth`)
     - `delegates: [orgPrincipal]`
     - `targetPrincipal: customerSaEmail`
     - the `logging.read` scope
     - `lifetime: 3600`
3. **Cache one client per connection ID**, the same way JWT clients are cached per key today, and reuse its token until 5 minutes before it expires. Without a cache, every log query makes an extra IAM call.
4. **Map errors** to the messages in section 7, following the adapter's existing pattern of adding a hint to Google's error text (it already does this for `403`). User-fixable setup problems throw `InvalidInputError`, so the API returns `400`.

### Phase 4: Create and test endpoints
1. `POST /api/ops/integrations` (`createIntegrationController`) requires `serviceAccountKey` today. Make it also accept `authMethod: "gcp_impersonation"`, with `projectId` and `customerSaEmail` instead of a key:
   - Validate `customerSaEmail` against `^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z0-9-]+\.iam\.gserviceaccount\.com$`.
   - **Reject** any email in Vigil's own project (`@${GCP_VIGIL_PROJECT_ID}.iam…`).
   - Save `vigilPrincipalEmail`.
   - Leave `encryptedSecret` as `NULL`.
   - In `packages/core/src/integrations/queries.ts`, add a second create function for this method next to `createOrgIntegration`, instead of one function with optional fields for both.
2. `POST /api/ops/integrations/:id/test` (`testIntegrationConnection`) needs no new flow:
   1. It calls `checkGcpAccess` with the connection's credentials, which reads one log from the last hour in `projects/<projectId>`.
   2. It sets the status to `connected` or `error`, with the mapped message.

### Phase 5: Connect wizard UI
In `apps/web/components/ops/IntegrationsSettingsPanel.tsx`, add **"Keyless (recommended)"** as the default GCP option:
1. **Step 1:** on opening, call the principal endpoint and show the Vigil email with a Copy button.
2. **Step 2:** show the customer instructions from section 3B, with their values filled in and Copy buttons. Include a "Use gcloud instead" toggle that shows the three commands.
3. **Step 3:** inputs for Project ID and customer SA email, then **Test connection**. Show the mapped error inline, and keep the wizard open on failure.
4. Move the old JSON-key option behind "Other methods" and label it "Not recommended".

### Phase 6: Moving existing connections and cleanup
1. Show a banner on existing `service_account_json` connections: "Switch to keyless". It reopens the wizard with the project ID pre-filled. After switching, the wizard reminds the customer to delete the old key in Google Cloud. Vigil deletes its encrypted copy when the old connection is deleted.
2. Keep `service_account_json` as an "Other methods" option. Some customers' org policies block outside principals (see section 7), and for them a key is the only way in.
3. When an org is deleted, delete its org principal (`DELETE …/serviceAccounts/{email}`). Keep the principal when a single connection is deleted, because the org's other connections may use it.

---

## 5. API, data and UI changes

| Area | Change |
| :--- | :--- |
| `INTEGRATION_AUTH_METHODS` | Add `gcp_impersonation` |
| `org_integrations.publicConfig` | New fields `customerSaEmail` and `vigilPrincipalEmail` |
| Env | Add `GCP_VIGIL_PROJECT_ID` |
| API | New `POST /api/ops/integrations/gcp/principal`. The create and test endpoints accept the new method |
| Core | New `integrations/gcp-principal.ts`. In `logs/adapters/gcp-adapter.ts`: a credentials type, an impersonation branch and a per-connection client cache. In `logs/index.ts`: `loadGcpCredentials` |
| Web | Connect wizard in `IntegrationsSettingsPanel.tsx`, and `authMethod` in `OrgIntegrationRow` |

## 6. Security notes
- **The base SA is the key to everything.** If someone takes it over, they can act as every org principal and therefore read every tenant's logs. This is the same position Datadog is in. To protect it:
  - Never create keys for it. Block key creation by org policy (`iam.disableServiceAccountKeyCreation`).
  - Only Vigil's server and named developers get Token Creator on it.
  - Turn on Data Access audit logs for IAM in Vigil's project.
- **The org principal comes from `orgId`, never from input.** Not from the request body, and not from `publicConfig`.
- **Reject customer SA emails in Vigil's own project.** Otherwise a tenant could point at another org's principal.
- **Ask for the least access.** The wizard asks only for Logs Viewer. Tokens are scoped to `logging.read` and last 1 hour at most.
- **No secrets at rest.** `encryptedSecret` is `NULL` for this method.
- Log lines are still untrusted input. The rules in Spec 03 §5 and Spec 07 still apply.

## 7. Failure cases

| What goes wrong | How it shows up | Message shown to the customer |
| :--- | :--- | :--- |
| Customer skipped step 3 (Token Creator) | `generateAccessToken` returns 403 `iam.serviceAccounts.getAccessToken` | "Vigil can't act as `vigil-reader`. Open it → Principals with access → grant **Service Account Token Creator** to `<vigil email>`." |
| Customer skipped step 2 (Logs Viewer) | `entries:list` returns 403 | "`vigil-reader` can't read logs. In IAM, grant it **Logs Viewer** on project `<id>`." |
| Wrong SA email or SA deleted | `generateAccessToken` returns 404 | "Service account `<email>` wasn't found. Check the email or that it wasn't deleted." |
| Wrong project ID | `entries:list` returns 403 or 404 | "Project `<id>` not found or not accessible by `vigil-reader`." |
| Customer's org blocks outside accounts (Domain restricted sharing, `iam.allowedPolicyMemberDomains`) | The customer can't save step 3 in the Console | Wizard help text: "If Google says the principal isn't allowed, ask your GCP org admin to allow Vigil's domain, or use the JSON key method." |
| Org principal was just created | 403 or 404 for about 60 seconds | Retry once after 10 seconds, then show "Vigil's account is still being set up. Try again in a minute." |
| Base SA not set up (dev) | `Could not load the default credentials` | Server log: "Run section 3A step 6 of Spec 13." This is never shown to customers. |
| Vigil project hits the 100-SA limit | `ensureOrgPrincipal` returns 429 or quota error | Alert ops. The wizard says "GCP connections are temporarily unavailable." |
| Customer revokes access | Next query returns 403 | Set the connection to `error` with the mapped message. The log tools return that message to the agent, which carries on with deploys and runbooks. |

## 8. Non-goals
- Workload Identity Federation for running Vigil outside GCP (separate task).
- Push-based log delivery through a log sink and Pub/Sub for continuous alerting. This is now covered by [Spec 14](./14-log-monitoring-and-auto-incidents.md), which can also sign its push requests as the customer SA from this spec.
- Metrics and traces from GCP.
- Automating the customer's setup (Terraform module or one-click deploy). This may come later.

## 9. Acceptance criteria
- [ ] Section 3A is done for `vigil-dev`, and Vigil runs locally with no key file.
- [ ] `gcp_impersonation` exists in the core and web types.
- [ ] `ensureOrgPrincipal` is idempotent. Calling it twice creates one service account.
- [ ] Log queries for a `gcp_impersonation` integration succeed end to end against a real test project.
- [ ] **Tenant isolation test:** org A's integration configured with org B's project and SA email fails with 403.
- [ ] Customer SA emails in Vigil's project are rejected at create time.
- [ ] Tokens are cached. Repeated queries within an hour make no extra IAM calls.
- [ ] Each failure case in section 7 shows its mapped message.
- [ ] The wizard shows the steps from section 3B with real values and Copy buttons, and keyless is the default.
- [ ] Existing `service_account_json` connections show the "Switch to keyless" banner.
- [ ] `encryptedSecret` is `NULL` for every `gcp_impersonation` row.
