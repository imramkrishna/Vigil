/** "org/repo" from a GitHub URL, if it is one. */
export function parseRepoSlug(url: string): string | undefined {
  return url.match(/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1];
}
