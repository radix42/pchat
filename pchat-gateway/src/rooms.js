import crypto from 'node:crypto';

const err = (status, message) => Object.assign(new Error(message), { status });
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Public room directory, per-chain faucet, and single-use invite tokens.
// Private rooms are never registered here: their id, name and key stay on members' devices.
export function createRooms({ store, chains, cooldownMs }) {
  const { state, save } = store;
  const lastDrip = new Map();
  const chainOf = (id) => {
    const c = chains.get(id);
    if (!c) throw err(404, `Unknown chain ${id}`);
    return c;
  };
  const view = (r) => ({ id: r.id, name: r.name, chain: r.chain, created: r.created, createdAt: r.createdAt });

  async function pay(chainId, address) {
    const { adapter } = chainOf(chainId);
    if (!adapter.validAddress(address)) throw err(400, `Not a valid address on ${chainId}`);
    if (!adapter.ready()) throw err(503, `${chainId} is still starting up; the premine isn't spendable yet`);
    return adapter.drip(address);
  }

  return {
    chainOf,
    directory: () => state.rooms.map(view),
    info(id) {
      const r = state.rooms.find((x) => x.id === id);
      if (!r) throw err(404, 'Room not found');
      return view(r);
    },
    create({ name, chain }) {
      if (!name || typeof name !== 'string') throw err(400, 'name required');
      const c = chainOf(chain);
      const room = { id: crypto.randomBytes(8).toString('hex'), name: name.slice(0, 60), chain, created: Math.max(0, c.indexer.height ?? 0), createdAt: Date.now() };
      state.rooms.push(room);
      save();
      return view(room);
    },
    async faucet(chainId, address) {
      chainOf(chainId);
      const key = `${chainId}:${String(address).toLowerCase()}`;
      if (Date.now() - (lastDrip.get(key) || 0) < cooldownMs) throw err(429, 'Faucet cooldown; try again later');
      lastDrip.set(key, Date.now());
      try { return await pay(chainId, address); } catch (e) { lastDrip.delete(key); throw e; }
    },
    // TODO: require a signed request proving the caller is a member before issuing invites.
    invite(chainId) {
      chainOf(chainId);
      const token = crypto.randomBytes(16).toString('hex');
      state.invites[sha(token)] = { chain: chainId, used: false, at: Date.now() };
      save();
      return { token };
    },
    // Single use: the token is burned before any coins are sent.
    async redeem(token, address) {
      const rec = state.invites[sha(String(token))];
      if (!rec) throw err(404, 'Unknown invite');
      if (rec.used) throw err(410, 'Invite already used');
      if (!chainOf(rec.chain).adapter.validAddress(address)) throw err(400, `Not a valid address on ${rec.chain}`);
      rec.used = true;
      save();
      return { chain: rec.chain, ...(await pay(rec.chain, address)) };
    },
  };
}
