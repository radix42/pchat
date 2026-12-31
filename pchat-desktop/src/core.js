import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PchatClient, Key } from './pchat/index.js';
import { avatarBytes, fingerprint } from './pchat/profile.js';
import { NodeManager } from './nodes.js';
import { Indexer } from './indexer.js';
import { localChainAdapter } from './localchain.js';
import { LocalGateway } from './localgateway.js';
import { GwHttp } from './gwhttp.js';
import { Vault } from './vault.js';
import { JsonFile } from './jsonfile.js';
import { normalizeGateway, validateChainDesc, validateRoom, parseInvite, GATEWAY_PORT } from './validate.js';

// The data chain this version runs and mines. Rooms on other chains (Bitcoin, Ethereum) aren't offered yet.
export const CHAIN = 'pchat';
const PARAM_FILES = ['sapling-spend.params', 'sapling-output.params', 'sprout-groth16.params'];
const err = (message, code, data) => Object.assign(new Error(message), { code, data });

// v0.2: one local komodod for the whole pchat chain, shared by every room on it. The node mines with this
// identity's key and feeds a local index of pchat messages by room tag, so reading and sending go through
// this computer's own node once it has caught up with the chain.
export class PchatCore {
  constructor({ userData, cipher = null, emit = () => {}, platform = process.platform, env = process.env, fetchImpl = fetch, pollMs = 3000, nodes = null }) {
    this.userData = userData;
    this.cipher = cipher;
    this.emit = emit;
    this.platform = platform;
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.pollMs = pollMs;
    this.injectedNodes = nodes;
    this.key = null;
    this.client = null;
    this.coins = null; // { spendable, immature } in satoshis, from the local node
    this.chainError = null;
    this.busy = false;
    this.fresh = false; // new messages indexed since the last tick
  }

  async init() {
    fs.mkdirSync(this.userData, { recursive: true });
    this.settings = new JsonFile(path.join(this.userData, 'settings.json'), { gateways: [], komodod: '', threads: 1, mining: true });
    this.chainFile = new JsonFile(path.join(this.userData, 'chain.json'), {}); // last chain details seen, so the node can start offline
    this.vault = new Vault({ file: path.join(this.userData, 'vault.json'), cipher: this.cipher });
    this.nodes = this.injectedNodes || new NodeManager({ komodod: this.settings.value.komodod, dataRoot: path.join(this.userData, 'chains'), platform: this.platform });
    await this.nodes.reapStale();
    // Joined rooms, including private room keys, live in the encrypted vault.
    this.store = {
      get: async (k) => { const v = this.vault.get('store_' + k); return v ? JSON.parse(v) : null; },
      set: async (k, v) => this.vault.set('store_' + k, JSON.stringify(v)),
    };
    this.local = new LocalGateway({ home: () => this.home(), local: (chain) => this.localChain(chain) });
    const hex = this.vault.get('identity');
    if (hex) await this.useKey(Key.fromHex(hex));
    this.timer = setInterval(() => this.tick().catch(() => {}), this.pollMs);
    this.timer.unref?.();
  }

  gw(base) { return new GwHttp(base, { allowed: () => this.settings.value.gateways, fetchImpl: this.fetchImpl }); }
  home() {
    const g = this.settings.value.gateways[0];
    if (!g) throw err('Add a gateway in Settings first.', 'NO_GATEWAY');
    return this.gw(g);
  }
  need() { if (!this.key) throw err('Create or restore your identity first.', 'NO_KEY'); }
  get desc() { return this.chainFile.value.name ? this.chainFile.value : null; }
  get address() { return this.key ? this.key.addressOn({ kind: 'komodo' }) : null; }

  // The local node and index for a chain, if this computer runs one.
  localChain(chain) {
    if (chain !== CHAIN || !this.desc || !this.indexer) return null;
    const name = this.desc.name;
    return {
      indexer: this.indexer,
      call: (m, p) => this.nodes.call(name, m, p),
      // Use the local node only once it is up to date and the index has caught up with it.
      ready: () => {
        const st = this.nodes.status(name);
        return st.state === 'ready' && this.indexer.height !== null && this.indexer.height >= (st.blocks ?? Infinity) - 1;
      },
    };
  }

  // ---- identity -----------------------------------------------------------------------------------
  async useKey(key) {
    this.key = key;
    this.client = new PchatClient({ gateway: this.local, key, store: this.store });
    await this.startChain();
  }
  async identityCreate() {
    const key = Key.generate();
    this.vault.set('identity', key.toHex());
    await this.useKey(key);
    return { mnemonic: key.toMnemonic() };
  }
  async identityRestore(words) {
    const key = Key.fromMnemonic(String(words || '').trim().toLowerCase().replace(/\s+/g, ' '));
    this.vault.set('identity', key.toHex());
    await this.useKey(key);
    return true;
  }
  showMnemonic() { this.need(); return { mnemonic: this.key.toMnemonic() }; }

