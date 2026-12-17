// Ethereum (Sepolia by default): EIP-1559 transactions to a fixed inbox address, with the frame as calldata.
// No contract: the gateway indexes every transaction sent to the inbox.
import { Transaction, addr } from 'micro-eth-signer';
import { bytesToHex } from '@noble/hashes/utils.js';

export const address = (pub) => addr.fromPublicKey(bytesToHex(pub));

// Generous gas limit: 21000 base plus the highest calldata price in use (64 gas per byte under EIP-7976;
// 40 per non-zero byte under EIP-7623). You only pay for gas actually used, so the margin costs nothing.
export const gasLimit = (payloadLen) => BigInt(21000 + 64 * payloadLen + 2000);

// account: { nonce, maxFeePerGas, maxPriorityFeePerGas } (decimal strings, wei) from the gateway.
export function buildTx({ priv, desc, account, payload }) {
  const tx = Transaction.prepare({
    to: desc.inbox, value: 0n, data: bytesToHex(payload),
    nonce: BigInt(account.nonce), chainId: BigInt(desc.chainId),
    maxFeePerGas: BigInt(account.maxFeePerGas), maxPriorityFeePerGas: BigInt(account.maxPriorityFeePerGas),
    gasLimit: gasLimit(payload.length),
  }).signBy(priv);
  return { hex: tx.toHex(), txid: tx.hash.replace(/^0x/, ''), nonce: Number(account.nonce) + 1 };
}
