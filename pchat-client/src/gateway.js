// Thin client for the pchat gateway's HTTP and WebSocket API (v2, multi-chain).
export class Gateway {
  constructor(base, fetchImpl = globalThis.fetch.bind(globalThis)) {
    this.base = base.replace(/\/$/, '');
    this.fetch = fetchImpl;
  }
  async req(method, path, body) {
    const res = await this.fetch(this.base + path, {
      method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    });
    const j = await res.json();
    if (!res.ok) throw Object.assign(new Error(j.error || `Gateway error ${res.status}`), { status: res.status });
    return j;
  }
  chains() { return this.req('GET', '/chains'); }
  tip(chain) { return this.req('GET', `/chains/${chain}/tip`); }
  account(chain, address) { return this.req('GET', `/chains/${chain}/accounts/${encodeURIComponent(address)}`); }
  broadcast(chain, hex) { return this.req('POST', `/chains/${chain}/tx`, { hex }); }
  messages(chain, tags, from = 0) { return this.req('POST', `/chains/${chain}/messages`, { tags, from }); }
  faucet(chain, address) { return this.req('POST', `/chains/${chain}/faucet`, { address }); }
  directory() { return this.req('GET', '/directory'); }
  room(id) { return this.req('GET', `/rooms/${id}`); }
  createRoom(b) { return this.req('POST', '/rooms', b); }
  invite(chain) { return this.req('POST', '/invites', { chain }); }
  redeem(token, address) { return this.req('POST', '/invites/redeem', { token, address }); }
  // Send {chain, tags} on the socket to (re)subscribe; the gateway pushes {chain, item} for matching messages.
  socket(WS = globalThis.WebSocket) { return new WS(this.base.replace(/^http/, 'ws') + '/ws'); }
}
