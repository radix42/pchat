import { createBase58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { cfg } from './config.js';
import { openStore } from './store.js';
import { createGateway } from './server.js';
import { createKomodo } from './chains/komodo.js';
import { createBitcoin } from './chains/bitcoin.js';
import { createEthereum } from './chains/ethereum.js';

function faucetKey() {
  let priv;
  if (cfg.faucetKey) priv = hexToBytes(cfg.faucetKey.replace(/^0x/, ''));
  else if (cfg.faucetWif) priv = createBase58check(sha256).decode(cfg.faucetWif).subarray(1, 33);
  else throw new Error('Set FAUCET_KEY (run: node ../pchat-client/scripts/faucet-key.js)');
  const pub = secp256k1.getPublicKey(priv, true);
  return { priv, pub, pubHex: bytesToHex(pub) };
}

const faucet = faucetKey();
const makers = {
  pchat: () => createKomodo(cfg.pchat, { dataDir: cfg.dataDir, faucet }),
  'btc-testnet4': () => createBitcoin(cfg.btc, { faucet }),
  'eth-sepolia': () => createEthereum(cfg.eth, { faucet }),
};
const adapters = cfg.chains.map((id) => {
  if (!makers[id]) throw new Error(`Unknown chain in CHAINS: ${id} (known: ${Object.keys(makers).join(', ')})`);
  return makers[id]();
});
for (const a of adapters) await a.start();

const gw = createGateway({ adapters, store: openStore(cfg.dataDir), dataDir: cfg.dataDir, cooldownMs: cfg.faucetCooldownMs });
gw.server.listen(cfg.port, () => console.log(`pchat gateway on :${cfg.port} serving ${cfg.chains.join(', ')}`));
