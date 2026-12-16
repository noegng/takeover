// Node 24, optional. Re-runs the local Qwen inference of V11 against a llama.cpp `llama-server` you started yourself,
// then compares the 15 new raw answers with the recorded ones (fixtures/qwen-v11/raw-answers.json).
// Same requests as the 14 Dec run: system = prompt A, B or C, user = `Title: <fictional title>`, temperature 0,
// seed 42, max_tokens 8. Loopback servers only; nothing is downloaded or sent elsewhere.
// Exit 0 when all 15 answers are identical, 1 on any difference, 2 on bad usage or a server error.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = 'Usage: node scripts/rerun-qwen.mjs --server http://127.0.0.1:<port> [--fixtures dir]';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const defaults = fileURLToPath(new URL('../static/app/fixtures/qwen-v11/', import.meta.url));

function options(args) {
  const opts = { fixtures: defaults };
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i], args[i + 1]];
    if (value === undefined || !['--server', '--fixtures'].includes(flag)) throw Error(USAGE);
    opts[flag.slice(2)] = value;
  }
  if (!opts.server) throw Error(USAGE);
  const url = new URL(opts.server);
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) throw Error(`Refusing non-loopback server ${url.origin}. ${USAGE}`);
  return { server: url.origin, fixtures: opts.fixtures };
}

const readJson = (dir, name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));

async function post(server, system, title) {
  const response = await fetch(`${server}/v1/chat/completions`, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'system', content: system }, { role: 'user', content: `Title: ${title}` }],
      temperature: 0, seed: 42, max_tokens: 8, stream: false }),
  });
  if (!response.ok) throw Error(`Local inference failed: HTTP ${response.status}`);
  return (await response.json()).choices[0].message.content;
}

// What the running server says about itself: today's environment, not the historical one. File name only, no path.
async function environment(server) {
  try {
    const response = await fetch(`${server}/props`, { redirect: 'error' });
    if (!response.ok) return 'server did not describe itself';
    const props = await response.json();
    return `build ${props.build_info ?? 'unknown'}, model ${props.model_path ? basename(props.model_path) : 'unknown'}`;
  } catch {
    return 'server did not describe itself';
  }
}

async function main(args) {
  const { server, fixtures } = options(args);
  const prompts = readJson(fixtures, 'prompts.json');
  const titles = new Map(readJson(fixtures, 'tickets.json').map(({ key, title }) => [key, title]));
  const recorded = readJson(fixtures, 'raw-answers.json');
  console.log(`Current server: ${await environment(server)}`);
  let differences = 0;
  for (const { prompt, key, answer } of recorded) {
    const now = await post(server, prompts[prompt], titles.get(key));
    if (now === answer) continue;
    differences += 1;
    console.error(`${prompt} ${key}: recorded ${JSON.stringify(answer)}, now ${JSON.stringify(now)}`);
  }
  console.log(`${recorded.length - differences}/${recorded.length} raw answers identical to the 14 Dec run`);
  return differences === 0 ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
