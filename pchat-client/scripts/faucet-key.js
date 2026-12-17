// Prints a fresh faucet key for the gateway, plus the faucet's address on each chain.
// One key serves every chain: the asset chain's premine goes to it, and you fund its testnet addresses
// from public faucets. Keep FAUCET_KEY secret; anyone with it controls the faucet's coins.
import { Key } from '../src/keys.js';

const k = Key.generate();
console.log(`export FAUCET_KEY=${k.toHex()}`);
console.log('');
console.log(`# pchat asset chain (premine lands here): ${k.addressOn({ kind: 'komodo' })}`);
console.log(`# Bitcoin testnet4 (fund from a testnet4 faucet): ${k.addressOn({ kind: 'bitcoin', network: 'testnet4' })}`);
console.log(`# Ethereum Sepolia (fund from a Sepolia faucet): ${k.addressOn({ kind: 'ethereum' })}`);
