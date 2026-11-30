import assert from 'node:assert/strict';
import { test } from 'node:test';
import { site } from '../lib/human.js';

test('one site across country domains and subdomains', () => {
  for (const url of ['https://www.ebay.com/itm/1', 'https://pay.ebay.com/rgxo', 'https://www.ebay.co.uk/sch', 'https://ebay.de/'])
    assert.equal(site(url), 'ebay');
  assert.equal(site('https://www.linkedin.com/feed/'), 'linkedin');
});

test('local and non-web addresses are no site, so they load at once', () => {
  for (const url of ['http://127.0.0.1:9333/plain', 'http://localhost:3000/', 'about:blank#x', 'data:text/html,hi', 'http://[::1]:80/'])
    assert.equal(site(url), null);
});
