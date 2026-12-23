// The pchat assetchain: one long-lived chain shared by all rooms that pick it.
// 1 billion coins are premined to the faucet key at block 1. The gateway runs two mining nodes (a and b),
// and desktop nodes can join and mine too.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createBase58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { address as kmdAddress, wif as kmdWif, isP2pk, KMD } from 'pchat-client/chains/komodo';
import { isFrame } from 'pchat-client/frame';
import { komodoRpc } from '../rpc.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b58c = createBase58check(sha256);
const COIN = 1e8;

// pchat frames in a transaction as komodod decodes it (getblock verbosity 2, or decoderawtransaction).
export function itemsFromTx(tx, index) {
  const items = [];
  tx.vout.forEach((v, sub) => {
    if (v.scriptPubKey?.type !== 'nulldata') return;
    const m = /^OP_RETURN\s+([0-9a-f]+)$/i.exec(v.scriptPubKey.asm || '');
    if (!m) return;
    const frame = Buffer.from(m[1], 'hex');
    if (!isFrame(frame)) return;
    // The spender's public key is the last item of the first input's scriptSig.
    const p = tx.vin?.[0]?.scriptSig?.asm?.split(' ').pop();
    const pubkey = /^0[23][0-9a-f]{64}$/i.test(p || '') ? p.toLowerCase() : null;
    const address = pubkey ? kmdAddress(Buffer.from(pubkey, 'hex')) : tx.vin?.[0]?.address ?? null;
    items.push({ txid: tx.txid, index, sub, sender: { pubkey, address }, frame: m[1].toLowerCase() });
  });
  return items;
}

