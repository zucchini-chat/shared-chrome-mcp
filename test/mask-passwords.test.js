// Passwords out of snapshots and other text. Starts no Chrome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskPasswords, passwordValues } from '../lib/mask-passwords.js';

const snapshot = `- generic [ref=e1]:
  - textbox "Email" [ref=e2]: user@example.com
  - textbox "Password" [ref=e3]: Hunter2-secret
  - textbox "Passcode" [ref=e4]:
    - /placeholder: Passcode
    - text: "q\\"7 x"
  - textbox "PIN" [ref=e5]: "123"
  - paragraph [ref=e7]: Order 123`;
const passwords = new Set(['Hunter2-secret', 'q"7 x', '123']);

test('password fields keep role, name and ref, but not their value', () => {
  const masked = maskPasswords(snapshot, passwords);
  for (const line of ['  - textbox "Password" [ref=e3]: ••••••', '    - text: ••••••', '  - textbox "PIN" [ref=e5]: ••••••', '  - textbox "Email" [ref=e2]: user@example.com'])
    assert.ok(masked.includes(line), line);
  assert.ok(!/Hunter2|q\\"7/.test(masked));
  assert.equal(maskPasswords(masked, passwords), masked);
});

test('a password is masked in any text; one shorter than 4 only as a field value', () => {
  const masked = maskPasswords(snapshot, passwords);
  assert.ok(masked.includes('Order 123'));
  assert.equal(maskPasswords('"Hunter2-secret" {"p":"q\\"7 x"} passwd=q%227+x&u=q%227%20x', passwords), '"••••••" {"p":"••••••"} passwd=••••••&u=••••••');
  assert.equal(maskPasswords(snapshot, new Set()), snapshot);
});

test('password values come from every frame, and a frame that fails or hangs gives none', async () => {
  const frame = values => ({ locator: selector => ({ evaluateAll: async fn => {
    assert.equal(selector, 'input[type=password]');
    if (values instanceof Error) throw values;
    return values === 'hang' ? new Promise(() => {}) : fn(values.map(value => ({ value })));
  } }) });
  const page = { frames: () => [frame(['Hunter2-secret', '']), frame(new Error('detached')), frame('hang'), frame(['q"7 x'])] };
  assert.deepEqual(await passwordValues(page), ['Hunter2-secret', 'q"7 x']);
});
