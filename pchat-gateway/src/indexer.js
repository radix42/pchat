// Follows one data chain and indexes every pchat frame by its 8-byte room tag.
// The gateway never needs to know which room a tag belongs to; clients ask for the tags they can compute.
//
// Storage under DATA_DIR/index: <chain>.jsonl (one item per line) and <chain>.json (height + recent block hashes).
// Reorgs: each new block's parent hash is checked against the stored hash; on a mismatch the indexer steps back
// a block, drops what it indexed there, and tries again.
import fs from 'node:fs';
import path from 'node:path';
import { parseFrame } from 'pchat-client/frame';

const KEEP_HASHES = 200;
const PENDING_TTL = 24 * 3600_000;
const BATCH = 100;
const order = (a, b) => (a.height ?? Infinity) - (b.height ?? Infinity) || a.index - b.index || a.sub - b.sub;

export class Indexer {
  constructor(adapter, dataDir) {
    this.a = adapter;
    this.dir = path.join(dataDir, 'index');
    fs.mkdirSync(this.dir, { recursive: true });
    this.itemsFile = path.join(this.dir, `${adapter.id}.jsonl`);
    this.stateFile = path.join(this.dir, `${adapter.id}.json`);
    this.height = null; // last indexed block
    this.hashes = {};
    this.byTag = new Map();
    this.pending = new Map(); // txid -> items seen at broadcast, not yet in a block
    this.listeners = new Set();
    this.stopped = false;
    this.load();
  }

  load() {
    if (fs.existsSync(this.stateFile)) Object.assign(this, JSON.parse(fs.readFileSync(this.stateFile, 'utf8')));
    if (!fs.existsSync(this.itemsFile)) return;
    for (const line of fs.readFileSync(this.itemsFile, 'utf8').split('\n')) {
      if (!line) continue;
      const it = JSON.parse(line);
      if (this.height !== null && it.height > this.height) continue; // written after the last saved state
      this.add(it);
    }
  }
  saveState() {
    const tmp = this.stateFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ height: this.height, hashes: this.hashes }));
    fs.renameSync(tmp, this.stateFile);
  }
  add(it) {
    if (!this.byTag.has(it.tag)) this.byTag.set(it.tag, []);
    this.byTag.get(it.tag).push(it);
  }

  // Items a client asked for: confirmed ones from `from` upward, then pending ones, in chain order.
  query(tags, from = 0) {
    const out = [];
    for (const t of new Set(tags)) for (const it of this.byTag.get(t) || []) if (it.height >= from) out.push(it);
    const want = new Set(tags);
    for (const items of this.pending.values()) for (const it of items) if (want.has(it.tag)) out.push(it);
    return out.sort(order);
  }

  // Frames from a transaction this gateway just relayed: indexed right away as pending (height null).
  addPending(txid, rawItems, now = Date.now()) {
    const items = this.tagItems(rawItems, { height: null, time: Math.floor(now / 1000) });
    if (!items.length) return;
    this.pending.set(txid, items.map((it) => ({ ...it, seen: now })));
    for (const it of items) this.emit(it);
  }

  tagItems(raw, extra) {
    const out = [];
    for (const r of raw) {
      const f = parseFrame(Buffer.from(r.frame, 'hex'));
      if (f) out.push({ tag: f.tag, ...r, ...extra });
    }
    return out;
  }

  emit(it) { for (const fn of this.listeners) { try { fn(it); } catch (e) { console.error('[index] listener', e.message); } } }

  rollback() {
    delete this.hashes[this.height];
    this.height -= 1;
    for (const [tag, items] of this.byTag) {
      const keep = items.filter((it) => it.height <= this.height);
      if (keep.length) this.byTag.set(tag, keep); else this.byTag.delete(tag);
    }
    const all = [...this.byTag.values()].flat().sort(order);
    fs.writeFileSync(this.itemsFile, all.map((it) => JSON.stringify(it) + '\n').join(''));
    this.saveState();
    console.warn(`[index] ${this.a.id}: reorg, stepped back to ${this.height}`);
  }

  async poll() {
    const tip = await this.a.tip();
    if (this.height === null) { this.height = (this.a.startHeight ?? tip) - 1; this.saveState(); }
    for (let n = 0; n < BATCH && this.height < tip && !this.stopped; n++) {
      const h = this.height + 1;
      const b = await this.a.block(h);
      const known = this.hashes[this.height];
      if (known && b.prev && b.prev !== known) { this.rollback(); continue; }
      const items = this.tagItems(b.items, { height: h, time: b.time });
      if (items.length) fs.appendFileSync(this.itemsFile, items.map((it) => JSON.stringify(it) + '\n').join(''));
      this.hashes[h] = b.hash;
      delete this.hashes[h - KEEP_HASHES];
      this.height = h;
      this.saveState();
      for (const it of items) {
        this.add(it);
        this.pending.delete(it.txid);
        this.emit(it);
      }
    }
    const now = Date.now();
    for (const [txid, items] of this.pending) if (now - items[0].seen > PENDING_TTL) this.pending.delete(txid);
  }

  async run() {
    while (!this.stopped) {
      try { await this.poll(); } catch (e) { console.error(`[index] ${this.a.id}: ${e.message}`); }
      await new Promise((r) => { this.timer = setTimeout(r, this.a.pollMs); });
    }
  }
  stop() { this.stopped = true; clearTimeout(this.timer); }
}