  // ---- the chain node -----------------------------------------------------------------------------
  // Fetches the chain's details from the gateway (falls back to the last copy saved), then starts the node.
  async startChain() {
    if (!this.key) return;
    try {
      if (this.settings.value.gateways.length) {
        const list = await this.home().chains();
        const raw = Array.isArray(list) ? list.find((c) => c.id === CHAIN) : null;
        if (!raw) throw err(`Your gateway doesn't serve the ${CHAIN} chain.`);
        const d = validateChainDesc(raw);
        if (this.desc && this.desc.name !== d.name) throw err(`Your gateway now runs chain ${d.name}, but this computer has ${this.desc.name}. Delete chain.json to switch.`);
        this.chainFile.value = d;
        this.chainFile.save();
      }
    } catch (e) {
      if (!this.desc) { this.chainError = e.message; return; }
    }
    if (!this.desc) { this.chainError = 'Add a gateway in Settings to find the pchat chain.'; return; }
    if (!this.indexer) {
      this.indexer = new Indexer(localChainAdapter(CHAIN, (m, p) => this.nodes.call(this.desc.name, m, p)), path.join(this.userData, 'index-' + this.desc.name));
      this.indexer.listeners.add(() => { this.fresh = true; });
    }
    try {
      await this.nodes.start({ chain: this.desc }, { pubkey: this.key.pubHex, mine: this.settings.value.mining !== false, threads: this.settings.value.threads });
      this.chainError = null;
    } catch (e) {
      this.chainError = e.message;
    }
  }

