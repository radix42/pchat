import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGateway, validateChainDesc, validateRoom, parseInvite } from '../src/validate.js';

test('gateway addresses are forced onto port 8080', () => {
  assert.equal(normalizeGateway('203.0.113.10'), 'http://203.0.113.10:8080');
  assert.equal(normalizeGateway('http://gw.example:8080/'), 'http://gw.example:8080');
  assert.equal(normalizeGateway('https://gw.example'), 'https://gw.example:8080');
  assert.throws(() => normalizeGateway('gw.example:9000'), /port 8080/);
  assert.throws(() => normalizeGateway(''), /Enter/);
});

const good = {
  id: 'pchat', kind: 'komodo', name: 'PCHAT', ready: true,
  node: { flags: ['-ac_name=PCHAT', '-ac_supply=1000000000', '-ac_reward=100000000', '-ac_blocktime=10'], peers: ['203.0.113.10:19000', 'gw.example:19001'] },
};
const withFlags = (flags) => ({ ...good, node: { ...good.node, flags } });

test('chain details from GET /chains are checked before they reach a command line', () => {
  assert.deepEqual(validateChainDesc(good), { id: 'pchat', name: 'PCHAT', flags: ['-ac_supply=1000000000', '-ac_reward=100000000', '-ac_blocktime=10'], peers: good.node.peers, ready: true });
  assert.throws(() => validateChainDesc({ ...good, name: '../evil' }), /chain name/);
  assert.throws(() => validateChainDesc({ ...good, kind: 'bitcoin' }), /not a Komodo/);
  assert.throws(() => validateChainDesc(withFlags([...good.node.flags, '-datadir=C:\\x'])), /Refused/);
  assert.throws(() => validateChainDesc(withFlags(['-ac_name=OTHER', '-ac_supply=1'])), /different chain/);
  assert.throws(() => validateChainDesc(withFlags(['-ac_blocktime=10'])), /ac_supply/);
  assert.throws(() => validateChainDesc({ ...good, node: { ...good.node, peers: ['evil.example:99999'] } }), /peer/);
  assert.throws(() => validateChainDesc({ ...good, node: { ...good.node, peers: ['x; calc:1'] } }), /peer/);
  assert.throws(() => validateChainDesc({ ...good, node: { ...good.node, peers: [] } }), /peers/);
});

test('public rooms need a real id and chain', () => {
  const r = validateRoom({ id: 'a1b2c3d4e5f60718', name: 'General', chain: 'pchat', created: 5 });
  assert.deepEqual(r, { id: 'a1b2c3d4e5f60718', name: 'General', chain: 'pchat', created: 5 });
  assert.throws(() => validateRoom({ id: '../x', name: 'x', chain: 'pchat' }), /room id/);
  assert.throws(() => validateRoom({ id: 'a1b2c3d4e5f60718', name: 'x', chain: 'Bad Chain!' }), /chain id/);
});

test('invite links are parsed strictly, and v0.1 links are explained', () => {
  const token = 'a'.repeat(32), frag = 'eyJpIjoiYTFiMmMzZDRlNWY2MDcxOCJ9';
  assert.deepEqual(parseInvite(`pchat://join/${token}?g=${encodeURIComponent('http://gw.example:8080')}#${frag}`), { token, gateway: 'http://gw.example:8080' });
  assert.throws(() => parseInvite('https://gw.example/x'), /not a pchat/);
  assert.throws(() => parseInvite(`pchat://join/short?g=gw.example#${frag}`), /token/);
  assert.throws(() => parseInvite(`pchat://join/${token}?g=gw.example:9#${frag}`), /port 8080/);
  assert.throws(() => parseInvite(`pchat://join/${token}?g=gw.example#${'b'.repeat(64)}.1`), /before v0.2/);
});
