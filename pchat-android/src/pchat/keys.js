import { secp256k1 } from '@noble/curves/secp256k1.js';
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { kindOf } from './chains/index.js';
import { wif } from './chains/komodo.js';

// A user's identity: one secp256k1 key, used on every chain. Its compressed public key is the user ID
// in every room; each chain derives its own address from it. The 32-byte key doubles as 24-word backup
// entropy, so the recovery phrase is the key. Store it only in the platform's secure storage.
export class Key {
  constructor(priv) {
    this.priv = priv;
    this.pub = secp256k1.getPublicKey(priv, true);
  }
  static generate() { return new Key(secp256k1.utils.randomSecretKey()); }
  static fromHex(h) { return new Key(hexToBytes(h)); }
  static fromMnemonic(words) {
    if (!validateMnemonic(words, wordlist)) throw new Error('Invalid recovery phrase');
    return new Key(mnemonicToEntropy(words, wordlist));
  }
  toHex() { return bytesToHex(this.priv); }
  toMnemonic() { return entropyToMnemonic(this.priv, wordlist); }
  get pubHex() { return bytesToHex(this.pub); }
  // Address on a chain described by the gateway (GET /chains), e.g. R... for the asset chain, tb1... on testnet4, 0x... on Sepolia.
  addressOn(desc) { return kindOf(desc).address(this.pub, desc); }
  // Wallet import format for Komodo chains (compressed key), as komodod's `importprivkey` expects.
  toWif(desc) { return wif(this.priv, desc); }
}
