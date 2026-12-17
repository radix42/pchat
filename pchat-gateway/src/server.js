import http from 'node:http';
import { WebSocketServer } from 'ws';
import { Indexer } from './indexer.js';
import { createRooms } from './rooms.js';

const MAX_TAGS = 20000;
const isTag = (t) => typeof t === 'string' && /^[0-9a-f]{16}$/.test(t);
const json = (res, code, obj) => {
  res.writeHead(code, {
    'content-type': 'application/json', 'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS',
  });
  res.end(JSON.stringify(obj));
};
const readBody = (req) => new Promise((ok, no) => {
  let d = '';
  req.on('data', (c) => { d += c; if (d.length > 2e6) { req.destroy(); no(Object.assign(new Error('Body too large'), { status: 413 })); } });
  req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { no(Object.assign(new Error('Bad JSON'), { status: 400 })); } });
});
const bad = (m) => Object.assign(new Error(m), { status: 400 });

// adapters: chain adapters (see chains/). Returns { server, chains, stop }.
export function createGateway({ adapters, store, dataDir, cooldownMs = 3600_000, autoIndex = true }) {
  const chains = new Map(adapters.map((a) => [a.id, { adapter: a, indexer: new Indexer(a, dataDir) }]));
  const rooms = createRooms({ store, chains, cooldownMs });
  const tagsOf = (b) => {
    if (!Array.isArray(b.tags) || b.tags.length > MAX_TAGS || !b.tags.every(isTag)) throw bad(`tags: up to ${MAX_TAGS} 16-hex-digit tags`);
    return b.tags;
  };

  const routes = [
    ['GET', /^\/health$/, async () => ({ ok: true, chains: Object.fromEntries([...chains].map(([id, c]) => [id, { height: c.indexer.height, ready: c.adapter.ready() }])) })],
    ['GET', /^\/chains$/, async () => [...chains.values()].map((c) => ({ ...c.adapter.describe(), height: c.indexer.height }))],
    ['GET', /^\/chains\/([\w-]+)\/tip$/, async (m) => ({ height: rooms.chainOf(m[1]).indexer.height })],
    ['GET', /^\/chains\/([\w-]+)\/accounts\/([\w-]+)$/, async (m) => {
      const { adapter } = rooms.chainOf(m[1]);
      if (!adapter.validAddress(m[2])) throw bad('Not a valid address');
      return adapter.account(m[2]);
    }],
    ['POST', /^\/chains\/([\w-]+)\/tx$/, async (m, b) => {
      const c = rooms.chainOf(m[1]);
      if (typeof b.hex !== 'string' || !/^(0x)?[0-9a-fA-F]+$/.test(b.hex)) throw bad('hex required');
      const { txid, items } = await c.adapter.broadcast(b.hex);
      c.indexer.addPending(txid, items);
      return { txid };
    }],
    ['POST', /^\/chains\/([\w-]+)\/messages$/, async (m, b) => rooms.chainOf(m[1]).indexer.query(tagsOf(b), +b.from || 0)],
    ['POST', /^\/chains\/([\w-]+)\/faucet$/, async (m, b) => rooms.faucet(m[1], String(b.address || ''))],
    ['GET', /^\/directory$/, async () => rooms.directory()],
    ['POST', /^\/rooms$/, async (m, b) => rooms.create(b)],
    ['GET', /^\/rooms\/(\w+)$/, async (m) => rooms.info(m[1])],
    ['POST', /^\/invites$/, async (m, b) => rooms.invite(b.chain)],
    ['POST', /^\/invites\/redeem$/, async (m, b) => rooms.redeem(b.token, String(b.address || ''))],
  ];

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return json(res, 204, {});
    const url = new URL(req.url, 'http://x');
    for (const [method, re, fn] of routes) {
      const m = method === req.method && re.exec(url.pathname);
      if (!m) continue;
      try { return json(res, 200, await fn(m, req.method === 'POST' ? await readBody(req) : {}, url)); }
      catch (e) {
        if (!e.status || e.status >= 500) console.error(`[http] ${req.method} ${url.pathname}: ${e.message}`);
        return json(res, e.status || 500, { error: e.message });
      }
    }
    json(res, 404, { error: 'Not found' });
  });

  // Live stream: a client sends {chain, tags} (any time, to replace its subscription) and receives {chain, item}
  // for every matching message, pending ones included.
  const wss = new WebSocketServer({ server, path: '/ws' });
  const subs = new Map(); // ws -> {chain, tags:Set}
  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      try {
        const b = JSON.parse(data);
        rooms.chainOf(b.chain);
        subs.set(ws, { chain: b.chain, tags: new Set(tagsOf(b)) });
      } catch (e) { ws.send(JSON.stringify({ error: e.message })); }
    });
    ws.on('close', () => subs.delete(ws));
  });
  for (const [id, c] of chains) {
    c.indexer.listeners.add((item) => {
      for (const [ws, s] of subs) if (s.chain === id && s.tags.has(item.tag) && ws.readyState === 1) ws.send(JSON.stringify({ chain: id, item }));
    });
  }

  if (autoIndex) for (const c of chains.values()) c.indexer.run();
  return { server, chains, stop: () => { for (const c of chains.values()) c.indexer.stop(); wss.close(); server.close(); } };
}