export function createKomodo(c, { dataDir, faucet }) {
  const rpc = komodoRpc(c);
  const nodes = [
    { role: 'a', rpcPort: c.rpcBase, p2pPort: c.p2pBase },
    { role: 'b', rpcPort: c.rpcBase + 1, p2pPort: c.p2pBase + 1 },
  ];
  const genesisFlags = [`-ac_name=${c.acName}`, `-ac_supply=${c.acSupply}`, `-ac_reward=${c.acReward}`, `-ac_blocktime=${c.acBlocktime}`];
  let height = 0;

  // -ac_name runs this standalone assetchain, never Komodo mainnet. -connect pins each gateway node's outbound
  // peering to its sibling; -dnsseed=0 and -upnp=0 stop seed lookups and port mapping. Desktop nodes connect in.
  function nodeArgs(n, peer) {
    const dir = path.resolve(dataDir, 'chains', c.acName, n.role);
    fs.mkdirSync(dir, { recursive: true });
    return [
      ...genesisFlags, `-pubkey=${faucet.pubHex}`,
      '-gen', '-genproclimit=1',
      `-port=${n.p2pPort}`, `-bind=${c.bindHost}:${n.p2pPort}`, '-listen=1',
      `-connect=127.0.0.1:${peer.p2pPort}`, '-dnsseed=0', '-upnp=0',
      '-server=1', '-txindex=1', '-addressindex=1', '-timestampindex=1', '-spentindex=1',
      `-rpcuser=${c.rpcUser}`, `-rpcpassword=${c.rpcPass}`, `-rpcport=${n.rpcPort}`,
      '-rpcbind=127.0.0.1', '-rpcallowip=127.0.0.1',
      `-datadir=${dir}`, ...c.extraFlags,
    ];
  }

  const launch = (n) => {
    const child = spawn(c.komodod, nodeArgs(n, nodes.find((x) => x !== n)), { detached: true, stdio: 'ignore' });
    child.on('error', (e) => console.error(`[pchat] cannot start ${c.komodod}: ${e.message}`));
    child.unref();
  };
  const alive = (n) => rpc(n.rpcPort, 'getblockcount').then(() => true, () => false);
  const setup = async (n) => {
    // rescan so the wallet sees the premine, which lands at block 1 before the key is imported
    await rpc(n.rpcPort, 'importprivkey', [kmdWif(faucet.priv), '', true]).catch((e) => console.error('[pchat] import', e.message));
    await rpc(n.rpcPort, 'setgenerate', [true, 1]).catch(() => {});
  };

  // Calls the first reachable node. Falls through only on connection failures, never on RPC errors.
  async function call(method, params = []) {
    let last;
    for (const n of nodes) {
      try { return await rpc(n.rpcPort, method, params); }
      catch (e) {
        if (!/fetch failed|ECONNREFUSED/i.test(e.message + (e.cause?.code || ''))) throw e;
        last = e;
      }
    }
    throw last;
  }

  return {
    id: c.id,
    kind: 'komodo',
    pollMs: c.pollMs,
    startHeight: c.startHeight,
    describe: () => ({
      id: c.id, kind: 'komodo', name: c.acName, maxPayload: c.maxPayload, window: c.window, blockTime: c.acBlocktime,
      fee: 10000, faucet: true, ready: height >= c.readyHeight, net: KMD,
      // what a desktop node needs to run and mine this chain
      node: { flags: genesisFlags, peers: nodes.map((n) => `${c.publicHost}:${n.p2pPort}`) },
    }),

    async start() {
      for (const n of nodes) if (!(await alive(n))) launch(n);
      for (const n of nodes) { for (let i = 0; !(await alive(n)); i++) { if (i === 60) console.warn(`[pchat] node ${n.role} not answering yet`); await sleep(2000); } }
      for (const n of nodes) await setup(n);
      // Watchdog: restart any node that dies, so both gateway miners keep running.
      setInterval(async () => {
        for (const n of nodes) {
          if (await alive(n)) continue;
          console.warn(`[pchat] node ${n.role} is down, restarting`);
          launch(n);
          sleep(15000).then(() => setup(n));
        }
      }, 10000).unref();
      console.log(`[pchat] ${c.acName} running on two mining nodes (rpc ${nodes.map((n) => n.rpcPort).join(', ')})`);
    },

    async tip() { height = await call('getblockcount'); return height; },
    async block(h) {
      const hash = await call('getblockhash', [h]);
      const blk = await call('getblock', [hash, 2]);
      return { hash, prev: blk.previousblockhash ?? null, time: blk.time, items: blk.tx.flatMap((tx, i) => itemsFromTx(tx, i)) };
    },
    validAddress(a) {
      try { const b = b58c.decode(a); return b.length === 21 && b[0] === KMD.p2pkhPrefix; } catch { return false; }
    },
    async account(address) {
      const [list, tip] = await Promise.all([call('getaddressutxos', [{ addresses: [address] }]), call('getblockcount')]);
      const utxos = [];
      for (const u of list) {
        const p2pk = isP2pk(u.script); // mined coins, which the client has to sign for differently
        // Mined coins under 101 confirmations can't be spent yet.
        if (p2pk && tip - u.height + 1 <= 100 && (await call('getrawtransaction', [u.txid, 1])).vin?.[0]?.coinbase) continue;
        utxos.push({ txid: u.txid, vout: u.outputIndex, value: u.satoshis, ...(p2pk && { p2pk }) });
      }
      return { utxos };
    },
    async broadcast(hex) {
      const txid = await call('sendrawtransaction', [hex]);
      const tx = await call('decoderawtransaction', [hex]).catch(() => null);
      return { txid, items: tx ? itemsFromTx({ ...tx, txid }, 0) : [] };
    },
    ready: () => height >= c.readyHeight,
    async drip(address) {
      try { return { txid: await call('sendtoaddress', [address, c.drip]), amount: c.drip * COIN }; }
      catch (e) {
        if (/insufficient funds/i.test(e.message)) throw Object.assign(new Error('Faucet is empty: the faucet wallet has no spendable coins on the asset chain'), { status: 503 });
        throw e;
      }
    },
  };
}
