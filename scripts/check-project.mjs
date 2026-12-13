// Run the built UI against the real project service, substituting only the bridge, Jira and KVS.
// Needs: npm run build in static/app, and CHROME_PATH pointing to a local Chrome or Chromium.
// Screenshots go to FRAMES_DIR, by default dist/validation/frames/ in this repository (ignored by git).
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkShopFlow } from './shop-flow.mjs';
import puppeteer from 'puppeteer-core';
import { createProject } from '../src/project.mjs';
import { createRovoCheck } from '../src/rovo.mjs';
import { createForgeDeps } from '../src/forge-adapter.mjs';

const dist = new URL('../static/app/dist/', import.meta.url);
const frames = process.env.FRAMES_DIR ? pathToFileURL(`${process.env.FRAMES_DIR.replace(/\/$/, '')}/`) : new URL('../dist/validation/frames/', import.meta.url);
if (!process.env.CHROME_PATH) throw new Error('Set CHROME_PATH to a local Chrome or Chromium executable.');
if (!existsSync(new URL('index.html', dist))) throw new Error('Build the UI first: cd static/app && npm run build');
const project = {key:'PAY', id:'100'};
const reply = body => ({ok:true, status:200, json:async()=>body});
const values = [
  {created:'2026-11-18T10:00:00Z',items:[{fieldId:'components',fromString:'Checkout',toString:'Payments'}]},
  {created:'2026-11-19T10:00:00Z',items:[{fieldId:'summary',fromString:'Duplicate charge after retry',toString:'Resolved duplicate charge'}]},
];
// Jira double: answers as the caller, so the admin check depends on who opened the page.
const ADMIN_CHECK = '/rest/api/3/mypermissions?projectId=100&permissions=ADMINISTER_PROJECTS';
const jiraCalls = [];
function jiraAs(role) {
  return async (path, options) => {
    jiraCalls.push({role, path, method:options?.method ?? 'GET'});
    if (path === ADMIN_CHECK) return reply({permissions:{ADMINISTER_PROJECTS:{havePermission:role === 'admin'}}});
    if (path.startsWith('/rest/api/3/mypermissions')) throw Error('Unexpected permission request '+path);
    return read(path);
  };
}
async function read(path) {
  if (path === '/rest/api/3/project/PAY') return reply(project);
  if (path.startsWith('/rest/api/3/search/jql?')) {
    const fields = { project, summary:'Resolved duplicate charge', created:'2026-11-17T10:00:00Z',
      updated:'2026-11-19T10:00:00Z', components:[{name:'Payments'}] };
    return reply({issues:[{key:'PAY-12', fields}], isLast:true});
  }
  if (path.endsWith('/components')) return reply([{name:'Checkout'},{name:'Payments'}]);
  if (path.includes('/PAY-13?fields=')) return reply({key:'PAY-13',fields:{project,summary:'Payment retry failed',updated:'2026-11-20T10:00:00Z'}});
  if (path.includes('/PAY-12/changelog?')) return reply({values,startAt:0,total:2,isLast:true});
  if (path.includes('/PAY-12?fields=')) return reply({key:'PAY-12',fields:{project,summary:'Resolved duplicate charge',updated:'2026-11-19T10:00:00Z'}});
  throw Error('Unexpected request '+path);
}

// KVS double with the same surface as the Forge wiring in src/index.js, transaction included.
const map = new Map();
const store = {
  get:key=>map.get(key), set:(key,value)=>map.set(key,value), delete:key=>map.delete(key),
  commit(sets, deletes=[]) { for (const [key,value] of sets) map.set(key,value); for (const key of deletes) map.delete(key); },
  query:({prefix})=>({results:[...map].filter(([key])=>key.startsWith(prefix)).map(([key,value])=>({key,value}))}),
};
const entries = prefix => [...map].filter(([key])=>key.startsWith(prefix));
// Forge secret storage double, as wired in src/index.js: one random key per project, created once.
const secrets = new Map();
async function pseudonymKey(projectId) {
  const key = `pseudonym:${projectId}`;
  if (!secrets.has(key)) secrets.set(key, crypto.randomUUID());
  return secrets.get(key);
}

