export declare function shopProject(csv: string): (payload: unknown) => Promise<unknown>;
export declare function shopSite(csv: string, options?: { now?: () => Date }): {
  session(accountId: string, role: { admin: boolean }): (payload: unknown) => Promise<unknown>;
};
