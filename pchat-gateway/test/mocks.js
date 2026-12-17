// In-process stand-ins for an Esplora API and an Ethereum JSON-RPC node, so the gateway and client can be
// tested end to end without network access. They keep balances and mine blocks on demand.
import http from 'node:http';
import * as btc from '@scure/btc-signer';
import { Transaction } from 'micro-eth-signer';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { txidOf } from '../src/chains/bitcoin.js';

const rev = (b) => Uint8Array.from(b).reverse();
const listen = (handler) => new Promise((ok) => {
  const s = http.createServer(handler).listen(0, '127.0.0.1', () => ok(s));
});
const body = (req) => new Promise((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d)); });

export async function mockEsplora(net = btc.TEST_NETWORK) {
  const blocks = []; // {hash, raw}
  const mempool = []; // raw tx bytes
  const utxos = new Map(); // address -> [{txid, vout, value}]
  let nonce = 0;
  const credit = (address, u) => utxos.set(address, [...(utxos.get(address) || []), u]);
  const m = {
    blocks, mempool, utxos,
    fund(address, value) { credit(address, { txid: bytesToHex(crypto.getRandomValues(new Uint8Array(32))), vout: 0, value }); },
    mine(n = 1) {
      for (let i = 0; i < n; i++) {
        const prev = blocks.length ? blocks[blocks.length - 1].hash : '00'.repeat(32);
        const header = new Uint8Array(80);
        header.set(rev(Buffer.from(prev, 'hex')), 4);
        const dv = new DataView(header.buffer);
        dv.setUint32(68, 1700000000 + blocks.length * 600, true);
        dv.setUint32(76, ++nonce, true);
        const txs = mempool.splice(0);
        const raw = new Uint8Array([...header, txs.length, ...txs.flatMap((t) => [...t])]);
        blocks.push({ hash: bytesToHex(rev(sha256(sha256(header)))), raw });
      }
    },
    reorg() { blocks.pop(); nonce += 1000; m.mine(1); },
  };
  m.mine(1); // genesis
  const server = await listen(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, v, type = 'text/plain') => { res.writeHead(code, { 'content-type': type }); res.end(v); };
    let r;
    if (u.pathname === '/blocks/tip/height') return send(200, String(blocks.length - 1));
    if ((r = /^\/block-height\/(\d+)$/.exec(u.pathname))) return blocks[+r[1]] ? send(200, blocks[+r[1]].hash) : send(404, 'Block not found');
    if ((r = /^\/block\/(\w+)\/raw$/.exec(u.pathname))) { const b = blocks.find((x) => x.hash === r[1]); return b ? send(200, Buffer.from(b.raw), 'application/octet-stream') : send(404, 'nf'); }
    if ((r = /^\/address\/(\w+)\/utxo$/.exec(u.pathname))) return send(200, JSON.stringify((utxos.get(r[1]) || []).map((x) => ({ ...x, status: { confirmed: true } }))), 'application/json');
    if (u.pathname === '/fee-estimates') return send(200, JSON.stringify({ 3: 2, 6: 1.5 }), 'application/json');
    if (u.pathname === '/tx' && req.method === 'POST') {
      const bytes = Buffer.from(await body(req), 'hex');
      let raw;
      try { raw = btc.RawTx.decode(bytes); } catch (e) { return send(400, 'bad tx ' + e.message); }
      const txid = txidOf(raw);
      for (const inp of raw.inputs) {
        const id = bytesToHex(inp.txid); // btc-signer decodes txids in display order
        let found = false;
        for (const [a, list] of utxos) {
          const keep = list.filter((x) => !(x.txid === id && x.vout === inp.index));
          if (keep.length !== list.length) { found = true; utxos.set(a, keep); }
        }
        if (!found) return send(400, `bad-txns-inputs-missingorspent ${id}:${inp.index}`);
      }
      raw.outputs.forEach((o, vout) => {
        try { credit(btc.Address(net).encode(btc.OutScript.decode(o.script)), { txid, vout, value: Number(o.amount) }); } catch {}
      });
      mempool.push(bytes);
      return send(200, txid);
    }
    send(404, 'not found');
  });
  m.url = `http://127.0.0.1:${server.address().port}`;
  m.close = () => server.close();
  return m;
}

