// Entry of the Jira project page. A project with no routing decision yet gets a welcome with two ways in: the ShopFlow
// sample (the public demo's engine and six fictitious tickets, kept in this tab's memory) or a setup guide. Any other
// reply, including an error, opens the review page unchanged: the sample never stands in for a failure.

type Payload = Record<string, unknown>;
type Invoke = (payload: Payload) => Promise<unknown>;
type Target = { closest?: (selector: string) => Target | null; dataset?: Record<string, string | undefined> };

/** Mounts the review page. `sample` switches its copy to the ShopFlow walkthrough. */
export type PageMount = (host: HTMLElement, invoke: Invoke, projectKey: string, options: { sample: boolean }) => void;
/** A fresh in-memory ShopFlow backend: same requests as the `project` resolver, no Jira, no storage. */
export type SampleLoader = () => Promise<Invoke>;

type Mode = 'checking' | 'welcome' | 'setup' | 'sample-loading' | 'sample' | 'page';
type Status = { kind: 'error' | 'notice'; text: string } | null;

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const record = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const message = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/** True only for a well-formed answer with no routing decision and no rule history. */
export function isEmptyProject(reply: unknown): boolean {
  const r = record(reply);
  return r?.ok === true && Array.isArray(r.decisions) && r.decisions.length === 0 && Array.isArray(r.history) && r.history.length === 0;
}

