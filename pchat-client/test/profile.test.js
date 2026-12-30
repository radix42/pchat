import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanHandle, avatarType, fingerprint, foldProfile, emptyProfile, profileTag, MAX_AVATAR } from '../src/profile.js';
import { PchatClient, Key } from '../src/index.js';
import { encodeMessage, decodeMessage, makeFrames, hex } from '../src/frame.js';

// Headers only: enough for the type and size checks.
export const png = (w, h, size = 100, fill = 7) => {
  const b = new Uint8Array(size).fill(fill);
  b.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const v = new DataView(b.buffer); v.setUint32(16, w); v.setUint32(20, h);
  return b;
};

test('handles are tidied, and invisible or overlong ones refused', () => {
  assert.equal(cleanHandle('  Jane \n Diane '), 'Jane Diane');
  assert.equal(cleanHandle('ja\u200bne\u202e'), 'jane');
  assert.equal(cleanHandle('\u200d \u3164'), '');
  assert.equal(cleanHandle('x'.repeat(33)), null);
  assert.equal(cleanHandle('🌸'.repeat(32)), '🌸'.repeat(32));
});

test('avatars are judged by their bytes', () => {
  assert.equal(avatarType(png(64, 64)), 'image/png');
  assert.equal(avatarType(png(4000, 64)), null);
  assert.equal(avatarType(png(64, 64, MAX_AVATAR + 1)), null);
  assert.equal(avatarType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  // Real 1x1 images: lossy and lossless WebP
  assert.equal(avatarType(Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')), 'image/webp');
  assert.equal(avatarType(Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')), 'image/webp');
});

test('avatar bytes survive the wire format', () => {
  const b = png(64, 64, 300, 0xff); // not valid UTF-8
  assert.deepEqual(decodeMessage(encodeMessage({ type: 'avatar', content: b })).bytes, b);
});

test('newest valid update wins, by chain order before the sender clock', () => {
  const u = (text, height, ts) => ({ type: 'handle', text, height, ts });
  assert.equal(foldProfile(emptyProfile(), [u('old', 5, 999), u('new', 6, 1)]).handle, 'new');
  assert.equal(foldProfile(emptyProfile(), [u('b', 5, 2), u('a', 5, 1)]).handle, 'b');
  assert.equal(foldProfile(emptyProfile(), [u('ok', 5, 1), u('x'.repeat(99), 6, 1)]).handle, 'ok');
  assert.equal(foldProfile(emptyProfile(), [u('ok', 5, 1), u('', 6, 1)]).handle, null);
});

test('only the key itself can set its profile, and pending updates are not kept', async () => {
  const jane = Key.generate(), eve = Key.generate();
  let items = [], asked = [];
  const post = (who, content, height) => {
    const [f] = makeFrames({ tag: profileTag(jane.pubHex), sealed: false, data: encodeMessage({ type: 'handle', ts: 1, content }), maxPayload: 512 });
    return { txid: content, sender: { pubkey: who.pubHex }, frame: hex.encode(f), height };
  };
  const gateway = { tip: async () => ({ height: 500 }), messages: async (_c, _t, from) => { asked.push(from); return items.filter((i) => i.height === null || i.height >= from); } };
  const pc = new PchatClient({ gateway, key: eve });
  const expire = () => { for (const k of pc.known.values()) k.at = 0; };
  items = [post(jane, 'jane', 10), post(eve, 'not jane', 11)];
  assert.equal((await pc.profile('pchat', jane.pubHex)).handle, 'jane');
  await pc.profile('pchat', jane.pubHex);
  assert.deepEqual(asked, [0], 'cached');
  items.push(post(jane, 'pending', null)); expire();
  assert.equal((await pc.profile('pchat', jane.pubHex)).handle, 'pending');
  assert.deepEqual(asked, [0, 400], 'later reads are incremental');
  items.pop(); expire();
  assert.equal((await pc.profile('pchat', jane.pubHex)).handle, 'jane');
  assert.match(fingerprint(jane.pubHex), /^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
});
