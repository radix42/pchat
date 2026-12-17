// Bitcoin (testnet4 by default): native SegWit (P2WPKH) transactions with one OP_RETURN output, via @scure/btc-signer.
import * as btc from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1.js';

const NETS = { mainnet: btc.NETWORK, testnet4: btc.TEST_NETWORK, signet: btc.TEST_NETWORK, testnet: btc.TEST_NETWORK };
export const netOf = (desc) => NETS[desc?.network || 'testnet4'] || btc.TEST_NETWORK;

export const address = (pub, desc) => btc.p2wpkh(pub, netOf(desc)).address;

const DUST = 330; // P2WPKH dust limit

// Rough vsize: overhead 11, P2WPKH input 68, P2WPKH output 31, OP_RETURN output 9 + push + payload.
export const estimateVsize = (inputs, payloadLen, withChange = true) =>
  13 + 68 * inputs + (withChange ? 31 : 0) + 9 + (payloadLen > 75 ? 2 : 1) + payloadLen;

// account: { utxos: [{txid, vout, value}], feeRate } (sat/vB) from the gateway.
export function buildTx({ priv, desc, account, payload }) {
  const net = netOf(desc);
  const pub = secp256k1.getPublicKey(priv, true);
  const me = btc.p2wpkh(pub, net);
  const rate = Math.max(account.feeRate || 1, desc?.minFeeRate || 1);
  const picked = [];
  let sum = 0, fee = 0;
  for (const u of [...account.utxos].sort((a, b) => b.value - a.value)) {
    picked.push(u);
    sum += u.value;
    fee = Math.ceil(estimateVsize(picked.length, payload.length) * rate);
    if (sum >= fee + DUST) break;
  }
  if (sum < fee) throw Object.assign(new Error('Not enough coins on this chain'), { code: 'FUNDS' });
  const tx = new btc.Transaction({ allowUnknownOutputs: true });
  for (const u of picked) tx.addInput({ txid: u.txid, index: u.vout, witnessUtxo: { script: me.script, amount: BigInt(u.value) } });
  tx.addOutput({ script: btc.Script.encode(['RETURN', payload]), amount: 0n });
  const change = sum - fee;
  if (change >= DUST) tx.addOutputAddress(me.address, BigInt(change), net);
  tx.sign(priv);
  tx.finalize();
  return {
    hex: tx.hex, txid: tx.id,
    spent: picked.map(({ txid, vout }) => ({ txid, vout })),
    change: change >= DUST ? { txid: tx.id, vout: 1, value: change } : null,
  };
}
