import { execFileSync } from 'node:child_process';

// The space id of desktop n, counted the way Mission Control numbers desktops on the main display (full-screen apps
// are spaces too, but not desktops). `monitors` is com.apple.spaces' SpacesDisplayConfiguration > Management Data > Monitors.
export const desktopSpace = (monitors, n) =>
  (monitors.find(m => m['Display Identifier'] === 'Main') ?? monitors[0])?.Spaces?.filter(s => s.type === 0)[n - 1]?.ManagedSpaceID;

// macOS ignores moving another app's windows one by one; this private SkyLight call moves a whole process: its windows,
// and every window it opens later, go to that space without switching the user's desktop. No permission needed.
const ASSIGN = `function run([pid, space]) {
  $.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/SkyLight.framework').load;
  ObjC.bindFunction('SLSMainConnectionID', ['int', []]);
  ObjC.bindFunction('SLSProcessAssignToSpace', ['int', ['int', 'int', 'unsigned long long']]);
  return $.SLSProcessAssignToSpace($.SLSMainConnectionID(), Number(pid), Number(space));
}`;

// Keeps the windows of the Chrome with this pid on desktop n. On any failure it logs one line and leaves them where macOS puts them.
// execFileSync passes a tool's stderr through unless stdio is set: piped, it stays out of the log.
export function moveToDesktop(pid, n, log = console.log) {
  try {
    // Space ids change as desktops are added and removed: read them each time.
    const spaces = execFileSync('defaults', ['export', 'com.apple.spaces', '-'], { stdio: 'pipe' });
    const monitors = JSON.parse(execFileSync('plutil', ['-extract', 'SpacesDisplayConfiguration.Management Data.Monitors', 'json', '-o', '-', '-'], { input: spaces, encoding: 'utf8', stdio: 'pipe' }));
    const space = desktopSpace(monitors, Number(n));
    if (!space) return log(`No desktop ${n} on the main display: Chrome's windows open on the current desktop.`);
    const error = execFileSync('osascript', ['-l', 'JavaScript', '-e', ASSIGN, String(pid), String(space)], { encoding: 'utf8', stdio: 'pipe' }).trim();
    log(error === '0' ? `Chrome ${pid} keeps its windows on desktop ${n}.` : `Could not move Chrome ${pid} to desktop ${n} (SkyLight error ${error}): its windows open on the current desktop.`);
  } catch (error) {
    log(`Could not move Chrome ${pid} to desktop ${n}: ${(error.stderr?.toString().trim() || error.message).split('\n')[0]}`);
  }
}
