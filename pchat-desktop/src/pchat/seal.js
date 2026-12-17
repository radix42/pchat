// XChaCha20-Poly1305 for private rooms. Sealed data = nonce(24) || ciphertext+tag(16).
// The frame's version byte and room tag are authenticated (AAD), so a sealed message can't be moved to another tag.
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sealKey } from './tags.js';
import { hex, VERSION, SEALED } from './frame.js';

const aad = (tag) => new Uint8Array([(VERSION << 4) | SEALED, ...hex.decode(tag)]);

export function seal(roomKey, epoch, tag, data) {
  const nonce = crypto.getRandomValues(new Uint8Array(24)); // React Native needs a getRandomValues polyfill
  const ct = xchacha20poly1305(sealKey(roomKey, epoch), nonce, aad(tag)).encrypt(data);
  return new Uint8Array([...nonce, ...ct]);
}

// Returns the plaintext, or null if the key is wrong or the data was altered.
export function open(roomKey, epoch, tag, sealed) {
  if (sealed.length < 40) return null;
  try {
    return xchacha20poly1305(sealKey(roomKey, epoch), sealed.subarray(0, 24), aad(tag)).decrypt(sealed.subarray(24));
  } catch {
    return null;
  }
}
