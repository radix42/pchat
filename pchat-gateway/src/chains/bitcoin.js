// Bitcoin data chain (testnet4 by default) through an Esplora API (mempool.space or your own esplora/electrs).
// The gateway downloads each raw block, picks out OP_RETURN outputs that carry pchat frames, and pays faucet
// drips from the faucet key's own coins.
import * as btc from '@scure/btc-signer';
import * as P from 'micro-packed';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { isFrame } from 'pchat-client/frame';
import { netOf } from 'pchat-client/chains/bitcoin';
import { serial } from '../rpc.js';

const Block = P.struct({ header: P.bytes(80), txs: P.array(btc.CompactSize, btc.RawTx) });
const rev = (b) => Uint8Array.from(b).reverse();
const DUST = 330;

export function txidOf(raw) {
  const stripped = btc.RawTx.encode({ ...raw, segwitFlag: false, witnesses: undefined });
  return bytesToHex(rev(sha256(sha256(stripped))));
}

// pchat frames in one decoded transaction. Sender: the first input's public key (P2WPKH witness or P2PKH scriptSig).
export function itemsFromRaw(raw, index, net, txid) {
  const items = [];
  raw.outputs.forEach((o, sub) => {
    if (o.script[0] !== 0x6a) return;
    let ops;
    try { ops = btc.Script.decode(o.script); } catch { return; }
    const frame = ops[1];
    if (ops.length !== 2 || !(frame instanceof Uint8Array) || !isFrame(frame)) return;
    let pub = raw.witnesses?.[0]?.[1];
    if (!(pub?.length === 33)) {
      try { const s = btc.Script.decode(raw.inputs[0].finalScriptSig); pub = s[s.length - 1]; } catch { pub = null; }
    }
    let sender = { pubkey: null, address: null };
    if (pub instanceof Uint8Array && pub.length === 33) {
      sender = { pubkey: bytesToHex(pub), address: raw.witnesses?.[0]?.length === 2 ? btc.p2wpkh(pub, net).address : btc.p2pkh(pub, net).address };
    }
    items.push({ txid: txid || txidOf(raw), index, sub, sender, frame: bytesToHex(frame) });
  });
  return items;
}

export function parseBlock(bytes, net) {
  const b = Block.decode(bytes);
  const h = b.header;
  return {
    hash: bytesToHex(rev(sha256(sha256(h)))),
    prev: bytesToHex(rev(h.subarray(4, 36))),
    time: new DataView(h.buffer, h.byteOffset).getUint32(68, true),
    items: b.txs.flatMap((raw, i) => itemsFromRaw(raw, i, net)),
  };
}

export function createBitcoin(c, { faucet }) {
  const net = netOf({ network: c.network });
  const me = btc.p2wpkh(faucet.pub, net);
  const queue = serial();
  const spent = new Map(); // faucet outpoints already used but maybe not yet seen by esplora
  let fees = { at: 0, rate: c.minFeeRate };
  let height = 0;

  async function api(p, { method = 'GET', body, as = 'text' } = {}) {
    const res = await fetch(c.esplora + p, { method, body, headers: body ? { 'content-type': 'text/plain' } : {} });
    if (!res.ok) throw Object.assign(new Error(`esplora ${p}: ${res.status} ${(await res.text()).slice(0, 160)}`), { status: res.status === 400 ? 400 : 502 });
    if (as === 'json') return res.json();
    if (as === 'bytes') return new Uint8Array(await res.arrayBuffer());
    return (await res.text()).trim();
  }
  async function feeRate() {
    if (Date.now() - fees.at > 60_000) {
      const est = await api('/fee-estimates', { as: 'json' }).catch(() => ({}));
      fees = { at: Date.now(), rate: Math.max(c.minFeeRate, Math.ceil((est['6'] ?? est['3'] ?? c.minFeeRate) * 100) / 100) };
    }
    return fees.rate;
  }
  const utxosOf = async (addr) => (await api(`/address/${addr}/utxo`, { as: 'json' })).map((u) => ({ txid: u.txid, vout: u.vout, value: u.value }));

  return {
    id: c.id,
    kind: 'bitcoin',
    pollMs: c.pollMs,
    startHeight: c.startHeight,
    faucetAddress: me.address,
    describe: () => ({
      id: c.id, kind: 'bitcoin', network: c.network, maxPayload: c.maxPayload, window: c.window, blockTime: 600,
      minFeeRate: c.minFeeRate, faucet: true, ready: true,
    }),
    async start() { console.log(`[${c.id}] using ${c.esplora}; faucet address ${me.address}`); },
    async tip() { height = +(await api('/blocks/tip/height')); return height; },
    async block(h) {
      const hash = await api(`/block-height/${h}`);
      const b = parseBlock(await api(`/block/${hash}/raw`, { as: 'bytes' }), net);
      if (b.hash !== hash) throw new Error(`block ${h}: hash mismatch`);
      return b;
    },
    validAddress(a) { try { btc.Address(net).decode(a); return true; } catch { return false; } },
    async account(address) { return { utxos: await utxosOf(address), feeRate: await feeRate() }; },
    async broadcast(hex) {
      const bytes = Buffer.from(hex, 'hex');
      let raw;
      try { raw = btc.RawTx.decode(bytes); } catch { throw Object.assign(new Error('Not a Bitcoin transaction'), { status: 400 }); }
      const txid = await api('/tx', { method: 'POST', body: hex });
      return { txid, items: itemsFromRaw(raw, 0, net, txid) };
    },
    ready: () => true,
    drip: (address) => queue(async () => {
      const now = Date.now();
      for (const [k, t] of spent) if (now - t > 3600_000) spent.delete(k);
      const coins = (await utxosOf(me.address)).filter((u) => !spent.has(`${u.txid}:${u.vout}`)).sort((a, b) => b.value - a.value);
      const rate = await feeRate();
      const tx = new btc.Transaction();
      let sum = 0, fee = 0;
      for (const u of coins) {
        tx.addInput({ txid: u.txid, index: u.vout, witnessUtxo: { script: me.script, amount: BigInt(u.value) } });
        sum += u.value;
        fee = Math.ceil((13 + 68 * tx.inputsLength + 31 * 2) * rate);
        if (sum >= c.drip + fee + DUST) break;
      }
      if (sum < c.drip + fee) throw Object.assign(new Error(`Faucet is empty; send testnet coins to ${me.address}`), { status: 503 });
      tx.addOutputAddress(address, BigInt(c.drip), net);
      if (sum - c.drip - fee >= DUST) tx.addOutputAddress(me.address, BigInt(sum - c.drip - fee), net);
      tx.sign(faucet.priv);
      tx.finalize();
      const txid = await api('/tx', { method: 'POST', body: tx.hex });
      for (let i = 0; i < tx.inputsLength; i++) { const inp = tx.getInput(i); spent.set(`${bytesToHex(inp.txid)}:${inp.index}`, now); }
      return { txid, amount: c.drip };
    }),
  };
}
