type Params = Record<string,unknown>;
type Bridge = {
  getContext: () => Promise<{extension: {project?: {key?: string}}}>;
  invoke: (name: string, payload: Params) => Promise<unknown>;
};

async function loadBridge(): Promise<Bridge> {
  const { view, invoke } = await import('@forge/bridge');
  return { getContext: () => view.getContext(), invoke };
}

// This key labels the UI. Only the server-side resolver context determines access.
export async function connectProject(load = loadBridge) {
  try {
    const bridge = await load();
    const key = (await bridge.getContext()).extension.project?.key;
    if (typeof key === 'string' && key) {
      return { key, call: (payload: Params) => bridge.invoke('project', payload) };
    }
  } catch { /* Standalone demo has no Forge bridge. */ }
  return { key: '', call: async (_payload: Params) => ({ok:false, error:'Open Takeover in a Jira project.'}) };
}

export type ProjectConnection = Awaited<ReturnType<typeof connectProject>>;
