// What changed between two skill texts, as one replaced span on word boundaries. Pure: tested with `node --test`.

export interface SkillDiff { before: string; removed: string; added: string; after: string }

const isSpace = (ch: string | undefined): boolean => ch !== undefined && /\s/.test(ch);

/** `before + removed + after === a` and `before + added + after === b`. */
export function skillDiff(a: string, b: string): SkillDiff {
  if (a === b) return { before: a, removed: '', added: '', after: '' };
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a[p] === b[p]) p += 1;
  while (p > 0 && !isSpace(a[p - 1])) p -= 1;
  let s = 0;
  while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s += 1;
  while (s > 0 && !isSpace(b[b.length - s - 1])) s -= 1;
  return { before: a.slice(0, p), removed: a.slice(p, a.length - s), added: b.slice(p, b.length - s), after: a.slice(a.length - s) };
}

export interface SentenceRow { kind: 'same' | 'removed' | 'added'; text: string; /** 1-based sentence number in each skill, null where absent */ a: number | null; b: number | null }

const sentences = (text: string): string[] => text.trim().split(/(?<=[.!?])\s+/).filter(Boolean);

/** A sentence-level diff (longest common subsequence), shown like a numbered code diff. A replaced sentence reads removed, then added. */
export function sentenceDiff(a: string, b: string): SentenceRow[] {
  const x = sentences(a);
  const y = sentences(b);
  const lcs = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i -= 1) {
    for (let j = y.length - 1; j >= 0; j -= 1) {
      lcs[i]![j] = x[i] === y[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const rows: SentenceRow[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) rows.push({ kind: 'same', text: x[i++]!, a: i, b: ++j });
    else if (j >= y.length || (i < x.length && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) rows.push({ kind: 'removed', text: x[i++]!, a: i, b: null });
    else rows.push({ kind: 'added', text: y[j++]!, a: null, b: j });
  }
  return rows;
}
