import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalGateway } from '../src/localgateway.js';
import { localChainAdapter, itemsFromTx } from '../src/localchain.js';
import { makeFrames, encodeMessage, hex } from '../src/pchat/frame.js';
import { publicTag } from '../src/pchat/tags.js';

const PUB = '02' + 'ab'.repeat(32);
const frameHex = (room, text) => hex.encode(makeFrames({ tag: publicTag(room), sealed: false, data: encodeMessage({ content: text }), maxPayload: 512 })[0]);
const msgTx = (txid, fh) => ({ txid, vin: [{ scriptSig: { asm: `3045022100aa[ALL] ${PUB}` } }], vout: [{ scriptPubKey: { type: 'nulldata', asm: 'OP_RETURN ' + fh } }] });

function make({ ready = true, rpcs = {} } = {}) {
  const calls = [], remote = [], pending = [];
  const call = async (m, p) => { calls.push(m); if (!(m in rpcs)) throw new Error('no ' + m); return typeof rpcs[m] === 'function' ? rpcs[m](p) : rpcs[m]; };
  const indexer = { height: 50, query: (tags, from) => [{ tags, from }], addPending: (txid, items) => pending.push([txid, items]) };
  const home = new Proxy({ base: 'http://gw:8080' }, { get: (t, k) => (k in t ? t[k] : async (...a) => { remote.push([k, ...a]); return { remote: k }; }) });
  const lg = new LocalGateway({ home: () => home, local: (chain) => (chain === 'pchat' ? { ready: () => ready, call, indexer } : null) });
  return { lg, calls, remote, pending };
}

test('frames are read from local blocks with the sender key, other data is skipped', async () => {
  const fh = frameHex('r1', 'hi');
  const items = itemsFromTx({ ...msgTx('t1', fh), vout: [...msgTx('t1', fh).vout, { scriptPubKey: { type: 'nulldata', asm: 'OP_RETURN 6465636b6572' } }] }, 2);
  assert.equal(items.length, 1);
  assert.equal(items[0].sender.pubkey, PUB);
  assert.match(items[0].sender.address, /^R/);
  const a = localChainAdapter('pchat', async (m, p) => (m === 'getblockhash' ? 'h' + p[0] : m === 'getblock' ? { previousblockhash: 'h0', time: 9, tx: [msgTx('t1', fh)] } : 7));
  const b = await a.block(1);
  assert.deepEqual([b.hash, b.prev, b.items.length], ['h1', 'h0', 1]);
});

test('once the node has caught up, chain reads and writes stay on this computer', async () => {
  const { lg, calls, remote, pending } = make({ rpcs: {
    getaddressutxos: [{ txid: 'old', outputIndex: 0, satoshis: 5000, height: 50 }, { txid: 'minted', outputIndex: 0, satoshis: 7000, height: 195 }, { txid: 'recent', outputIndex: 1, satoshis: 9000, height: 199 }],
    getblockcount: 200,
    getrawtransaction: (p) => (p[0] === 'minted' ? { vin: [{ coinbase: '03' }] } : { vin: [{ txid: 'x' }] }),
    sendrawtransaction: 'txid1',
    decoderawtransaction: msgTx('ignored', frameHex('r1', 'yo')),
  } });
  assert.deepEqual((await lg.account('pchat', 'R1')).utxos, [{ txid: 'old', vout: 0, value: 5000 }, { txid: 'recent', vout: 1, value: 9000 }], 'immature mined coins are skipped');
  assert.deepEqual(await lg.broadcast('pchat', 'deadbeef'), { txid: 'txid1' });
  assert.equal(pending[0][0], 'txid1', 'a sent message is indexed as pending right away');
  assert.deepEqual(await lg.tip('pchat'), { height: 50 });
  assert.deepEqual(await lg.messages('pchat', ['aa'], 3), [{ tags: ['aa'], from: 3 }]);
  assert.ok(calls.includes('sendrawtransaction'));
  assert.deepEqual(remote, []);
});

test('until the node catches up, and for rooms and coins, the gateway answers', async () => {
  const { lg, calls, remote } = make({ ready: false });
  await lg.tip('pchat');
  await lg.messages('pchat', ['aa'], 0);
  await lg.faucet('pchat', 'R1');
  await lg.directory();
  assert.deepEqual(remote.map((r) => r[0]), ['tip', 'messages', 'faucet', 'directory']);
  assert.deepEqual(calls, []);
  assert.equal(lg.base, 'http://gw:8080');
});
