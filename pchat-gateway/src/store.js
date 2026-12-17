import fs from 'node:fs';
import path from 'node:path';

// Small JSON state: public rooms, invite tokens. Message indexes live in indexer.js.
// rooms: [{id,name,chain,created,createdAt}], invites: {sha256(token): {chain,used}}
export function openStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'state.json');
  const state = { rooms: [], invites: {} };
  if (fs.existsSync(file)) {
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    // v0.1 rooms each had their own chain from the pool; they don't carry over to shared chains.
    state.rooms = (old.rooms || []).filter((r) => r.created !== undefined && typeof r.chain === 'string' && !r.chain.startsWith('pool_'));
    state.invites = old.version === 2 ? old.invites || {} : {};
  }
  const save = () => {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 2, ...state }, null, 1));
    fs.renameSync(tmp, file);
  };
  return { state, save };
}
