export function routeTicket(
  input: { summary: unknown; skill: unknown },
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<string>;
