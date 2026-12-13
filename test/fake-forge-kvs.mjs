// An in-memory stand-in for the Forge KVS service behind the real `@forge/kvs` client (its HTTP surface, v1).
// The client in node_modules runs unchanged: only `__forge_fetch__` is answered here. Semantics modelled on the
// Forge documentation (KVS and Custom Entity Store transactions) and on published tests against Forge (CONDITIONAL_CHECK_FAILED, HTTP 400):
// - a transaction is all-or-nothing; any failed condition fails it with CONDITIONAL_CHECK_FAILED (HTTP 400);
// - conditions exist only on custom entities, and only on entities the manifest declares;
// - `keyPolicy` is not accepted inside a transaction; each key appears once; at most 25 operations.
// Requests can be held at arrival or answered with a network error while still landing later (`hold`).
import { readFileSync } from 'node:fs';

const MANIFEST = readFileSync(new URL('../manifest.template.yml', import.meta.url), 'utf8');

/** Entity names and attribute types declared under app.storage.entities of the manifest template. */
export function declaredEntities(manifest = MANIFEST) {
  const block = manifest.match(/^  storage:\n    entities:\n((?: {6,}[^\n]*\n)+)/m)?.[1] ?? '';
  const entities = new Map();
  let current;
  for (const line of block.split('\n')) {
    const name = line.match(/^      - name: ([a-z0-9:_.-]+)$/)?.[1];
    if (name) entities.set(name, (current = new Map()));
    const attribute = line.match(/^          ([A-Za-z]\w*):$/)?.[1];
    if (attribute) current.set(attribute, null);
    const type = line.match(/^            type: (\w+)$/)?.[1];
    if (type) current.set([...current.keys()].at(-1), type);
  }
  return entities;
}

const json = (status, body) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fail = (status, code, message = code) => json(status, { code, message });

function satisfies(value, conditions) {
  const [[operator, filters]] = Object.entries(conditions);
  const test = ({ property, condition, values }) => {
    const present = value !== undefined && Object.hasOwn(value, property);
    if (condition === 'NOT_EXISTS') return !present;
    if (condition === 'EXISTS') return present;
    if (condition === 'EQUAL_TO') return present && value[property] === values[0];
    throw new Error(`fake KVS: unsupported condition ${condition}`);
  };
  return operator === 'and' ? filters.every(test) : filters.some(test);
}

