// Input the way a person makes it. Out of the box Playwright jumps the pointer to the exact centre of an element
// and presses for 0 ms, sets text in one go without a single key press, and loads a site's pages as fast as a
// script asks; anti-fraud scripts on sign-in and checkout pages read all of that.
const rand = (min, max) => min + Math.random() * (max - min);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Longer text is set at once, as a paste would.
const TYPED_UP_TO = 80;
// The next page of the same site loads no sooner than this many seconds after the last one.
const SITE_GAP = [6, 15];

const pointers = new WeakMap();
const loads = new Map();

// The pointer travels along a curve, slow at both ends, to a random spot near the element's middle;
// returns that spot relative to the element, for the press to land on. Nothing if the element has no box yet.
async function reach(locator, timeout) {
  try {
    await locator.scrollIntoViewIfNeeded({ timeout });
    const box = await locator.boundingBox({ timeout });
    if (!box) return undefined;
    const page = locator.page();
    const to = { x: box.x + box.width * rand(0.3, 0.7), y: box.y + box.height * rand(0.3, 0.7) };
    const from = pointers.get(page) ?? { x: Math.max(0, to.x + rand(-300, 300)), y: Math.max(0, to.y + rand(-200, 200)) };
    const bend = rand(-0.3, 0.3);
    const via = { x: (from.x + to.x) / 2 - (to.y - from.y) * bend, y: (from.y + to.y) / 2 + (to.x - from.x) * bend };
    const steps = Math.round(Math.min(40, Math.max(8, Math.hypot(to.x - from.x, to.y - from.y) / 15)));
    for (let i = 1; i <= steps; i++) {
      const t = (1 - Math.cos(Math.PI * i / steps)) / 2;
      await page.mouse.move((1 - t) ** 2 * from.x + 2 * (1 - t) * t * via.x + t ** 2 * to.x, (1 - t) ** 2 * from.y + 2 * (1 - t) * t * via.y + t ** 2 * to.y);
      await pause(rand(6, 18));
    }
    pointers.set(page, to);
    return { x: to.x - box.x, y: to.y - box.y };
  } catch {
    return undefined;
  }
}

// Each key held for a moment, uneven gaps between keys, now and then a longer one.
async function type(keyboard, text) {
  for (const char of text) {
    await keyboard.press(char, { delay: rand(30, 90) }).catch(() => keyboard.insertText(char));
    await pause(rand(40, 140) + (Math.random() < 0.1 ? rand(150, 450) : 0));
  }
}

// The text a field holds, or null when it is not one a person types into (a date picker, a checkbox).
const textIn = el => el.isContentEditable ? el.textContent
  : el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|email|tel|search|url|password|number)$/.test(el.type)) ? el.value : null;
const bare = text => text.replace(/[^\p{L}\p{N}]/gu, '');

// ebay.com, www.ebay.de and ebay.co.uk are one site, "ebay"; local addresses are no site.
export function site(url) {
  const { protocol, hostname } = new URL(url);
  if (!/^https?:$/.test(protocol) || hostname === 'localhost' || /^[\d.]+$|^\[/.test(hostname)) return null;
  const labels = hostname.split('.').reverse();
  return labels.slice(1).find(label => !/^(co|com|net|org|gov|edu|ac)$/.test(label)) ?? labels[0];
}

let done = false;
export function humanize(page) {
  if (done) return;
  done = true;
  const Locator = Object.getPrototypeOf(page.locator('html'));
  const Page = Object.getPrototypeOf(page);

  for (const [name, at, press] of [['click', 0, true], ['dblclick', 0, true], ['hover', 0], ['check', 0], ['uncheck', 0], ['setChecked', 1]]) {
    const original = Locator[name];
    Locator[name] = async function (...args) {
      const options = args[at] ?? {};
      args[at] = { ...options, position: options.position ?? await reach(this, options.timeout), ...(press && { delay: options.delay ?? rand(50, 130) }) };
      return original.apply(this, args);
    };
  }

  const { selectOption, fill, pressSequentially } = Locator;
  Locator.selectOption = async function (values, options = {}) {
    await reach(this, options.timeout);
    return selectOption.call(this, values, options);
  };

  Locator.fill = async function (value, options = {}) {
    const before = value && value.length <= TYPED_UP_TO ? await this.evaluate(textIn, undefined, options).catch(() => null) : null;
    if (before === null) return fill.call(this, value, options);
    await this.click(options);
    if (before) await this.press('ControlOrMeta+A', options);
    await type(this.page().keyboard, value);
    // A field that reformats what is typed (a card number in groups of four) still holds the same characters.
    if (bare(await this.evaluate(textIn, undefined, options) ?? '') !== bare(value)) await fill.call(this, value, options);
  };

  Locator.pressSequentially = async function (text, options = {}) {
    if (options.delay !== undefined) return pressSequentially.call(this, text, options);
    await this.click(options);
    await type(this.page().keyboard, text);
  };

  const { goto } = Page;
  Page.goto = async function (url, options) {
    const key = URL.canParse(url) && site(url);
    if (key) {
      await pause((loads.get(key) ?? 0) + rand(...SITE_GAP) * 1000 - Date.now());
      loads.set(key, Date.now());
    }
    return goto.call(this, url, options);
  };
}
