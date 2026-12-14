// Reference router for the ShopFlow example, Node 24, offline. It stands in for "your own router" in CI:
// each version is an ordered list of "title mentions X → team" rules, matched with the same literal terms as
// the Takeover simulation. It reads only ticket keys from the export, never the expected teams.
import { readFileSync } from 'node:fs';
import { matchingRules, ruleTerm } from '../../src/routing-loop.mjs';

const ACTIVE = [
  { term: 'cart', team: 'Checkout' },
  { term: 'shipping', team: 'Notifications' },
  { term: 'settlement', team: 'Payments' },
  { term: 'notifications', team: 'Notifications' },
  { term: 'card', team: 'Checkout' },
  { term: 'payment', team: 'Checkout' },
];

// A candidate adds one rule in front of the rules in production, so it wins where both match.
export const VERSIONS = {
  active: ACTIVE,
  retry: [{ term: 'retry', team: 'Payments' }, ...ACTIVE],
  transaction: [{ term: 'transaction', team: 'Payments' }, ...ACTIVE],
};
for (const rules of Object.values(VERSIONS))
  for (const { term } of rules) if (ruleTerm(term) !== term) throw Error('Not a rule term: ' + term);

/** One {key, team} per requested key, from the first rule whose term the title mentions. Nothing is guessed. */
export function route(version, tickets, keys) {
  const rules = Object.hasOwn(VERSIONS, version) ? VERSIONS[version] : null;
  if (!rules) throw Error('Unknown version: ' + version + '. Use ' + Object.keys(VERSIONS).join(', ') + '.');
  if (!Array.isArray(tickets)) throw Error('Expected a JSON array of {key, title}.');
  const titles = new Map();
  for (const { key, title } of tickets) {
    if (typeof key !== 'string' || typeof title !== 'string') throw Error('Each ticket needs a string key and title.');
    if (titles.has(key)) throw Error('Duplicate ticket: ' + key);
    titles.set(key, title);
  }
  return keys.map(key => {
    if (!titles.has(key)) throw Error('No title for ' + key);
    const [rule] = matchingRules(titles.get(key), rules);
    if (!rule) throw Error('No rule of ' + version + ' routes ' + key);
    return { key, team: rule.team };
  });
}

function exportKeys(shared) {
  if (shared?.schema !== 'takeover-tests/v1' || !Array.isArray(shared.tests))
    throw Error('Expected a takeover-tests/v1 export.');
  return shared.tests.map(test => test?.key);
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const flag = name => {
      const i = args.indexOf(name);
      return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
    };
    const [version, keysFile, ticketsFile] = ['--version', '--keys', '--tickets'].map(flag);
    if (args.length !== 6 || !version || !keysFile || !ticketsFile)
      throw Error('Usage: node examples/routing/router.mjs --version active|retry|transaction'
        + ' --keys takeover-tests.json --tickets tickets.json');
    const read = file => JSON.parse(readFileSync(file, 'utf8'));
    const predictions = route(version, read(ticketsFile), exportKeys(read(keysFile)));
    console.log(JSON.stringify(predictions));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON input.' : error.message);
    process.exitCode = 2;
  }
}
