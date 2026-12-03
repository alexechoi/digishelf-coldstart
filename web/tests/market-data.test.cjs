/* eslint-disable @typescript-eslint/no-require-imports -- Node's built-in runner checks the actual browser rules. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { externalUrl, imageUrl, bidCents } = require('../public/willowbay/market-data.js');

test('listing artwork accepts only exact persisted image routes or credential-free HTTPS', () => {
  assert.equal(imageUrl('/api/market/listings/lst_abc123/image?v=a0bc123'), '/api/market/listings/lst_abc123/image?v=a0bc123');
  assert.equal(imageUrl('https://fal.media/files/123/output.webp'), 'https://fal.media/files/123/output.webp');
  for (const value of ['javascript:alert(1)', 'data:image/svg+xml,<svg/>', '//elsewhere.test/pic', '/api/digiself/chat', '/api/market/listings/lst_abc123/image?next=https://evil.test', '/api/market/listings/lst_abc123/../image', 'https://user:pass@fal.media/private', 'http://fal.media/pic', null, {}]) assert.equal(imageUrl(value), null, String(value));
});
test('source evidence cannot use a relative image or executable URL', () => {
  assert.equal(externalUrl('https://example.com/prices'), 'https://example.com/prices');
  for (const value of ['/api/market/listings/lst_123/image', 'javascript:alert(1)', 'https://token@private.test']) assert.equal(externalUrl(value), null);
});
test('bid amounts use exact cents, reject invalid precision and enforce the current minimum', () => {
  assert.equal(bidCents('6.00', 550), 600);
  assert.equal(bidCents('5.50', 550), 550);
  assert.equal(bidCents('0.29', 1), 29);
  assert.equal(bidCents('5.5', 550), 550);
  for (const value of ['5.49', '5.555', '6e3', '-6', 'Infinity', '', 'NaN', '0', '9007199254740991', '1<script>', 600]) assert.equal(bidCents(value, 550), null, String(value));
});
