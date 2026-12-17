// End-to-end check against a running gateway: new identity, a public and a private room on one chain,
// send a message to each, read them back.
// Usage: GATEWAY=http://127.0.0.1:8080 CHAIN=pchat node scripts/smoke.js
//        CHAIN can be pchat, btc-testnet4 or eth-sepolia. Bitcoin blocks take ~10 minutes, so be patient there.
import { PchatClient, Key } from '../src/index.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chain = process.env.CHAIN || 'pchat';
const pc = new PchatClient({ gateway: process.env.GATEWAY || 'http://127.0.0.1:8080', key: Key.generate() });
const desc = await pc.chain(chain);
const wait = Math.max(3, desc.blockTime) * 1000;
const tries = Math.ceil((desc.blockTime * 4 * 1000) / wait) + 20;

const pub = await pc.createRoom('smoke-public', { chain });
const priv = await pc.createRoom('smoke-private', { type: 'private', chain });
console.log(`chain ${chain}, address ${await pc.address(chain)}, rooms ${pub.id} / ${priv.id}`);
if (pub.funding?.error) throw new Error(`The faucet refused: ${pub.funding.error}`);
console.log('faucet sent coins, txid', pub.funding?.txid);

console.log('waiting for starter coins...');
for (let i = 0; i < tries && !(await pc.balance(chain)); i++) await sleep(wait);
if (!(await pc.balance(chain))) throw new Error('No coins arrived; check the gateway log and that its faucet is funded');

const ids = [await pc.send(pub.id, 'hello from pchat'), await pc.send(priv.id, 'secret hello from pchat')];
console.log('broadcast accepted:', ids.join(', '));

for (const [room, id] of [[pub, ids[0]], [priv, ids[1]]]) {
  let m = (await pc.history(room.id)).find((x) => x.id === id);
  console.log(`${room.type}: seen ${m?.pending ? 'as pending' : 'NOT seen'} right after sending`);
  console.log(`${room.type}: waiting for it to be mined...`);
  for (let i = 0; i < tries && (!m || m.pending); i++) { await sleep(wait); m = (await pc.history(room.id)).find((x) => x.id === id); }
  if (!m || m.pending) throw new Error(`${room.type} message was accepted but never confirmed`);
  console.log(`PASS ${room.type}:`, JSON.stringify({ text: m.text, height: m.height }));
}
process.exit(0);
