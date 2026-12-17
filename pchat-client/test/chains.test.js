import test from 'node:test';
import assert from 'node:assert/strict';
import * as btc from '@scure/btc-signer';
import { Transaction } from 'micro-eth-signer';
import { Key } from '../src/keys.js';
import * as komodo from '../src/chains/komodo.js';
import * as bitcoin from '../src/chains/bitcoin.js';
import * as ethereum from '../src/chains/ethereum.js';

const PCHAT = { id: 'pchat', kind: 'komodo', fee: 10000 };
const BTC = { id: 'btc-testnet4', kind: 'bitcoin', network: 'testnet4' };
const ETH = { id: 'eth-sepolia', kind: 'ethereum', chainId: 11155111, inbox: '0x7063686174000000000000000000000000000000' };
const payload = new TextEncoder().encode('pc-test-payload');

test('recovery phrase restores the same key and addresses', () => {
  const k = Key.generate();
  const r = Key.fromMnemonic(k.toMnemonic());
  for (const d of [PCHAT, BTC, ETH]) assert.equal(r.addressOn(d), k.addressOn(d));
  assert.match(k.addressOn(PCHAT), /^R/);
  assert.match(k.addressOn(BTC), /^tb1q/);
  assert.match(k.addressOn(ETH), /^0x[0-9a-fA-F]{40}$/);
});

test('komodo builder spends utxos and returns change', () => {
  const k = Key.generate();
  const t = komodo.buildTx({ priv: k.priv, desc: PCHAT, account: { utxos: [{ txid: 'aa'.repeat(32), vout: 0, value: 100000 }] }, payload });
  assert.equal(t.txid.length, 64);
  assert.equal(t.change.value, 90000);
  assert.ok(t.hex.startsWith('040000' + '80'));
  assert.ok(t.hex.includes(Buffer.from(payload).toString('hex')));
});

test('komodo builder refuses when funds are short', () => {
  const k = Key.generate();
  assert.throws(() => komodo.buildTx({ priv: k.priv, desc: PCHAT, account: { utxos: [] }, payload }), /Not enough coins/);
});

test('bitcoin builder makes a valid signed P2WPKH tx with the payload in OP_RETURN', () => {
  const k = Key.generate();
  const t = bitcoin.buildTx({ priv: k.priv, desc: BTC, account: { utxos: [{ txid: 'bb'.repeat(32), vout: 1, value: 50000 }], feeRate: 2 }, payload: new Uint8Array(80).fill(9) });
  const tx = btc.Transaction.fromRaw(Buffer.from(t.hex, 'hex'), { allowUnknownOutputs: true });
  assert.equal(tx.id, t.txid);
  assert.deepEqual(btc.Script.decode(tx.getOutput(0).script), ['RETURN', new Uint8Array(80).fill(9)]);
  const fee = 50000 - Number(tx.getOutput(1).amount);
  assert.ok(fee >= tx.vsize * 2 && fee < tx.vsize * 2 + 30, `fee ${fee} for vsize ${tx.vsize}`);
  assert.equal(t.change.value, Number(tx.getOutput(1).amount));
});

test('ethereum builder signs an EIP-1559 tx to the inbox with the payload as calldata', () => {
  const k = Key.generate();
  const t = ethereum.buildTx({ priv: k.priv, desc: ETH, account: { nonce: '7', maxFeePerGas: '2000000000', maxPriorityFeePerGas: '1000000' }, payload });
  const tx = Transaction.fromHex(t.hex);
  assert.equal(tx.raw.to.toLowerCase(), ETH.inbox);
  assert.equal(tx.raw.data.replace(/^0x/, ''), Buffer.from(payload).toString('hex'));
  assert.equal(tx.raw.chainId, 11155111n);
  assert.equal(tx.sender.toLowerCase(), k.addressOn(ETH).toLowerCase());
  assert.equal(t.nonce, 8);
});
