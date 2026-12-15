import { execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
// A tool's own first error line (stderr), not "Command failed: osascript ... function run(".
const reason = error => (error.stderr?.trim() || error.message).split('\n')[0];
const ASN = /ASN:0x(\w+)-0x(\w+):/;

// macOS names each running app by an ASN (ASN:0x0-0x2797795:); lsappinfo reads one in about 5 ms, with no permission.
async function asn(args) {
  const { stdout } = await run('lsappinfo', args, { timeout: 1000 });
  const found = stdout.match(ASN)?.[0];
  if (!found) throw new Error(`lsappinfo ${args.join(' ')} names no app: ${stdout.trim()}`);
  return found;
}
const frontApp = () => asn(['front']);
export const appOf = pid => asn(['info', '-only', 'asn', `#${pid}`]);

// The two halves of an ASN are the app's process serial number: the 8 bytes SkyLight takes.
export function psn(app) {
  const [, high, low] = app.match(ASN);
  const bytes = Buffer.alloc(8);
  bytes.writeUInt32LE(parseInt(high, 16));
  bytes.writeUInt32LE(parseInt(low, 16), 4);
  return bytes.toString('base64');
}

// LaunchServices refuses to set the front app (lsappinfo setfront: permErr), and since macOS 14 an app in the background
// may be declined when it activates another (cooperative activation). This private SkyLight call does it, with no permission.
const ACTIVATE = `function run([psn]) {
  $.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/SkyLight.framework').load;
  ObjC.bindFunction('SLSMainConnectionID', ['int', []]);
  ObjC.bindFunction('_SLPSSetFrontProcessWithOptions', ['int', ['void *', 'unsigned int', 'unsigned int']]);
  $.SLSMainConnectionID();
  return $._SLPSSetFrontProcessWithOptions($.NSData.alloc.initWithBase64EncodedStringOptions(psn, 0).bytes, 0, 0x200);
}`;
const activate = async app =>
  (await run('osascript', ['-l', 'JavaScript', '-e', ACTIVATE, psn(app)], { timeout: 5000 })).stdout.trim() === '0';

// Chrome brings a tab or popup to the front by itself when an agent's click opens it (a Playwright click counts as the
// user's), and macOS then switches to Chrome's desktop. So each tool call notes the app in front first; when the call,
// or the few seconds after it, opens a popup and this Chrome becomes the front app, that app (or the one the human
// moved to since) comes back. Not when this Chrome was in front already: the human is working in it.
export function keepFront({ chrome, log = console.error, front = frontApp, bringBack = activate, grace = 5000, watch = 2000, every = 100 }) {
  let before, calls = 0, ended = -Infinity, unread = false, handovers = 0, giving;
  return {
    async around(call) {
      // A give-back under way still has Chrome in front.
      await giving;
      const handover = handovers;
      const app = await front().catch(error => {
        if (!unread) log(`Cannot tell which app is in front, so a window Chrome raises stays in front: ${reason(error)}`);
        unread = true;
      });
      // A hand-over while reading put the human in Chrome on purpose.
      if (handover === handovers) before = app;
      calls++;
      try { return await call(); } finally { calls--; ended = Date.now(); }
    },
    // A page is opening a popup; Chrome may make itself the front app just before or soon after. What was in front is
    // taken at once, before `opener()` finds the page of this session that opened it, if one did.
    async opened(opener = async () => true) {
      let app = before;
      const handover = handovers, openedAt = Date.now(), until = openedAt + watch;
      if (!app || (!calls && openedAt - ended > grace)) return;
      // A failed reading tells nothing, and the next one may work. The first starts at once: Chrome may raise the
      // popup any moment.
      const read = () => front().catch(() => undefined);
      const first = read();
      try {
        if (!await opener()) return;
        const ours = await chrome();
        // The human may have moved to another app since the call began: that one comes back.
        for (let now = await first; now !== ours; now = await read()) {
          app = now ?? app;
          if (Date.now() + every >= until) return;
          await sleep(every);
        }
        // No other app seen since the call began: the human is working in this Chrome.
        if (app === ours || Date.now() > until || handover !== handovers) return;
        const given = bringBack(app);
        giving = Promise.allSettled([giving, given]).then(() => {});
        if (!await given) return log(`Chrome raised a page an agent opened, and SkyLight refused to give the front back to ${app}.`);
        // Now in front, also for a call that began meanwhile and saw Chrome there.
        if (handover === handovers) before = app;
        log(`Chrome raised a page an agent opened: gave the front back to ${app}.`);
      } catch (error) {
        log(`Could not give the front back to ${app}: ${reason(error)}`);
      }
    },
    // A window goes to the human, in front on purpose: give nothing back for the popups seen so far, and let every
    // give-back already under way finish before the window comes to the front.
    async handedOver() {
      before = undefined;
      handovers++;
      await giving;
    },
  };
}
