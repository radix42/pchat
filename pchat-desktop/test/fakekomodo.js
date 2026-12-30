// An in-memory stand-in for komodod's JSON-RPC, for tests. It decodes the Sapling (v4) transactions the client
// library builds, checks their inputs exist and balance, keeps UTXOs per address, and mines blocks on demand.
// It answers the same RPC calls in the same shapes as komodod, so the real gateway adapter and the desktop's
// local index can both read from it.
import http from 'node:http';
import { sha256 } from '@noble/hashes/sha2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { createBase58check } from '@scure/base';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';

const b58c = createBase58check(sha256);
const rev = (b) => Uint8Array.from(b).reverse();
const addrOf = (h160) => b58c.encode(new Uint8Array([0x3c, ...h160]));

function reader(b) {
  let o = 0;
  const r = {
    pos: () => o,
    bytes: (n) => { const x = b.subarray(o, o + n); o += n; return x; },
    u32: () => { const x = new DataView(b.buffer, b.byteOffset + o).getUint32(0, true); o += 4; return x; },
    u64: () => { const x = new DataView(b.buffer, b.byteOffset + o).getBigUint64(0, true); o += 8; return x; },
    varint: () => { const f = b[o++]; if (f < 0xfd) return f; if (f === 0xfd) { const x = b[o] | (b[o + 1] << 8); o += 2; return x; } throw new Error('big varint'); },
  };
  return r;
}

// Script -> komodod-style asm and type.
function describe(script) {
  if (script[0] === 0x6a) {
    let o = 1, n = script[o++];
    if (n === 0x4c) n = script[o++]; else if (n === 0x4d) { n = script[o] | (script[o + 1] << 8); o += 2; }
    return { type: 'nulldata', asm: 'OP_RETURN ' + bytesToHex(script.subarray(o, o + n)) };
  }
  if (script.length === 25 && script[0] === 0x76 && script[1] === 0xa9) {
    return { type: 'pubkeyhash', asm: 'OP_DUP OP_HASH160 ...', address: addrOf(script.subarray(3, 23)) };
  }
  if (script.length === 35 && script[0] === 33 && script[34] === 0xac) {
    return { type: 'pubkey', asm: `${bytesToHex(script.subarray(1, 34))} OP_CHECKSIG`, address: addrOf(ripemd160(sha256(script.subarray(1, 34)))) };
  }
  return { type: 'nonstandard', asm: '' };
}

// ZIP-243 SIGHASH_ALL for a transparent v4 transaction, written separately from the app's own signer.
function sighash(d, n, scriptCode, value) {
  const pers = (p, ...parts) => blake2b(Buffer.concat(parts), { dkLen: 32, personalization: p });
  const le = (v, size) => { const b = Buffer.alloc(size); size === 8 ? b.writeBigUInt64LE(BigInt(v)) : b.writeUInt32LE(v); return b; };
  const outpoint = (i) => Buffer.concat([rev(hexToBytes(i.txid)), le(i.vout, 4)]);
  const seq = le(0xffffffff, 4), zero = Buffer.alloc(32), ascii = (s) => Buffer.from(s);
  return pers(Buffer.concat([ascii('ZcashSigHash'), le(0x76b809bb, 4)]),
    le(0x80000004, 4), le(0x892f2085, 4),
    pers(ascii('ZcashPrevoutHash'), ...d.vin.map(outpoint)), pers(ascii('ZcashSequencHash'), ...d.vin.map(() => seq)), pers(ascii('ZcashOutputsHash'), d.rawOutputs),
    zero, zero, zero, le(0, 4), le(0, 4), le(0, 8), le(1, 4),
    outpoint(d.vin[n]), Uint8Array.of(scriptCode.length), scriptCode, le(value, 8), seq);
}

// Runs scriptSig + scriptPubKey the way komodod would, for the two output types pchat meets.
function scriptOk(d, n, u) {
  const { pushes } = d.vin[n];
  const script = hexToBytes(u.script);
  const stack = [...pushes];
  let pub;
  if (script.length === 35) pub = script.subarray(1, 34); // <pubkey> CHECKSIG
  else { pub = stack.pop(); if (!pub || bytesToHex(ripemd160(sha256(pub))) !== u.script.slice(6, 46)) return false; }
  const sig = stack.pop();
  if (!sig || sig.at(-1) !== 1) return false;
  try { return secp256k1.verify(sig.subarray(0, -1), sighash(d, n, script, u.satoshis), pub, { prehash: false, format: 'der' }); } catch { return false; }
}

