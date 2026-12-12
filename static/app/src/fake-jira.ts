// Dev server only (`npm run dev`, then open `/?fake-jira`): the project page talks to the SHOP double in vite.config.ts.
// `/?fake-jira=empty` answers as a project with no component yet, `/?fake-jira=error` as a refused read.
export function fakeJiraProject(variant = '') {
  const call = async (payload: Record<string, unknown>) => {
    if (variant === 'error') return { ok: false, error: 'You need the Browse projects permission in SHOP.' };
    if (variant === 'empty') {
      return payload.op === 'routing'
        ? { ok: true, teams: [], scanned: 0, limit: 50, truncated: false, excluded: 0, decisions: [], patterns: [], history: [] }
        : { ok: true, tests: [] };
    }
    const response = await fetch('/__fake-jira', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    return response.json() as Promise<unknown>;
  };
  return { key: 'SHOP', call };
}
