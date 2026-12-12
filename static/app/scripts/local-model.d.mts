export declare const LOCAL_MODEL_URL: string;
export declare const LOCAL_MODEL_START: string;
export declare function runLocalReplay(args: { issueKey: unknown; skills: unknown; fetchImpl?: typeof fetch }): Promise<{ input: object; decisions: [string, string] }>;
