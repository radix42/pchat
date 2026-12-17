import { normalizeGateway } from './validate.js';

// HTTP client for one gateway (v0.2 API). It refuses any base address the user has not configured, so the
// app's only web traffic is to the gateways in Settings, always on port 8080.
export class GwHttp {
  constructor(base, { allowed, fetchImpl = fetch, timeout = 15000 }) {
    this.base = normalizeGateway(base);
    this.allowed = allowed;
    this.fetch = fetchImpl;
    this.timeout = timeout;
  }
  async req(method, path, body) {
    if (!this.allowed().includes(this.base)) throw new Error('That gateway is not in your settings.');
    let res;
    try {
      res = await this.fetch(this.base + path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeout),
      });
    } catch (e) {
      throw new Error(`Cannot reach ${this.base} (${e.cause?.code || e.name || 'network error'}).`);
    }
    let j;
    try { j = await res.json(); } catch { throw new Error(`Gateway ${this.base} sent an unreadable response (${res.status}).`); }
    if (!res.ok) throw Object.assign(new Error(j.error || `Gateway error ${res.status}`), { status: res.status });
    return j;
  }
  chains() { return this.req('GET', '/chains'); }
  tip(chain) { return this.req('GET', `/chains/${encodeURIComponent(chain)}/tip`); }
  account(chain, address) { return this.req('GET', `/chains/${encodeURIComponent(chain)}/accounts/${encodeURIComponent(address)}`); }
  broadcast(chain, hex) { return this.req('POST', `/chains/${encodeURIComponent(chain)}/tx`, { hex }); }
  messages(chain, tags, from = 0) { return this.req('POST', `/chains/${encodeURIComponent(chain)}/messages`, { tags, from }); }
  faucet(chain, address) { return this.req('POST', `/chains/${encodeURIComponent(chain)}/faucet`, { address }); }
  directory() { return this.req('GET', '/directory'); }
  room(id) { return this.req('GET', `/rooms/${encodeURIComponent(id)}`); }
  createRoom(b) { return this.req('POST', '/rooms', b); }
  invite(chain) { return this.req('POST', '/invites', { chain }); }
  redeem(token, address) { return this.req('POST', '/invites/redeem', { token, address }); }
}
