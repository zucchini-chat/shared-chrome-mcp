// Passwords never leave the browser in text: a password field keeps its role, name and ref but shows "••••••",
// and a value once seen in one is masked in any text, also after a page turns the field into a text field.
import { fields } from './mask-cards.js';

const MASK = '••••••';

// The values of the page's password fields in every frame; a frame that does not answer in a second has none.
export async function passwordValues(page) {
  const values = await Promise.all(page.frames().map(frame => Promise.race([
    frame.locator('input[type=password]').evaluateAll(inputs => inputs.map(input => input.value)).catch(() => []),
    new Promise(resolve => setTimeout(resolve, 1000, []).unref()),
  ])));
  return values.flat().filter(Boolean);
}

// A snapshot value as the page holds it: YAML quotes and escapes one that needs it.
const unquote = value => { try { return value.startsWith('"') ? JSON.parse(value) : value; } catch { return value; } };

export function maskPasswords(text, passwords) {
  if (!passwords.size) return text;
  const lines = text.split('\n');
  for (const { at, value } of fields(lines))
    if (passwords.has(unquote(value))) lines[at] = lines[at].slice(0, -value.length) + MASK;
  let masked = lines.join('\n');
  // Anywhere else too, as written in JSON, a URL or a form body; one shorter than 4 only as a field's value.
  for (const password of passwords) if (password.length >= 4)
    for (const form of new Set([password, JSON.stringify(password).slice(1, -1), encodeURIComponent(password), new URLSearchParams({ p: password }).toString().slice(2)]))
      masked = masked.replaceAll(form, MASK);
  return masked;
}
