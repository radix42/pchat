// End to end: real client library -> real gateway (HTTP + WebSocket) -> chain adapters -> mock Bitcoin and Ethereum backends.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { PchatClient, Key } from 'pchat-client';
import { publicTag } from 'pchat-client/tags';
import { createGateway } from '../src/server.js';
import { openStore } from '../src/store.js';
import { createBitcoin } from '../src/chains/bitcoin.js';
import { createEthereum } from '../src/chains/ethereum.js';
import { mockEsplora, mockEthereum } from './mocks.js';

const BTC = 'btc-testnet4', ETH = 'eth-sepolia';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pchat-'));
  const esplora = await mockEsplora();
  const eth = await mockEthereum();
  const priv = secp256k1.utils.randomSecretKey();
  const pub = secp256k1.getPublicKey(priv, true);
  const faucet = { priv, pub, pubHex: bytesToHex(pub) };
  const btcA = createBitcoin({ id: BTC, network: 'testnet4', esplora: esplora.url, maxPayload: 80, window: 6, drip: 20000, minFeeRate: 1, pollMs: 50, startHeight: 0 }, { faucet });
  const ethA = createEthereum({ id: ETH, rpcUrl: eth.url, chainId: 11155111, inbox: '0x7063686174000000000000000000000000000000', maxPayload: 1024, window: 300, drip: 2000000000000000n, pollMs: 50, startHeight: 0 }, { faucet });
  await ethA.start();
  esplora.fund(btcA.faucetAddress, 1_000_000);
  eth.fund(ethA.faucetAddress, 10n ** 18n);
  const gw = createGateway({ adapters: [btcA, ethA], store: openStore(dataDir), dataDir, cooldownMs: 0, autoIndex: false });
  await new Promise((ok) => gw.server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${gw.server.address().port}`;
  const index = async () => { for (const c of gw.chains.values()) await c.indexer.poll(); };
  const mine = async (n = 1) => { esplora.mine(n); eth.mine(n); await index(); };
  await index();
  const client = () => new PchatClient({ gateway: url, key: Key.generate() });
  return { gw, url, esplora, eth, mine, index, client, dataDir, close: () => { gw.stop(); esplora.close(); eth.close(); } };
}

test('public rooms on Bitcoin and Ethereum: send, pending, confirm, chunking, edit rules', async (t) => {
  const s = await setup();
  t.after(s.close);
  const alice = s.client(), bob = s.client();

  for (const chain of [BTC, ETH]) {
    const room = await alice.createRoom(`lobby-${chain}`, { chain }); // also asks the faucet for coins
    assert.ok((await alice.directory()).some((r) => r.id === room.id));
    await bob.joinPublic(room.id);
    await s.mine();

    const id = await alice.send(room.id, 'hello from alice');
    let h = await bob.history(room.id);
    assert.equal(h.length, 1);
    assert.equal(h[0].pending, true, 'visible before it is mined');
    assert.equal(h[0].text, 'hello from alice');
    assert.equal(h[0].from, alice.key.pubHex, 'sender identity is the public key on every chain');

    await s.mine();
    h = await bob.history(room.id);
    assert.equal(h[0].id, id);
    assert.equal(h[0].pending, false);

    const long = 'pchat '.repeat(60); // 360 bytes: several 80-byte frames on Bitcoin
    const longId = await bob.send(room.id, long);
    await bob.edit(room.id, id, 'bob tries to edit alice'); // not the author: ignored
    await alice.edit(room.id, id, 'hello (edited)');
    await s.mine();
    h = await alice.history(room.id);
    assert.equal(h.length, 2);
    assert.equal(h[0].text, 'hello (edited)');
    assert.equal(h[0].edited, true);
    assert.equal(h[1].id, longId);
    assert.equal(h[1].text, long);
  }
  const btcTxs = s.esplora.blocks.reduce((n, b) => n + b.raw[80], 0);
  assert.ok(btcTxs >= 9, `long Bitcoin message was split across transactions (${btcTxs} txs)`);
});

test('private rooms: invite, sealed messages, rotating tags, outsiders see nothing', async (t) => {
  const s = await setup();
  t.after(s.close);
  const alice = s.client(), bob = s.client(), eve = s.client();
  const room = await alice.createRoom('secret', { type: 'private', chain: BTC });
  assert.equal((await alice.directory()).length, 0, 'private rooms are not listed');
  const link = await alice.createInvite(room.id);
  await bob.redeemInvite(link);
  await assert.rejects(eve.redeemInvite(link), /already used/);
  await s.mine();

  const first = await bob.send(room.id, 'meet at noon');
  await s.mine(6); // next tag window (W = 6 on Bitcoin)
  const second = await alice.send(room.id, 'see you there');
  await s.mine();

  const h = await alice.history(room.id);
  assert.deepEqual(h.map((m) => [m.id, m.text]), [[first, 'meet at noon'], [second, 'see you there']]);

  // Everything the gateway holds for this chain: two different tags, no readable text.
  const idx = [...s.gw.chains.get(BTC).indexer.byTag.keys()];
  assert.equal(idx.length, 2, 'one tag per window');
  const raw = JSON.stringify([...s.gw.chains.get(BTC).indexer.byTag.values()]);
  assert.ok(!raw.includes(Buffer.from('noon').toString('hex')));
  // An outsider guessing the room's id gets nothing.
  const guessed = await fetch(`${s.url}/chains/${BTC}/messages`, { method: 'POST', body: JSON.stringify({ tags: [publicTag(room.id)] }) }).then((r) => r.json());
  assert.deepEqual(guessed, []);
});

test('live subscription delivers pending then confirmed messages', async (t) => {
  const s = await setup();
  t.after(s.close);
  const alice = s.client(), bob = s.client();
  const room = await alice.createRoom('live', { type: 'private', chain: ETH });
  await bob.redeemInvite(await alice.createInvite(room.id));
  await s.mine();
  const got = [];
  const stop = bob.subscribe(room.id, (m) => got.push(m), WebSocket);
  for (let i = 0; i < 50 && !s.gw.chains.size; i++) await sleep(10);
  await sleep(200);
  const id = await alice.send(room.id, 'ping');
  await s.mine();
  for (let i = 0; i < 50 && got.length < 2; i++) await sleep(20);
  stop();
  assert.deepEqual(got.map((m) => [m.id, m.text, m.pending]), [[id, 'ping', true], [id, 'ping', false]]);
});

test('index survives a restart and follows a reorg', async (t) => {
  const s = await setup();
  t.after(s.close);
  const alice = s.client();
  const room = await alice.createRoom('reorg', { chain: BTC });
  await s.mine();
  await alice.send(room.id, 'kept');
  await s.mine();
  const lost = await alice.send(room.id, 'reorged away');
  s.esplora.mine(); await s.index();
  assert.equal((await alice.history(room.id)).length, 2);
  // The block holding the second message is replaced by an empty one.
  s.esplora.blocks.pop(); s.esplora.mempool.length = 0; s.esplora.mine(2);
  await s.index();
  const h = await alice.history(room.id);
  assert.deepEqual(h.map((m) => m.text), ['kept']);
  assert.ok(!h.some((m) => m.id === lost));
  // A fresh indexer reading the same files sees the same state.
  const { Indexer } = await import('../src/indexer.js');
  const again = new Indexer(s.gw.chains.get(BTC).adapter, s.dataDir);
  assert.equal(again.height, s.gw.chains.get(BTC).indexer.height);
  assert.equal(again.query([publicTag(room.id)]).length, 1);
});

test('faucet and inputs are validated', async (t) => {
  const s = await setup();
  t.after(s.close);
  const post = (p, b) => fetch(s.url + p, { method: 'POST', body: JSON.stringify(b) }).then(async (r) => [r.status, await r.json()]);
  assert.equal((await post(`/chains/${BTC}/faucet`, { address: 'nope' }))[0], 400);
  assert.equal((await post(`/chains/nochain/faucet`, { address: 'x' }))[0], 404);
  assert.equal((await post(`/chains/${BTC}/messages`, { tags: ['zz'] }))[0], 400);
  assert.equal((await post(`/chains/${ETH}/tx`, { hex: 'zz' }))[0], 400);
  const chains = await fetch(`${s.url}/chains`).then((r) => r.json());
  assert.deepEqual(chains.map((c) => [c.id, c.kind, c.maxPayload]), [[BTC, 'bitcoin', 80], [ETH, 'ethereum', 1024]]);
});
