import * as SecureStore from 'expo-secure-store';

const read = async (k, d) => { const v = await SecureStore.getItemAsync(k); return v ? JSON.parse(v) : d; };

export const loadKeyHex = () => SecureStore.getItemAsync('pchat_key');
export const saveKeyHex = (h) => SecureStore.setItemAsync('pchat_key', h);

// The client library keeps its joined rooms (including private room keys) under one key, 'rooms'.
// SecureStore warns about values over 2 KB, so each room is stored as its own entry plus an index of ids.
// v0.2 uses new entry names, so rooms from v0.1 (one chain per room) are left behind untouched.
export const store = {
  async get(name) {
    if (name !== 'rooms') return read('v2_' + name, null);
    const ids = await read('v2_room_ids', []);
    const out = {};
    for (const id of ids) {
      const r = await read('v2_room_' + id, null);
      if (r) out[id] = r;
    }
    return out;
  },
  async set(name, value) {
    if (name !== 'rooms') return SecureStore.setItemAsync('v2_' + name, JSON.stringify(value));
    const before = await read('v2_room_ids', []);
    const ids = Object.keys(value || {});
    for (const id of ids) await SecureStore.setItemAsync('v2_room_' + id, JSON.stringify(value[id]));
    for (const id of before) if (!ids.includes(id)) await SecureStore.deleteItemAsync('v2_room_' + id);
    await SecureStore.setItemAsync('v2_room_ids', JSON.stringify(ids));
  },
};
