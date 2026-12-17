import test from 'node:test';
import assert from 'node:assert/strict';
import { Key } from 'pchat-client';
import { makeFrames, encodeMessage, hex } from 'pchat-client/frame';
import { publicTag } from 'pchat-client/tags';
import { itemsFromTx } from '../src/chains/komodo.js';

test('frames are read from komodod-decoded transactions with the sender key', () => {
  const k = Key.generate();
  const [frame] = makeFrames({ tag: publicTag('r1'), sealed: false, data: encodeMessage({ content: 'hi' }), maxPayload: 512 });
  // Shape of a transaction in `getblock <hash> 2` / `decoderawtransaction` output.
  const tx = {
    txid: 'cd'.repeat(32),
    vin: [{ txid: 'ab'.repeat(32), vout: 1, scriptSig: { asm: `3044022000[ALL] ${k.pubHex}` } }],
    vout: [
      { value: 0, n: 0, scriptPubKey: { type: 'nulldata', asm: `OP_RETURN ${hex.encode(frame)}` } },
      { value: 0, n: 1, scriptPubKey: { type: 'nulldata', asm: 'OP_RETURN 6465636b6572' } }, // someone else's data
      { value: 1, n: 2, scriptPubKey: { type: 'pubkeyhash', asm: 'OP_DUP OP_HASH160 00 OP_EQUALVERIFY OP_CHECKSIG' } },
    ],
  };
  const items = itemsFromTx(tx, 3);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0], {
    txid: tx.txid, index: 3, sub: 0, frame: hex.encode(frame),
    sender: { pubkey: k.pubHex, address: k.addressOn({ kind: 'komodo' }) },
  });
});
