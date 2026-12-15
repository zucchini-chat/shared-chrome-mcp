// Smoke test: a throwaway Chrome on a test port, two MCP sessions at once, then shut down only what it started.
// Usage: npm run smoke (port 9333 unless SMOKE_PORT is set).
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createCipheriv } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { KEY } from '../lib/cards.js';
import { profilePid } from '../lib/chrome.js';

const { chromium } = createRequire(import.meta.resolve('@playwright/mcp'))('playwright-core');
const PORT = Number(process.env.SMOKE_PORT ?? 9333);
if (PORT === 9222) throw new Error('Refusing to test on 9222: that is where a real shared Chrome usually runs.');
// Its windows open over whatever the person at the Mac is working in, and hand-overs bring them to the front:
// run it only while nobody is at it (idle 10 minutes, or the screen locked), unless SMOKE_ANYWAY=1.
if (process.platform === 'darwin' && process.env.SMOKE_ANYWAY !== '1') {
  const idle = Number(execFileSync('ioreg', ['-c', 'IOHIDSystem'], { encoding: 'utf8' }).match(/"HIDIdleTime" = (\d+)/)?.[1] ?? 0) / 1e9;
  const locked = execFileSync('ioreg', ['-n', 'Root', '-d1'], { encoding: 'utf8' }).includes('"CGSSessionScreenIsLocked"=Yes');
  if (!locked && idle < 600) {
    console.log(`Not now: someone used this Mac ${Math.round(idle)} s ago, and the smoke test's windows would open over their work. It runs once the Mac has been idle 10 minutes or its screen is locked; SMOKE_ANYWAY=1 runs it anyway.`);
    process.exit(75);
  }
}
const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'shared-chrome-mcp-smoke-'));
const profile = join(work, 'profile');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const PAGES = {
  // Content arrives 1.5 s after load, behind a visible spinner: only a real readiness wait sees it.
  '/slow': `<title>slow</title><div class="loading">Loading...</div><script>
    setTimeout(async () => { document.body.innerHTML = '<h1>' + await (await fetch('/data')).text() + '</h1>'; }, 1500);</script>`,
  // The DOM never stops changing: must come back NOT READY.
  '/busy': `<title>busy</title><p id="n">0</p><script>setInterval(() => n.textContent++, 100);</script>`,
  '/plain': `<title>plain</title><h1>Plain page</h1><a href="/popup-target" target="_blank">Open popup</a>`,
  '/popup-target': `<title>popup</title><h1>Popup page</h1>`,
  '/dialog': `<title>dialog</title><button onclick="alert('hi')">Say hi</button>`,
  '/form': `<title>form</title><input id="code"><button onclick="document.body.insertAdjacentHTML('beforeend', '<p>Saved</p>')">Save</button>`,
  '/card': `<title>card</title><input aria-label="Card number"><input id="cvv">`,
  '/checkout': `<title>checkout</title><input aria-label="Card number" id="n"><input aria-label="Expiry" id="exp"><select aria-label="Month" id="mm"><option>MM</option><option>12</option></select><input aria-label="Security code" id="cvc">`,
  // What anti-fraud scripts see: pointer moves, key presses, how long a press lasts, and who calls the page's own DOM methods.
  '/human': `<title>human</title><input aria-label="Name"><button>Go</button><script>
    const d = document.body.dataset; d.moves = d.keys = 0;
    addEventListener('mousemove', () => d.moves++);
    addEventListener('keydown', () => d.keys++);
    let down; addEventListener('mousedown', () => { down = performance.now(); d.movesBeforePress = d.moves; });
    addEventListener('mouseup', () => d.held = Math.round(performance.now() - down));
    document.getElementsByClassName = new Proxy(document.getElementsByClassName, { apply: (f, self, args) => { d.seen = 'yes'; return Reflect.apply(f, self, args); } });</script>`,
};
const site = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path === '/data') { await sleep(500); return res.end('Loaded late'); }
  res.setHeader('content-type', 'text/html');
  res.end(PAGES[path] ?? 'not found');
});
await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${site.address().port}`;

const results = [], skipped = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${ok ? detail.slice(0, 120) : detail}` : ''}`); };
const text = r => r.content.filter(p => p.type === 'text').map(p => p.text).join('\n');
// Playwright MCP writes an action's snapshot to a file, relative to the server's cwd, and links it.
const snapshot = (r, session) => { const file = text(r).match(/^- \[Snapshot\]\((.+)\)$/m)?.[1]; return file ? readFileSync(join(work, session, file), 'utf8') : text(r); };

// A card saved in autofill, the way Chrome stores one on the mock keychain. Chrome replaces a Web Data it did not
// make and locks its own, so the card sits in a profile of its own that only the card session reads.
const cards = join(work, 'cards');
mkdirSync(join(cards, 'Default'), { recursive: true });
const encrypt = value => { const c = createCipheriv('aes-128-cbc', KEY, Buffer.alloc(16, ' ')); return Buffer.concat([Buffer.from('v10'), c.update(value), c.final()]); };
const webData = new DatabaseSync(join(cards, 'Default', 'Web Data'));
webData.exec('create table credit_cards (guid text, expiration_month int, expiration_year int, card_number_encrypted blob); create table local_stored_cvc (guid text, value_encrypted blob)');
webData.prepare('insert into credit_cards values (?, ?, ?, ?)').run('g1', 12, 2030, encrypt('4242424242424242'));
webData.prepare('insert into local_stored_cvc values (?, ?)').run('g1', encrypt('123'));
webData.close();

// Whose window is on top of the screen, as the person at the Mac sees it. Unknown elsewhere, and while the screen
// is locked: nobody sees it then, and no app can take the front back.
const mac = process.platform === 'darwin';
const FRONT = `ObjC.import('CoreGraphics'); const read = ref => ObjC.deepUnwrap(ObjC.castRefToObject(ref));
  read($.CGSessionCopyCurrentDictionary()).CGSSessionScreenIsLocked ? 0
    : read($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0)).find(w => w.kCGWindowLayer === 0)?.kCGWindowOwnerPID`;
const frontPid = () => mac && Number(execFileSync('osascript', ['-l', 'JavaScript', '-e', FRONT], { encoding: 'utf8' })) || undefined;
// The app the person is in: the last one seen in front other than the test Chrome.
let owner = frontPid();

const chrome = spawn(process.execPath, [CLI, 'start', '--port', String(PORT), '--profile', profile], { stdio: ['ignore', 'inherit', 'inherit'] });
let observer;
const sessions = [];

try {
  for (let i = 0; i < 60; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/json/version`).then(() => true, () => false)) break;
    await sleep(500);
  }
  // Known on every OS, so an unknown front never counts as the test Chrome's.
  const chromePid = profilePid(profile);
  if (!chromePid) throw new Error(`No Chrome runs on the test profile ${profile}, so there is nothing to test: is another Chrome already on port ${PORT}?`);
  // Whose window is in front after a step. The launch and each hand-over put the test Chrome there: give the front back.
  const giveBack = () => {
    const front = frontPid();
    if (front !== chromePid) owner = front ?? owner;
    else if (owner) try { execFileSync('osascript', ['-e', `tell application "System Events" to set frontmost of (first process whose unix id is ${owner}) to true`]); } catch {}
    return front;
  };
  // Chrome makes itself the front app as it opens its startup window, but that window can reach the top of the screen
  // after CDP answers. Give the front back only once it is there (or after 5 s), or it comes up over the owner's app later.
  for (const until = Date.now() + 5000; Date.now() < until;) {
    const front = frontPid();
    if (front === undefined || front === chromePid) break;
    await sleep(200);
  }
  giveBack();
  observer = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const context = observer.contexts()[0];
  context.on('dialog', () => {}); // or this observer would dismiss the sessions' dialogs
  const pageAt = url => context.pages().find(p => p.url() === url);
  const windowOf = async page => (await (await context.newCDPSession(page)).send('Browser.getWindowForTarget')).windowId;

  // What each session's server logged, for the checks that read it; passed through too.
  const logs = {};
  const connect = async (name, port = PORT, env = {}) => {
    const client = new Client({ name, version: '0' });
    mkdirSync(join(work, name)); // a project folder of its own, as agents usually have
    const transport = new StdioClientTransport({ command: process.execPath, args: [CLI, '--port', String(port)], cwd: join(work, name), stderr: 'pipe', env: { ...process.env, ...env } });
    logs[name] = '';
    transport.stderr.on('data', chunk => { process.stderr.write(chunk); logs[name] += chunk; });
    await client.connect(transport);
    sessions.push(client);
    return client;
  };
  const [a, b] = await Promise.all([connect('agent-a'), connect('agent-b')]);
  const call = (client, name, args = {}) => client.callTool({ name, arguments: args }, undefined, { timeout: 120000 });

  const started = Date.now();
  const [navA, navB] = await Promise.all([
    call(a, 'browser_navigate', { url: `${base}/slow` }),
    call(b, 'browser_navigate', { url: `${base}/plain` }),
  ]);
  console.log(`both navigations took ${Date.now() - started} ms`);

  const slow = pageAt(`${base}/slow`), plain = pageAt(`${base}/plain`);
  const [winA, winB, winFirst] = await Promise.all([windowOf(slow), windowOf(plain), windowOf(context.pages()[0])]);
  check('each session got its own window', winA !== winB && winA !== winFirst && winB !== winFirst, `windows ${winA}, ${winB}, Chrome's first window ${winFirst}`);
  const hidden = await Promise.all([slow, plain].map(p => p.evaluate(() => document.hidden)));
  check('both pages report document.hidden === false', hidden.every(h => h === false), `hidden: ${hidden}`);
  const viaMcp = await Promise.all([a, b].map(c => call(c, 'browser_evaluate', { function: '() => location.pathname + " hidden=" + document.hidden' })));
  check('each session evaluates in its own page', text(viaMcp[0]).includes('/slow hidden=false') && text(viaMcp[1]).includes('/plain hidden=false'));

  check('readiness wait: navigate returns the late content', /Ready after \d+ ms/.test(text(navA)) && snapshot(navA, 'agent-a').includes('Loaded late') && !snapshot(navA, 'agent-a').includes('Loading...'),
    text(navA).match(/### Page readiness\n.*/)?.[0].replace('\n', ' '));
  check('readiness wait: a quick page is ready too', /Ready after/.test(text(navB)));

  const tabsA = text(await call(a, 'browser_tabs', { action: 'list' }));
  check('a session lists only its own tabs', tabsA.includes('/slow') && !tabsA.includes('/plain') && !tabsA.includes('about:blank'), tabsA.replace(/\n/g, ' | ').slice(0, 200));

  // A browser_tabs reply's tab list in short: * for the current tab, o for any other, q after the one in the isolated context.
  const tabMarks = reply => (reply.split(/^### /m).find(section => section.startsWith('Result\n'))?.match(/^- \d+:.*$/gm) ?? [])
    .map(tab => (tab.includes(': (current)') ? '*' : 'o') + (tab.endsWith('[isolatedContext: quiet]') ? 'q' : '')).join(' ');
  // Each step with the tab list it must leave.
  const fronts = [giveBack()], tabErrors = [];
  for (const [args, marks] of [[{ action: 'new' }, 'o *'], [{ action: 'select', index: 0 }, '* o'], [{ action: 'new', isolatedContext: 'quiet' }, 'o o *q'],
    [{ action: 'select', index: 0 }, '* o oq'], [{ action: 'select', index: 2 }, 'o o *q'], [{ action: 'close', index: 2 }, 'o *'], [{ action: 'close', index: 1 }, '*']]) {
    const step = text(await call(a, 'browser_tabs', args));
    if (tabMarks(step) !== marks) tabErrors.push(`${JSON.stringify(args)}: ${step}`);
    fronts.push(giveBack());
  }
  check('opening, selecting and closing tabs, also in an isolated context, brings no window to the front', !tabErrors.length && !fronts.includes(chromePid),
    `test Chrome ${chromePid}, in front before and after each step ${fronts.map(String)} ${tabErrors.join(' | ')}`);

  const ref = snapshot(navB, 'agent-b').match(/link "Open popup" \[ref=(\w+)\]/)?.[1];
  const clickingFront = frontPid();
  logs['agent-b'] = '';
  const clicked = await call(b, 'browser_click', { element: 'Open popup link', target: ref });
  // Chrome brings the popup to the front by itself, as the click counts as the user's; the server must give the front back.
  if (clickingFront === undefined) skipped.push('the front given back after a popup (which app is in front is unknown: not macOS, or the screen is locked)');
  else {
    const gaveBack = () => logs['agent-b'].includes('gave the front back');
    for (let i = 0; i < 30 && !gaveBack(); i++) await sleep(100);
    const popupFront = frontPid();
    check('when Chrome brings a popup an agent opened to the front, the server gives the front back',
      gaveBack() && popupFront === clickingFront,
      `in front ${clickingFront} before the click, ${popupFront} after, test Chrome ${chromePid}; server log: ${logs['agent-b'].trim().replace(/\n/g, ' | ')}`);
  }
  const tabsB = text(await call(b, 'browser_tabs', { action: 'list' }));
  check('a popup opened from a session page joins that session', tabsB.includes('/popup-target') && tabsB.includes('/plain') && !clicked.isError,
    `ref ${ref}; ${tabsB.replace(/\n/g, ' | ').slice(0, 200)}; click: ${text(clicked).replace(/\n/g, ' | ').slice(0, 400)}`);
  // macOS lists a backgrounded process at scheduling priority 4. Under load such a renderer acks a click seconds late and the click times out.
  const backgrounded = process.platform !== 'darwin' ? [] : execFileSync('ps', ['-axo', 'pri=,command='], { encoding: 'utf8' })
    .split('\n').filter(line => line.includes(profile) && line.includes('--type=renderer') && /^\s*4\s/.test(line));
  check('no renderer is backgrounded, not even the page under its popup tab', !backgrounded.length, `${backgrounded.length} at background priority`);

  const dialogPage = await call(a, 'browser_navigate', { url: `${base}/dialog` });
  const button = snapshot(dialogPage, 'agent-a').match(/button "Say hi" \[ref=(\w+)\]/)?.[1];
  const opened = await call(a, 'browser_click', { element: 'Say hi button', target: button });
  const accepted = await call(a, 'browser_handle_dialog', { accept: true });
  check('a click that opens a dialog returns the dialog, no readiness wait', text(opened).includes('### Modal state') && !text(opened).includes('Page readiness') && !accepted.isError,
    `${text(opened).replace(/\n/g, ' | ').slice(0, 300)} || accept: ${text(accepted).slice(0, 100)}`);

  const busy = await call(a, 'browser_navigate', { url: `${base}/busy` });
  check('a page that never settles comes back NOT READY', text(busy).includes('NOT READY'), text(busy).match(/NOT READY.*/)?.[0].slice(0, 120));

  const logout = await call(b, 'browser_click', { element: 'Sign out button', target: 'e1' });
  check('logging out is refused', logout.isError && text(logout).includes('Refused'));

  await call(a, 'browser_tabs', { action: 'new' });
  await call(a, 'browser_navigate', { url: `${base}/form?handover` });
  // In case the server did not give the front back after the popup above: only hand_over may bring the test Chrome there.
  giveBack();
  const handingFront = frontPid();
  const handed = await call(a, 'browser_hand_over', { note: 'Solve the captcha' });
  const handle = text(handed).match(/with handle (\w+)/)?.[1];
  const handedFront = giveBack();
  const [tabsAfter, tabsOfB] = await Promise.all([a, b].map(async c => text(await call(c, 'browser_tabs', { action: 'list' }))));
  const human = pageAt(`${base}/form?handover`);
  const handedTitle = await human?.title();
  check('a handed-over window comes to the front, leaves the session, titled with the note, and no other session sees it',
    !handed.isError && !!handle && (handedFront === undefined || handingFront !== chromePid && handedFront === chromePid) && !tabsAfter.includes('handover') && tabsAfter.includes('/busy') && !tabsOfB.includes('handover') && handedTitle === 'Solve the captcha - form',
    `${text(handed).slice(0, 150)} | in front ${handingFront} before, ${handedFront} after | title ${handedTitle} | tabs ${tabsAfter.replace(/\n/g, ' | ').slice(0, 200)}`);

  // A tab Playwright MCP lists but the session's pages do not: take_back must still select the handed-over one.
  const isolated = text(await call(a, 'browser_tabs', { action: 'new', isolatedContext: 'other' }));
  // The human types a code and saves; take_back waits for "Saved" and returns the page as they left it.
  let savingAt;
  const takingFront = frontPid();
  const typing = sleep(1000).then(() => human.fill('#code', '123456')).then(() => { savingAt = Date.now(); return human.click('button'); });
  const taken = await call(a, 'browser_take_back', { handle, text: 'Saved' });
  const takenAt = Date.now();
  await typing;
  const inA = text(await call(a, 'browser_evaluate', { function: '() => location.search + " " + code.value + " " + document.title' }));
  const takenFront = giveBack();
  check('take_back waits for the page signal, then the same page is the current tab again, not an isolated-context tab, without the note, and not in front',
    isolated.includes('[isolatedContext: other]') && !taken.isError && takenAt > savingAt && inA.includes('"?handover 123456 form"') && takenFront !== chromePid,
    `${text(taken).replace(/\n/g, ' | ').slice(0, 200)} | ${inA.replace(/\n/g, ' | ')} | in front ${takingFront} before, ${takenFront} after | ${isolated.replace(/\n/g, ' | ')}`);
  const unknown = await call(b, 'browser_take_back', { handle: 'NOPE' });
  check('take_back with an unknown handle is refused', unknown.isError && text(unknown).includes('No window with handle'), text(unknown).slice(0, 120));

  const handedAgain = await call(a, 'browser_hand_over');
  giveBack();
  await a.close();
  for (let i = 0; i < 40 && pageAt(`${base}/busy`); i++) await sleep(250);
  check('closing session A closes its window', !pageAt(`${base}/busy`));
  check('the handed-over window outlives session A', text(handedAgain).includes(`with handle ${handle}`) && !!pageAt(`${base}/form?handover`));
  const stillB = await call(b, 'browser_evaluate', { function: '() => location.pathname' });
  check('session B is intact after A closed', !stillB.isError && !!pageAt(`${base}/plain`), text(stillB).match(/### Result\n.*/)?.[0].replace('\n', ' '));

  // An agent restarted mid-hand-over: a new session whose first call is take_back.
  const e = await connect('agent-e');
  const takenByE = await call(e, 'browser_take_back', { handle });
  const inE = text(await call(e, 'browser_evaluate', { function: '() => location.search + " " + code.value' }));
  const tabsE = text(await call(e, 'browser_tabs', { action: 'list' }));
  check('a new session takes it back by handle after A ended, state intact, no extra window', !takenByE.isError && inE.includes('?handover 123456') && tabsE.match(/^- \d+:/gm)?.length === 1,
    `${text(takenByE).replace(/\n/g, ' | ').slice(0, 200)} | ${inE.replace(/\n/g, ' | ')} | tabs ${tabsE.replace(/\n/g, ' | ')}`);
  await e.close();

  // Card data typed into a form stays out of results and snapshot files: the number by its label and Luhn, the CVC by its id.
  const f = await connect('agent-f');
  const card = await call(f, 'browser_navigate', { url: `${base}/card` });
  const [number, cvv] = [...snapshot(card, 'agent-f').matchAll(/textbox.*\[ref=(\w+)\]/g)].map(m => m[1]);
  await call(f, 'browser_type', { element: 'Card number', target: number, text: '4242424242424242' });
  const typed = await call(f, 'browser_type', { element: 'CVV', target: cvv, text: '123' });
  const shown = snapshot(typed, 'agent-f') + text(await call(f, 'browser_snapshot'));
  check('card fields show masked values in snapshot files and results', !shown.includes('4242424242424242') && !shown.includes('"123"') && shown.includes('•••• 4242') && shown.includes(`[ref=${cvv}]: •••`),
    shown.match(/textbox.*/g)?.join(' | '));
  await f.close();

  const h = await connect('agent-h');
  const form = snapshot(await call(h, 'browser_navigate', { url: `${base}/human` }), 'agent-h');
  const [field, go] = [/textbox "Name" \[ref=(\w+)\]/, /button "Go" \[ref=(\w+)\]/].map(re => form.match(re)?.[1]);
  await call(h, 'browser_type', { element: 'Name', target: field, text: 'Alex P' });
  await call(h, 'browser_click', { element: 'Go', target: go });
  await call(h, 'browser_evaluate', { function: '() => document.getElementsByClassName("x").length' });
  const seen = await pageAt(`${base}/human`).evaluate(() => ({ ...document.body.dataset, value: document.querySelector('input').value }));
  check('typing presses each key, the pointer travels before a press, a press lasts', seen.value === 'Alex P' && +seen.keys >= 6 && +seen.movesBeforePress >= 8 && +seen.held >= 40, JSON.stringify(seen));
  check("an agent's script is invisible to the page's own DOM methods", !seen.seen, JSON.stringify(seen));
  const tools = (await h.listTools()).tools.map(t => t.name);
  check('no card tool unless turned on', !tools.includes('browser_fill_card'));
  await h.close();

  const g = await connect('agent-g', PORT, { SHARED_CHROME_MCP_CARDS: '1', SHARED_CHROME_MCP_PROFILE: cards });
  const checkout = snapshot(await call(g, 'browser_navigate', { url: `${base}/checkout` }), 'agent-g');
  const refOf = name => checkout.match(new RegExp(`"${name}" \\[ref=(\\w+)\\]`))?.[1];
  const unknownCard = await call(g, 'browser_fill_card', { last4: '0000', number: refOf('Card number'), expiry: refOf('Expiry'), cvc: refOf('Security code') });
  const filled = await call(g, 'browser_fill_card', { last4: '4242', number: refOf('Card number'), expiry: refOf('Expiry'), cvc: refOf('Security code') });
  const split = await call(g, 'browser_fill_card', { last4: '4242', number: refOf('Card number'), expiry: `${refOf('Month')}, #exp`, cvc: refOf('Security code') });
  const values = await pageAt(`${base}/checkout`).evaluate(() => [n.value, exp.value, mm.value, cvc.value].join(' '));
  check('browser_fill_card types the saved card, split expiry too, and tells the agent none of it',
    !filled.isError && !split.isError && unknownCard.isError && values === '4242424242424242 2030 12 123' && ![filled, split].some(r => /4242424242|123/.test(text(r))),
    `${values} | ${text(unknownCard).slice(0, 100)} | ${text(filled).slice(0, 100)} | ${text(split).slice(0, 100)}`);
  await g.close();

  const closed = await call(b, 'browser_close');
  const reopened = await call(b, 'browser_navigate', { url: `${base}/plain?reopened` });
  const tabsReopened = text(await call(b, 'browser_tabs', { action: 'list' }));
  const blanks = context.pages().filter(p => p.url().startsWith('about:blank#')).length;
  check('after browser_close the next navigate opens a fresh window, no stray tabs',
    !closed.isError && /Ready after/.test(text(reopened)) && !pageAt(`${base}/plain`) && !!pageAt(`${base}/plain?reopened`) && tabsReopened.match(/^- \d+:/gm)?.length === 1 && !blanks,
    `${text(reopened).match(/### (Error|Page readiness)\n.*/)?.[0].replace('\n', ' ')} | blank windows ${blanks} | tabs ${tabsReopened.replace(/\n/g, ' | ').slice(0, 200)}`);

  const d = await connect('agent-d');
  const before = context.pages().length;
  const empty = await call(d, 'browser_tabs', { action: 'list' });
  check('listing tabs with none open opens nothing', text(empty).includes('No open tabs') && context.pages().length === before, text(empty).replace(/\n/g, ' | '));

  const nowhere = await connect('agent-c', PORT + 1);
  const down = await call(nowhere, 'browser_navigate', { url: `${base}/plain` });
  check('without Chrome a call says so plainly', down.isError && text(down).includes('No Chrome on'), text(down).match(/No Chrome on.*/)?.[0].slice(0, 80));
} catch (error) {
  check('smoke test ran to the end', false, error.stack);
} finally {
  await Promise.all(sessions.map(s => s.close().catch(() => {})));
  await observer?.close().catch(() => {});
  const exited = new Promise(resolve => chrome.once('exit', resolve));
  // Killing a Windows process from outside gives it no chance to run its own SIGTERM handler, so
  // "start" never gets to close the Chrome it launched: taskkill /T stops the whole tree directly.
  if (process.platform === 'win32') { try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F']); } catch {} }
  else chrome.kill('SIGTERM');
  await Promise.race([exited, sleep(15000)]);
  site.close();
  // Windows Defender scans a freshly closed Chrome profile for a while; each touch while it's scanning
  // seems to restart the scan (rmSync's own maxRetries/retryDelay still touches it between tries and
  // reliably failed here), so this waits it out mostly untouched between tries instead.
  for (const delay of [0, 5000, 10000, 20000, 30000]) {
    await sleep(delay);
    try { rmSync(work, { recursive: true, force: true }); break; } catch (error) { if (delay === 30000) throw error; }
  }
}

const failed = results.filter(ok => !ok).length;
console.log(failed ? `${failed} of ${results.length} checks failed` : `all ${results.length} checks passed`);
for (const name of skipped) console.log(`SKIPPED ${name}`);
process.exit(failed ? 1 : 0);
