// Card data never leaves the browser in text: a card field keeps its role, name and ref but shows
// "•••• 4242" or "•••", and any Luhn-valid 13-19 digit run, anywhere in the text, becomes "•••• 4242".
export const CARD_FIELD = /card[\s_-]?(number|num|no\b)|\bcc[\s_-]?(number|num|csc|cvc|cvv|exp)|cvc|cvv|cvn|\bcsc\b|security[\s_-]?code|expir|\bexp(\b|[\s_-]?(date|month|year))|mm\s?\/\s?(yy|aa)|validade|c[oó]digo de seguran/i;
// An input line of an aria snapshot: indent, key (role, name, ref) and the value, if on the same line.
const FIELD = /^(\s*)(- '?(?:textbox|spinbutton|combobox)\b.*?\[ref=(\w+)\](?: \[[^\]]*\])*'?:)(?: (.*))?$/;
const PAN = /(?<!\d[ -]?)\d(?:[ -]?\d){12,18}(?![ -]?\d)/g;

const luhn = digits => [...digits].reverse().reduce((sum, d, i) => sum + (i % 2 ? [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][d] : +d), 0) % 10 === 0;
const dots = value => {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 12 ? `•••• ${digits.slice(-4)}` : '•••';
};

// The inputs with a value: ref, label (key and placeholder) and the line the value is on.
export function fields(lines) {
  const found = [];
  lines.forEach((line, i) => {
    const [, indent, key, ref, value] = line.match(FIELD) ?? [];
    if (!key) return;
    if (value) return found.push({ ref, label: key, at: i, value });
    // With a placeholder, the value moves to a "- text:" line under the field.
    let label = key;
    for (let j = i + 1; lines[j]?.startsWith(indent + '  '); j++) {
      const [, prop, text] = lines[j].match(/^\s*- (\/placeholder|text): (.*)$/) ?? [];
      if (prop === '/placeholder') label += ' ' + text;
      if (prop === 'text') return found.push({ ref, label, at: j, value: text });
    }
  });
  return found;
}

export function maskCards(text, cardRefs = new Set()) {
  const lines = text.split('\n');
  for (const { ref, label, at, value } of fields(lines))
    if (!value.includes('•') && (CARD_FIELD.test(label) || cardRefs.has(ref)))
      lines[at] = lines[at].slice(0, -value.length) + dots(value);
  return lines.join('\n').replace(PAN, run => luhn(run.replace(/\D/g, '')) ? dots(run) : run);
}

// The snapshot shows no autocomplete, name or id: read them for inputs whose label does not tell and whose
// value is as short as a CVC or an expiry (a card number is masked by its Luhn check anyway).
export async function cardRefs(page, snapshot) {
  const refs = new Set();
  const unclear = fields(snapshot.split('\n')).filter(f => !CARD_FIELD.test(f.label) && /^"?[\d /-]{3,7}"?$/.test(f.value));
  await Promise.all(unclear.map(async ({ ref }) => {
    const input = page.locator(`aria-ref=${ref}`);
    const attrs = await Promise.all(['autocomplete', 'name', 'id'].map(name => input.getAttribute(name, { timeout: 1000 }).catch(() => null)));
    if (CARD_FIELD.test(attrs.join(' '))) refs.add(ref);
  }));
  return refs;
}