export function fakeForgeKvs({ entities = declaredEntities() } = {}) {
  const plain = new Map();
  const secrets = new Map();
  const entityData = new Map();
  const log = [];
  const holds = [];
  const failures = [];
  const entityKey = (name, key) => `${name}\u0000${key}`;

  function checkEntity(name, value) {
    const schema = entities.get(name);
    if (!schema) return fail(400, 'ENTITY_NOT_FOUND');
    if (value === undefined) return null;
    for (const [attribute, v] of Object.entries(value)) {
      const type = schema.get(attribute);
      if (!type) return fail(400, 'INCORRECT_PROPERTY');
      if (type === 'integer' && !(Number.isInteger(v) && v >= -(2 ** 31) && v < 2 ** 31)) return fail(400, 'INCORRECT_PROPERTY_TYPE');
    }
    return null;
  }

  function transact({ set = [], delete: deletes = [], check = [] }) {
    const ops = [...set, ...deletes, ...check];
    if (ops.length === 0 || ops.length > 25) return fail(400, 'INVALID_TRANSACTION');
    const keys = ops.map((op) => (op.entityName ? entityKey(op.entityName, op.key) : op.key));
    if (new Set(keys).size !== keys.length) return fail(400, 'INVALID_TRANSACTION');
    for (const op of ops) {
      if (op.conditions && !op.entityName) return fail(400, 'INVALID_TRANSACTION');
      if (op.options && Object.keys(op.options).some((k) => k !== 'ttl')) return fail(400, 'INVALID_TRANSACTION');
      const bad = op.entityName ? checkEntity(op.entityName, op.value) : null;
      if (bad) return bad;
    }
    for (const op of [...set, ...deletes, ...check]) {
      if (!op.conditions) continue;
      if (!satisfies(entityData.get(entityKey(op.entityName, op.key)), op.conditions)) return fail(400, 'CONDITIONAL_CHECK_FAILED', 'Conditional check failed');
    }
    for (const op of set) (op.entityName ? entityData.set(entityKey(op.entityName, op.key), structuredClone(op.value)) : plain.set(op.key, structuredClone(op.value)));
    for (const op of deletes) (op.entityName ? entityData.delete(entityKey(op.entityName, op.key)) : plain.delete(op.key));
    return json(200);
  }

  function serve(path, body) {
    switch (path) {
      case '/api/v1/get': return plain.has(body.key) ? json(200, { key: body.key, value: structuredClone(plain.get(body.key)) }) : fail(404, 'KEY_NOT_FOUND');
      case '/api/v1/set':
        if (body.options?.keyPolicy === 'FAIL_IF_EXISTS' && plain.has(body.key)) return fail(409, 'KEY_CONFLICT');
        plain.set(body.key, structuredClone(body.value));
        return json(200);
      case '/api/v1/delete': plain.delete(body.key); return json(200);
      case '/api/v1/secret/get': return secrets.has(body.key) ? json(200, { key: body.key, value: secrets.get(body.key) }) : fail(404, 'KEY_NOT_FOUND');
      case '/api/v1/secret/set':
        if (body.options?.keyPolicy === 'FAIL_IF_EXISTS' && secrets.has(body.key)) return fail(409, 'KEY_CONFLICT');
        secrets.set(body.key, body.value);
        return json(200);
      case '/api/v1/query': {
        const prefix = body.where?.[0]?.values?.[0] ?? '';
        const keys = [...plain.keys()].filter((k) => k.startsWith(prefix)).sort();
        const start = body.after ? Number(body.after) : 0;
        const limit = body.limit ?? 10;
        const data = keys.slice(start, start + limit).map((key) => ({ key, value: structuredClone(plain.get(key)) }));
        return json(200, start + limit < keys.length ? { data, cursor: String(start + limit) } : { data });
      }
      case '/api/v1/entity/get': {
        const bad = checkEntity(body.entityName);
        if (bad) return bad;
        const value = entityData.get(entityKey(body.entityName, body.key));
        return value === undefined ? fail(404, 'KEY_NOT_FOUND') : json(200, { key: body.key, value: structuredClone(value) });
      }
      case '/api/v1/transaction': return transact(body);
      default: throw new Error(`fake KVS: unexpected path ${path}`);
    }
  }

  /**
   * The next request matching `match(path, body)` waits at arrival until `release()`. With `{ dropResponse: true }` the
   * client immediately sees a network error while the request itself still lands at `release()`: a late request.
   * With `{ serveAtArrival: true }` the store answers at arrival and the answer reaches the client at `release()`: a slow read.
   */
  function hold(match, { dropResponse = false, serveAtArrival = false } = {}) {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let arrived;
    const arrival = new Promise((resolve) => { arrived = resolve; });
    let landed;
    const landing = new Promise((resolve) => { landed = resolve; });
    holds.push({ match, gate, arrived, landed, dropResponse, serveAtArrival });
    return { arrival, release: () => { release(); return landing; } };
  }

  /** The next request matching `match` fails with `status` and `code` before reaching the store. */
  function failNext(match, status = 500, code = 'INTERNAL_SERVER_ERROR') {
    failures.push({ match, status, code });
  }

  async function handle(path, init) {
    const body = JSON.parse(init.body);
    const failure = failures.findIndex((f) => f.match(path, body));
    if (failure !== -1) {
      const [{ status, code }] = failures.splice(failure, 1);
      log.push({ path, body, failed: true });
      return fail(status, code);
    }
    const index = holds.findIndex((h) => h.match(path, body));
    if (index === -1) {
      log.push({ path, body });
      return serve(path, body);
    }
    const [h] = holds.splice(index, 1);
    h.arrived(body);
    if (h.serveAtArrival) {
      log.push({ path, body });
      const response = serve(path, body);
      return h.gate.then(() => { h.landed(response); return response; });
    }
    const late = h.gate.then(() => {
      log.push({ path, body });
      const response = serve(path, body);
      h.landed(response);
      return response;
    });
    if (h.dropResponse) throw new TypeError('fetch failed');
    return late;
  }


  const fence = (projectId) => entityData.get(entityKey('project-fence', projectId));
  return { plain, secrets, entityData, log, hold, failNext, handle, fence };
}
