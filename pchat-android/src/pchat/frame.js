// pchat wire format v2: a compact binary frame per transaction, small enough for Bitcoin's 80-byte OP_RETURN.
//
// Frame (one per transaction, in OP_RETURN or Ethereum calldata):
//   'p' 'c'      2 bytes   magic, so pchat data can be picked out of a public chain
//   V            1 byte    0x20 | flags  (version 2 in the high nibble; bit0 sealed, bit1 chunked)
//   tag          8 bytes   room tag: fixed for public rooms, rotating for private rooms (see tags.js)
//   [gid i n]    6 bytes   only when chunked: 4-byte group id, chunk index, chunk count
//   data         rest      the message, or a slice of it
//
// Message (the reassembled data; for private rooms this is sealed, so type, time and ref are hidden too):
//   T            1 byte    type in the low 7 bits; 0x80 set when a ref follows
//   ts           4 bytes   sender's clock, unix seconds, big-endian (display only)
//   [ref]        32 bytes  txid this message replies to, edits or hides
//   content      rest      UTF-8 text (or a media reference); image bytes for an avatar
//
// handle and avatar messages go under a key's profile tag, never a room's (see profile.js).

export const MAGIC = Uint8Array.of(0x70, 0x63);
export const VERSION = 2;
export const SEALED = 1;
export const CHUNKED = 2;
export const HEADER = 11;
export const CHUNK_HEADER = HEADER + 6;
export const TYPES = ['text', 'reply', 'edit', 'hide', 'media', 'key', 'handle', 'avatar'];

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const hexOf = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const bytesOf = (h) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16));

export function isFrame(b) {
  return b && b.length >= HEADER && b[0] === MAGIC[0] && b[1] === MAGIC[1] && b[2] >> 4 === VERSION;
}

export function parseFrame(b) {
  if (!isFrame(b)) return null;
  const flags = b[2] & 0x0f;
  const tag = hexOf(b.subarray(3, 11));
  if (!(flags & CHUNKED)) return { flags, tag, chunk: null, data: b.subarray(HEADER) };
  if (b.length < CHUNK_HEADER) return null;
  const chunk = { gid: hexOf(b.subarray(11, 15)), i: b[15], n: b[16] };
  if (!chunk.n || chunk.i >= chunk.n) return null;
  return { flags, tag, chunk, data: b.subarray(CHUNK_HEADER) };
}

// Splits one message's data into frames no longer than maxPayload bytes each.
export function makeFrames({ tag, sealed, data, maxPayload, gid }) {
  const tagBytes = typeof tag === 'string' ? bytesOf(tag) : tag;
  if (tagBytes.length !== 8) throw new Error('tag must be 8 bytes');
  const head = (flags) => new Uint8Array([...MAGIC, (VERSION << 4) | flags, ...tagBytes]);
  const base = sealed ? SEALED : 0;
  if (HEADER + data.length <= maxPayload) return [new Uint8Array([...head(base), ...data])];
  const per = maxPayload - CHUNK_HEADER;
  if (per < 8) throw new Error(`maxPayload ${maxPayload} is too small for chunking`);
  const n = Math.ceil(data.length / per);
  if (n > 255) throw new Error('Message too long for this chain');
  const g = gid ? (typeof gid === 'string' ? bytesOf(gid) : gid) : crypto.getRandomValues(new Uint8Array(4));
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(new Uint8Array([...head(base | CHUNKED), ...g, i, n, ...data.subarray(i * per, (i + 1) * per)]));
  }
  return out;
}

export function encodeMessage({ type = 'text', ts = Math.floor(Date.now() / 1000), ref = null, content = '' }) {
  const t = TYPES.indexOf(type);
  if (t < 0) throw new Error(`Unknown message type ${type}`);
  const body = typeof content === 'string' ? enc.encode(content) : content;
  const refBytes = ref ? bytesOf(ref) : null;
  if (refBytes && refBytes.length !== 32) throw new Error('ref must be a 32-byte txid');
  const head = new Uint8Array(5);
  head[0] = t | (refBytes ? 0x80 : 0);
  new DataView(head.buffer).setUint32(1, ts >>> 0, false);
  return new Uint8Array([...head, ...(refBytes || []), ...body]);
}

export function decodeMessage(b) {
  if (!b || b.length < 5) return null;
  const type = TYPES[b[0] & 0x7f];
  if (!type) return null;
  const ts = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(1, false);
  let o = 5, ref = null;
  if (b[0] & 0x80) {
    if (b.length < 37) return null;
    ref = hexOf(b.subarray(5, 37));
    o = 37;
  }
  if (type === 'avatar') return { type, ts, ref, text: '', bytes: b.slice(o) };
  let text;
  try { text = dec.decode(b.subarray(o)); } catch { return null; }
  return { type, ts, ref, text };
}

// Reassembles chunked frames. items: [{txid, sender, frame:{flags,tag,chunk,data}, ...}] in chain order.
// Returns whole messages ({...firstChunkItem, data}); `pending` carries incomplete groups between calls.
export function assemble(items, pending = new Map()) {
  const out = [];
  for (const it of items) {
    const f = it.frame;
    if (!f.chunk) { out.push({ ...it, flags: f.flags, tag: f.tag, data: f.data }); continue; }
    const key = `${it.sender?.pubkey || it.sender?.address}:${f.tag}:${f.chunk.gid}`;
    const g = pending.get(key) || { parts: [], n: f.chunk.n };
    if (g.parts[f.chunk.i]) continue; // duplicate (e.g. pending copy, then the confirmed one)
    g.parts[f.chunk.i] = it;
    pending.set(key, g);
    if (g.parts.filter(Boolean).length !== g.n) continue;
    pending.delete(key);
    const first = g.parts[0];
    const data = new Uint8Array(g.parts.reduce((s, p) => s + p.frame.data.length, 0));
    let o = 0;
    for (const p of g.parts) { data.set(p.frame.data, o); o += p.frame.data.length; }
    // Placed where the last chunk landed; the message id is the first chunk's txid.
    out.push({ ...it, txid: first.txid, flags: f.flags, tag: f.tag, data });
  }
  return out;
}

export const hex = { encode: hexOf, decode: bytesOf };
