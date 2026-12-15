// When the server gives the front back after Chrome raises a page an agent opened. A fake screen: no app moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { appOf, keepFront, psn } from '../lib/front.js';

const CHROME = 'ASN:0x0-0x78a78a:', OWNER = 'ASN:0x0-0x2797795:', MAIL = 'ASN:0x0-0x3333:';

// `takes`: how long each give-back takes, in ms.
function screen(inFront = OWNER, { takes = [], ...options } = {}) {
  const s = { front: inFront, given: [], logged: [] };
  s.guard = keepFront({
    chrome: async () => CHROME,
    front: async () => s.front,
    bringBack: async app => { s.given.push(app); await sleep(takes.shift() ?? 0); s.front = app; return true; },
    log: line => s.logged.push(line),
    grace: 50, watch: 100, every: 5, ...options,
  });
  return s;
}

// Waits for a state of the fake screen, at most 1 s.
const until = async done => { for (let i = 0; i < 1000 && !done(); i++) await sleep(1); };

// A call whose click opens a popup; Chrome comes to the front `raisedAfter` ms after the page shows up.
const clickOpening = (s, raisedAfter = 20) => s.guard.around(async () => {
  const watching = s.guard.opened();
  await sleep(raisedAfter);
  s.front = CHROME;
  await watching;
  return 'clicked';
});

test('Chrome raises a popup the call opened, even a moment after it shows up: the app in front before comes back', async () => {
  const s = screen();
  assert.equal(await clickOpening(s), 'clicked');
  assert.deepEqual(s.given, [OWNER]);
  assert.equal(s.front, OWNER);
  assert.match(s.logged.join('\n'), /gave the front back to ASN:0x0-0x2797795:/);
});

test('Chrome raised before the popup shows up counts too', async () => {
  const s = screen();
  await s.guard.around(async () => { s.front = CHROME; await s.guard.opened(); });
  assert.deepEqual(s.given, [OWNER]);
});

test('the human was in this Chrome already: their front stays', async () => {
  const s = screen(CHROME);
  await clickOpening(s);
  assert.deepEqual(s.given, []);
  assert.equal(s.front, CHROME);
});

test('a popup that shows up just after the call returned still counts', async () => {
  const s = screen();
  await s.guard.around(async () => {});
  await sleep(10);
  s.front = CHROME;
  await s.guard.opened();
  assert.deepEqual(s.given, [OWNER]);
});

test('the grace starts when the call returns: a call longer than it still counts, during it and just after', async () => {
  const s = screen();
  await s.guard.around(async () => {
    await sleep(80);
    s.front = CHROME;
    await s.guard.opened();
  });
  s.front = CHROME;
  await s.guard.opened();
  assert.deepEqual(s.given, [OWNER, OWNER]);
});

test('a popup that shows up long after the last call is not an agent\'s doing', async () => {
  const s = screen();
  await s.guard.around(async () => {});
  await sleep(80);
  s.front = CHROME;
  await s.guard.opened();
  assert.deepEqual(s.given, []);
});

test('a popup that leaves Chrome in the background needs nothing', async () => {
  const s = screen();
  await s.guard.around(() => s.guard.opened());
  assert.deepEqual(s.given, []);
  assert.deepEqual(s.logged, []);
});

test('a hand-over in the meantime brings Chrome to the front on purpose: it stays', async () => {
  const s = screen();
  await s.guard.around(async () => {
    const watching = s.guard.opened();
    await sleep(20);
    s.guard.handedOver();
    s.front = CHROME;
    await watching;
  });
  assert.deepEqual(s.given, []);
  assert.equal(s.front, CHROME);
});

test('a hand-over waits for a give-back under way, so the window it raises stays in front', async () => {
  const s = screen(OWNER, { takes: [30] });
  await s.guard.around(async () => {
    const watching = s.guard.opened();
    s.front = CHROME;
    await until(() => s.given.length); // the give-back is under way
    await s.guard.handedOver();
    s.front = CHROME;
    await watching;
  });
  assert.deepEqual(s.given, [OWNER]);
  assert.equal(s.front, CHROME);
});

test('the next call, started while a give-back is under way, reads the front once it is done', async () => {
  const s = screen(OWNER, { takes: [30] });
  await s.guard.around(async () => {
    s.guard.opened();
    s.front = CHROME;
    await until(() => s.given.length); // the call returns while its give-back is under way
  });
  await s.guard.around(async () => { s.front = CHROME; await s.guard.opened(); });
  assert.deepEqual(s.given, [OWNER, OWNER]);
});

test('a call that began while a popup had Chrome in front does not take it for the human\'s choice', async () => {
  const s = screen();
  let mine, first;
  await s.guard.around(async () => {
    s.front = CHROME;
    first = s.guard.opened(() => new Promise(resolve => { mine = resolve; }));
  });
  // The next call reads Chrome in front, before the give-back; then opens a popup of its own.
  await s.guard.around(async () => {
    mine(true);
    await first;
    s.front = CHROME;
    await s.guard.opened();
  });
  assert.deepEqual(s.given, [OWNER, OWNER]);
});

