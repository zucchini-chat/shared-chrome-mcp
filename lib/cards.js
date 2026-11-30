import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// start launches Chrome on the mock keychain, whose key is fixed: the cards saved in autofill decrypt with it.
export const KEY = pbkdf2Sync('mock_password', 'saltysalt', 1003, 16, 'sha1');
const decrypt = blob => {
  const decipher = createDecipheriv('aes-128-cbc', KEY, Buffer.alloc(16, ' '));
  return Buffer.concat([decipher.update(blob.subarray(3)), decipher.final()]).toString();
};

// A text field gets the first spelling, typed; a dropdown, the option whose value or text is one of the spellings.
async function put(field, ...spellings) {
  const options = await field.evaluate(e => e.tagName === 'SELECT' ? [...e.options].map(o => [o.value, o.text.trim()]) : null);
  if (!options) return field.fill(spellings[0]);
  const option = options.find(([value, text]) => spellings.includes(value) || spellings.includes(text));
  if (!option) throw new Error("An expiry dropdown has no option for the card's month or year.");
  await field.selectOption(option[0]);
}

// Fields: number, cvc, and either expiry (typed as MMYY) or month and year.
export async function typeCard(card, fields) {
  if (!card.cvc) throw new Error('No CVC is saved with this card: save it in chrome://settings/payments.');
  const mm = String(card.month).padStart(2, '0'), yy = String(card.year % 100).padStart(2, '0');
  try {
    await put(fields.number, card.number);
    if (fields.expiry) await put(fields.expiry, mm + yy);
    else {
      await put(fields.month, mm, String(card.month));
      await put(fields.year, String(card.year), yy);
    }
    await put(fields.cvc, card.cvc);
  } catch (error) {
    // The error goes to the agent: none of the card's data with it.
    throw new Error([card.number, mm + yy, card.cvc].reduce((message, secret) => message.replaceAll(secret, '•••'), error.message));
  }
}

// The saved card ending in last4 (number, month, year, cvc), read from a copy of the profile's Web Data, which Chrome keeps locked.
export async function savedCard(profile, last4) {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'shared-chrome-mcp-'));
  try {
    copyFileSync(join(profile, 'Default', 'Web Data'), join(dir, 'Web Data'));
    const db = new DatabaseSync(join(dir, 'Web Data'), { readOnly: true });
    const cvcs = new Map(db.prepare('select guid, value_encrypted from local_stored_cvc').all().map(row => [row.guid, decrypt(row.value_encrypted)]));
    const cards = db.prepare('select guid, expiration_month, expiration_year, card_number_encrypted from credit_cards').all();
    db.close();
    return cards.map(row => ({ number: decrypt(row.card_number_encrypted), month: row.expiration_month, year: row.expiration_year, cvc: cvcs.get(row.guid) }))
      .find(card => card.number.endsWith(last4));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
