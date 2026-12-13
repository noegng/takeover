// A safer wording offered with a risky measure (`report.alternative`, server `src/rule-alternative.mjs`).
// Parsed strictly and re-checked here: anything that is not safer, or that drops a supporting correction, is not shown.
// The wording keeps the corrections behind the rule apart from the other tickets and claims nothing about new tickets.

export type Alternative = {
  rule: { term: string; team: string };
  text: string;
  measured: number;
  counts: { fixes: number; agrees: number; breaks: number; 'breaks-test': number };
  support: string[];
  outside: { key: string; title: string; outcome: 'agrees' }[];
};

const rec = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): v is string => typeof v === 'string';
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every(str);
const COUNTS = ['fixes', 'agrees', 'breaks', 'breaks-test'] as const;

/** `report.support`: absent on an older server (none), malformed is null. */
export function parseSupport(v: unknown): string[] | null {
  if (v === undefined) return [];
  return strs(v) ? v : null;
}

/** The alternative for the measured `rule`, or null: absent, malformed, or not safer than the measured rule. */
export function parseAlternative(v: unknown, rule: { term: string; team: string }, support: string[]): Alternative | null {
  const r = rec(v);
  const alt = rec(r?.rule);
  const counts = rec(r?.counts);
  if (!r || !alt || !counts || !str(alt.term) || !str(alt.team) || !str(r.text) || !Number.isInteger(r.measured) || !strs(r.support) || !Array.isArray(r.outside)) return null;
  if (!COUNTS.every((k) => Number.isInteger(counts[k]))) return null;
  if (alt.team !== rule.team || alt.term === rule.term || counts.breaks !== 0 || counts['breaks-test'] !== 0) return null;
  const kept = r.support;
  if (!support.every((key) => kept.includes(key))) return null;
  const outside: Alternative['outside'] = [];
  for (const item of r.outside) {
    const e = rec(item);
    if (!e || !str(e.key) || !str(e.title) || e.outcome !== 'agrees') return null;
    outside.push({ key: e.key, title: e.title, outcome: 'agrees' });
  }
  return {
    rule: { term: alt.term, team: alt.team }, text: r.text, measured: r.measured as number,
    counts: { fixes: counts.fixes as number, agrees: counts.agrees as number, breaks: 0, 'breaks-test': 0 }, support: kept, outside,
  };
}

/** Plain English, no markup: the caller escapes. */
export function describeAlternative(a: Alternative, support: string[]): { lead: string; outside: string; caution: string } {
  const keys = a.outside.map((e) => e.key);
  const extra = a.support.filter((key) => !support.includes(key));
  const beyond = extra.length ? `It also matches your other corrections ${extra.join(', ')}.` : 'It fixes no ticket beyond those corrections.';
  return {
    lead: `“${a.rule.term}” → ${a.rule.team} keeps the corrections behind this rule (${support.join(', ')}) and contradicts no shared test.`,
    outside: keys.length
      ? `Other tickets it mentions: ${keys.join(', ')} already ${keys.length === 1 ? 'agrees' : 'agree'}. ${beyond}`
      : extra.length ? beyond : 'It mentions no other ticket, so nothing beyond those corrections is measured.',
    caution: `Measured on ${a.measured} past titles. Not evidence that it holds on new tickets. Measuring it approves nothing.`,
  };
}