export async function mockEthereum(chainId = 11155111) {
  const blocks = [];
  const mempool = []; // {hex, tx}
  const nonces = new Map(), balances = new Map();
  const raws = new Map(); // hash -> hex
  const m = {
    blocks, mempool, balances,
    fund(address, wei) { const a = address.toLowerCase(); balances.set(a, (balances.get(a) || 0n) + BigInt(wei)); },
    mine(n = 1) {
      for (let i = 0; i < n; i++) {
        const number = blocks.length;
        const txs = mempool.splice(0).map(({ tx, hash }, idx) => ({
          hash, from: tx.sender.toLowerCase(), to: tx.raw.to.toLowerCase(), input: tx.raw.data || '0x', transactionIndex: '0x' + idx.toString(16),
        }));
        blocks.push({
          number: '0x' + number.toString(16), hash: '0x' + bytesToHex(crypto.getRandomValues(new Uint8Array(32))),
          parentHash: number ? blocks[number - 1].hash : '0x' + '00'.repeat(32), timestamp: '0x' + (1700000000 + number * 12).toString(16),
          baseFeePerGas: '0x3b9aca00', transactions: txs,
        });
      }
    },
  };
  m.mine(1);
  const handlers = {
    eth_chainId: () => '0x' + chainId.toString(16),
    eth_blockNumber: () => '0x' + (blocks.length - 1).toString(16),
    eth_getBlockByNumber: ([n, full]) => {
      const b = n === 'latest' ? blocks[blocks.length - 1] : blocks[Number(n)];
      if (!b) return null;
      return full ? b : { ...b, transactions: b.transactions.map((t) => t.hash) };
    },
    eth_getRawTransactionByHash: ([h]) => raws.get(h) || null,
    eth_getTransactionCount: ([a]) => '0x' + (nonces.get(a.toLowerCase()) || 0).toString(16),
    eth_getBalance: ([a]) => '0x' + (balances.get(a.toLowerCase()) || 0n).toString(16),
    eth_maxPriorityFeePerGas: () => '0xf4240',
    eth_sendRawTransaction: ([hex]) => {
      const tx = Transaction.fromHex(hex);
      const from = tx.sender.toLowerCase();
      if (BigInt(tx.raw.chainId) !== BigInt(chainId)) throw new Error('wrong chain id');
      if (Number(tx.raw.nonce) !== (nonces.get(from) || 0)) throw new Error(`nonce too low/high: ${tx.raw.nonce}`);
      const cost = tx.raw.value + tx.raw.gasLimit * tx.raw.maxFeePerGas;
      if ((balances.get(from) || 0n) < cost) throw new Error('insufficient funds for gas * price + value');
      nonces.set(from, (nonces.get(from) || 0) + 1);
      balances.set(from, balances.get(from) - tx.raw.value - 21000n * tx.raw.maxFeePerGas);
      const to = tx.raw.to.toLowerCase();
      balances.set(to, (balances.get(to) || 0n) + tx.raw.value);
      const hash = tx.hash;
      raws.set(hash, hex);
      mempool.push({ tx, hash });
      return hash;
    },
  };
  const server = await listen(async (req, res) => {
    const { id, method, params } = JSON.parse(await body(req));
    res.writeHead(200, { 'content-type': 'application/json' });
    try {
      if (!handlers[method]) throw new Error(`method ${method} not supported`);
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: handlers[method](params) }));
    } catch (e) { res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: e.message } })); }
  });
  m.url = `http://127.0.0.1:${server.address().port}`;
  m.close = () => server.close();
  return m;
}
