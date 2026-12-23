// Komodo assetchain (and Komodo mainnet): transparent Sapling (v4) transactions with one OP_RETURN output.
// Signature hash follows ZIP-243. Carried over from v0.1, where the smoke test passed against a live assetchain.
import { sha256 } from '@noble/hashes/sha2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { createBase58check } from '@scure/base';
import { concatBytes, utf8ToBytes, bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

const b58c = createBase58check(sha256);
export const KMD = { p2pkhPrefix: 0x3c, wifPrefix: 0xbc, branchId: 0x76b809bb, versionGroupId: 0x892f2085 };

const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return b; };
const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; };
const varint = (n) => (n < 0xfd ? Uint8Array.of(n) : Uint8Array.of(0xfd, n & 255, n >> 8));
const vbytes = (b) => concatBytes(varint(b.length), b);
const rev = (b) => Uint8Array.from(b).reverse();
const hash160 = (b) => ripemd160(sha256(b));
const push = (b) => concatBytes(Uint8Array.of(b.length), b); // data under 76 bytes
const zero32 = new Uint8Array(32);
const bh = (pers, data) => blake2b(data, { dkLen: 32, personalization: utf8ToBytes(pers) });
const netOf = (desc) => ({ ...KMD, ...(desc?.net || {}) });

export const address = (pub, desc) => b58c.encode(concatBytes(Uint8Array.of(netOf(desc).p2pkhPrefix), hash160(pub)));
export const wif = (priv, desc) => b58c.encode(concatBytes(Uint8Array.of(netOf(desc).wifPrefix), priv, Uint8Array.of(1)));

export const p2pkhScript = (h160) => concatBytes(Uint8Array.of(0x76, 0xa9, 0x14), h160, Uint8Array.of(0x88, 0xac));

// A komodod started with -pubkey pays mining rewards to <pubkey> CHECKSIG, not to an address script.
// getaddressutxos lists both kinds under the same address, so they are told apart by the output script.
const p2pkScript = (pub) => concatBytes(push(pub), Uint8Array.of(0xac));
export const isP2pk = (scriptHex) => /^210[23][0-9a-f]{64}ac$/i.test(scriptHex || '');

export function opReturnScript(payload) {
  const n = payload.length;
  const len = n < 0x4c ? Uint8Array.of(n) : n <= 0xff ? Uint8Array.of(0x4c, n) : Uint8Array.of(0x4d, n & 255, n >> 8);
  return concatBytes(Uint8Array.of(0x6a), len, payload);
}

const outpoint = (i) => concatBytes(rev(hexToBytes(i.txid)), u32(i.vout));

function serialize(tx, net) {
  const vin = tx.inputs.map((i) => concatBytes(outpoint(i), vbytes(i.scriptSig || new Uint8Array(0)), u32(0xffffffff)));
  const vout = tx.outputs.map((o) => concatBytes(u64(o.value), vbytes(o.script)));
  return concatBytes(
    u32(0x80000004), u32(net.versionGroupId),
    varint(vin.length), ...vin, varint(vout.length), ...vout,
    u32(0), u32(tx.expiry), u64(0), varint(0), varint(0), varint(0), // locktime, expiry, valueBalance, no shielded data
  );
}

function sighash(tx, idx, scriptCode, value, net) {
  const prevouts = bh('ZcashPrevoutHash', concatBytes(...tx.inputs.map(outpoint)));
  const seqs = bh('ZcashSequencHash', concatBytes(...tx.inputs.map(() => u32(0xffffffff))));
  const outs = bh('ZcashOutputsHash', concatBytes(...tx.outputs.map((o) => concatBytes(u64(o.value), vbytes(o.script)))));
  const pre = concatBytes(
    u32(0x80000004), u32(net.versionGroupId), prevouts, seqs, outs, zero32, zero32, zero32,
    u32(0), u32(tx.expiry), u64(0), u32(1), // locktime, expiry, valueBalance, SIGHASH_ALL
    outpoint(tx.inputs[idx]), vbytes(scriptCode), u64(value), u32(0xffffffff),
  );
  return blake2b(pre, { dkLen: 32, personalization: concatBytes(utf8ToBytes('ZcashSigHash'), u32(net.branchId)) });
}

function signed(tx, priv, pub, net) {
  tx.inputs.forEach((inp, i) => {
    const code = inp.p2pk ? p2pkScript(pub) : p2pkhScript(hash160(pub));
    const sig = secp256k1.sign(sighash(tx, i, code, inp.value, net), priv, { prehash: false, lowS: true, format: 'der' });
    const s = push(concatBytes(sig, Uint8Array.of(1)));
    inp.scriptSig = inp.p2pk ? s : concatBytes(s, push(pub));
  });
  const raw = serialize(tx, net);
  return { hex: bytesToHex(raw), txid: bytesToHex(rev(sha256(sha256(raw)))), spent: tx.inputs.map(({ txid, vout }) => ({ txid, vout })) };
}

// Readers learn who sent a message from the public key in its first input, and spending a mined coin doesn't
// reveal one there. So messages spend normal outputs only. When those can't cover `count` messages, this moves
// mined coins to a normal output, which the messages can then spend right away. Returns null if not needed.
export function prepareTx({ priv, desc, account, count = 1 }) {
  const net = netOf(desc);
  const fee = desc?.fee ?? 10000;
  const need = fee * count;
  const normal = account.utxos.filter((u) => !u.p2pk).reduce((s, u) => s + u.value, 0);
  if (normal >= need) return null;
  const pub = secp256k1.getPublicKey(priv, true);
  const inputs = [];
  let sum = 0;
  for (const u of account.utxos) {
    if (!u.p2pk) continue;
    inputs.push({ txid: u.txid, vout: u.vout, value: u.value, p2pk: true });
    sum += u.value;
    if (sum >= need + fee) break;
  }
  if (sum < need + fee) return null; // buildTx reports the shortage
  const value = sum - fee;
  const t = signed({ inputs, outputs: [{ value, script: p2pkhScript(hash160(pub)) }], expiry: 0 }, priv, pub, net);
  return { ...t, change: { txid: t.txid, vout: 0, value } };
}

// account: { utxos: [{txid, vout, value, p2pk?}] } from the gateway. One OP_RETURN output plus change.
// Returns { hex, txid, spent: [{txid,vout}], change: {txid,vout,value} | null }.
export function buildTx({ priv, desc, account, payload }) {
  const net = netOf(desc);
  const fee = desc?.fee ?? 10000;
  const pub = secp256k1.getPublicKey(priv, true);
  const mine = p2pkhScript(hash160(pub));
  const picked = [];
  let sum = 0;
  for (const u of account.utxos) {
    if (u.p2pk) continue; // see prepareTx
    picked.push({ txid: u.txid, vout: u.vout, value: u.value });
    sum += u.value;
    if (sum >= fee) break;
  }
  if (sum < fee) throw Object.assign(new Error('Not enough coins on this chain'), { code: 'FUNDS' });
  const outputs = [{ value: 0, script: opReturnScript(payload) }];
  const change = sum - fee;
  if (change >= 546) outputs.push({ value: change, script: mine });
  const t = signed({ inputs: picked, outputs, expiry: 0 }, priv, pub, net);
  return { ...t, change: change >= 546 ? { txid: t.txid, vout: 1, value: change } : null };
}
