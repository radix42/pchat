// The gateway interface PchatClient expects (v0.2), with chain reads and writes served by this computer's
// own node once it has caught up. Until then, and for everything that isn't chain data (the public
// directory, room creation, faucet coins, invites), calls go to the user's gateway on port 8080.
import { itemsFromTx } from './localchain.js';
import { isP2pk } from './pchat/chains/komodo.js';

export class LocalGateway {
  // home(): the GwHttp for the user's gateway. local(chain): { ready, call(method, params), indexer } or null.
  constructor({ home, local }) {
    this.home = home;
    this.local = local;
  }
  get base() { try { return this.home().base; } catch { return null; } } // put into invite links
  ready(chain) { const l = this.local(chain); return l && l.ready() ? l : null; }

  chains() { return this.home().chains(); }
  directory() { return this.home().directory(); }
  room(id) { return this.home().room(id); }
  createRoom(b) { return this.home().createRoom(b); }
  faucet(chain, address) { return this.home().faucet(chain, address); }
  invite(chain) { return this.home().invite(chain); }
  redeem(token, address) { return this.home().redeem(token, address); }

  async tip(chain) {
    const l = this.ready(chain);
    return l ? { height: l.indexer.height } : this.home().tip(chain);
  }

  // Spendable outputs only: mined coins (coinbase) under 101 confirmations can't be spent yet.
  async account(chain, address) {
    const l = this.ready(chain);
    if (!l) return this.home().account(chain, address);
    const [list, tip] = await Promise.all([l.call('getaddressutxos', [{ addresses: [address] }]), l.call('getblockcount', [])]);
    const utxos = [];
    for (const u of list) {
      if (!(u.satoshis > 0)) continue;
      if (tip - u.height + 1 <= 100) {
        const tx = await l.call('getrawtransaction', [u.txid, 1]);
        if (tx.vin?.[0]?.coinbase) continue;
      }
      utxos.push({ txid: u.txid, vout: u.outputIndex, value: u.satoshis, ...(isP2pk(u.script) && { p2pk: true }) });
    }
    return { utxos };
  }

  async broadcast(chain, hex) {
    const l = this.ready(chain);
    if (!l) return this.home().broadcast(chain, hex);
    const txid = await l.call('sendrawtransaction', [hex]);
    const tx = await l.call('decoderawtransaction', [hex]).catch(() => null);
    if (tx) l.indexer.addPending(txid, itemsFromTx({ ...tx, txid }, 0));
    return { txid };
  }

  async messages(chain, tags, from = 0) {
    const l = this.ready(chain);
    return l ? l.indexer.query(tags, from) : this.home().messages(chain, tags, from);
  }
}
