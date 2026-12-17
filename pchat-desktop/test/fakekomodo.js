// An in-memory stand-in for komodod's JSON-RPC, for tests. It decodes the Sapling (v4) transactions the client
// library builds, checks their inputs exist and balance, keeps UTXOs per address, and mines blocks on demand.
// It answers the same RPC calls in the same shapes as komodod, so the real gateway adapter and the desktop's
// local index can both read from it.
import http from 'node:http';
import { sha256 } from '@noble/hashes/sha2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { createBase58check } from '@scure/base';
import { bytesToHex } from '@noble/hashes/utils.js';

const b58c = createBase58check(sha256);
const rev = (b) => Uint8Array.from(b).reverse();
const addrOf = (h160) => b58c.encode(new Uint8Array([0x3c, ...h160]));

function reader(b) {
  let o = 0;
  const r = {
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
  return { type: 'nonstandard', asm: '' };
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
    const sig = ss.subarray(1, 1 + ss[0]); const pub = ss.subarray(2 + ss[0], 2 + ss[0] + ss[1 + ss[0]]);
    vin.push({ txid, vout, scriptSig: { asm: `${bytesToHex(sig.subarray(0, -1))}[ALL] ${bytesToHex(pub)}` }, pub });
  }
  const vout = [];
  for (let i = r.varint(), n = 0; i > 0; i--, n++) {
    const value = Number(r.u64());
    vout.push({ n, satoshis: value, value: value / 1e8, scriptPubKey: describe(r.bytes(r.varint())) });
  }
  return { txid: bytesToHex(rev(sha256(sha256(raw)))), vin, vout };
}

export async function fakeKomodo({ faucetAddress, premine = 100_000_000_000_000, startHeight = 101 } = {}) {
  const blocks = []; // {hash, prev, time, tx: [decoded]}
  const mempool = [];
  const utxos = new Map(); // "txid:vout" -> {address, satoshis, height, txid, outputIndex}
  const txs = new Map();
  const add = (tx, height) => {
    for (const v of tx.vout) if (v.scriptPubKey.address) utxos.set(`${tx.txid}:${v.n}`, { address: v.scriptPubKey.address, satoshis: v.satoshis, height, txid: tx.txid, outputIndex: v.n });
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
      return { hash, previousblockhash: b.prev, time: b.time, tx: b.tx.map(({ vin, ...t }) => ({ ...t, vin: vin.map(({ pub, ...v }) => v) })) };
    },
    getaddressutxos: ([{ addresses }]) => [...utxos.values()].filter((u) => addresses.includes(u.address) && u.height !== null),
    getrawtransaction: ([txid]) => { const t = txs.get(txid); if (!t) throw new Error('No such transaction'); return t; },
    decoderawtransaction: ([hex]) => { const { vin, ...t } = decodeTx(hex); return { ...t, vin: vin.map(({ pub, ...v }) => v) }; },
    sendrawtransaction: ([hex]) => {
      const tx = decodeTx(hex);
      let inSum = 0;
      for (const i of tx.vin) {
        const k = `${i.txid}:${i.vout}`;
        const u = utxos.get(k);
        if (!u) throw new Error(`bad-txns-inputs-missingorspent ${k}`);
        const owner = addrOf(ripemd160(sha256(i.pub)));
        if (owner !== u.address) throw new Error('mandatory-script-verify-flag-failed (wrong key)');
        inSum += u.satoshis;
      }
      const outSum = tx.vout.reduce((s, v) => s + v.satoshis, 0);
      if (outSum > inSum) throw new Error('bad-txns-in-belowout');
      for (const i of tx.vin) utxos.delete(`${i.txid}:${i.vout}`);
      txs.set(tx.txid, tx);
      for (const v of tx.vout) if (v.scriptPubKey.address) utxos.set(`${tx.txid}:${v.n}`, { address: v.scriptPubKey.address, satoshis: v.satoshis, height: blocks.length + 1, txid: tx.txid, outputIndex: v.n });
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
      if (got - amt - 10000 > 0) utxos.set(`${txid}:1`, { address: faucetAddress, satoshis: got - amt - 10000, height: null, txid, outputIndex: 1 });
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