// Every reply the UI receives, to prove a retirement reason never reaches a browser.
const replies = [];
function as(role) {
  const { requestJira: request } = createForgeDeps({
    api:{asUser:()=>({requestJira:jiraAs(role)})}, assumeTrustedRoute:path=>path, env:{},
  });
  const service = createProject({request,store,pseudonymKey});
  const context = {extension:{project}, accountId:'offline-'+role};
  const invoke = async payload => { const out = await service({payload,context}); replies.push(JSON.stringify(out)); return out; };
  return {request, context, invoke, agent:createRovoCheck(service,request)};
}
const admin = as('admin');
const member = as('member');
const { request, agent, context } = admin;
const browser = await puppeteer.launch({executablePath:process.env.CHROME_PATH,headless:true});
const errors = [];
async function open(mock, width=1440, invoke=admin.invoke) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', e=>errors.push(e.message));
  await page.setViewport({width,height:width===1440?810:844});
  await page.exposeFunction('invokeProject', (name,payload)=>{
    assert.equal(name,'project');
    return invoke(payload);
  });
  await page.setRequestInterception(true);
  page.on('request',async req=>{
    const url = new URL(req.url());
    if (url.origin !== 'http://localhost') return req.abort();
    const path = url.pathname.slice(1) || 'index.html';
    const type = path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':path.endsWith('.woff2')?'font/woff2':'text/html';
    const mockBridge = 'export default {view:{getContext:async()=>({extension:{project:{key:"PAY",id:"100"}}})},invoke:window.invokeProject}';
    try {
      const body = mock && /^assets\/out-.*\.js$/.test(path) ? mockBridge : await readFile(new URL(path,dist));
      await req.respond({status:200,contentType:type,body});
    } catch {await req.abort()}
  });
  await page.goto('http://localhost/');
  await page.waitForSelector(mock ? '#project-host' : '.welcome');
  await page.evaluate(()=>document.fonts.ready);
  return page;
}

async function checkOnboarding() {
  const calls = [];
  const empty = createProject({
    store, pseudonymKey,
    request: path => path.startsWith('/rest/api/3/search/jql?')
      ? reply({ issues: [], isLast: true })
      : request(path),
  });
  const page = await open(true, 1440, payload => {
    calls.push(payload.op);
    return empty({ payload, context });
  });
  const start = '[data-act="welcome-sample"]';
  await page.waitForSelector(start);
  for (const width of [1440, 1000, 768, 390, 320]) {
    await page.setViewport({ width, height: width === 1440 ? 460 : 844 });
    await shot(page, 'onboarding-' + width);
    assert.ok(await page.$eval(start, el => el.getBoundingClientRect().bottom <= innerHeight));
    const contained = await page.$$eval('#project-host article button', buttons =>
      buttons.length === 2 && buttons.every(button =>
        button.getBoundingClientRect().right <= button.closest('article').getBoundingClientRect().right
      ));
    assert.ok(contained, 'Welcome actions must fit their cards at ' + width + 'px');
  }
  await page.click('[data-act="welcome-setup"]');
  await page.waitForSelector('#wl-setup-title');
  await shot(page, 'setup-mobile');
  await page.click('[data-act="welcome-home"]');
  await page.setViewport({ width: 1440, height: 900 });
  const baseline = calls.length;
  await page.click(start);
  await checkShopFlow(page, shot);
  await page.click('[data-act="welcome-reset"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-act="loop-keep"]').length === 6);
  assert.equal(await page.$('.loop-history li'), null);
  assert.deepEqual(calls.slice(baseline), [], 'Sample reviews must never invoke Forge');
  await page.click('[data-act="welcome-back"]');
  await page.waitForSelector(start);
  assert.deepEqual(calls.slice(baseline), ['routing']);
  assert.match(await page.$eval('#wl-title', el => el.innerText), /PAY/);
  assert.equal(map.size, 0, 'Sample reviews write nothing to KVS');
  await page.close();
}

