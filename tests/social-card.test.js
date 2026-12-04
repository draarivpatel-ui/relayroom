import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const CARD_PATH = 'docs/og-preview.png';

// Collects the content of every <meta> tag whose property or name attribute
// equals `key`, so the assertions do not depend on attribute order.
function metaContent(key) {
  const values = [];
  for (const match of HTML.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = {};
    for (const attr of match[1].matchAll(/([a-z-]+)\s*=\s*"([^"]*)"/gi)) {
      attrs[attr[1].toLowerCase()] = attr[2];
    }
    if (attrs.property === key || attrs.name === key) values.push(attrs.content);
  }
  return values;
}

test('social card: index.html declares one large-image card with an absolute preview URL', () => {
  const pageUrl = metaContent('og:url');
  const imageUrl = metaContent('og:image');
  assert.deepEqual(pageUrl, ['https://aariv.xyz/relayroom/']);
  assert.deepEqual(imageUrl, ['https://aariv.xyz/relayroom/' + CARD_PATH]);
  assert.deepEqual(metaContent('twitter:card'), ['summary_large_image']);
  assert.deepEqual(metaContent('twitter:image'), imageUrl);
});

test('social card: the declared preview resolves to the committed 1200x630 PNG', () => {
  const imageUrl = metaContent('og:image');
  const pageUrl = metaContent('og:url');
  assert.equal(imageUrl.length, 1);
  assert.equal(pageUrl.length, 1);
  assert.equal(imageUrl[0], new URL(CARD_PATH, pageUrl[0]).href);

  const png = fs.readFileSync(path.join(ROOT, CARD_PATH));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG file signature');
  assert.equal(png.subarray(12, 16).toString('ascii'), 'IHDR', 'first chunk must be the image header');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  assert.deepEqual([width, height], [1200, 630]);
  assert.deepEqual(metaContent('og:image:width'), [String(width)]);
  assert.deepEqual(metaContent('og:image:height'), [String(height)]);
});