test('the human left this Chrome for another app before the popup: that app comes back', async () => {
  const s = screen(CHROME);
  await s.guard.around(async () => {
    s.front = MAIL;
    const watching = s.guard.opened();
    await sleep(20);
    s.front = CHROME;
    await watching;
  });
  assert.deepEqual(s.given, [MAIL]);
});

test('a second popup of the same call brings back the app the first gave back', async () => {
  const s = screen();
  await s.guard.around(async () => {
    s.front = MAIL;
    const watching = s.guard.opened();
    await sleep(20);
    s.front = CHROME;
    await watching;
    s.front = CHROME;
    await s.guard.opened();
  });
  assert.deepEqual(s.given, [MAIL, MAIL]);
});

test('the human moved to another app while the popup was being watched: that app comes back', async () => {
  const readings = [OWNER, OWNER, MAIL, CHROME];
  const s = screen(OWNER, { front: async () => readings.shift() });
  await s.guard.around(() => s.guard.opened());
  assert.deepEqual(s.given, [MAIL]);
});

test('what is in front as the popup opens counts, even when Chrome raises it before its opener is known', async () => {
  const s = screen();
  await s.guard.around(async () => {
    s.front = MAIL;
    const watching = s.guard.opened(() => sleep(20).then(() => true));
    s.front = CHROME;
    await watching;
  });
  assert.deepEqual(s.given, [MAIL]);
});

test('two give-backs under way: a hand-over waits for both, whichever ends last', async () => {
  for (const takes of [[40, 10], [10, 40]]) {
    const s = screen(OWNER, { takes });
    await s.guard.around(async () => {
      const watching = [s.guard.opened(), s.guard.opened()];
      s.front = CHROME;
      await until(() => s.given.length === 2); // both give-backs are under way
      await s.guard.handedOver();
      s.front = CHROME;
      await Promise.all(watching);
    });
    assert.deepEqual(s.given, [OWNER, OWNER]);
    assert.equal(s.front, CHROME, `give-backs taking ${takes} ms`);
  }
});

test('what was in front counts from the moment the popup opens, also while its opener is still being looked up', async () => {
  const s = screen();
  let mine;
  await s.guard.around(async () => {}); // the click
  s.front = CHROME;
  const watching = s.guard.opened(() => new Promise(resolve => { mine = resolve; }));
  await s.guard.around(async () => {}); // the next call starts with Chrome in front
  mine(true);
  await watching;
  assert.deepEqual(s.given, [OWNER]);
});

test('a popup from another session\'s page is not this session\'s to undo', async () => {
  const s = screen();
  await s.guard.around(async () => { s.front = CHROME; await s.guard.opened(async () => false); });
  assert.deepEqual(s.given, []);
});

test('a hand-over while a call reads the front app: that reading does not count', async () => {
  let read;
  const s = screen(OWNER, { front: () => read ? Promise.resolve(s.front) : new Promise(resolve => { read = resolve; }) });
  const call = s.guard.around(async () => {
    s.front = CHROME;
    await s.guard.opened();
  });
  await until(() => read); // the call is reading the front app
  await s.guard.handedOver();
  read(OWNER);
  await call;
  assert.deepEqual(s.given, []);
});

test('Chrome already raised, but its opener found after the watch ran out: nothing comes back', async () => {
  const s = screen();
  await s.guard.around(async () => {
    s.front = CHROME;
    await s.guard.opened(() => sleep(150).then(() => true));
  });
  assert.deepEqual(s.given, []);
});

test('the watch runs out 2 s after the popup opened, however long finding its opener takes', async () => {
  const s = screen();
  await s.guard.around(async () => {
    const watching = s.guard.opened(() => sleep(150).then(() => true));
    s.front = CHROME;
    await watching;
  });
  assert.deepEqual(s.given, []);
});

test('the watch starts no reading once it has run out, so a failed one cannot go unhandled', async () => {
  let readings = 0;
  const s = screen(OWNER, { front: async () => { if (readings++ > 2) throw new Error('lsappinfo timed out'); return OWNER; }, watch: 30, every: 20 });
  await s.guard.around(() => s.guard.opened());
  assert.equal(readings, 3);
});

test('a failed reading does not end the watch', async () => {
  let fail = false;
  const s = screen(OWNER, { front: async () => { if (fail) { fail = false; throw new Error('lsappinfo front names no app'); } return s.front; } });
  await s.guard.around(async () => {
    fail = true;
    const watching = s.guard.opened();
    await sleep(20);
    s.front = CHROME;
    await watching;
  });
  assert.deepEqual(s.given, [OWNER]);
});

