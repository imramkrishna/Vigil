/** One monitoring run for one org (Spec 14, section 2.3). */
export async function monitorOrg(orgId: string) {
  console.log(`[Monitor] Checking logs for org ${orgId}`);
  // 1. Load the org's monitored services (withOrgContext)
  // 2. One Cloud Logging call per GCP project: error lines from the last 2 minutes
  // 3. Add the lines to each service's Redis window and check the rules
  // 4. openOrAttachIncident for each rule that fires
}