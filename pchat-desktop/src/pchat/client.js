import { Gateway } from './gateway.js';
import { kindOf } from './chains/index.js';
import { makeFrames, parseFrame, assemble, encodeMessage, decodeMessage, hex, SEALED } from './frame.js';
import { publicTag, privateTag, privateTags, windowOf, newRoomId, newRoomKey } from './tags.js';
import { seal, open } from './seal.js';
import { profileTag, isPubkey, cleanHandle, avatarType, foldProfile, emptyProfile, MAX_HANDLE, MAX_AVATAR, MAX_AVATAR_SIDE } from './profile.js';

const b64url = {
  encode: (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  decode: (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))),
};
const SPENT_TTL = 15 * 60_000;
const PROFILE_TTL = 60_000; // how long a profile is reused before asking the chain again
const PROFILE_OVERLAP = 100; // blocks read again on each refresh, for late chunks and short reorgs

// store: anything with get(key) / set(key, value) (sync or async). It holds the joined rooms, including
// private room keys, so back it with the Keychain/Keystore (mobile) or OS credential store (desktop).
export class PchatClient {
  constructor({ gateway, key, store = new Map() }) {
    // gateway: a base URL string, or an object with the same methods as Gateway
    this.gw = typeof gateway === 'string' ? new Gateway(gateway) : gateway;
    this.gatewayUrl = typeof gateway === 'string' ? gateway : null; // for an object, read gateway.base when needed
    this.key = key;
    this.store = store;
    this.descs = null;
    this.known = new Map(); // "chainId:pubkey" -> { base, view, height, at }: profiles already read
    this.local = new Map(); // chainId -> { spent: Map("txid:vout" -> time), change: [], nonce, nonceAt }
  }

  // ---- chains ----
  async chains() {
    if (!this.descs) this.descs = new Map((await this.gw.chains()).map((d) => [d.id, d]));
    return [...this.descs.values()];
  }
  async chain(id) {
    await this.chains();
    const d = this.descs.get(id);
    if (!d) throw new Error(`Unknown chain ${id}`);
    return d;
  }
  async address(chainId) { return this.key.addressOn(await this.chain(chainId)); }
  async tip(chainId) { return (await this.gw.tip(chainId)).height; }

  // Spendable state for this key, corrected for transactions this device sent that the gateway hasn't seen yet.
  async account(chainId) {
    const desc = await this.chain(chainId);
    const acct = await this.gw.account(chainId, this.key.addressOn(desc));
    const loc = this.localOf(chainId);
    const now = Date.now();
    if (desc.kind === 'ethereum') {
      if (loc.nonce != null && now - loc.nonceAt < SPENT_TTL && loc.nonce > Number(acct.nonce)) acct.nonce = String(loc.nonce);
      return acct;
    }
    for (const [k, t] of loc.spent) if (now - t > SPENT_TTL) loc.spent.delete(k);
    const have = new Set(acct.utxos.map((u) => `${u.txid}:${u.vout}`));
    loc.change = loc.change.filter((u) => !have.has(`${u.txid}:${u.vout}`) && now - u.at < SPENT_TTL);
    acct.utxos = [...acct.utxos, ...loc.change].filter((u) => !loc.spent.has(`${u.txid}:${u.vout}`));
    return acct;
  }
  async balance(chainId) {
    const a = await this.account(chainId);
    return a.utxos ? a.utxos.reduce((s, u) => s + u.value, 0) : BigInt(a.balance || 0);
  }
  localOf(chainId) {
    if (!this.local.has(chainId)) this.local.set(chainId, { spent: new Map(), change: [], nonce: null, nonceAt: 0 });
    return this.local.get(chainId);
  }
  // Asks the gateway's faucet for coins on a chain. Returns {txid, amount} on success, or {error, status}
  // when the faucet is off, cooling down, empty or still starting, so callers can show the reason.
  async fund(chainId) {
    const desc = await this.chain(chainId);
    if (!desc.faucet) return { error: 'This chain has no faucet', status: 404 };
    try { return await this.gw.faucet(chainId, this.key.addressOn(desc)); }
    catch (e) { if (e.status === 429 || e.status === 503) return { error: e.message, status: e.status }; throw e; }
  }

