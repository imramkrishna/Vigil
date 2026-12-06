import { Octokit } from "@octokit/rest";
import { InvalidInputError } from "../errors";
import { getServiceByName } from "../services";

export type GitHubRepo = { owner: string; repo: string };

/** A GitHub client using the org's token, or the server's GITHUB_TOKEN when there is none. */
export function createOctokit(githubToken?: string) {
  return new Octokit({
    auth: githubToken || process.env.GITHUB_TOKEN,
  });
}

/** "https://github.com/acme/checkout.git" or "acme/checkout" → { owner: "acme", repo: "checkout" }. */
export function parseGitHubRepo(repoUrl: string): GitHubRepo | null {
  const match = repoUrl
    .trim()
    .match(/(?:github\.com\/|^)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  if (!match?.[1] || !match?.[2]) return null;
  return { owner: match[1], repo: match[2] };
}

/** The service with exactly this name, and its parsed GitHub repo. */
export async function findServiceRepo(orgId: string, name: string) {
  const rows = await getServiceByName(orgId, name);
  const service = rows.find((row) => row.name.toLowerCase() === name.trim().toLowerCase());
  if (!service) throw new InvalidInputError(`Service "${name}" not found.`);
  const repo = service.repoUrl ? parseGitHubRepo(service.repoUrl) : null;
  if (!repo) throw new InvalidInputError(`Service "${service.name}" has no GitHub repo linked.`);
  return { name: service.name, repo };
}
