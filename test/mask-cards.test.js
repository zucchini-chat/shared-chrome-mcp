// Card data out of snapshots and other text. Starts no Chrome: the snapshot is one Chrome made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardRefs, maskCards } from '../lib/mask-cards.js';

const snapshot = `- generic [active] [ref=e1]:
  - generic [ref=e2]:
    - text: Card number
    - textbox "Card number" [ref=e3]: "4111111111111111"
  - textbox "Card number" [ref=e4]:
    - /placeholder: 1234 1234 1234 1234
    - text: 5555 5555 5555 4444
  - textbox [ref=e5]: "123"
  - textbox [ref=e6]: 12/28
  - generic [ref=e7]:
    - text: CVC
    - textbox "CVC" [ref=e8]: "1234"
  - textbox "Postcode" [ref=e9]: 1000-008
  - spinbutton "Quantity" [ref=e13]: "250"
  - textbox "Name on card" [ref=e10]: Ivan
  - paragraph [ref=e11]: Card 4242-4242-4242-4242, IBAN PT50 0002 0123 1234 5678 9015 4, order 4242424242424241
  - iframe [ref=e12]:
    - generic [ref=f1e1]:
      - textbox "Credit or debit card number" [ref=f1e2]: 4242 4242 4242 4242
      - textbox "MM / YY" [ref=f1e3]: 12 / 28
      - 'textbox "Security code: 3 digits" [ref=f1e4]': "321"`;

test('card fields keep role, name and ref, but not their value', () => {
  const masked = maskCards(snapshot);
  for (const line of [
    '    - textbox "Card number" [ref=e3]: •••• 1111',
    '    - text: •••• 4444',
    '    - textbox "CVC" [ref=e8]: •••',
    '      - textbox "Credit or debit card number" [ref=f1e2]: •••• 4242',
    '      - textbox "MM / YY" [ref=f1e3]: •••',
    `      - 'textbox "Security code: 3 digits" [ref=f1e4]': •••`,
    '    - /placeholder: 1234 1234 1234 1234',
  ]) assert.ok(masked.includes(line), line);
  for (const leak of ['4111111111111111', '5555 5555 5555 4444', '4242 4242 4242 4242', '12 / 28', '"1234"', '"321"']) assert.ok(!masked.includes(leak), leak);
});

test('a Luhn-valid number is masked in any text; other numbers and fields stay', () => {
  const masked = maskCards(snapshot);
  assert.ok(masked.includes('Card •••• 4242, IBAN PT50 0002 0123 1234 5678 9015 4, order 4242424242424241'));
  assert.ok(masked.includes('[ref=e9]: 1000-008') && masked.includes('[ref=e10]: Ivan'));
  assert.equal(maskCards('fill(\'3782 822463 10005\')'), 'fill(\'•••• 0005\')');
  assert.equal(maskCards(masked), masked);
});

test('inputs the label does not tell are asked for autocomplete, name and id', async () => {
  const attrs = { e5: { name: 'cvv' }, e6: { autocomplete: 'cc-exp' }, e13: { name: 'qty', id: 'quantity' } };
  const asked = [];
  const page = { locator: selector => {
    const ref = selector.replace('aria-ref=', '');
    asked.push(ref);
    return { getAttribute: async name => attrs[ref]?.[name] ?? null };
  } };
  const refs = await cardRefs(page, snapshot);
  assert.deepEqual([...refs].sort(), ['e5', 'e6']);
  assert.deepEqual([...new Set(asked)].sort(), ['e13', 'e5', 'e6']);
  const masked = maskCards(snapshot, refs);
  assert.ok(masked.includes('  - textbox [ref=e5]: •••') && masked.includes('  - textbox [ref=e6]: •••') && masked.includes('[ref=e13]: "250"'));
});
