/**
 * The only door between a reconstructed ticket and a model.
 *
 * Input: the result of `replayAt` (state at the cutoff, ids and priority included).
 * Output: a new object built field by field from an allowlist. It carries the cutoff and three
 * human-readable values; the priority (even the one at the cutoff itself), every id and the issue
 * key are dropped, so nothing in the result can reveal a decision taken later.
 */
export function maskForDecision(replay) {
  const { cutoff, fields } = replay;
  return {
    asOf: cutoff,
    summary: fields.summary,
    issueType: fields.issuetype.name,
    status: fields.status.name,
  };
}