export function mountProjectEntry(host: HTMLElement, invoke: Invoke, projectKey: string, deps: { page: PageMount; sample: SampleLoader }): void {
  const key = esc(projectKey);
  let mode: Mode = 'checking';
  let status: Status = null;
  let teams: string[] = [];
  let limit: number | null = null;
  let seq = 0;

  const focus = (selector: string) => host.querySelector<HTMLElement>(selector)?.focus();
  const statusView = () => status
    ? `<p class="${status.kind === 'error' ? 'project-error' : 'project-notice'}" id="wl-msg" tabindex="-1" role="${status.kind === 'error' ? 'alert' : 'status'}">${esc(status.text)}</p>`
    : '';

  const welcomeView = () => `<section class="onboard onboard--home" aria-labelledby="wl-title">
  <header class="onboard-head">
    <h1 id="wl-title" tabindex="-1">${key} has no routed tickets yet</h1>
    <p>Takeover reviews the component each ticket was given, so your team can agree on a rule before an agent repeats a mistake.</p>
  </header>
  <div class="onboard-paths">
    <article class="onboard-path onboard-path--sample">
      <h2>See it work now</h2>
      <p>Six fictitious ShopFlow tickets, kept in this tab’s memory. Nothing is read from or written to Jira.</p>
      <button type="button" class="btn btn-ink" data-act="welcome-sample"${mode === 'sample-loading' ? ' aria-disabled="true"' : ''}>${mode === 'sample-loading' ? 'Opening sample…' : 'Try with sample tickets'}</button>
    </article>
    <article class="onboard-path">
      <h2>Use ${key}</h2>
      <p>Give a few ${key} tickets a component in Jira, then check again.</p>
      <button type="button" class="btn btn-card" data-act="welcome-setup">Set up my project</button>
    </article>
  </div>
  ${statusView()}
</section>`;

  const setupView = () => {
    const components = teams.length
      ? `<p class="onboard-done"><strong>Done.</strong> ${key} already has ${teams.length} component${teams.length === 1 ? '' : 's'}: ${teams.map(esc).join(', ')}.</p>`
      : `<p>In ${key}, open Project settings, then Components, and add one per team that owns work, for example Checkout or Payments.</p>
      <p>Jira menu names follow your Jira language and version. In a French Jira, Project settings reads “Paramètres de l'espace”; look for the settings of this space, then its components page.</p>
      <p>Jira components require a company-managed space. If this space is team-managed, try the sample or switch spaces.</p>`;
    return `<section class="onboard" aria-labelledby="wl-setup-title">
  <header class="onboard-head">
    <h1 id="wl-setup-title" tabindex="-1">Set up ${key}</h1>
    <p>Takeover needs tickets whose component was chosen in Jira. Nothing is written to Jira from this page.</p>
  </header>
  <ol class="onboard-steps">
    <li><h2>Create components for your teams</h2>${components}</li>
    <li><h2>Give a few tickets a component</h2><p>Open a ${key} ticket and fill its Component field. Takeover reads ${limit ? `up to ${limit} recently updated tickets` : 'recently updated tickets'} that have one.</p></li>
    <li><h2>Check again</h2><p>Come back here once a ticket has a component.</p>
      <div class="project-actions"><button type="button" class="btn btn-ink" id="wl-recheck" data-act="welcome-recheck"${mode === 'checking' ? ' aria-disabled="true"' : ''}>${mode === 'checking' ? `Reading ${key}…` : `Check ${key} again`}</button></div>
      ${statusView()}
    </li>
  </ol>
  <div class="onboard-aside">
    <button type="button" class="text-btn" data-act="welcome-sample">Try with sample tickets instead</button>
    <button type="button" class="text-btn" data-act="welcome-home">Back</button>
  </div>
</section>`;
  };

  const sampleFrame = () => `<div class="onboard-sample" role="region" aria-label="Sample mode">
  <p><strong>Sample tickets</strong> · ShopFlow, six fictitious tickets in this tab’s memory. Nothing here reads or writes Jira, and ${key} is unchanged.</p>
  <div class="onboard-sample-actions">
    <button type="button" class="btn btn-card" data-act="welcome-reset">Reset sample</button>
    <button type="button" class="btn btn-ink" id="wl-back" data-act="welcome-back">Back to ${key}</button>
  </div>
  ${statusView()}
</div>
<div data-welcome="page"></div>`;

  const show = (next: Mode, focusOn?: string) => {
    mode = next;
    if (mode === 'setup') host.innerHTML = setupView();
    else if (mode === 'checking') host.innerHTML = `<section class="onboard" aria-busy="true"><p class="project-hint" role="status">Reading ${key} from Jira…</p></section>`;
    else host.innerHTML = welcomeView();
    if (focusOn) focus(focusOn);
  };

  /** Ask Jira once; an empty project stays here, anything else opens the review page with that same reply. */
  async function check(from: 'start' | 'setup' | 'sample') {
    const id = ++seq;
    status = null;
    if (from === 'setup') {
      mode = 'checking';
      host.innerHTML = setupView();
      focus('#wl-recheck');
    } else show('checking');
    let reply: unknown;
    let failed = false;
    try { reply = await invoke({ op: 'routing' }); } catch (error) { reply = error; failed = true; }
    if (id !== seq) return;
    if (!failed && isEmptyProject(reply)) {
      const body = record(reply)!;
      teams = Array.isArray(body.teams) ? body.teams.filter((t): t is string => typeof t === 'string') : [];
      limit = Number.isInteger(body.limit) ? (body.limit as number) : null;
      if (from === 'setup') {
        status = { kind: 'notice', text: `Still no ${projectKey} ticket with a component. Checked at ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.` };
        mode = 'setup';
        host.innerHTML = setupView();
        return focus('#wl-msg');
      }
      // No focus move on arrival: Jira just opened the page.
      return show('welcome', from === 'start' ? undefined : '#wl-title');
    }
    if (from === 'setup') {
      const r = record(reply);
      if (failed || r?.ok === false) {
        const why = failed ? message(reply, '') : typeof r?.error === 'string' ? r.error : '';
        status = { kind: 'error', text: `${projectKey} could not be read: ${why || 'The request failed.'}` };
        mode = 'setup';
        host.innerHTML = setupView();
        return focus('#wl-msg');
      }
    }
    // Decisions, an error or an unknown shape: the review page reads and reports it. The first routing
    // request is answered with this reply, so Jira is not asked twice.
    seq += 1;
    let first = true;
    const cached: Invoke = (payload) => {
      if (!first || payload.op !== 'routing') return invoke(payload);
      first = false;
      return failed ? Promise.reject(reply) : Promise.resolve(reply);
    };
    mode = 'page';
    deps.page(host, cached, projectKey, { sample: false });
  }

  async function openSample(reset: boolean) {
    const id = ++seq;
    status = null;
    if (!reset) { mode = 'sample-loading'; host.innerHTML = welcomeView(); }
    let sample: Invoke;
    try { sample = await deps.sample(); } catch (error) {
      if (id !== seq) return;
      status = { kind: 'error', text: `The sample tickets could not be opened: ${message(error, 'unknown error')}` };
      return show('welcome', '#wl-msg');
    }
    if (id !== seq) return;
    mode = 'sample';
    if (reset) status = { kind: 'notice', text: 'Sample reset. The six tickets are back to their first state.' };
    host.innerHTML = sampleFrame();
    const region = host.querySelector<HTMLElement>('[data-welcome="page"]');
    if (region) deps.page(region, sample, 'SHOP', { sample: true });
    focus(reset ? '#wl-msg' : '#ws-title');
  }

  /** A screen change by the person: any reply still pending is ignored. */
  const leave = (next: Mode, focusOn: string) => {
    seq += 1;
    status = null;
    show(next, focusOn);
  };

  host.addEventListener('click', (event) => {
    const act = ((event.target ?? null) as Target | null)?.closest?.('[data-act]')?.dataset?.act;
    switch (act) {
      case 'welcome-sample': if (mode !== 'sample-loading') void openSample(false); break;
      case 'welcome-reset': void openSample(true); break;
      case 'welcome-back': void check('sample'); break;
      case 'welcome-setup': leave('setup', '#wl-setup-title'); break;
      case 'welcome-home': leave('welcome', '#wl-title'); break;
      case 'welcome-recheck': if (mode !== 'checking') void check('setup'); break;
    }
  });

  void check('start');
}
