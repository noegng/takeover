/**
 * The secret behind author pseudonyms: random per project, created once (the first writer wins), kept in Forge
 * secret storage, never queried with the records nor returned to a page. Resolves to undefined when no key could be
 * stored; the caller then refuses the write.
 * @param {{ getSecret(key: string): Promise<unknown>, setSecret(key: string, value: string, options: object): Promise<unknown> }} secrets
 * @param {() => string} randomKey
 * @returns {(projectId: string) => Promise<unknown>}
 */
export function createPseudonymKey(secrets, randomKey = () => `${crypto.randomUUID()}${crypto.randomUUID()}`) {
  return async function pseudonymKey(projectId) {
    const key = `pseudonym:${projectId}`;
    const existing = await secrets.getSecret(key);
    if (typeof existing === 'string') return existing;
    // A concurrent first writer makes this write fail: read back whichever key won.
    await secrets.setSecret(key, randomKey(), { keyPolicy: 'FAIL_IF_EXISTS' }).catch(() => {});
    return secrets.getSecret(key);
  };
}
