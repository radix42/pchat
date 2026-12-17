// Ethereum data chain (Sepolia by default) through any JSON-RPC endpoint: Alchemy for development,
// or a local Helios light client RPC to verify what the provider returns.
// Messages are transactions sent to a fixed inbox address with the frame as calldata.
import { Transaction, addr } from 'micro-eth-signer';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { isFrame } from 'pchat-client/frame';
import { jsonRpc, serial } from '../rpc.js';

const strip = (h) => (h || '').replace(/^0x/, '');
const toHex = (n) => '0x' + BigInt(n).toString(16);

// Compressed public key of a signed raw transaction's sender, or null.
export function senderPubkey(rawHex) {
  try {
    const pk = Transaction.fromHex(rawHex).recoverSender().publicKey;
    return bytesToHex(secp256k1.Point.fromHex(strip(pk)).toBytes(true));
  } catch { return null; }
}

export function createEthereum(c, { faucet }) {
  if (!c.rpcUrl) throw new Error('Set ETH_RPC_URL (for example your Alchemy Sepolia URL) or remove eth-sepolia from CHAINS');
  const rpc = (m, p) => jsonRpc(c.rpcUrl, m, p);
  const queue = serial();
  const faucetAddr = addr.fromPublicKey(bytesToHex(faucet.pub));
  let height = 0;

  async function fees() {
    const [blk, tip] = await Promise.all([rpc('eth_getBlockByNumber', ['latest', false]), rpc('eth_maxPriorityFeePerGas', []).catch(() => '0x3b9aca00')]);
    const base = BigInt(blk.baseFeePerGas || 0);
    const prio = BigInt(tip);
    return { maxFeePerGas: (base * 2n + prio).toString(), maxPriorityFeePerGas: prio.toString() };
  }

  return {
    id: c.id,
    kind: 'ethereum',
    pollMs: c.pollMs,
    startHeight: c.startHeight,
    faucetAddress: faucetAddr,
    describe: () => ({
      id: c.id, kind: 'ethereum', chainId: c.chainId, inbox: c.inbox, maxPayload: c.maxPayload, window: c.window,
      blockTime: 12, faucet: true, ready: true,
    }),
    async start() {
      const id = Number(await rpc('eth_chainId', []));
      if (id !== c.chainId) throw new Error(`ETH_RPC_URL is chain ${id}, expected ${c.chainId}`);
      console.log(`[${c.id}] inbox ${c.inbox}; faucet address ${faucetAddr}`);
    },
    async tip() { height = Number(await rpc('eth_blockNumber', [])); return height; },
    async block(h) {
      const b = await rpc('eth_getBlockByNumber', [toHex(h), true]);
      if (!b) throw new Error(`block ${h} not available yet`);
      const items = [];
      for (const tx of b.transactions) {
        if ((tx.to || '').toLowerCase() !== c.inbox) continue;
        const frame = strip(tx.input);
        if (!isFrame(hexToBytes(frame.length % 2 ? '0' + frame : frame))) continue;
        const raw = await rpc('eth_getRawTransactionByHash', [tx.hash]).catch(() => null);
        items.push({
          txid: strip(tx.hash), index: Number(tx.transactionIndex), sub: 0,
          sender: { pubkey: raw ? senderPubkey(raw) : null, address: tx.from.toLowerCase() }, frame: frame.toLowerCase(),
        });
      }
      return { hash: b.hash, prev: b.parentHash, time: Number(b.timestamp), items };
    },
    validAddress: (a) => addr.isValid(a),
    async account(address) {
      const [nonce, balance, f] = await Promise.all([rpc('eth_getTransactionCount', [address, 'pending']), rpc('eth_getBalance', [address, 'latest']), fees()]);
      return { nonce: BigInt(nonce).toString(), balance: BigInt(balance).toString(), ...f };
    },
    async broadcast(hex) {
      let tx;
      try { tx = Transaction.fromHex(hex); } catch { throw Object.assign(new Error('Not an Ethereum transaction'), { status: 400 }); }
      const txid = strip(await rpc('eth_sendRawTransaction', [hex]));
      const items = [];
      const data = strip(tx.raw.data);
      if ((tx.raw.to || '').toLowerCase() === c.inbox && data && isFrame(hexToBytes(data))) {
        items.push({ txid, index: 0, sub: 0, sender: { pubkey: senderPubkey(hex), address: tx.sender.toLowerCase() }, frame: data.toLowerCase() });
      }
      return { txid, items };
    },
    ready: () => true,
    drip: (address) => queue(async () => {
      const [nonce, bal, f] = await Promise.all([rpc('eth_getTransactionCount', [faucetAddr, 'pending']), rpc('eth_getBalance', [faucetAddr, 'latest']), fees()]);
      if (BigInt(bal) < c.drip + 21000n * BigInt(f.maxFeePerGas)) throw Object.assign(new Error(`Faucet is empty; send Sepolia ETH to ${faucetAddr}`), { status: 503 });
      const tx = Transaction.prepare({
        to: address, value: c.drip, nonce: BigInt(nonce), chainId: BigInt(c.chainId), gasLimit: 21000n,
        maxFeePerGas: BigInt(f.maxFeePerGas), maxPriorityFeePerGas: BigInt(f.maxPriorityFeePerGas),
      }).signBy(faucet.priv);
      return { txid: strip(await rpc('eth_sendRawTransaction', [tx.toHex()])), amount: c.drip.toString() };
    }),
  };
}
