# pchat client library (v0.2, multi-chain)

Shared JavaScript library for the pchat apps. All secrets stay on the device: the user's key, signing, and
private-room keys. The gateway only sees signed transactions, rotating tags and sealed bytes.

```js
import { PchatClient, Key } from 'pchat-client';

const key = Key.generate();                          // back up key.toMnemonic() securely
const pc = new PchatClient({ gateway: 'https://gateway.example', key, store });

await pc.chains();                                   // pchat, btc-testnet4, eth-sepolia (whatever the gateway serves)
const room = await pc.createRoom('general', { chain: 'pchat' });                  // public, listed in the directory
const team = await pc.createRoom('team', { type: 'private', chain: 'pchat' });   // never registered anywhere
await pc.send(room.id, 'hello');
const messages = await pc.history(room.id);          // decrypted, edits applied, hides marked, pending flagged
const stop = pc.subscribe(team.id, (m) => console.log(m));

const link = await pc.createInvite(team.id);          // single use; room id, name and key ride in the #fragment
await otherClient.redeemInvite(link);
```

`store` is any object with `get(key)` and `set(key, value)` (sync or async). It holds joined rooms, including
private room keys, so back it with the Keychain/Keystore (mobile) or OS credential store (desktop).
The default is an in-memory Map.

## How messages are stored

- **One identity everywhere.** The user's secp256k1 key gives an `R...` address on the asset chain, `tb1q...` on
  Bitcoin testnet4 and `0x...` on Sepolia. Messages show the sender's public key, the same on every chain.
- **Binary frames (wire format v2)** replace the JSON envelope, so a short message fits Bitcoin's 80-byte
  `OP_RETURN`. Each frame has a 2-byte magic, version and flags, the 8-byte room tag, and chunk info when a
  message is split across transactions. See `src/frame.js`.
- **Tags.** Public rooms use a fixed tag from the room id. Private rooms use `HMAC(tagKey, chain || window)`,
  which changes every `window` blocks, and their type, time, reply reference and text are all sealed with
  XChaCha20-Poly1305. Tag and sealing keys are derived from the room key with HKDF.

## Modules

| File | Job |
| --- | --- |
| `keys.js` | Identity key, per-chain addresses, 24-word recovery phrase |
| `frame.js` | Wire format: frames, chunking, reassembly, message encoding |
| `tags.js` | Public and rotating private tags, key derivation |
| `seal.js` | Encryption for private rooms |
| `chains/komodo.js` | Asset chain transactions (Sapling v4, ZIP-243) |
| `chains/bitcoin.js` | Bitcoin P2WPKH transactions (@scure/btc-signer) |
| `chains/ethereum.js` | Ethereum EIP-1559 transactions to the inbox (micro-eth-signer) |
| `gateway.js` | HTTP and WebSocket client for the gateway |
| `client.js` | `PchatClient`: rooms, invites, send, history, subscribe |

`npm test` runs the unit tests. `node scripts/smoke.js` checks a live gateway (set `GATEWAY` and `CHAIN`).

## Before relying on it

- **The wire format changed.** v0.1 messages (JSON) are not readable by v0.2 and vice versa.
- **bjson:** frames now use a fixed binary layout rather than bjson, because even a binary JSON encoding's
  field names don't fit in 80 bytes. Swap it back in `frame.js` if you'd rather, at the cost of more chunks.
- **Random numbers:** React Native needs a `crypto.getRandomValues` polyfill.
- **Key rotation:** rooms hold a list of epoch keys and readers try all of them, but there's no flow yet to
  issue a new key when someone is removed.

## Contact

Jane Diane Mercer, Mercer Heavy Industries

- Email: [jane@stuff.gay](mailto:jane@stuff.gay)
- Telegram, WhatsApp or SMS: +1-520-261-9968
- Mail: 1300 K Street, 2nd Floor, Modesto, CA 95354
- Facebook: https://facebook.com/MercerHeavy

When you get in touch, please introduce yourself and say where you found this contact info
(for example, "Hi, I'm Jack, I saw the pchat README").
