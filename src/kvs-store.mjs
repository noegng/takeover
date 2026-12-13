/**
 * The project store over `@forge/kvs`, with one guarantee for governed writes: a commit lands only if no other
 * governed commit of the same project landed since its caller read the project version.
 *
 * The version is a custom entity (`project-fence`, declared in the manifest) keyed by the Jira project id. Each commit is
 * one KVS transaction holding the plain-key writes and a conditional set of that version to `version + 1`: KVS itself
 * evaluates the condition at commit, so a delayed or retried request from an older read fails instead of landing.
 * Plain keys cannot carry conditions (only custom entities can), hence the entity. No lock is taken, so none can be
 * orphaned or released by the wrong writer. Projects without a version yet start at 0 (`version` absent).
 */

export const FENCE_ENTITY = 'project-fence';
// Maximum of a custom entity `integer` attribute (int32).
const MAX_VERSION = 2 ** 31 - 1;

/** A commit refused because another governed write of the project landed first. Nothing was written. */
export class StoreConflict extends Error {}

/** Reads a stored version; anything but a non-negative integer is refused rather than guessed. */
export function versionOf(value) {
  if (value === undefined) return 0;
  const version = value?.version;
  if (!Number.isInteger(version) || version < 1 || version >= MAX_VERSION) throw new Error('unreadable project version');
  return version;
}

/**
 * @param {{ kvs: import('@forge/kvs').kvs, Filter: typeof import('@forge/kvs').Filter,
 *   FilterConditions: typeof import('@forge/kvs').FilterConditions, WhereConditions: typeof import('@forge/kvs').WhereConditions }} forge
 */
export function createKvsStore({ kvs, Filter, FilterConditions, WhereConditions }) {
  const fence = kvs.entity(FENCE_ENTITY);
  return {
    get: (key) => kvs.get(key),
    query({ prefix, cursor }) {
      const query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
      return (cursor ? query.cursor(cursor) : query).getMany();
    },
    /** The project version to pass to `commit`. Read it before any read the commit relies on. */
    version: async (projectId) => versionOf(await fence.get(projectId)),
    /** Writes and deletes together, only if the project is still at `guard.version`; otherwise `StoreConflict`. */
    async commit(sets, deletes, guard) {
      const transaction = kvs.transact();
      for (const [key, value] of sets) transaction.set(key, value);
      for (const key of deletes) transaction.delete(key);
      const unchanged = guard.version === 0 ? FilterConditions.notExists() : FilterConditions.equalTo(guard.version);
      transaction.set(guard.project, { version: guard.version + 1 }, { entityName: FENCE_ENTITY, conditions: new Filter().and('version', unchanged) });
      try {
        await transaction.execute();
      } catch (error) {
        if (error?.code === 'CONDITIONAL_CHECK_FAILED') throw new StoreConflict('project changed');
        throw error;
      }
    },
  };
}

const inProcessVersions = new WeakMap();

/**
 * The same contract for an in-memory store of one process (offline scripts, tests, the public demo), which has no
 * `version`: the version lives beside the store object and is checked and bumped synchronously, so two commits in this
 * process never both pass; reading the version waits for the writes of the commit that produced it. It guards nothing
 * across processes; Forge never uses it.
 * @param {{ get: Function, query: Function, set?: Function, delete?: Function, commit?: (sets: unknown[], deletes: string[]) => unknown }} store
 */
export function guardInProcess(store) {
  if (!inProcessVersions.has(store)) inProcessVersions.set(store, new Map());
  const projects = inProcessVersions.get(store);
  const stateOf = (project) => projects.get(project) ?? { version: 0, applied: Promise.resolve() };
  async function apply(sets, deletes) {
    if (store.commit) return store.commit(sets, deletes);
    for (const [key, value] of sets) await store.set(key, value);
    for (const key of deletes) await store.delete(key);
  }
  return {
    get: (key) => store.get(key),
    query: (q) => store.query(q),
    async version(project) {
      const { version, applied } = stateOf(project);
      await applied.catch(() => {});
      return version;
    },
    commit(sets, deletes, guard) {
      if (stateOf(guard.project).version !== guard.version) return Promise.reject(new StoreConflict('project changed'));
      const applied = apply(sets, deletes);
      projects.set(guard.project, { version: guard.version + 1, applied });
      return applied;
    },
  };
}
