import { createOctokit, parseGitHubRepo } from "./client";

export async function fetchGitHubFileContent(params: {
  repoUrl: string;
  filePath: string;
  branch?: string | null;
  githubToken?: string;
}): Promise<string | null> {
  const parsed = parseGitHubRepo(params.repoUrl);
  if (!parsed) return null;

  const octokit = createOctokit(params.githubToken);

  try {
    const { data } = await octokit.rest.repos.getContent({
      owner: parsed.owner,
      repo: parsed.repo,
      path: params.filePath.replace(/^\/+/, ""),
      ref: params.branch?.trim() || "main",
    });

    if (!Array.isArray(data) && data.type === "file" && "content" in data) {
      return Buffer.from(data.content, "base64").toString("utf-8");
    }
    return null;
  } catch {
    return null;
  }
}