test('without the front app the call still runs, nothing is given back, and it logs one line', async () => {
  const s = screen(OWNER, { front: async () => { throw new Error('spawn lsappinfo ENOENT'); } });
  assert.equal(await clickOpening(s), 'clicked');
  assert.equal(await clickOpening(s), 'clicked');
  assert.deepEqual(s.given, []);
  assert.equal(s.logged.length, 1);
  assert.match(s.logged[0], /ENOENT/);
});

test('a refused give-back is logged', async () => {
  const s = screen(OWNER, { bringBack: async () => false });
  await clickOpening(s);
  assert.match(s.logged.join('\n'), /refused/);
});

test('an answer naming no app is a failure, not a silent nothing', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  // A pid no app has: lsappinfo answers "[ NULL ]" and exits 0.
  await assert.rejects(appOf(2 ** 31 - 1), /names no app/);
});

test("an ASN's halves are the app's process serial number, as SkyLight reads it", () => {
  // _SLPSGetFrontProcess returned these 8 bytes while lsappinfo front named that app ASN:0x0-0x2797795:.
  assert.equal(psn(OWNER), 'AAAAAJV3eQI=');
});

const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
const BROWSER = process.env.SHARED_CHROME_MCP_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// Through the real server and a headless Chrome of its own, with stand-ins for lsappinfo and osascript: no window shows, no app moves.
test('the server gives the front back as Chrome opens the popup, before the popup has loaded', { timeout: 60000, skip: process.platform !== 'darwin' ? 'macOS only' : !existsSync(BROWSER) && `no Chrome at ${BROWSER}` }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'shared-chrome-mcp-front-'));
  const bin = join(work, 'bin'), calls = join(work, 'calls'), inFront = join(work, 'front');
  mkdirSync(bin);
  // lsappinfo names the app in the file `front`; this Chrome's app is 0x2222.
  writeFileSync(join(bin, 'lsappinfo'), `#!/bin/sh\necho "lsappinfo $*" >> '${calls}'\ncase "$1" in\n  front) cat '${inFront}' ;;\n  info) echo '"Chrome" ASN:0x0-0x2222:' ;;\nesac\n`, { mode: 0o755 });
  // osascript notes the app it was to bring to the front (its last argument), and brings nothing.
  writeFileSync(join(bin, 'osascript'), `#!/bin/sh\nfor last; do :; done\necho "osascript $last" >> '${calls}'\necho 0\n`, { mode: 0o755 });
  // Chrome comes to the front as it requests the popup's page, which answers 3 s late: Playwright reports a popup only
  // once its page has started loading. What the stand-ins were asked by then is all that counts.
  let answer;
  const asked = new Promise(resolve => { answer = resolve; });
  const site = createServer(async (req, res) => {
    if (req.url === '/late') {
      writeFileSync(inFront, 'ASN:0x0-0x2222:');
      await sleep(3000);
      answer(readFileSync(calls, 'utf8'));
    }
    res.end(req.url === '/late' ? 'late' : '<a href="/late" target="_blank">Open popup</a>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const profile = join(work, 'profile');
  const chrome = spawn(BROWSER, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  const client = new Client({ name: 'front', version: '0' });
  try {
    let port;
    for (let i = 0; i < 80 && !port; i++) {
      await sleep(250);
      try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {}
    }
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, '--port', port], cwd: work, stderr: 'inherit', env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` } }));
    const call = async (name, args) => (await client.callTool({ name, arguments: args })).content.map(part => part.text).join('\n');
    writeFileSync(inFront, 'ASN:0x0-0x1111:');
    const page = await call('browser_navigate', { url: `http://127.0.0.1:${site.address().port}/` });
    const file = page.match(/^- \[Snapshot\]\((.+)\)$/m)?.[1];
    const link = (file ? readFileSync(join(work, file), 'utf8') : page).match(/link "Open popup" \[ref=(\w+)\]/)?.[1];
    assert.ok(link, page);
    // The human moved to another app since the page loaded.
    writeFileSync(inFront, MAIL);
    const clicked = await call('browser_click', { element: 'Open popup', target: link });
    const timeout = sleep(15000, undefined, { ref: false }).then(() => { throw new Error(`The popup's page was never asked for. Click: ${clicked}`); });
    const log = (await Promise.race([asked, timeout])).split('\n');
    assert.ok(log.includes(`lsappinfo info -only asn #${chrome.pid}`), log.join('\n'));
    // Given back to the app in front as the popup opened.
    assert.ok(log.includes(`osascript ${psn(MAIL)}`), log.join('\n'));
  } finally {
    await client.close().catch(() => {});
    const exited = new Promise(resolve => chrome.once('exit', resolve));
    chrome.kill();
    await Promise.race([exited, sleep(5000, undefined, { ref: false })]);
    site.closeAllConnections();
    site.close();
    rmSync(work, { recursive: true, force: true });
  }
});
