// Reads a Komodo data chain from this computer's own node, in the shape the tag indexer (indexer.js) expects.
import { isFrame } from './pchat/frame.js';
import { address as kmdAddress } from './pchat/chains/komodo.js';

const PUBKEY_RE = /^0[23][0-9a-f]{64}$/i;

// pchat frames in a transaction as komodod decodes it (getblock verbosity 2, or decoderawtransaction).
export function itemsFromTx(tx, index) {
  const items = [];
  (tx.vout || []).forEach((v, sub) => {
    if (v.scriptPubKey?.type !== 'nulldata') return;
    const m = /^OP_RETURN\s+([0-9a-f]+)$/i.exec(v.scriptPubKey.asm || '');
    if (!m) return;
    if (!isFrame(Buffer.from(m[1], 'hex'))) return;
    const p = tx.vin?.[0]?.scriptSig?.asm?.split(' ').pop();
    const pubkey = PUBKEY_RE.test(p || '') ? p.toLowerCase() : null;
    const address = pubkey ? kmdAddress(Buffer.from(pubkey, 'hex')) : tx.vin?.[0]?.address ?? null;
    items.push({ txid: tx.txid, index, sub, sender: { pubkey, address }, frame: m[1].toLowerCase() });
  });
  return items;
}

// `call(method, params)` talks to the local node's RPC.
export function localChainAdapter(id, call) {
  return {
    id,
    pollMs: 3000,
    startHeight: 1,
    tip: () => call('getblockcount', []),
    async block(h) {
      const hash = await call('getblockhash', [h]);
      const blk = await call('getblock', [hash, 2]);
      return { hash, prev: blk.previousblockhash ?? null, time: blk.time, items: blk.tx.flatMap((tx, i) => itemsFromTx(tx, i)) };
    },
  };
}