export function decodeTx(hex) {
  const raw = Uint8Array.from(Buffer.from(hex, 'hex'));
  const r = reader(raw);
  if (r.u32() !== 0x80000004) throw new Error('not a v4 transaction');
  r.u32();
  const vin = [];
  for (let i = r.varint(); i > 0; i--) {
    const txid = bytesToHex(rev(r.bytes(32))), vout = r.u32();
    const ss = r.bytes(r.varint()); r.u32();
    const pushes = [];
    for (let o = 0; o < ss.length; o += 1 + ss[o]) pushes.push(ss.subarray(o + 1, o + 1 + ss[o]));
    vin.push({ txid, vout, scriptSig: { asm: pushes.map((p, k) => (k === 0 ? `${bytesToHex(p.subarray(0, -1))}[ALL]` : bytesToHex(p))).join(' ') }, pushes });
  }
  const vout = [];
  const count = r.varint(), outStart = r.pos();
  for (let n = 0; n < count; n++) {
    const value = Number(r.u64());
    const script = r.bytes(r.varint());
    vout.push({ n, satoshis: value, value: value / 1e8, scriptPubKey: { ...describe(script), hex: bytesToHex(script) } });
  }
  return { txid: bytesToHex(rev(sha256(sha256(raw)))), vin, vout, rawOutputs: raw.subarray(outStart, r.pos()) };
}

