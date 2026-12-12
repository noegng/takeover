import type { IncomingMessage, ServerResponse } from 'node:http';

export declare function suggestSkill(args: { skill: unknown; corrections: unknown; fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<{ skill: string }>;
export declare function replaySkill(args: { skill: unknown; fetchImpl?: typeof fetch; signal?: AbortSignal; onProgress?: (done: number) => void }): Promise<{ answers: Record<string, string> }>;
export declare function handleProposal(req: IncomingMessage, res: ServerResponse, deps?: { fetchImpl?: typeof fetch }): Promise<void>;