  // ---- rooms ----
  async rooms() { return Object.values((await this.store.get('rooms')) || {}); }
  async room(id) {
    const r = ((await this.store.get('rooms')) || {})[id];
    if (!r) throw new Error('Not a member of this room');
    return r;
  }
  async saveRoom(r) {
    const all = (await this.store.get('rooms')) || {};
    all[r.id] = r;
    await this.store.set('rooms', all);
    return r;
  }
  directory() { return this.gw.directory(); }
  async leaveRoom(id) {
    const all = (await this.store.get('rooms')) || {};
    delete all[id];
    await this.store.set('rooms', all);
  }

  // Public rooms are listed in the gateway directory. Private rooms exist only on members' devices:
  // the gateway never learns their id, name or key.
  async createRoom(name, { type = 'public', chain }) {
    const desc = await this.chain(chain);
    let r;
    if (type === 'public') {
      r = { ...(await this.gw.createRoom({ name, chain })), type: 'public' };
    } else {
      r = { id: newRoomId(), name: String(name).slice(0, 60), type: 'private', chain, created: await this.tip(chain), keys: [{ epoch: 1, key: newRoomKey() }] };
    }
    await this.saveRoom(r);
    return { ...r, funding: await this.fund(desc.id) };
  }

  async joinPublic(id) {
    const r = await this.gw.room(id);
    await this.saveRoom({ ...r, type: 'public' });
    return { ...r, type: 'public', funding: await this.fund(r.chain) };
  }

  // Single-use invite. Everything about the room rides in the #fragment, which is never sent to a server;
  // the token only lets the newcomer claim starter coins once.
  async createInvite(id) {
    const r = await this.room(id);
    if (r.type !== 'private') throw new Error('Invites are for private rooms; share public rooms from the directory');
    const { token } = await this.gw.invite(r.chain);
    const frag = b64url.encode(JSON.stringify({ i: r.id, n: r.name, c: r.chain, h: r.created, k: r.keys }));
    return `pchat://join/${token}?g=${encodeURIComponent(this.gatewayUrl || this.gw.base)}#${frag}`;
  }

  async redeemInvite(link) {
    const u = new URL(link);
    const token = u.pathname.replace(/^\/+/, '');
    const f = JSON.parse(b64url.decode(u.hash.slice(1)));
    const r = { id: f.i, name: f.n, type: 'private', chain: f.c, created: f.h, keys: f.k };
    const desc = await this.chain(r.chain);
    await this.gw.redeem(token, this.key.addressOn(desc));
    return this.saveRoom(r);
  }

  // ---- messages ----
  // Returns the txid of the message (its first chunk if it was split).
  async send(roomId, text, { type = 'text', ref = null } = {}) {
    const r = await this.room(roomId);
    const desc = await this.chain(r.chain);
    let msg = encodeMessage({ type, ref, content: text });
    let tag;
    const sealed = r.type === 'private';
    if (sealed) {
      const { key, epoch } = r.keys[r.keys.length - 1];
      tag = privateTag(key, epoch, r.chain, windowOf(await this.tip(r.chain), desc.window));
      msg = seal(key, epoch, tag, msg);
    } else {
      tag = publicTag(r.id);
    }
    return this.publish(r.chain, { tag, sealed, data: msg });
  }

  // Signs and broadcasts one encoded message, split over as many transactions as the chain needs.
  async publish(chainId, { tag, sealed, data }) {
    const desc = await this.chain(chainId);
    const kind = kindOf(desc);
    const frames = makeFrames({ tag, sealed, data, maxPayload: desc.maxPayload });
    let acct = await this.account(chainId), first = null;
    const loc = this.localOf(chainId);
    const spend = (t) => { // use the new change next, and never offer the spent coins again
      const used = new Set(t.spent.map((s) => `${s.txid}:${s.vout}`));
      for (const k of used) loc.spent.set(k, Date.now());
      acct = { ...acct, utxos: acct.utxos.filter((u) => !used.has(`${u.txid}:${u.vout}`)) };
      if (t.change) { acct.utxos.push(t.change); loc.change.push({ ...t.change, at: Date.now() }); }
    };
    const pre = kind.prepareTx?.({ priv: this.key.priv, desc, account: acct, count: frames.length });
    if (pre) { await this.gw.broadcast(chainId, pre.hex); spend(pre); }
    for (const payload of frames) {
      const t = kind.buildTx({ priv: this.key.priv, desc, account: acct, payload });
      await this.gw.broadcast(chainId, t.hex);
      first ||= t.txid;
      if (desc.kind === 'ethereum') {
        acct = { ...acct, nonce: String(t.nonce) };
        loc.nonce = t.nonce; loc.nonceAt = Date.now();
        continue;
      }
      spend(t);
    }
    return first;
  }
  reply(id, ref, text) { return this.send(id, text, { type: 'reply', ref }); }
  edit(id, ref, text) { return this.send(id, text, { type: 'edit', ref }); }
  hide(id, ref) { return this.send(id, '', { type: 'hide', ref }); }