async function decideRule(page, team, choice, reason) {
  await page.waitForSelector('#lp-term');
  if (!await page.$eval('#lp-term', el => el.value)) await page.type('#lp-term', 'retry');
  await page.click(`label:has([name="loop-rule-team"][value="${team}"])`);
  await page.click('#lp-measure');
  await page.waitForSelector('#lp-report');
  const blocked = await page.$eval('#lp-approve', el => el.getAttribute('aria-disabled') === 'true');
  assert.equal(blocked, choice === 'reject');
  await page.type('#lp-decision-reason', reason);
  await page.click('#lp-' + choice);
  await page.waitForFunction(text => document.querySelector('.loop-history')?.innerText.includes(text), {}, reason);
}

async function checkHistory(p, second, memberPage) {
  await decideRule(p, 'Checkout', 'reject', 'Keep the payment test intact.');
  await decideRule(p, 'Payments', 'approve', 'Matches the payment test.');
  await second.reload();
  await second.waitForSelector('.loop-history li:nth-child(2)');
  const history = await second.$$eval('.loop-history li', rows => rows.map(row => row.innerText));
  assert.equal(history.length, 2);
  assert.match(history[0], /Approved.*Payments.*Matches the payment test/s);
  assert.match(history[1], /Rejected.*Checkout.*Keep the payment test intact/s);
  await shot(second,'rule-history','.loop-history');
  const ask = (issueKey, team) => agent({ issueKey, team }, context);
  assert.match(await ask('PAY-13'), /^SUGGESTION: TEAM "Payments".*approved title rule.*retry/i);
  assert.match(await ask('PAY-13', 'Checkout'), /^VERDICT: BLOCKED/);
  assert.match(await ask('PAY-13', 'Payments'), /^VERDICT: PASS/);
  await checkMemberLoop(memberPage);
  await second.click('[data-act="route-pause"]');
  await second.click('[data-act="route-pause-confirm"]');
  await second.waitForSelector('#route-paused');
  assert.match(await ask('PAY-13'), /^SUGGESTION: NONE/);
  assert.match(await ask('PAY-13', 'Payments'), /^VERDICT: UNTESTED/);
  assert.match(await ask('PAY-12'), /^SUGGESTION: TEAM "Payments".*protected test/);
}

const ACTOR = /^Member [0-9a-f]{6}$/;
const SAVE_REASON = 'Payments owns retry safety when a charge is submitted twice.';
const RETIRE_REASON = 'Checkout took over duplicate charges after the November split.';

/** The first save writes exactly the test and its audit line, attributed to a pseudonym. */
function checkSavedTest() {
  const tests = entries('test:100:');
  assert.equal(tests.length, 1);
  const [[key, {at, actor, ...test}]] = tests;
  assert.equal(key, 'test:100:PAY-12');
  assert.deepEqual(test, {key:'PAY-12', team:'Payments', reason:SAVE_REASON});
  assert.match(actor, ACTOR);
  assert.ok(!Number.isNaN(Date.parse(at)));
  const audits = entries('audit:100:');
  assert.equal(audits.length, 1);
  const [[auditKey, line]] = audits;
  assert.ok(auditKey.startsWith(`audit:100:${at}:`));
  // Ticket and team stay server-side; the stored detail is neutral and shown per reader.
  assert.deepEqual(line, {key:'PAY-12', team:'Payments', action:'save', actor, at, detail:'Test saved'});
  assert.equal(map.size, 2);
  return actor;
}

/** Visible without scrolling: a verdict the reviewer would have to hunt for does not count. */
async function assertInView(page, selector) {
  const box = await page.$eval(selector, el => { const r = el.getBoundingClientRect(); return {top:r.top, bottom:r.bottom}; });
  assert.ok(box.top >= 0 && box.bottom <= page.viewport().height, `${selector} must be on screen at ${page.viewport().width}px`);
}

