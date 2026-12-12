// Dev server only (`npm run dev`, then open `/?fake-jira`): the project page talks to the SHOP double in vite.config.ts.
export function fakeJiraProject() {
  const call = async (payload: Record<string, unknown>) => {
    const response = await fetch('/__fake-jira', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    return response.json() as Promise<unknown>;
  };
  return { key: 'SHOP', call };
}