  // ---- profiles (see profile.js) ----
  // Publishes this key's handle, or clears it with ''. Public and permanent: old ones stay on the chain.
  async setHandle(chainId, handle) {
    const h = cleanHandle(handle);
    if (h === null) throw new Error(`Handles can be up to ${MAX_HANDLE} characters`);
    if (!h && String(handle ?? '').trim()) throw new Error('That handle has no visible characters');
    return this.setProfilePart(chainId, 'handle', h);
  }
  // Publishes this key's avatar (WebP or PNG bytes), or clears it with null.
  async setAvatar(chainId, bytes) {
    const b = bytes || new Uint8Array(0);
    if (b.length && !avatarType(b)) throw new Error(`Avatars must be still WebP or PNG images, up to ${MAX_AVATAR} bytes and ${MAX_AVATAR_SIDE}x${MAX_AVATAR_SIDE} pixels`);
    return this.setProfilePart(chainId, 'avatar', b);
  }
  async setProfilePart(chainId, type, content) {
    const txid = await this.publish(chainId, { tag: profileTag(this.key.pubHex), sealed: false, data: encodeMessage({ type, content }) });
    const k = this.known.get(`${chainId}:${this.key.pubHex}`);
    if (k) k.at = 0; // read it again next time
    return txid;
  }

  // Map(pubkey -> { handle, avatar }) for the given keys; avatar is a data: URL. Either is null when not set.
  async profiles(chainId, pubkeys) {
    const keys = [...new Set(pubkeys)].filter(isPubkey);
    const now = Date.now();
    const id = (p) => `${chainId}:${p}`;
    const stale = keys.filter((p) => !(now - this.known.get(id(p))?.at < PROFILE_TTL));
    const fresh = stale.filter((p) => !this.known.has(id(p)));
    const again = stale.filter((p) => this.known.has(id(p)));
    if (stale.length) {
      const tip = await this.tip(chainId);
      if (fresh.length) await this.readProfiles(chainId, fresh, 0, tip, now);
      if (again.length) {
        const from = Math.min(...again.map((p) => this.known.get(id(p)).height)) - PROFILE_OVERLAP;
        await this.readProfiles(chainId, again, Math.max(0, from), tip, now);
      }
    }
    return new Map(keys.map((p) => { const { handle, avatar } = this.known.get(id(p)).view; return [p, { handle, avatar }]; }));
  }
  async profile(chainId, pubkey = this.key.pubHex) { return (await this.profiles(chainId, [pubkey])).get(pubkey); }

  async readProfiles(chainId, pubkeys, from, tip, now) {
    const owner = new Map(pubkeys.map((p) => [profileTag(p), p]));
    const mine = new Map(pubkeys.map((p) => [p, []]));
    for (const it of await this.gw.messages(chainId, [...owner.keys()], from)) {
      const frame = parseFrame(hex.decode(it.frame));
      const p = frame && owner.get(frame.tag);
      if (!p || it.sender?.pubkey !== p || frame.flags & SEALED) continue; // only the key's owner sets its profile
      mine.get(p).push({ ...it, frame });
    }
    for (const [p, items] of mine) {
      const updates = [];
      for (const m of assemble(items)) {
        const msg = decodeMessage(m.data);
        if (msg) updates.push({ ...msg, height: m.height ?? null });
      }
      // Pending updates are shown but not kept, so one that never confirms disappears again.
      const base = foldProfile(this.known.get(`${chainId}:${p}`)?.base || emptyProfile(), updates.filter((u) => u.height !== null));
      this.known.set(`${chainId}:${p}`, { base, view: foldProfile(base, updates.filter((u) => u.height === null)), height: tip, at: now });
    }
  }

