// Everything a gateway tells us is untrusted. These checks run before any of it reaches a file path,
// a command line, or the UI.
export const GATEWAY_PORT = 8080;

const NAME_RE = /^[A-Za-z0-9_]{1,32}$/;
const AC_FLAG_RE = /^-ac_[a-z_]{1,24}=[A-Za-z0-9_.,]{1,80}$/;
const PEER_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z0-9.-]{1,253}):(\d{1,5})$/;
const ROOM_ID_RE = /^[a-f0-9]{16}$/;
const CHAIN_ID_RE = /^[a-z0-9-]{1,32}$/;

// "host", "host:8080" or "http(s)://host[:8080]" -> "http(s)://host:8080". Any other port is refused.
export function normalizeGateway(input) {
  let t = String(input || '').trim();
  if (!t) throw new Error('Enter a gateway address.');
  if (!/^https?:\/\//i.test(t)) t = 'http://' + t;
  let u;
  try { u = new URL(t); } catch { throw new Error(`"${input}" is not a valid address.`); }
  if (!u.hostname) throw new Error(`"${input}" has no host name.`);
  if (u.port && u.port !== String(GATEWAY_PORT)) throw new Error(`Gateways must use port ${GATEWAY_PORT}.`);
  return `${u.protocol}//${u.hostname}:${GATEWAY_PORT}`;
}

// A Komodo data chain as the gateway describes it at GET /chains. Returns what a local node needs:
// { id, name, flags, peers }. The gateway's -ac_name flag is checked against `name` and dropped, because
// nodeArgs adds -ac_name itself; every other flag must be a plain -ac_ option.
export function validateChainDesc(d) {
  if (!d || typeof d !== 'object') throw new Error('The gateway sent no chain details.');
  if (d.kind !== 'komodo') throw new Error(`Chain ${String(d.id).slice(0, 32)} is not a Komodo chain.`);
  if (!CHAIN_ID_RE.test(d.id || '')) throw new Error('Invalid chain id from gateway.');
  if (!NAME_RE.test(d.name || '')) throw new Error('Invalid chain name from gateway.');
  const raw = Array.isArray(d.node?.flags) ? d.node.flags : [];
  if (raw.length > 12) throw new Error('Too many chain flags from gateway.');
  const flags = [];
  for (const f of raw) {
    if (typeof f !== 'string' || !AC_FLAG_RE.test(f)) throw new Error(`Refused chain flag from gateway: ${String(f).slice(0, 40)}`);
    if (f.startsWith('-ac_name=')) {
      if (f !== `-ac_name=${d.name}`) throw new Error('Chain flags name a different chain.');
      continue;
    }
    flags.push(f);
  }
  if (!flags.some((f) => f.startsWith('-ac_supply='))) throw new Error('Gateway chain details are missing -ac_supply.');
  const peers = Array.isArray(d.node?.peers) ? d.node.peers : [];
  if (!peers.length || peers.length > 16) throw new Error('Gateway chain details need 1 to 16 peers.');
  for (const p of peers) {
    const m = PEER_RE.exec(p);
    if (!m || +m[1] < 1 || +m[1] > 65535) throw new Error(`Invalid peer address from gateway: ${String(p).slice(0, 40)}`);
  }
  return { id: d.id, name: d.name, flags, peers: [...peers], ready: d.ready !== false };
}

// A public room as listed in the gateway directory or returned by GET /rooms/:id.
export function validateRoom(r) {
  if (!r || !ROOM_ID_RE.test(r.id || '')) throw new Error('Invalid room id from gateway.');
  if (!CHAIN_ID_RE.test(r.chain || '')) throw new Error('Invalid chain id from gateway.');
  return {
    id: r.id,
    name: String(r.name || '').slice(0, 60) || 'Untitled room',
    chain: r.chain,
    created: Math.max(0, Math.floor(Number(r.created) || 0)),
  };
}

// pchat://join/<token>?g=<gateway>#<room details>. Only the token and gateway are checked here; the client
// library reads the room details in the fragment, which never leave this computer.
export function parseInvite(link) {
  let u;
  try { u = new URL(String(link || '').trim()); } catch { throw new Error('That is not an invite link.'); }
  if (u.protocol !== 'pchat:' || u.hostname !== 'join') throw new Error('That is not a pchat invite link.');
  const token = u.pathname.replace(/^\/+/, '');
  if (!/^[a-f0-9]{32}$/.test(token)) throw new Error('The invite link is damaged (token).');
  if (!/^#[A-Za-z0-9_-]{20,4000}$/.test(u.hash)) throw new Error('The invite link is damaged (room details). Links from pchat before v0.2 no longer work.');
  return { token, gateway: normalizeGateway(u.searchParams.get('g')) };
}
