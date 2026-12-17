// Room tags and per-epoch keys.
//
// Public room:  tag = first 8 bytes of SHA-256("pchat/public/" + roomId). Fixed; anyone can follow the room.
// Private room: tag = first 8 bytes of HMAC-SHA256(tagKey(epoch), chainId || window), window = floor(height / W).
//               It changes every W blocks, so outsiders can't link one window's messages to the next.
//               The sender uses the chain tip when sending; readers look up the windows they need plus a spare one.
// Keys are derived from the room key with HKDF, so the tag key never doubles as the encryption key.
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hex } from './frame.js';

const enc = new TextEncoder();
const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, false); return b; };
const keyBytes = (k) => (typeof k === 'string' ? hex.decode(k) : k);

export const newRoomKey = () => hex.encode(crypto.getRandomValues(new Uint8Array(32)));
export const newRoomId = () => hex.encode(crypto.getRandomValues(new Uint8Array(8)));

export const sealKey = (roomKey, epoch) => hkdf(sha256, keyBytes(roomKey), undefined, enc.encode(`pchat/seal/${epoch}`), 32);
export const tagKey = (roomKey, epoch) => hkdf(sha256, keyBytes(roomKey), undefined, enc.encode(`pchat/tag/${epoch}`), 32);

export const windowOf = (height, w) => Math.floor(Math.max(0, height) / w);

export const publicTag = (roomId) => hex.encode(sha256(enc.encode(`pchat/public/${roomId}`)).subarray(0, 8));

export function privateTag(roomKey, epoch, chainId, window) {
  const mac = hmac(sha256, tagKey(roomKey, epoch), new Uint8Array([...enc.encode(chainId), ...u32(window)]));
  return hex.encode(mac.subarray(0, 8));
}

// All tags a private room may have used between two heights, for every epoch key the reader holds.
// Returns Map(tag -> {epoch, window}) so a reader knows which key opens a message.
export function privateTags(keys, chainId, w, fromHeight, toHeight) {
  const out = new Map();
  const a = windowOf(fromHeight, w), b = windowOf(toHeight, w) + 1; // +1: messages sent near a boundary land late
  for (const { key, epoch } of keys) {
    for (let win = a; win <= b; win++) out.set(privateTag(key, epoch, chainId, win), { epoch, window: win });
  }
  return out;
}
