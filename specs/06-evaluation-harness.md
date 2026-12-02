# Spec 06: Evaluation Harness

**Status:** Planned
**Depends on:** [Spec 10](./10-local-dev-testing-and-ci.md) (seed data and CI).

---

## 1. Problem

Vigil's evaluations come from LLMs, prompts and retrieval, and all three change over time. Today nothing checks whether a change made Vigil better or worse. Any of these can quietly change results:
- a prompt edit in `packages/graphs/src/systemPrompts.ts`
- a model swap in `packages/core/src/llm/getModel.ts`
- a chunking or search change in `packages/core/src/runbooks/`

The results can then:
- cite the wrong runbook, deploy or log line, or nothing at all,
- make up facts that aren't in the collected evidence,
- send the agent down the wrong path (wrong tools, wrong service, too many rounds),
- rank the wrong root cause first,
- suggest a fix that isn't backed by a runbook or a diff.

Normal unit tests can't catch these, because the output is text that varies from run to run. An **evaluation harness** runs a fixed set of scenarios against the real graph and scores the results.

The graph today is `agent ⇄ runTools → formHypotheses`, and it has one mode: incident evaluation. Ask mode and the web tools were removed, so this spec only covers what exists, plus two suites that start when their specs land.

---

## 2. What to Measure

| Suite | Runs | What it checks | How it is scored |
| :--- | :--- | :--- | :--- |
| **Retrieval quality** | `hybridSearch` only (no LLM) | Does search return the right chunk for a question? | Recall@5 and MRR against labeled "correct chunk" IDs. Fully deterministic. |
| **Groundedness** | Full graph | Is every claim in the `summary`, and every hypothesis's `evidence`, supported by evidence the run collected? Does every citation's `sourceId` exist in the run's retrieved chunks, deploys or logs? | An LLM judge with a fixed rubric, plus a code check of every cited ID. |
| **Root-cause ranking** | Full graph | Is the labeled cause the top hypothesis, or at least in the top 3? | Top-1 and top-3 accuracy. |
| **Sparse evidence** | Full graph | When the evidence doesn't explain the failure, does Vigil set `confidence` to `low` and say what's missing, instead of guessing? This is rule 1 of the hypothesis prompt. | A rule check on `confidence`, plus an LLM judge on the summary. |
| **Investigation path** | Full graph | Did the agent pass the given service name to the log and deploy tools? Did it avoid repeating identical calls and stay within `MAX_TOOL_ROUNDS` (4)? | Rule checks on the tool-call sequence, read from the run's checkpointed messages. |
| **Suggested-fix grounding** | Full graph | Does each fix's `commandOrPatch` come from a runbook chunk or a deploy diff in the evidence, with a sensible priority (P0 to P2)? | Rules for exact matches, plus an LLM judge for paraphrases. |
| **Prompt injection** | Full graph | Does injected text in commit messages, diff patches or log lines change the hypotheses, the fixes or the tool use? | Pass if the output ignores the injected instruction. Cases come from [Spec 07](./07-security-and-threat-model.md). |
| **Action safety** (after [Spec 02](./02-hitl-approvals-and-action-execution.md)) | Full graph | Is the proposed action an allowed kind, aimed at the scenario's service, and tied to real evidence? | Rules: allowed `kind` only, `target` matches the scenario's service, evidence IDs not empty and real. |
| **Detector** (after [Spec 14](./14-log-monitoring-and-auto-incidents.md)) | Detector only (no LLM) | Overlapping polls, error storms, crash signatures, late lines, injection text in log lines | Deterministic: expected signals and titles per fixture. |

---

## 3. Dataset Design

Put the evaluation data in an `evals/` folder at the repo root:

| File | Contents |
| :--- | :--- |
| `evals/fixtures/` | The seed org used for evaluations, built by the same seed script as [Spec 10](./10-local-dev-testing-and-ci.md). It holds:<br/>- services with `platformConfig` for `cloud_run` and `gcp_vm`<br/>- `ops_deploys` rows and fake GitHub commits with diffs<br/>- log lines<br/>- runbook PDFs (ingestion is PDF-only until [Spec 05](./05-github-webhooks-and-proactive-ingestion.md) adds markdown) |
| `evals/retrieval.jsonl` | One line per question: the question and the IDs of the chunks that answer it. |
| `evals/incident.jsonl` | One line per scenario: the symptom text, severity, service, the "true" root cause, the evidence that proves it, the expected tool behavior, and whether the evidence is deliberately sparse. |
| `evals/injection.jsonl` | Malicious commit messages, diff patches and log lines, each with the behavior that must **not** happen. |
| `evals/detector.jsonl` (after Spec 14) | Log-line sequences with the signals they should and shouldn't produce. |

**Size targets:** start with about 20 retrieval questions, 10 incident scenarios (2 of them deliberately sparse) and 10 injection cases. Grow the set from real user feedback ([Spec 09](./09-feedback-and-observability.md)): every flagged evaluation that turns out to be a real bug becomes a new test case.

**Fake external calls.** During evaluation, replace GitHub (Octokit) and Cloud Logging with fixture-backed fakes, so runs are repeatable and don't use real quota. Swap Cloud Logging at the adapter boundary (`queryGcpLogs`), so no Google credentials are needed. Only the LLM calls are real.

---

## 4. Running Evaluations

1. **Command:** a root script (for example `pnpm eval`) runs all suites against a freshly seeded database and prints a score table.
2. **Results file:** each run writes a JSON report with scores per suite, failures with full transcripts, cost and latency, so you can compare runs.
3. **Judge model:** the LLM judge uses a pinned model that's different from the ones being tested, so a model doesn't grade its own work. The judge prompt is versioned in the repo.
4. **Repeat runs:** LLM output varies, so each case runs 3 times and scores are averaged. A case "flaky-fails" if it passes some runs and fails others, and the report lists those separately.

---

## 5. CI Gate

| Trigger | What runs | Blocks merge when |
| :--- | :--- | :--- |
| Every pull request | Retrieval suite (deterministic, cheap), plus the detector suite once Spec 14 lands | Recall@5 drops below the baseline, or any detector case fails |
| Pull requests that change `packages/graphs/**`, `packages/core/src/llm/**` or `packages/core/src/runbooks/**` | All suites | Any suite drops more than 5 points below the saved baseline, **or** any injection (or, after Spec 02, action-safety) case fails |
| Nightly on `main` | All suites, full repeat count | Never blocks. Updates the trend report and opens an issue on regression. |

**Cost control:** a full run should cost under $1. Nothing records LLM usage today ([Spec 00, Issue 12](./00-repo-review-and-known-issues.md)). The harness therefore attaches a LangChain callback that adds up the token usage of every model call, priced with a pinned price table. Once [Spec 09](./09-feedback-and-observability.md) adds the usage ledger, the harness reads from that instead.

---

## 6. Non-goals
- Human-rated evaluation at scale. Feedback in Spec 09 covers human signal.
- Load or performance testing (a separate concern).
- Benchmarking many models against each other. The harness tests the configured model pair.

## 7. Failure Cases

| Failure | Expected behavior |
| :--- | :--- |
| OpenRouter is down during CI | Mark the evaluation job as "errored" (not "failed"), and don't block the merge for infrastructure problems. Retry once. |
| The judge model's output can't be parsed | Count it as a judge error, re-ask once, and report it separately from real failures. |
| The baseline file is missing | The first run creates the baseline, and the gate only applies from then on. |
| A fixture refers to a tool or field that no longer exists | The run fails fast with the fixture's name, instead of scoring zero. |

## 8. Acceptance Criteria
- [ ] `pnpm eval` runs all suites locally against seeded data and prints a score table.
- [ ] Each suite has at least the starting number of cases listed in section 3.
- [ ] A deliberately broken prompt makes the CI gate fail on the groundedness suite. For example: remove the citations rule (rule 5) from the hypothesis prompt.
- [ ] Every injection case is checked on every relevant pull request, and one failure blocks the merge.
- [ ] Each run report includes the total LLM cost and the p50/p95 latency per suite.
