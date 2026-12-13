// Shared tests exported for an offline CI check. Only ticket keys and expected components leave the page:
// the reply is checked against `takeover-tests/v1` and rebuilt field by field, so an extra field is a refusal, never a leak.

export const EXPORT_FILE = 'takeover-tests.json';
export const CI_COMMAND = `node scripts/check-routing.mjs --shared ${EXPORT_FILE} active.json candidate.json`;

export type TestExport = { schema: 'takeover-tests/v1'; project: string; tests: { key: string; expected: string }[] };

/** Same key rule as scripts/check-routing.mjs. */
const KEY = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;

const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const exactly = (r: Record<string, unknown>, keys: string[]) => Object.keys(r).length === keys.length && keys.every((k) => Object.hasOwn(r, k));

/** The export of `project`, or null when the reply strays from the contract in any way. */
export function parseExport(value: unknown, project: string): TestExport | null {
  const data = record(value);
  if (!data || !exactly(data, ['schema', 'project', 'tests'])) return null;
  if (data.schema !== 'takeover-tests/v1' || data.project !== project || !Array.isArray(data.tests)) return null;
  const tests: TestExport['tests'] = [];
  const seen = new Set<string>();
  for (const item of data.tests) {
    const r = record(item);
    if (!r || !exactly(r, ['key', 'expected'])) return null;
    const { key, expected } = r;
    if (typeof key !== 'string' || !KEY.test(key) || !key.startsWith(`${project}-`) || seen.has(key)) return null;
    if (typeof expected !== 'string' || !expected || expected.trim() !== expected || /[\x00-\x1f]|[.!]$/.test(expected)) return null;
    seen.add(key);
    tests.push({ key, expected });
  }
  return { schema: 'takeover-tests/v1', project, tests };
}

export const exportText = (data: TestExport) => `${JSON.stringify(data, null, 2)}\n`;

/**
 * Starts a download through a Blob link. False when it surely could not start (no document, or a throw).
 * True does not prove a file arrived: a Forge iframe without `allow-downloads` drops it silently.
 */
export function downloadJson(name: string, text: string): boolean {
  const doc = globalThis.document;
  if (!doc?.createElement) return false;
  try {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const link = doc.createElement('a');
    link.href = url;
    link.download = name;
    doc.body.append(link);
    link.click();
    link.remove();
    // Released after the click has handed the Blob to the browser; a synchronous release can cancel it in Firefox.
    setTimeout(() => URL.revokeObjectURL(url), 0);
    return true;
  } catch {
    return false;
  }
}
