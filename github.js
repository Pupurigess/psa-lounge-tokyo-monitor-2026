export const STATE_BRANCH = "monitor-state";
export const STATE_FILE = "state.json";

export function githubClient({GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL = "https://api.github.com"}) {
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY) throw Error("GitHub credentials are missing");
  return async function request(path, {method = "GET", body, allowMissing = false} = {}) {
    const result = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: {Authorization: `Bearer ${GITHUB_TOKEN}`, "Content-Type": "application/json",
        Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"},
      signal: AbortSignal.timeout(12_000),
    });
    if (allowMissing && result.status === 404) return null;
    if (!result.ok) throw Error(`GitHub ${method} ${path.split("?")[0]} HTTP ${result.status}`);
    return result.status === 204 ? null : result.json();
  };
}

export function githubState(request) {
  let sha;
  return {
    async load() {
      const entry = await request(`contents/${STATE_FILE}?ref=${STATE_BRANCH}`, {allowMissing: true});
      if (!entry) return null;
      sha = entry.sha;
      const state = JSON.parse(Buffer.from(entry.content, "base64").toString("utf8"));
      if (state?.version !== 1) throw Error("Unrecognized state version");
      return state;
    },
    async save(state) {
      const result = await request(`contents/${STATE_FILE}`, {method: "PUT", body: {
        branch: STATE_BRANCH, sha, message: "Save reservation monitor state",
        content: Buffer.from(JSON.stringify(state, null, 2) + "\n").toString("base64"),
      }});
      sha = result.content.sha;
    },
  };
}
