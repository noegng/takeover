// Routing advice from approved rules (ROUTING-V2.md): strict parsing of `activeRules`, `suggest` and the new `check`
// fields, and the English sentences that explain them. Pure functions, shared by the review page and the ticket check.
// The server decides; this module only reads its answer and never guesses a team.

export type ActiveRule = { term: string; team: string; at: string; id: string };
export type Source = 'test' | 'rule' | 'none' | 'conflict' | 'unavailable';
export type Suggestion = { source: Source; team: string | null; matches: ActiveRule[] };
export type Tone = 'go' | 'stop' | 'neutral';
export type Advice = { tone: Tone; title: string; detail: string };

export const TITLE_MAX = 255;
const SOURCES: Source[] = ['test', 'rule', 'none', 'conflict', 'unavailable'];

const rec = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): v is string => typeof v === 'string';

function parseRule(v: unknown): ActiveRule | null {
  const r = rec(v);
  return r && str(r.term) && str(r.team) && str(r.at) && str(r.id) && r.term && r.id ? { term: r.term, team: r.team, at: r.at, id: r.id } : null;
}

/** `activeRules` of a reply: absent means none (older server), anything malformed means null (never rendered as data). */
export function parseActiveRules(v: unknown): ActiveRule[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return null;
  const rules = v.map(parseRule);
  return rules.every((r): r is ActiveRule => r !== null) ? rules : null;
}

/** A `suggest` reply body, or the rule fields of a `check` reply. A team is only accepted with a test or a rule. */
export function parseSuggestion(body: Record<string, unknown>): Suggestion | null {
  const source = body.source as Source;
  if (!SOURCES.includes(source)) return null;
  const matches = Array.isArray(body.matches) ? parseActiveRules(body.matches) : null;
  if (!matches) return null;
  if (source === 'rule' && (!matches.length || matches.some(m => m.team !== body.team))) return null;
  if (source === 'conflict' && new Set(matches.map(m => m.team)).size < 2) return null;
  if (source === 'unavailable' && !matches.length) return null;
  if (source === 'none' && matches.length) return null;
  const decided = source === 'test' || source === 'rule';
  if (decided ? !str(body.team) || !body.team : body.team !== null) return null;
  return { source, team: decided ? (body.team as string) : null, matches };
}

/** Client-side check of a hypothetical title, the same bounds as the server (trimmed, 1–255 characters). */
export function titleProblem(title: string): string {
  const t = title.trim();
  if (!t) return 'Write a ticket title to try.';
  if (t.length > TITLE_MAX) return `Shorten the title to ${TITLE_MAX} characters or fewer (it has ${t.length}).`;
  return '';
}

const quote = (r: ActiveRule) => `“${r.term}” → ${r.team}`;
const list = (rules: ActiveRule[]) => rules.map(quote).join(', ');

/** What a suggestion means for the person, in words. `subject` names the ticket or “This title”. */
export function describeSuggestion(s: Suggestion, subject: string, components: string[] = []): Advice {
  const inSentence = subject === 'This title' ? 'this title' : subject;
  switch (s.source) {
    case 'test':
      return { tone: 'go', title: `${s.team} · from a shared test`, detail: `${subject} has a shared test saved by your team. Tests come first, so active rules are not consulted${s.matches.length ? ` (it would also match ${list(s.matches)})` : ''}.` };
    case 'rule': {
      const rule = s.matches.find((m) => m.team === s.team) ?? s.matches[0];
      const others = s.matches.filter((m) => m !== rule);
      return { tone: 'go', title: `${s.team} · from an approved rule`, detail: `${subject} mentions “${rule?.term ?? ''}”, and the active rule sends those titles to ${s.team}.${others.length ? ` It also matches ${list(others)}, which agree${others.length === 1 ? 's' : ''}.` : ''} A recommendation only: Jira is not changed.` };
    }
    case 'none':
      return { tone: 'neutral', title: 'No recommendation', detail: `No shared test and no active rule covers ${inSentence}. A person chooses the component.` };
    case 'conflict':
      return { tone: 'stop', title: 'A person must decide · rules disagree', detail: `Active rules send ${inSentence} to different components: ${list(s.matches)}. No team is recommended until one of them is paused.` };
    case 'unavailable': {
      const gone = s.matches.filter((m) => components.length && !components.includes(m.team));
      return { tone: 'stop', title: 'A person must decide · component missing', detail: `The matching rule${s.matches.length === 1 ? '' : 's'} ${list(gone.length ? gone : s.matches)} ${s.matches.length === 1 ? 'targets' : 'target'} a component this project no longer has, so no team is recommended. Pause the rule, or add the component back in Jira.` };
    }
  }
}

/** The origin of a `check` verdict: a shared test (legacy shape), an approved rule, or nothing usable. */
export function checkOrigin(body: Record<string, unknown>): string {
  if (body.source === undefined) {
    const tests = Array.isArray(body.tests) ? body.tests.length : 0;
    return tests || body.verdict !== 'untested' ? ORIGINS.test : ORIGINS.none;
  }
  const s = parseSuggestion(body);
  if (!s) return 'origin not understood';
  return s.source === 'rule' ? `by approved rule ${list(s.matches.filter((m) => m.team === s.team).slice(0, 1))}` : ORIGINS[s.source];
}
const ORIGINS: Record<Exclude<Source, 'rule'>, string> = {
  test: 'by shared test',
  none: 'no shared test or active rule',
  conflict: 'active rules disagree, a person decides',
  unavailable: 'the rule’s component is missing, a person decides',
};