/** A member measures rules but sees no decision, pause or retire command, and the server refuses them too. */
async function checkMemberLoop(page) {
  await page.reload();
  await page.waitForSelector('.route-rule');
  assert.equal(await page.$('[data-act="route-pause"]'), null);
  if (!await page.$eval('#lp-term', el => el.value)) await page.type('#lp-term', 'retry');
  await page.click('label:has([name="loop-rule-team"][value="Payments"])');
  await page.click('#lp-measure');
  await page.waitForSelector('#lp-report');
  for (const command of ['#lp-approve', '#lp-reject', '#lp-decision-reason']) assert.equal(await page.$(command), null, command);
  assert.match(await page.$eval('#lp-report', el => el.innerText), /Only a project administrator can approve or reject this rule/);
  await shot(page, 'member-measure', '#lp-report');
  const refused = await member.invoke({op:'decide', choice:'approve', rule:{term:'retry', team:'Payments'}, reason:'', revision:'x'});
  assert.deepEqual(refused, {ok:false, error:'Only a project administrator can approve or reject a rule.'});
  const rule = entries('rule:100:').find(([, value]) => !value.pausedAt);
  assert.deepEqual(await member.invoke({op:'pauseRule', id:rule[1].id}), {ok:false, error:'Only a project administrator can pause a rule.'});
}

/** An administrator retires the test with a reason; the reason and ticket stay in KVS, never in any reply or page. */
async function checkRetire(page, memberPage, memberActor) {
  const revision = (await member.invoke({op:'inspect', key:'PAY-12'})).ticket.revision;
  assert.deepEqual(await member.invoke({op:'retireTest', key:'PAY-12', revision, reason:'Not mine to keep.'}),
    {ok:false, error:'Only a project administrator can retire a shared test.'});
  await memberPage.reload();
  await memberPage.waitForSelector('.project-test');
  assert.equal(await memberPage.$('#pj-export'), null);
  await memberPage.click('.project-test');
  await memberPage.waitForSelector('#pj-locked');
  assert.equal(await memberPage.$('[data-act="retire-open"]'), null);
  assert.equal(await memberPage.$eval('#pj-save', el => el.getAttribute('aria-disabled')), 'true');

  await page.reload();
  await page.waitForSelector('.project-test');
  assert.ok(await page.$('#pj-export'), 'admin can export before inspecting a ticket');
  await page.click('.project-test');
  await page.waitForSelector('[data-act="retire-open"]');
  await page.click('[data-act="retire-open"]');
  await page.waitForSelector('#pj-retire-reason');
  await page.click('[data-act="retire-confirm"]');
  await page.waitForSelector('#pj-retire-msg');
  assert.ok(map.has('test:100:PAY-12'), 'no reason, no retirement');
  await page.type('#pj-retire-reason', RETIRE_REASON);
  await shot(page, 'retire-reason', '.project-retire');
  await page.click('[data-act="retire-confirm"]');
  await page.waitForFunction(() => document.querySelector('#pj-msg')?.innerText.includes('Retired.'));
  await assertInView(page, '#pj-msg');
  assert.equal(await page.$('[data-act="retire-open"]'), null);
  assert.equal(map.has('test:100:PAY-12'), false);
  const retired = entries('audit:100:').filter(([, value]) => value.action === 'retire');
  assert.equal(retired.length, 1);
  const [[, {at, actor, ...line}]] = retired;
  assert.deepEqual(line, {key:'PAY-12', team:'Payments', reason:RETIRE_REASON, action:'retire', detail:'Test retired'});
  assert.match(actor, ACTOR);
  assert.notEqual(actor, memberActor);
  assert.ok(!Number.isNaN(Date.parse(at)));

  await memberPage.reload();
  await memberPage.waitForSelector('.loop-activity');
  await memberPage.click('.loop-activity summary');
  const activity = await memberPage.$eval('.loop-activity', el => el.innerText);
  assert.match(activity, /Retired Test retired \(was Payments\)/);
  assert.doesNotMatch(activity, /PAY-12/);
  assert.equal(await memberPage.$('.project-test'), null);
  assert.ok(!(await memberPage.evaluate(() => document.body.innerText)).includes(RETIRE_REASON));
  await shot(memberPage, 'member-activity', '.loop-activity');
  assert.match(await agent({issueKey:'PAY-12'}, context), /^SUGGESTION: NONE/);
}