  // Map(tag -> epoch | null) of every tag the room may have used between two heights.
  async tagsFor(r, from, to) {
    if (r.type === 'public') return new Map([[publicTag(r.id), null]]);
    const desc = await this.chain(r.chain);
    const m = new Map();
    for (const [tag, v] of privateTags(r.keys, r.chain, desc.window, from, to)) m.set(tag, v.epoch);
    return m;
  }

  // Gateway items -> readable messages. `pending` keeps half-received chunked messages between calls.
  decode(r, items, tagMap, pending = new Map()) {
    const parsed = [];
    for (const it of items) {
      const frame = parseFrame(hex.decode(it.frame));
      if (frame && tagMap.has(frame.tag)) parsed.push({ ...it, frame });
    }
    const out = [];
    for (const m of assemble(parsed, pending)) {
      let data = m.data;
      if (m.flags & SEALED) {
        const epoch = tagMap.get(m.tag);
        const k = r.keys?.find((x) => x.epoch === epoch);
        data = k ? open(k.key, epoch, m.tag, data) : null;
        if (!data) continue; // wrong key or tampered
      }
      const msg = decodeMessage(data);
      if (!msg || msg.type === 'handle' || msg.type === 'avatar') continue; // profiles don't belong in rooms
      out.push({
        id: m.txid, from: m.sender?.pubkey || m.sender?.address, address: m.sender?.address,
        time: m.time ?? null, height: m.height ?? null, pending: m.height == null,
        type: msg.type, ref: msg.ref, ts: msg.ts, text: msg.text,
      });
    }
    return out;
  }

  // Turns a decoded, ordered list into the visible conversation: edits applied, hidden messages marked.
  fold(msgs) {
    const byId = new Map(), out = [];
    for (const m of msgs) {
      if (byId.has(m.id)) { Object.assign(byId.get(m.id), { height: m.height, pending: m.pending }); continue; }
      if (m.type === 'text' || m.type === 'reply' || m.type === 'media') { m.edited = false; m.hidden = false; byId.set(m.id, m); out.push(m); continue; }
      const t = byId.get(m.ref);
      if (!t || t.from !== m.from) continue; // only the author may edit or hide
      if (m.type === 'edit') { t.text = m.text; t.edited = true; }
      if (m.type === 'hide') t.hidden = true; // still on the chain; apps just stop showing it
    }
    return out;
  }

  async history(roomId, { from } = {}) {
    const r = await this.room(roomId);
    const start = from ?? r.created ?? 0;
    const tagMap = await this.tagsFor(r, start, await this.tip(r.chain));
    const items = await this.gw.messages(r.chain, [...tagMap.keys()], start);
    return this.fold(this.decode(r, items, tagMap));
  }

  // onMessage gets each new decoded message (pending first, then again once confirmed, with the same id).
  // Private-room tags rotate, so the subscription is refreshed as the chain advances.
  subscribe(roomId, onMessage, WS) {
    const ws = this.gw.socket(WS);
    const pending = new Map();
    let tagMap = new Map(), timer = null, closed = false;
    const refresh = async () => {
      const r = await this.room(roomId);
      const desc = await this.chain(r.chain);
      const tip = await this.tip(r.chain);
      tagMap = await this.tagsFor(r, tip - desc.window, tip); // previous window too: a sender's tip may lag ours
      if (ws.readyState === 1) ws.send(JSON.stringify({ chain: r.chain, tags: [...tagMap.keys()] }));
      return r;
    };
    let room = null;
    ws.onopen = async () => {
      room = await refresh();
      const desc = await this.chain(room.chain);
      if (room.type === 'private' && !closed) timer = setInterval(() => refresh().catch(() => {}), Math.max(5, desc.blockTime) * 1000);
    };
    ws.onmessage = (ev) => {
      if (!room) return;
      const { item } = JSON.parse(ev.data);
      for (const m of this.decode(room, [item], tagMap, pending)) onMessage(m);
    };
    return () => { closed = true; if (timer) clearInterval(timer); ws.close(); };
  }
}
