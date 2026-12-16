import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../static/app/fixtures/qwen-v11/${name}`, import.meta.url), 'utf8'));
const raw = fixture('raw-answers.json');
const prompts = fixture('prompts.json');
const titles = fixture('tickets.json');

async function rerun(...args) {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['scripts/rerun-qwen.mjs', ...args]);
    return { status: 0, stdout, stderr };
  } catch (error) {
    return { status: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

// Fake llama-server on loopback: answers from the recorded run, optionally overridden for one prompt and key.
async function withFakeServer(override, body) {
  const requests = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => {
      if (req.url === '/props') return res.end(JSON.stringify({ build_info: 'b0-fake', model_path: '/somewhere/fake.gguf' }));
      const request = JSON.parse(data);
      requests.push(request);
      const prompt = Object.keys(prompts).find((name) => prompts[name] === request.messages[0].content);
      const key = titles.find(({ title }) => `Title: ${title}` === request.messages[1].content).key;
      const answer = override?.prompt === prompt && override.key === key ? override.answer
        : raw.find((row) => row.prompt === prompt && row.key === key).answer;
      res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await body(`http://127.0.0.1:${server.address().port}`, requests);
  } finally {
    server.close();
  }
}

test('raw answers: exactly the 15 recorded classifications, nothing else, consistent with the replayed fixtures', () => {
  assert.equal(raw.length, 15);
  const components = new Set(prompts.components);
  for (const row of raw) {
    assert.deepEqual(Object.keys(row), ['prompt', 'key', 'answer']);
    assert.ok(components.has(row.answer), `${row.prompt} ${row.key}: ${row.answer}`);
  }
  const files = { A: 'active.json', B: 'candidate-B.json', C: 'candidate-C.json' };
  for (const [prompt, file] of Object.entries(files)) {
    const rows = raw.filter((row) => row.prompt === prompt).map(({ key, answer }) => ({ key, team: answer }));
    assert.deepEqual(rows, fixture(file), prompt);
  }
});

test('rerun-qwen: identical answers from a loopback server exit 0, with the historical request parameters', async () => {
  await withFakeServer(null, async (server, requests) => {
    const result = await rerun('--server', server);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Current server: build b0-fake, model fake\.gguf/);
    assert.doesNotMatch(result.stdout, /somewhere/);
    assert.match(result.stdout, /15\/15 raw answers identical/);
    assert.equal(requests.length, 15);
    for (const request of requests) {
      assert.deepEqual([request.temperature, request.seed, request.max_tokens, request.stream], [0, 42, 8, false]);
    }
  });
});

test('rerun-qwen: one different answer exits 1 and names it', async () => {
  await withFakeServer({ prompt: 'B', key: 'SHOP-6', answer: 'Notifications' }, async (server) => {
    const result = await rerun('--server', server);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /B SHOP-6: recorded "Checkout", now "Notifications"/);
    assert.match(result.stdout, /14\/15 raw answers identical/);
  });
});

test('rerun-qwen refuses a missing or non-loopback server before any request', async () => {
  assert.equal((await rerun()).status, 2);
  const remote = await rerun('--server', 'http://192.0.2.1:18521');
  assert.equal(remote.status, 2);
  assert.match(remote.stderr, /Refusing non-loopback server/);
});
