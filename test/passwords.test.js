// Passwords through the real server, on a headless Chrome of its own: no window shows. Skipped without Chrome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const { chromium } = createRequire(import.meta.resolve('@playwright/mcp'))('playwright-core');
const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
const CHROME = process.env.SHARED_CHROME_MCP_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a password, autofilled or typed, shows masked in results and snapshot files, also after "show password", and typing works', { skip: !existsSync(CHROME) && `no Chrome at ${CHROME}` }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'shared-chrome-mcp-passwords-'));
  const site = createServer((req, res) => res.end('<title>login</title><input aria-label="Email"><input type="password" aria-label="Password" id="pw"><button onclick="pw.type = \'text\'">Show password</button>'));
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${site.address().port}/login`;
  const profile = join(work, 'profile');
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  const client = new Client({ name: 'passwords', version: '0' });
  let observer;
  try {
    let port;
    for (let i = 0; i < 80 && !port; i++) await sleep(250).then(() => { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; }).catch(() => {});
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, '--port', port], cwd: work, stderr: 'inherit' }));
    // A reply and the snapshot file it links to.
    const call = async (name, args = {}) => {
      const reply = (await client.callTool({ name, arguments: args })).content.filter(p => p.type === 'text').map(p => p.text).join('\n');
      const file = reply.match(/^- \[Snapshot\]\((.+)\)$/m)?.[1];
      return file ? `${reply}\n${readFileSync(join(work, file), 'utf8')}` : reply;
    };
    const login = await call('browser_navigate', { url });
    const [pw, show] = [/textbox "Password" \[ref=(\w+)\]/, /button "Show password" \[ref=(\w+)\]/].map(re => login.match(re)?.[1]);
    observer = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const page = observer.contexts()[0].pages().find(p => p.url() === url);
    // As Chrome's autofill puts it there: the agent never typed it.
    await page.fill('#pw', 'Autofilled-Pa55');
    const autofilled = [
      await call('browser_snapshot'),
      await call('browser_find', { text: 'Password' }),
      await call('browser_evaluate', { function: '() => pw.value' }),
      await call('browser_run_code_unsafe', { code: "async page => await page.locator('#pw').inputValue()" }),
    ];
    const typed = await call('browser_type', { element: 'Password', target: pw, text: 'Typed-Pa55word' });
    const inPage = await page.evaluate(() => pw.value);
    const shown = await call('browser_click', { element: 'Show password', target: show });
    const typeNow = await page.evaluate(() => pw.type);
    const files = readdirSync(join(work, '.playwright-mcp')).map(file => readFileSync(join(work, '.playwright-mcp', file), 'utf8'));

    assert.ok(autofilled.every(reply => reply.includes('••••••')), autofilled.join('\n---\n'));
    assert.equal(inPage, 'Typed-Pa55word');
    assert.equal(typeNow, 'text');
    assert.ok(shown.includes(`[ref=${pw}]: ••••••`), shown);
    for (const text of [...autofilled, typed, shown, ...files]) assert.ok(!/Autofilled-Pa55|Typed-Pa55word/.test(text), text);
  } finally {
    await client.close().catch(() => {});
    await observer?.close().catch(() => {});
    const exited = new Promise(resolve => chrome.once('exit', resolve));
    chrome.kill();
    await Promise.race([exited, sleep(5000)]);
    site.closeAllConnections();
    site.close();
    rmSync(work, { recursive: true, force: true });
  }
});
