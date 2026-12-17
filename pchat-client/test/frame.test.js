import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFrames, parseFrame, assemble, encodeMessage, decodeMessage, hex, HEADER } from '../src/frame.js';
import { publicTag, privateTag, privateTags, windowOf, newRoomKey } from '../src/tags.js';
import { seal, open } from '../src/seal.js';

const TAG = 'a1b2c3d4e5f60718';

test('messages round trip with and without a ref', () => {
  const m = decodeMessage(encodeMessage({ type: 'text', ts: 1700000000, content: 'héllo' }));
  assert.deepEqual(m, { type: 'text', ts: 1700000000, ref: null, text: 'héllo' });
  const ref = 'ab'.repeat(32);
  const e = decodeMessage(encodeMessage({ type: 'edit', ts: 5, ref, content: 'fixed' }));
  assert.equal(e.ref, ref);
  assert.equal(e.type, 'edit');
});

test('a short message fits one 80-byte Bitcoin OP_RETURN', () => {
  const data = encodeMessage({ content: 'hello from pchat, this fits in one frame' });
  const [f] = makeFrames({ tag: TAG, sealed: false, data, maxPayload: 80 });
  assert.ok(f.length <= 80);
  const p = parseFrame(f);
  assert.equal(p.tag, TAG);
  assert.equal(p.chunk, null);
  assert.equal(decodeMessage(p.data).text, 'hello from pchat, this fits in one frame');
});

test('long messages chunk under the limit and reassemble in any order', () => {
  const text = 'x'.repeat(1000);
  const frames = makeFrames({ tag: TAG, sealed: false, data: encodeMessage({ content: text }), maxPayload: 80 });
  assert.ok(frames.length > 10 && frames.every((f) => f.length <= 80));
  const items = frames.map((f, i) => ({ txid: String(i).padStart(64, '0'), sender: { pubkey: 'k' }, frame: parseFrame(f) }));
  const shuffled = [items[3], ...items.filter((_, i) => i !== 3)];
  const out = assemble(shuffled);
  assert.equal(out.length, 1);
  assert.equal(out[0].txid, items[0].txid); // id is the first chunk's txid
  assert.equal(decodeMessage(out[0].data).text, text);
});

test('chunks from different senders do not mix', () => {
  const f = makeFrames({ tag: TAG, sealed: false, data: encodeMessage({ content: 'y'.repeat(200) }), maxPayload: 80, gid: '00000001' });
  const a = f.map((x, i) => ({ txid: 'a' + i, sender: { pubkey: 'A' }, frame: parseFrame(x) }));
  const b = f.map((x, i) => ({ txid: 'b' + i, sender: { pubkey: 'B' }, frame: parseFrame(x) }));
  const out = assemble([a[0], b[0], ...a.slice(1), b[1]]);
  assert.equal(out.length, 1);
  assert.equal(out[0].txid, 'a0');
});

test('non-pchat data is ignored', () => {
  assert.equal(parseFrame(Uint8Array.of(1, 2, 3)), null);
  assert.equal(parseFrame(new Uint8Array(HEADER)), null);
});

test('private tags rotate per window and differ per chain and epoch', () => {
  const k = newRoomKey();
  assert.equal(windowOf(719, 360), 1);
  const t1 = privateTag(k, 1, 'pchat', 1);
  assert.equal(t1, privateTag(k, 1, 'pchat', 1));
  assert.notEqual(t1, privateTag(k, 1, 'pchat', 2));
  assert.notEqual(t1, privateTag(k, 1, 'eth-sepolia', 1));
  assert.notEqual(t1, privateTag(k, 2, 'pchat', 1));
  assert.notEqual(t1, publicTag('room'));
  const m = privateTags([{ key: k, epoch: 1 }], 'pchat', 360, 0, 720);
  assert.equal(m.size, 4); // windows 0,1,2 plus one spare
  assert.equal(m.get(t1).window, 1);
});

test('sealed data opens only with the right key, epoch and tag', () => {
  const k = newRoomKey();
  const s = seal(k, 1, TAG, encodeMessage({ content: 'secret' }));
  assert.equal(decodeMessage(open(k, 1, TAG, s)).text, 'secret');
  assert.equal(open(k, 2, TAG, s), null);
  assert.equal(open(newRoomKey(), 1, TAG, s), null);
  assert.equal(open(k, 1, 'ffffffffffffffff', s), null);
  s[30] ^= 1;
  assert.equal(open(k, 1, TAG, s), null);
});

test('a sealed one-line message fits two Bitcoin frames', () => {
  const k = newRoomKey();
  const data = seal(k, 1, TAG, encodeMessage({ content: 'hi there' }));
  assert.ok(makeFrames({ tag: TAG, sealed: true, data, maxPayload: 80 }).length <= 2);
  assert.equal(makeFrames({ tag: TAG, sealed: true, data, maxPayload: 512 }).length, 1);
  assert.equal(hex.encode(hex.decode('00ff')), '00ff');
});
