import type { Octokit } from "@octokit/rest";
import { InvalidInputError } from "../errors";
import { getOrgGitHubToken } from "../services";
import { createOctokit, findServiceRepo, type GitHubRepo } from "./client";

/** Lockfiles and build output: long, generated, and never where the bug is. */
const GENERATED_FILE = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$|(^|\/)(dist|build)\/|\.(min\.js|map)$/;
const MAX_PATCH_PER_FILE = 2_000;
const MAX_PATCH_TOTAL = 12_000;

export interface CodeDiff {
  service: string;
  /** "c3d4e5f" for one commit, "7e01b4d...c3d4e5f" for a range. */
  compared: string;
  commits: { sha: string; author: string; date: string; message: string }[];
  files: { file: string; status: string; changes: string; patch?: string; cut: boolean }[];
  /** Files left out: generated files, or no room left under the size cap. */
  omitted: string[];
}

interface GitHubCommit {
  sha: string;
  commit: { message: string; author: { name?: string; date?: string } | null };
}

interface GitHubFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

/**
 * What changed in a service's repo: one commit (`sha`), or everything after `baseSha` up to `sha`.
 *
 * @example
 * fetchGitHubCodeDiff({ orgId, serviceName: "checkout-api", sha: "c3d4e5f", baseSha: "7e01b4d" });
 * // → { compared: "7e01b4d...c3d4e5f", commits: [a1b2c3d, b2c3d4e, c3d4e5f],
 * //     files: [src/payment.ts, README.md], omitted: [] }
 */
export async function fetchGitHubCodeDiff(params: {
  orgId: string;
  serviceName: string;
  sha: string;
  baseSha?: string;
}): Promise<CodeDiff> {
  const { name, repo } = await findServiceRepo(params.orgId, params.serviceName);
  const octokit = createOctokit(await getOrgGitHubToken(params.orgId));
  try {
    const { commits, files } = params.baseSha
      ? await compareRange(octokit, repo, params.baseSha, params.sha)
      : await singleCommit(octokit, repo, params.sha);
    return {
      service: name,
      compared: params.baseSha ? `${params.baseSha}...${params.sha}` : params.sha,
      commits,
      ...capPatches(files),
    };
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 404 || status === 422) {
      throw new InvalidInputError(
        `Commit not found in ${repo.owner}/${repo.repo}, or Vigil's GitHub access can't read it. Use SHAs from get_recent_deploys.`
      );
    }
    throw err;
  }
}

/** Mode 1: what one commit changed. */
async function singleCommit(octokit: Octokit, repo: GitHubRepo, sha: string) {
  const { data } = await octokit.rest.repos.getCommit({ ...repo, ref: sha });
  return { commits: [toCommitSummary(data)], files: data.files ?? [] };
}

/** Mode 2: everything after `baseSha` up to `sha`, as one combined diff (like a PR's "Files changed"). */
async function compareRange(octokit: Octokit, repo: GitHubRepo, baseSha: string, sha: string) {
  const { data } = await octokit.rest.repos.compareCommits({ ...repo, base: baseSha, head: sha });
  if (data.status === "behind") {
    throw new InvalidInputError(`${baseSha} is newer than ${sha}. Swap them: baseSha is the older commit.`);
  }
  return { commits: data.commits.map(toCommitSummary), files: data.files ?? [] };
}

function toCommitSummary(c: GitHubCommit) {
  return {
    sha: c.sha.slice(0, 7),
    author: c.commit.author?.name ?? "unknown",
    date: c.commit.author?.date ?? "",
    message: c.commit.message.split("\n")[0] ?? "",
  };
}

/** Skips generated files and keeps patches under the size caps, listing whatever it left out. */
function capPatches(files: GitHubFile[]) {
  let room = MAX_PATCH_TOTAL;
  const kept: CodeDiff["files"] = [];
  const omitted: string[] = [];
  for (const f of files) {
    if (GENERATED_FILE.test(f.filename) || room <= 0) {
      omitted.push(f.filename);
      continue;
    }
    const patch = f.patch?.slice(0, Math.min(MAX_PATCH_PER_FILE, room));
    room -= patch?.length ?? 0;
    kept.push({
      file: f.filename,
      status: f.status,
      changes: `+${f.additions} -${f.deletions}`,
      patch,
      cut: (patch?.length ?? 0) < (f.patch?.length ?? 0),
    });
  }
  return { files: kept, omitted };
}
