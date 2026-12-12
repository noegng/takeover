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
const context = {extension:{project}, accountId:'offline-reviewer'};
const reply = body => ({ok:true, status:200, json:async()=>body});
const values = [
  {created:'2026-11-18T10:00:00Z',items:[{fieldId:'components',fromString:'Checkout',toString:'Payments'}]},
  {created:'2026-11-19T10:00:00Z',items:[{fieldId:'summary',fromString:'Duplicate charge after retry',toString:'Resolved duplicate charge'}]},
];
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

const { requestJira: request } = createForgeDeps({
  api:{asUser:()=>({requestJira:read})}, assumeTrustedRoute:path=>path, env:{},
});
const map = new Map();
const store = {
  get:key=>map.get(key), set:(key,value)=>map.set(key,value),
  query:({prefix})=>({results:[...map].filter(([key])=>key.startsWith(prefix)).map(([key,value])=>({key,value}))}),
};
const service = createProject({request,store});
const agent = createRovoCheck(service,request);
const browser = await puppeteer.launch({executablePath:process.env.CHROME_PATH,headless:true});
const errors = [];
async function open(mock, width=1440, invoke=service) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', e=>errors.push(e.message));
  await page.setViewport({width,height:width===1440?810:844});
  await page.exposeFunction('invokeProject', (name,payload)=>{
    assert.equal(name,'project');
    return invoke({payload,context});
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
    store,
    request: path => path.startsWith('/rest/api/3/search/jql?')
      ? reply({ issues: [], isLast: true })
      : request(path),
  });
  const page = await open(true, 1440, input => {
    calls.push(input.payload.op);
    return empty(input);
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
  assert.equal(map.size, 0);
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

async function checkHistory(p, second) {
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
  await second.click('[data-act="route-pause"]');
  await second.click('[data-act="route-pause-confirm"]');
  await second.waitForSelector('#route-paused');
  assert.match(await ask('PAY-13'), /^SUGGESTION: NONE/);
  assert.match(await ask('PAY-13', 'Payments'), /^VERDICT: UNTESTED/);
  assert.match(await ask('PAY-12'), /^SUGGESTION: TEAM "Payments".*protected test/);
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
  const p = await open(true);
  await p.waitForSelector('#pj-key');
  await p.type('#pj-key','PAY-12');
  await p.waitForSelector('.loop-row[data-key="PAY-12"]');
  await shot(p,'01-open');
  await p.click('#pj-inspect');
  await p.waitForSelector('#pj-reason');
  assert.match(await p.$eval('#project-host',el=>el.innerText),/Duplicate charge after retry/);
  await p.click('input[name="team"][value="Payments"]');
  await p.type('#pj-reason','Payments owns retry safety when a charge is submitted twice.');
  await shot(p,'02-save','#pj-reason');
  await p.click('#pj-save');
  await p.waitForSelector('.project-test');
  assert.equal(map.size,1);
  const second=await open(true);
  await second.waitForSelector('.project-test');
  await shot(second,'03-shared');
  await second.click('.project-test');
  await second.waitForSelector('#pj-check');
  await second.click('input[name="team"][value="Checkout"]');
  await second.click('#pj-check');
  await second.waitForSelector('.project-verdict.is-blocked');
  await shot(second,'04-block','.project-verdict');
  assert.match(await agent({issueKey:'PAY-12',team:'Checkout'},context),/^VERDICT: BLOCKED/);
  await second.click('input[name="team"][value="Payments"]');
  await second.click('#pj-check');
  await second.waitForSelector('.project-verdict.is-pass');
  await shot(second,'05-pass','.project-verdict');
  for(const width of [320,390,768]){
    await second.setViewport({width,height:844});
    await shot(second,'mobile-'+width,'.project-verdict');
  }
  await checkHistory(p, second);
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
