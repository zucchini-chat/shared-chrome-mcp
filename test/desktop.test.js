// Which space --desktop <n> picks from com.apple.spaces. Moves no window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { desktopSpace } from '../lib/desktop.js';

const desktop = id => ({ ManagedSpaceID: id, type: 0 });
const fullScreen = id => ({ ManagedSpaceID: id, type: 4 });

test('desktop n of the main display, counting desktops only', () => {
  const monitors = [
    { 'Display Identifier': '410672C0-4823-41E9-8104-924D0EF1D22F', Spaces: [desktop(90), desktop(91)] },
    { 'Display Identifier': 'Main', Spaces: [desktop(4), desktop(5), fullScreen(160), desktop(6), desktop(7), desktop(154)] },
  ];
  assert.equal(desktopSpace(monitors, 1), 4);
  assert.equal(desktopSpace(monitors, 3), 6);
  assert.equal(desktopSpace(monitors, 5), 154);
});

test('a single display without the Main name', () => {
  assert.equal(desktopSpace([{ 'Display Identifier': 'A1B2', Spaces: [desktop(4), desktop(5)] }], 2), 5);
});

test('no such desktop', () => {
  const monitors = [{ 'Display Identifier': 'Main', Spaces: [desktop(4), desktop(5)] }];
  for (const n of [0, 3, NaN]) assert.equal(desktopSpace(monitors, n), undefined);
  assert.equal(desktopSpace([], 1), undefined);
  assert.equal(desktopSpace([{ 'Display Identifier': 'Main' }], 1), undefined);
});