async function shot(page, name, selector) {
  if (selector) await page.$eval(selector,el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  await page.evaluate(()=>document.fonts.ready);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),page.viewport().width);
  await page.screenshot({path:fileURLToPath(new URL(name+'.png',frames))});
  console.log(name);
}

try {
  await mkdir(frames,{recursive:true});
  await checkOnboarding();
  const m = await open(true, 1440, member.invoke);
  await m.waitForSelector('#pj-key');
  await m.type('#pj-key','PAY-12');
  await m.waitForSelector('.loop-row[data-key="PAY-12"]');
  await shot(m,'01-open');
  await m.click('#pj-inspect');
  await m.waitForSelector('#pj-reason');
  assert.match(await m.$eval('#project-host',el=>el.innerText),/Duplicate charge after retry/);
  await m.click('input[name="team"][value="Payments"]');
  await m.type('#pj-reason',SAVE_REASON);
  await shot(m,'02-save','#pj-reason');
  await m.click('#pj-save');
  await m.waitForSelector('.project-test');
  const memberActor = checkSavedTest();
  const second=await open(true);
  await second.waitForSelector('.project-test');
  await shot(second,'03-shared');
  await second.click('.project-test');
  await second.waitForSelector('#pj-check');
  await second.click('input[name="team"][value="Checkout"]');
  await second.click('#pj-check');
  await second.waitForSelector('.project-verdict.is-blocked');
  await assertInView(second,'.project-verdict');
  await shot(second,'04-block','.project-verdict');
  assert.match(await agent({issueKey:'PAY-12',team:'Checkout'},context),/^VERDICT: BLOCKED/);
  await second.click('input[name="team"][value="Payments"]');
  await second.click('#pj-check');
  await second.waitForSelector('.project-verdict.is-pass');
  await assertInView(second,'.project-verdict');
  await shot(second,'05-pass','.project-verdict');
  for(const width of [320,390,768]){
    await second.setViewport({width,height:844});
    await second.click('#pj-check');
    await second.waitForSelector('.project-verdict.is-pass');
    await assertInView(second,'.project-verdict');
    await shot(second,'mobile-'+width);
  }
  await second.setViewport({width:1440,height:810});
  const p = await open(true);
  await checkHistory(p, second, m);
  await checkRetire(second, m, memberActor);
  assert.ok(!JSON.stringify([...map]).includes('offline-'), 'KVS never stores a raw account id');
  assert.ok(jiraCalls.length > 0 && jiraCalls.every(call => call.method === 'GET'), 'Jira is only read');
  for (const role of ['admin', 'member']) assert.ok(jiraCalls.some(call => call.role === role && call.path === ADMIN_CHECK), role + ' admin check');
  assert.ok(!replies.some(body => body.includes(RETIRE_REASON)), 'the retirement reason never leaves the server');
  const secret = secrets.get('pseudonym:100');
  assert.ok(typeof secret === 'string' && ![...replies, JSON.stringify([...map])].some(text => text.includes(secret)), 'the pseudonym key stays in secret storage');
  const demo = await open(false);
  await shot(demo,'06-home');
  await demo.click('.welcome-start a');
  await demo.waitForSelector('.swipe-card');
  await shot(demo,'07-card');
  await demo.click('[data-side=jira]');
  await shot(demo,'08-reason','.coach-chip');
  await demo.click('.coach-chip');
  await demo.click('a[href="#proposal"]');
  await demo.waitForSelector('.verdict-main');
  await shot(demo,'09-score');
  await demo.click('a[href="#KAFKA-21244"]');
  await demo.waitForSelector('#correction-reason');
  await demo.type('#correction-reason','Broker-side group coordination owns this configuration.');
  await shot(demo,'10-test','#correction-reason');
  await demo.click('[data-form=correct] button[type=submit]');
  await demo.waitForSelector('#case-status');
  await demo.click('.back');
  await demo.waitForSelector('.verdict.is-blocked');
  await demo.evaluate(()=>window.scrollTo(0,0));
  await shot(demo,'11-blocked');
  await demo.click('[data-act=reject]');
  await demo.waitForSelector('.history-score');
  await shot(demo,'12-history');
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