export async function fakeKomodo({ faucetAddress, premine = 100_000_000_000_000, startHeight = 101 } = {}) {
  const blocks = []; // {hash, prev, time, tx: [decoded]}
  const mempool = [];
  const utxos = new Map(); // "txid:vout" -> {address, satoshis, height, txid, outputIndex}
  const txs = new Map();
  const p2pkh = (address) => `76a914${bytesToHex(b58c.decode(address).subarray(1))}88ac`;
  const add = (tx, height) => {
    for (const v of tx.vout) if (v.scriptPubKey.address) utxos.set(`${tx.txid}:${v.n}`, { address: v.scriptPubKey.address, script: v.scriptPubKey.hex || p2pkh(v.scriptPubKey.address), satoshis: v.satoshis, height, txid: tx.txid, outputIndex: v.n });
  };
  const m = {
    blocks, mempool, utxos,
    mine(n = 1) {
      for (let i = 0; i < n; i++) {
        const h = blocks.length + 1;
        const tx = mempool.splice(0);
        for (const t of tx) for (const u of utxos.values()) if (u.txid === t.txid) u.height = h;
        blocks.push({ hash: bytesToHex(crypto.getRandomValues(new Uint8Array(32))), prev: blocks.at(-1)?.hash, time: 1700000000 + h * 10, tx });
      }
    },
    // One block whose reward goes to `pubHex`. Like komodod started with -pubkey, it pays <pubkey> CHECKSIG, not an address script.
    reward(pubHex, satoshis = 1e8) {
      m.mine(1);
      const script = `21${pubHex}ac`;
      const tx = { txid: bytesToHex(crypto.getRandomValues(new Uint8Array(32))), vin: [{ coinbase: '03' }], vout: [{ n: 0, satoshis, value: satoshis / 1e8, scriptPubKey: { ...describe(hexToBytes(script)), hex: script } }] };
      txs.set(tx.txid, tx); add(tx, blocks.length); blocks.at(-1).tx.unshift(tx);
      return tx.txid;
    },
    pay(address, satoshis) {
      const tx = { txid: bytesToHex(crypto.getRandomValues(new Uint8Array(32))), vin: [{ coinbase: false, scriptSig: { asm: '' } }], vout: [{ n: 0, satoshis, value: satoshis / 1e8, scriptPubKey: { type: 'pubkeyhash', address } }] };
      txs.set(tx.txid, tx); add(tx, null); mempool.push(tx);
      return tx.txid;
    },
  };
  m.mine(startHeight - 1);
  if (faucetAddress) { m.pay(faucetAddress, premine); m.mine(1); }

  const methods = {
    getblockcount: () => blocks.length,
    getinfo: () => ({ blocks: blocks.length, longestchain: blocks.length, connections: 2 }),
    getmininginfo: () => ({ generate: true }),
    setgenerate: () => null,
    importprivkey: () => null,
    getblockhash: ([h]) => { if (!blocks[h - 1]) throw new Error('Block height out of range'); return blocks[h - 1].hash; },
    getblock: ([hash]) => {
      const b = blocks.find((x) => x.hash === hash);
      if (!b) throw new Error('Block not found');
      return { hash, previousblockhash: b.prev, time: b.time, tx: b.tx.map(({ vin, rawOutputs, ...t }) => ({ ...t, vin: vin.map(({ pushes, ...v }) => v) })) };
    },
    getaddressutxos: ([{ addresses }]) => [...utxos.values()].filter((u) => addresses.includes(u.address) && u.height !== null && u.height <= blocks.length).sort((a, b) => a.height - b.height),
    getrawtransaction: ([txid]) => { const t = txs.get(txid); if (!t) throw new Error('No such transaction'); return t; },
    decoderawtransaction: ([hex]) => { const { vin, rawOutputs, ...t } = decodeTx(hex); return { ...t, vin: vin.map(({ pushes, ...v }) => v) }; },
    sendrawtransaction: ([hex]) => {
      const tx = decodeTx(hex);
      // komodod's default relay limit for asset chains: 208 bytes of script, so 205 bytes of data.
      if (tx.vout.some((v) => v.scriptPubKey.type === 'nulldata' && v.scriptPubKey.hex.length / 2 > 208)) throw new Error('64: scriptpubkey');
      let inSum = 0;
      for (const [n, i] of tx.vin.entries()) {
        const k = `${i.txid}:${i.vout}`;
        const u = utxos.get(k);
        if (!u) throw new Error(`bad-txns-inputs-missingorspent ${k}`);
        if (txs.get(i.txid)?.vin[0]?.coinbase && blocks.length + 1 - u.height < 100) throw new Error('bad-txns-premature-spend-of-coinbase');
        if (!scriptOk(tx, n, u)) throw new Error('16: mandatory-script-verify-flag-failed (Script evaluated without error but finished with a false/empty top stack element)');
        inSum += u.satoshis;
      }
      const outSum = tx.vout.reduce((s, v) => s + v.satoshis, 0);
      if (outSum > inSum) throw new Error('bad-txns-in-belowout');
      for (const i of tx.vin) utxos.delete(`${i.txid}:${i.vout}`);
      txs.set(tx.txid, tx);
      for (const v of tx.vout) if (v.scriptPubKey.address) utxos.set(`${tx.txid}:${v.n}`, { address: v.scriptPubKey.address, script: v.scriptPubKey.hex, satoshis: v.satoshis, height: blocks.length + 1, txid: tx.txid, outputIndex: v.n });
      mempool.push(tx);
      return tx.txid;
    },
    // The faucet wallet holds faucetAddress's coins, like komodod after importprivkey.
    sendtoaddress: ([address, coins]) => {
      const amt = Math.round(coins * 1e8);
      const mine = [...utxos.entries()].filter(([, u]) => u.address === faucetAddress); // a wallet may spend its own unconfirmed change
      if (mine.reduce((s, [, u]) => s + u.satoshis, 0) < amt + 10000) throw new Error('Insufficient funds');
      let got = 0;
      for (const [k, u] of mine) { if (got >= amt + 10000) break; got += u.satoshis; utxos.delete(k); }
      const txid = m.pay(address, amt);
      if (got - amt - 10000 > 0) utxos.set(`${txid}:1`, { address: faucetAddress, script: p2pkh(faucetAddress), satoshis: got - amt - 10000, height: null, txid, outputIndex: 1 });
      return txid;
    },
    stop: () => 'stopping',
  };
  m.rpc = async (method, params = []) => {
    if (!methods[method]) throw new Error(`Method not found: ${method}`);
    return methods[method](params);
  };
  const server = http.createServer((req, res) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', async () => {
      const { id, method, params } = JSON.parse(d);
      let out;
      try { out = { id, result: await m.rpc(method, params), error: null }; }
      catch (e) { out = { id, result: null, error: { code: -1, message: e.message } }; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  m.port = server.address().port;
  m.close = () => server.close();
  return m;
}
