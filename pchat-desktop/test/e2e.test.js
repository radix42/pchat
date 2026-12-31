// End to end: two desktop cores and the real v0.2 gateway (with its real asset chain adapter), all reading one
// fake komodod. Core A has no local node yet, so it reads and sends through the gateway. Core B runs a
// "local node" (the same fake chain) and uses its own index for reading and sending.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { address as kmdAddress } from '../src/pchat/chains/komodo.js';
import { PchatCore } from '../src/core.js';
import { fakeKomodo } from './fakekomodo.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const gwDir = path.resolve(here, '../../pchat-gateway');
const haveGateway = fs.existsSync(path.join(gwDir, 'node_modules'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pchat-e2e-'));

function fakeNodes(chain, mode) {
  return {
    started: [],
    reapStale: async () => 0,
    setKomodod() {},
    async start(room, opts) { this.started.push({ name: room.chain.name, flags: room.chain.flags, peers: room.chain.peers, ...opts }); },
    status: () => (mode.local ? { state: 'ready', blocks: chain.blocks.length, longest: chain.blocks.length, connections: 2, mining: true } : { state: 'stopped' }),
    call: (name, m, p) => chain.rpc(m, p),
    poll: async () => {},
    setMining: async () => {},
    stopAll: async () => {},
  };
}

async function setup() {
  const { createKomodo } = await import(path.join(gwDir, 'src/chains/komodo.js'));
  const { createGateway } = await import(path.join(gwDir, 'src/server.js'));
  const { cfg } = await import(path.join(gwDir, 'src/config.js'));
  const { openStore } = await import(path.join(gwDir, 'src/store.js'));
  const priv = secp256k1.utils.randomSecretKey();
  const pub = secp256k1.getPublicKey(priv, true);
  const faucet = { priv, pub, pubHex: bytesToHex(pub) };
  const chain = await fakeKomodo({ faucetAddress: kmdAddress(pub) });
  const dataDir = tmp();
  const adapter = createKomodo({
    id: 'pchat', komodod: 'komodod', acName: 'PCHATTEST', acSupply: 1000000000, acReward: 100000000, acBlocktime: 10,
    rpcUser: 'u', rpcPass: 'p', rpcBase: chain.port, p2pBase: 19000, bindHost: '127.0.0.1', publicHost: '198.51.100.7',
    readyHeight: 101, extraFlags: [], maxPayload: cfg.pchat.maxPayload, window: 360, drip: 10, pollMs: 50, startHeight: 1,
  }, { dataDir, faucet });
  const gw = createGateway({ adapters: [adapter], store: openStore(dataDir), dataDir, cooldownMs: 0, autoIndex: false });
  await new Promise((ok) => gw.server.listen(0, '127.0.0.1', ok));
  const port = gw.server.address().port;
  const index = () => gw.chains.get('pchat').indexer.poll();
  await index();
  // The desktop app only talks to gateways on port 8080; route that to the test gateway's real port.
  const fetchImpl = (url, o) => fetch(String(url).replace('127.0.0.1:8080', `127.0.0.1:${port}`), o);
  const core = async (local) => {
    const mode = { local };
    const nodes = fakeNodes(chain, mode);
    const c = new PchatCore({ userData: tmp(), fetchImpl, pollMs: 1e9, nodes });
    await c.init();
    await c.identityCreate();
    await c.saveSettings({ gateways: ['127.0.0.1'], komodod: '', threads: 1 });
    return { c, nodes, mode };
  };
  const mine = async (n = 1) => { chain.mine(n); await index(); };
  const cores = [];
  const core2 = async (local) => { const x = await core(local); cores.push(x.c); return x; };
  return { chain, gw, index, mine, core: core2, close: async () => { for (const c of cores) await c.shutdown(); gw.stop(); chain.close(); } };
}

test('desktop cores chat through the gateway and through a local node', { skip: !haveGateway && 'pchat-gateway is not installed next to pchat-desktop' }, async (t) => {
  const s = await setup();
  t.after(s.close);
  const A = await s.core(false);
  const B = await s.core(true);

  // The chain details come from GET /chains, minus -ac_name (nodeArgs adds it), with the published peers.
  const st = await A.c.state();
  assert.equal(st.chain.name, 'PCHATTEST');
  assert.deepEqual(A.nodes.started[0].flags, ['-ac_supply=1000000000', '-ac_reward=100000000', '-ac_blocktime=10']);
  assert.deepEqual(A.nodes.started[0].peers, ['198.51.100.7:19000', '198.51.100.7:19001']);
  assert.equal(A.nodes.started[0].pubkey, A.c.key.pubHex, 'the node mines to the user key');

  // Public room created by A (gateway path); starter coins arrive in the next block.
  const room = await A.c.createRoom({ name: 'General', type: 'public' });
  assert.match(room.note, /on their way/);
  await s.mine();
  await A.c.send(room.id, 'hello from A');
  let h = await A.c.history(room.id);
  assert.deepEqual(h.map((m) => [m.text, m.pending]), [['hello from A', true]]);
  await s.mine();
  h = await A.c.history(room.id);
  assert.equal(h[0].pending, false);

  // B finds it in the directory, joins, and reads it from its own node's index.
  const dir = await B.c.directory();
  assert.deepEqual(dir.rooms.map((r) => [r.name, r.joined]), [['General', false]]);
  await B.c.joinPublic({ id: room.id });
  await s.mine();
  await B.c.tick();
  assert.equal((await B.c.state()).chain.local, true, 'B is reading through its own node');
  assert.ok(B.c.coins.spendable > 0, 'balance comes from the local node');
  h = await B.c.history(room.id);
  assert.deepEqual(h.map((m) => m.text), ['hello from A']);

  // B sends through its own node; it shows at once in B's view and reaches A after the next block.
  await B.c.send(room.id, 'hi A, from my node');
  assert.equal((await B.c.history(room.id)).at(-1).pending, true);
  await s.mine();
  await B.c.tick();
  assert.deepEqual((await A.c.history(room.id)).map((m) => m.text), ['hello from A', 'hi A, from my node']);
  assert.equal((await B.c.history(room.id)).at(-1).pending, false);

  // Private room: invite, sealed messages both ways.
  const secret = await A.c.createRoom({ name: 'Team', type: 'private' });
  assert.equal((await B.c.directory()).rooms.length, 1, 'private rooms are not listed');
  const { link } = await A.c.invite(secret.id);
  await B.c.joinInvite(link);
  await assert.rejects(B.c.joinInvite(link), /already used/);
  await B.c.send(secret.id, 'secret from B');
  await s.mine();
  await B.c.tick();
  await A.c.send(secret.id, 'secret from A');
  await s.mine();
  await B.c.tick();
  for (const who of [A, B]) {
    assert.deepEqual((await who.c.history(secret.id)).map((m) => m.text), ['secret from B', 'secret from A']);
  }
  const indexed = JSON.stringify([...s.gw.chains.get('pchat').indexer.byTag.values()]);
  assert.ok(!indexed.includes(Buffer.from('secret').toString('hex')), 'the gateway holds no readable private text');

  // Leaving removes the room (and, for private rooms, its key) from this computer.
  await B.c.leaveRoom(secret.id);
  assert.deepEqual((await B.c.state()).rooms.map((r) => r.name), ['General']);
});

test('the desktop explains a faucet refusal instead of hiding it', { skip: !haveGateway && 'pchat-gateway is not installed' }, async (t) => {
  const s = await setup();
  t.after(s.close);
  const A = await s.core(false);
  for (const u of s.chain.utxos.values()) u.address = 'Rnobody'; // empty the faucet wallet
  await assert.rejects(A.c.faucet(), /faucet said/i);
});

// Coins this computer mined are paid to a bare public key, and getaddressutxos lists the oldest coins first.
for (const local of [true, false]) {
  test(`sending works once mined coins mature (${local ? 'own node' : 'through the gateway'})`, { skip: !haveGateway && 'pchat-gateway is not installed' }, async (t) => {
    const s = await setup();
    t.after(s.close);
    const A = await s.core(local);
    const sync = async () => { await s.index(); if (local) for (let i = 0; i < 3; i++) await A.c.tick(); };
    s.chain.reward(A.c.key.pubHex);
    s.chain.reward(A.c.key.pubHex);
    await s.mine(1);
    await sync();
    const room = await A.c.createRoom({ name: 'General', type: 'public' });
    await s.mine();
    await sync();
    await A.c.send(room.id, 'before the mined coins mature');
    await s.mine(120);
    await sync();
    await A.c.send(room.id, 'after the mined coins mature');
    await s.mine();
    await sync();

    // With only mined coins left, one is moved to a normal output first, and the sender is still identified.
    for (const [k, u] of s.chain.utxos) if (u.address === A.c.address && u.script.length === 50) s.chain.utxos.delete(k);
    A.c.client.local.clear();
    await A.c.send(room.id, 'mined coins only');
    await A.c.send(room.id, 'and again');
    await A.c.send(room.id, 'long '.repeat(300));
    await s.mine();
    await sync();
    const h = await A.c.history(room.id);
    assert.deepEqual(h.map((m) => m.text.slice(0, 30)), ['before the mined coins mature', 'after the mined coins mature', 'mined coins only', 'and again', 'long '.repeat(6)]);
    assert.ok(h.every((m) => m.from === A.c.key.pubHex), 'every message carries the sender key');
  });
}

test('profiles: published by one core, read by another, replaced and cleared', { skip: !haveGateway && 'pchat-gateway is not installed' }, async (t) => {
  const s = await setup();
  t.after(s.close);
  const A = await s.core(false), B = await s.core(true);
  const me = A.c.key.pubHex;
  await assert.rejects(A.c.setProfile({ handle: 'jane' }), /Not enough coins/);
  await A.c.faucet();
  await s.mine();
  const pic = new Uint8Array(2000).fill(0xff); // needs several transactions
  pic.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 64, 0, 0, 0, 64]);
  const b64 = Buffer.from(pic).toString('base64');
  await A.c.setProfile({ handle: 'jane', avatar: b64 });
  assert.equal((await A.c.profiles([me]))[me].handle, 'jane', 'shown before it is mined');
  await s.mine();
  await B.c.tick();
  const seen = (await B.c.profiles([me]))[me];
  assert.equal(seen.handle, 'jane');
  assert.equal(seen.avatar, 'data:image/png;base64,' + b64);
  assert.equal(seen.fingerprint.replace(/-/g, ''), me.slice(2, 14));

  await A.c.setProfile({ handle: 'Jane Diane', avatar: null });
  await s.mine();
  await B.c.tick();
  for (const k of B.c.client.known.values()) k.at = 0; // skip the one-minute cache
  assert.deepEqual((await B.c.profiles([me]))[me], { handle: 'Jane Diane', avatar: null, fingerprint: seen.fingerprint });
  await assert.rejects(A.c.setProfile({ avatar: Buffer.from('<svg/>').toString('base64') }), /WebP or PNG/);
});
