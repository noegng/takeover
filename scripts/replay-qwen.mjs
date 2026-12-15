// Node 24, offline. Re-checks the local Qwen replay (V11) shown on the public home: runs
// `check-routing.mjs --shared` on the recorded answers of prompts B and C, then compares each verdict with the
// recorded run (both BLOCKED on SHOP-6, 5/5 → 4/5) and with what the page computes from the same fixtures.
// Exit 0 when all three agree, 1 on any drift, 2 on bad usage. The model is not run again.
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { qwenCase } from '../static/app/src/qwen-case.ts';

const checker = fileURLToPath(new URL('./check-routing.mjs', import.meta.url));
const shared = fileURLToPath(new URL('../static/app/fixtures/qwen-v11/', import.meta.url));
// The run as reported on 14 Dec 2026 (spikes/local-agent-v11/BILAN.md, out/check-AB.txt and out/check-AC.txt).
const recorded = { verdict: 'BLOCKED', score: { total: 5, matches: [5, 4] }, regressions: ['SHOP-6'], failedTests: ['SHOP-6'], changed: ['SHOP-6'] };

function cli(dir, prompt) {
  const files = ['takeover-tests.json', 'active.json', `candidate-${prompt}.json`].map((name) => join(dir, name));
  const run = spawnSync(process.execPath, [checker, '--shared', ...files], { encoding: 'utf8' });
  if (run.status === 2) throw Error(`check-routing refused A→${prompt}: ${run.stderr.trim()}`);
  return { status: run.status, result: JSON.parse(run.stdout) };
}

function main(args) {
  if (!(args.length === 0 || (args.length === 2 && args[0] === '--fixtures')))
    throw Object.assign(Error('Usage: node scripts/replay-qwen.mjs [--fixtures dir]'), { usage: true });
  const dir = args[1] ?? shared;
  const page = new Map(qwenCase().comparisons.map(({ prompt, ...verdict }) => [prompt, verdict]));
  let drift = false;
  for (const prompt of ['B', 'C']) {
    const { status, result } = cli(dir, prompt);
    const ok = status === 1 && isDeepStrictEqual(result, recorded) && isDeepStrictEqual(result, page.get(prompt));
    const [a, b] = result.score.matches;
    const line = `A→${prompt} ${result.verdict} ${a}/${result.score.total} → ${b}/${result.score.total} · regressions ${result.regressions.join(', ') || 'none'} · check-routing exit ${status}`;
    if (ok) console.log(line);
    else {
      drift = true;
      console.error(`A→${prompt} drifted: ${line}\n  recorded: ${JSON.stringify(recorded)}\n  page:     ${JSON.stringify(page.get(prompt))}`);
    }
  }
  return drift ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof SyntaxError ? 'check-routing printed invalid JSON.' : error.message);
  process.exitCode = 2;
}
