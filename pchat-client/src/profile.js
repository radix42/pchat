// Profiles: a handle and a small avatar that the owner of a key publishes as signed transactions.
//
// Each key has one fixed tag, the first 8 bytes of SHA-256("pchat/profile/" + public key), so any client can
// ask for a profile without a registry. Anyone can post under that tag, so only transactions signed by the key
// itself count. The newest valid handle and the newest valid avatar win, by chain order; empty content clears one.
// Handles are not unique: apps show fingerprint(pubkey) beside them.
import { sha256 } from '@noble/hashes/sha2.js';
import { base64 } from '@scure/base';
import { hex } from './frame.js';

export const MAX_HANDLE = 32; // characters
export const MAX_AVATAR = 4096; // bytes
export const MAX_AVATAR_SIDE = 128; // pixels; the apps publish 64x64

const PUBKEY_RE = /^0[23][0-9a-f]{64}$/;
export const isPubkey = (p) => typeof p === 'string' && PUBKEY_RE.test(p);

export const profileTag = (pubHex) => hex.encode(sha256(new TextEncoder().encode(`pchat/profile/${pubHex}`)).subarray(0, 8));

// Twelve hex digits of the key (after its 02/03 prefix), e.g. "a1b2-c3d4-e5f6". Shorter ones are easy to imitate.
export const fingerprint = (pubHex) => (isPubkey(pubHex) ? pubHex.slice(2, 14).match(/.{4}/g).join('-') : String(pubHex || '?').slice(0, 12));

// Control, direction-changing and invisible characters, which could make one handle pass for another.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0\ufff9-\ufffb]/g;

// Tidied handle, '' if there is nothing visible in it, or null if it is too long.
export function cleanHandle(s) {
  const t = String(s ?? '').normalize('NFC').replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  if (!t.replace(/[\u200d\ufe0e\ufe0f ]/g, '')) return ''; // only emoji joiners left
  return [...t].length > MAX_HANDLE ? null : t;
}

const ascii = (b, o, s) => [...s].every((c, i) => b[o + i] === c.charCodeAt(0));

// The media type of an acceptable avatar (small, still WebP or PNG), judged from its bytes; otherwise null.
export function avatarType(b) {
  if (!b || b.length < 30 || b.length > MAX_AVATAR) return null;
  let w = 0, h = 0, type = null;
  if (b[0] === 0x89 && ascii(b, 1, 'PNG\r\n\x1a\n') && ascii(b, 12, 'IHDR')) {
    type = 'image/png';
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    w = v.getUint32(16); h = v.getUint32(20);
  } else if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) {
    type = 'image/webp';
    if (ascii(b, 12, 'VP8 ')) {
      w = (b[26] | (b[27] << 8)) & 0x3fff; h = (b[28] | (b[29] << 8)) & 0x3fff;
    } else if (ascii(b, 12, 'VP8L')) {
      w = 1 + (b[21] | ((b[22] & 0x3f) << 8)); h = 1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 0x0f) << 10));
    } else if (ascii(b, 12, 'VP8X') && !(b[20] & 2)) { // bit 1: animated
      w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16)); h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
    }
  }
  return type && w > 0 && h > 0 && w <= MAX_AVATAR_SIDE && h <= MAX_AVATAR_SIDE ? type : null;
}

export const avatarUrl = (b) => `data:${avatarType(b)};base64,${base64.encode(b)}`;
export const avatarBytes = (b64) => base64.decode(b64);

// Applies decoded updates, oldest first, to { handle, avatar, at }. Invalid ones are skipped.
// updates: [{ type, text, bytes, height, ts }]; height is null while pending. In one block the sender's clock decides.
export function foldProfile(base, updates) {
  const p = { ...base, at: { ...base.at } };
  const newer = (u, at) => !at || (u.height ?? Infinity) > at[0] || ((u.height ?? Infinity) === at[0] && u.ts >= at[1]);
  for (const u of updates) {
    let value;
    if (u.type === 'handle') value = u.text === '' ? null : cleanHandle(u.text) || undefined;
    else if (u.type === 'avatar') value = !u.bytes.length ? null : avatarType(u.bytes) ? avatarUrl(u.bytes) : undefined;
    if (value === undefined || !newer(u, p.at[u.type])) continue;
    p[u.type] = value;
    p.at[u.type] = [u.height ?? Infinity, u.ts];
  }
  return p;
}
export const emptyProfile = () => ({ handle: null, avatar: null, at: {} });