  // ---- settings and checks ------------------------------------------------------------------------
  paramsDir() {
    if (this.platform === 'win32') return path.join(this.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ZcashParams');
    if (this.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'ZcashParams');
    return path.join(os.homedir(), '.zcash-params');
  }
  setupCheck() {
    const k = this.settings.value.komodod;
    const dir = this.paramsDir();
    return {
      komodod: !!k && fs.existsSync(k),
      paramsDir: dir,
      params: PARAM_FILES.map((f) => ({ file: f, found: fs.existsSync(path.join(dir, f)) })),
    };
  }
  async saveSettings(s) {
    const gateways = [...new Set((s.gateways || []).map((g) => String(g).trim()).filter(Boolean).map(normalizeGateway))];
    const komodod = String(s.komodod || '').trim().replace(/^"(.*)"$/, '$1'); // tolerate a path pasted with quotes
    const threads = Math.max(1, Math.min(Math.floor(+s.threads) || 1, 8));
    this.settings.value = { ...this.settings.value, gateways, komodod, threads };
    this.settings.save();
    this.nodes.setKomodod(komodod);
    await this.startChain();
    return this.state();
  }
  async setMining(on) {
    this.settings.value.mining = !!on;
    this.settings.save();
    if (this.desc) {
      try { await this.nodes.setMining(this.desc.name, on, this.settings.value.threads); } catch { /* node still starting; applies on next start */ }
    }
    return true;
  }

  chainStatus() {
    if (!this.desc) return { state: 'needs-setup', error: this.chainError || 'Not set up yet' };
    const st = this.nodes.status(this.desc.name);
    const local = this.localChain(CHAIN);
    return {
      name: this.desc.name, mining: this.settings.value.mining !== false, ...st,
      ...(this.chainError && st.state === 'stopped' ? { state: 'needs-setup', error: this.chainError } : {}),
      coins: this.coins, indexed: this.indexer?.height ?? null, local: !!local?.ready(),
    };
  }

  async roomList() {
    if (!this.client) return [];
    return (await this.client.rooms()).map((r) => ({ id: r.id, name: r.name, type: r.type, chain: r.chain }));
  }

  async state() {
    return {
      hasKey: !!this.key,
      address: this.address,
      pubkey: this.key?.pubHex || null,
      encrypted: this.vault.encrypted,
      settings: this.settings.value,
      gatewayPort: GATEWAY_PORT,
      setup: this.setupCheck(),
      chain: this.chainStatus(),
      rooms: await this.roomList(),
    };
  }

  // ---- rooms --------------------------------------------------------------------------------------
  async directory() {
    this.need();
    const joined = new Set((await this.client.rooms()).map((r) => r.id));
    const out = [];
    for (const raw of await this.home().directory()) {
      try {
        const v = validateRoom(raw);
        if (v.chain === CHAIN) out.push({ ...v, joined: joined.has(v.id) });
      } catch { /* skip a bad entry */ }
    }
    return { rooms: out, gateway: this.home().base };
  }

  fundingNote(r) {
    const f = r.funding;
    if (!f || f.status === 429) return 'Joined.';
    return f.error ? `Joined, but the faucet said: ${f.error}` : 'Joined. Starter coins are on their way.';
  }

  async joinPublic({ id }) {
    this.need();
    validateRoom(await this.home().room(id));
    const r = await this.client.joinPublic(id);
    return { id: r.id, note: this.fundingNote(r) };
  }

  async createRoom({ name, type }) {
    this.need();
    if (!['public', 'private'].includes(type)) throw err('Choose public or private.');
    const n = String(name || '').trim();
    if (!n) throw err('Name the room first.');
    const r = await this.client.createRoom(n, { type, chain: CHAIN });
    return { id: r.id, note: this.fundingNote(r) };
  }

  // Invites are redeemed at the gateway that issued them, which has to be this computer's gateway.
  async joinInvite(link, trustGateway = false) {
    this.need();
    const inv = parseInvite(link);
    const gws = this.settings.value.gateways;
    if (!gws.includes(inv.gateway)) {
      if (!trustGateway) throw err(`This invite uses a gateway that is not in your settings: ${inv.gateway}`, 'UNKNOWN_GATEWAY', { gateway: inv.gateway });
      this.settings.value.gateways = [inv.gateway, ...gws];
      this.settings.save();
      await this.startChain();
    } else if (gws[0] !== inv.gateway) {
      throw err(`This invite is from ${inv.gateway}. Move it to the top of your gateway list in Settings to join.`);
    }
    const r = await this.client.redeemInvite(link);
    return { id: r.id };
  }

  async leaveRoom(id) { this.need(); await this.client.leaveRoom(id); return true; }

  // ---- chat ---------------------------------------------------------------------------------------
  history(id) { this.need(); return this.client.history(id); }
  async send(id, text) { this.need(); const t = await this.client.send(id, String(text)); this.fresh = true; return t; }
  async edit(id, ref, text) { this.need(); const t = await this.client.edit(id, ref, String(text)); this.fresh = true; return t; }
  async hide(id, ref) { this.need(); const t = await this.client.hide(id, ref); this.fresh = true; return t; }
  async invite(id) { this.need(); return { link: await this.client.createInvite(id) }; }
  async faucet() {
    this.need();
    const r = await this.client.fund(CHAIN);
    if (r?.error) throw err(`The faucet said: ${r.error}`);
    return true;
  }

  // ---- profiles -----------------------------------------------------------------------------------
  // { pubkey: { handle, avatar, fingerprint } } for each key; avatar is a checked data: URL or null.
  async profiles(pubkeys) {
    this.need();
    const found = await this.client.profiles(CHAIN, (Array.isArray(pubkeys) ? pubkeys : []).slice(0, 1000));
    return Object.fromEntries([...found].map(([p, v]) => [p, { ...v, fingerprint: fingerprint(p) }]));
  }
  // Publishes only what is given: handle ('' clears it) and/or avatar (base64 image, null clears it).
  async setProfile({ handle, avatar } = {}) {
    this.need();
    try {
      if (handle !== undefined) await this.client.setHandle(CHAIN, String(handle));
      if (avatar !== undefined) await this.client.setAvatar(CHAIN, avatar === null ? null : avatarBytes(String(avatar)));
    } catch (e) {
      if (e.code === 'FUNDS') throw err('Not enough coins to publish. Open a room and choose Get coins, or wait for mined coins to mature.');
      throw e;
    }
    this.fresh = true;
    return true;
  }

  // Coins at this identity's address on the local node: spendable now, and mined but still maturing.
  async balance() {
    const name = this.desc.name;
    const [list, tip] = await Promise.all([
      this.nodes.call(name, 'getaddressutxos', [{ addresses: [this.address] }]),
      this.nodes.call(name, 'getblockcount', []),
    ]);
    let spendable = 0, immature = 0;
    for (const u of list) {
      if (!(u.satoshis > 0)) continue;
      let young = false;
      if (tip - u.height + 1 <= 100) young = !!(await this.nodes.call(name, 'getrawtransaction', [u.txid, 1])).vin?.[0]?.coinbase;
      if (young) immature += u.satoshis; else spendable += u.satoshis;
    }
    return { spendable, immature };
  }

  // ---- background loop ----------------------------------------------------------------------------
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.nodes.poll();
      if (this.desc && this.key && this.nodes.status(this.desc.name).blocks !== undefined) {
        try { // catch up in batches, a bounded number per tick so the UI keeps updating
          for (let i = 0; i < 20; i++) { const before = this.indexer.height; await this.indexer.poll(); if (this.indexer.height === before) break; }
        } catch { /* node still loading; retry next tick */ }
        try { this.coins = await this.balance(); } catch { /* keep the last figure */ }
      }
      if (this.fresh) { this.fresh = false; this.emit('messages', {}); }
      this.emit('status', { chain: this.chainStatus(), rooms: await this.roomList() });
    } finally { this.busy = false; }
  }

  async shutdown() {
    clearInterval(this.timer);
    this.indexer?.stop();
    await this.nodes?.stopAll();
  }
}
