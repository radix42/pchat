'use strict';
const S = { st: null, view: 'welcome', roomId: null, msgs: [], dir: null, profiles: {} };

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat(2)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

async function call(name, ...args) {
  const r = await window.pchat.call(name, ...args);
  if (!r.ok) { const e = new Error(r.error); e.code = r.code; e.data = r.data; throw e; }
  return r.data;
}

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 4000);
}

const coin = (sat) => (sat / 1e8).toFixed(sat % 1e6 === 0 ? 2 : 4).replace(/\.?0+$/, '') || '0';
function coinText(r) {
  if (!r.coins) return '';
  const { spendable, immature } = r.coins;
  return ` · ${coin(spendable)} coins` + (immature ? ` (+${coin(immature)} maturing)` : '');
}
const short = (a) => (a ? a.slice(0, 8) : '?');

// ---- profiles ----
// A key's picture, or a circle with the first letter of its handle. The image source is a checked data: URL.
function avatarEl(p, size = 'small') {
  return p?.avatar
    ? h('img', { class: `avatar ${size}`, src: p.avatar, alt: '' })
    : h('span', { class: `avatar ${size}`, 'aria-hidden': 'true' }, p?.handle ? [...p.handle][0].toUpperCase() : '');
}
// Handles aren't unique, so the key's fingerprint always stands next to one.
function whoEl(pubkey) {
  const p = S.profiles[pubkey];
  return h('div', { class: 'who', title: pubkey || '' }, avatarEl(p),
    p?.handle ? h('bdi', { class: 'handle' }, p.handle) : null, h('span', { class: 'fp' }, p?.fingerprint || short(pubkey)));
}
async function loadProfiles(keys) {
  try { Object.assign(S.profiles, await call('profiles', [...new Set(keys)].filter(Boolean))); return true; } catch { return false; } // names are a nicety; messages still show
}
const readFile = (f) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(new Error("Can't read that file.")); r.readAsDataURL(f); });

// Any picture the app can open -> its middle square as a 64x64 WebP of at most 4096 bytes (base64).
// Redrawing also drops metadata such as the place a photo was taken.
async function shrink(file) {
  const img = new Image();
  img.src = await readFile(file);
  try { await img.decode(); } catch { throw new Error("That file isn't a picture pchat can open."); }
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 64, 64);
  for (const q of [0.85, 0.7, 0.5, 0.3, 0.1]) {
    const b64 = c.toDataURL('image/webp', q).split(',')[1];
    if (b64.length * 3 / 4 <= 4096) return b64;
  }
  throw new Error('That picture is too detailed to shrink. Try another one.');
}

// Status of this computer's node for the pchat chain (one node serves every room).
function statusText(r) {
  if (!r) return '';
  const peers = r.connections === undefined ? '' : ` · ${r.connections} peer${r.connections === 1 ? '' : 's'}`;
  const via = r.state === 'ready' && !r.local ? ' · catching up, reading through the gateway' : '';
  switch (r.state) {
    case 'needs-setup': return r.error || 'Setup needed';
    case 'starting': return 'Starting node…';
    case 'connecting': return 'Waiting for peers…';
    case 'syncing': return `Syncing ${r.blocks}/${r.longest}${peers}`;
    case 'ready': return `${r.mining ? 'Mining' : 'Not mining'} · block ${r.blocks}${peers}${coinText(r)}${via}`;
    case 'unreachable': return 'Node not responding';
    case 'error': return r.error || 'Node failed to start';
    default: return 'Stopped';
  }
}
const stateClass = (r) => (r.state === 'ready' ? 'ok' : ['needs-setup', 'error', 'unreachable'].includes(r.state) ? 'err' : 'warn');

async function refresh() { S.st = await call('state'); }

// ---- sidebar ------------------------------------------------------------------------------------
function renderSide() {
  const side = document.getElementById('side');
  side.replaceChildren();
  const st = S.st;
  side.append(h('div', { class: 'brand' }, h('b', {}, 'pchat'), st.address ? h('div', { class: 'addr' }, st.address) : null));
  if (!st.hasKey) return;
  const c = st.chain;
  const mining = h('input', { type: 'checkbox', checked: c.mining !== false, onchange: async (ev) => { try { await call('setMining', ev.target.checked); } catch (e) { toast(e.message); } } });
  side.append(h('div', { class: 'chainbox' },
    h('div', { class: 'row' }, h('b', {}, c.name || 'pchat chain'), h('label', { class: 'row mine-toggle' }, mining, 'Mine')),
    h('div', { class: 'st ' + stateClass(c), id: 'chain-status' }, statusText(c))));
  const nav = h('div', { class: 'nav' },
    h('button', { onclick: () => show('browse') }, 'Browse public rooms'),
    h('button', { onclick: () => show('join') }, 'Join with invite link'),
    h('button', { onclick: () => show('new') }, 'New room'),
    h('button', { onclick: () => show('profile') }, 'Your profile'),
    h('button', { onclick: () => show('settings') }, 'Settings'));
  const list = h('div', { class: 'rooms' });
  if (!st.rooms.length) list.append(h('p', { class: 'mut', style: 'padding:8px' }, 'No rooms yet. Browse public rooms or paste an invite link.'));
  for (const r of st.rooms) {
    list.append(h('button', { class: 'room' + (S.view === 'chat' && S.roomId === r.id ? ' sel' : ''), onclick: () => show('chat', r.id) },
      h('div', {}, r.name, h('span', { class: 'tag' }, r.type))));
  }
  side.append(nav, list);
}

let chatTimer = null;
function show(view, arg) {
  S.view = view;
  clearInterval(chatTimer);
  if (view === 'chat') { S.roomId = arg; S.msgs = []; chatTimer = setInterval(loadMsgs, 10000); } // catches messages read through the gateway
  render();
}

function render() {
  renderSide();
  const main = document.getElementById('main');
  main.replaceChildren();
  if (!S.st.hasKey) return main.append(viewSetup());
  const v = { welcome: viewWelcome, browse: viewBrowse, join: viewJoin, new: viewNew, settings: viewSettings, profile: viewProfile, chat: viewChat }[S.view] || viewWelcome;
  main.append(v());
}

// ---- views --------------------------------------------------------------------------------------
function viewSetup() {
  const box = h('div', { class: 'pad' });
  const words = h('textarea', { placeholder: 'word1 word2 word3 …', autocomplete: 'off', spellcheck: 'false' });
  const err = h('p', { class: 'err' });
  box.append(
    h('h1', {}, 'Welcome to pchat'),
    h('p', { class: 'mut' }, 'Your identity is a key that stays on this computer, protected by Windows. Your computer runs a node for the pchat chain, which carries every room, and helps keep it going by mining blocks.'),
    h('button', { class: 'go', onclick: async (ev) => {
      ev.target.disabled = true;
      try {
        const { mnemonic } = await call('identityCreate');
        box.replaceChildren(h('h1', {}, 'Back up your recovery phrase'),
          h('p', { class: 'mut' }, 'These 24 words are your account. Anyone who has them can act as you, and without them a lost computer means a lost identity. Write them down somewhere safe.'),
          h('div', { class: 'card words' }, mnemonic),
          h('button', { class: 'go', onclick: async () => { await refresh(); show('welcome'); } }, 'I saved it, continue'));
      } catch (e) { err.textContent = e.message; ev.target.disabled = false; }
    } }, 'Create a new identity'),
    h('h2', {}, 'Or restore from a recovery phrase'), words, err,
    h('button', { onclick: async () => {
      try { await call('identityRestore', words.value); await refresh(); show('welcome'); } catch (e) { err.textContent = e.message; }
    } }, 'Restore identity'));
  return box;
}

function viewWelcome() {
  const st = S.st, c = st.setup;
  const box = h('div', { class: 'pad' }, h('h1', {}, 'Your rooms'),
    h('p', { class: 'mut' }, 'All rooms share the pchat chain. Your computer runs one node for it and mines blocks while the app is open, which earns the coins each message costs. New nodes read through your gateway until they have caught up with the chain.'));
  const problems = [];
  if (!c.komodod) problems.push('Tell pchat where komodod.exe is (Settings).');
  for (const p of c.params) if (!p.found) problems.push(`Missing ${p.file} in ${c.paramsDir}`);
  if (!st.settings.gateways.length) problems.push('Add at least one gateway (Settings) to find rooms.');
  if (problems.length) box.append(h('div', { class: 'card' }, h('b', {}, 'Before you start'), h('ul', {}, problems.map((p) => h('li', { class: 'warn' }, p)))),
    h('button', { class: 'go', onclick: () => show('settings') }, 'Open settings'));
  return box;
}

function viewBrowse() {
  const box = h('div', { class: 'pad' }, h('h1', {}, 'Public rooms'));
  const list = h('div', {}, h('p', { class: 'mut' }, 'Loading…'));
  box.append(h('p', { class: 'mut' }, 'Rooms listed by your gateway. Joining asks the faucet for starter coins.'), list);
  (async () => {
    try {
      const d = await call('directory');
      list.replaceChildren();
      if (!d.rooms.length) list.append(h('p', { class: 'mut' }, 'No public rooms yet.'));
      for (const r of d.rooms) {
        const btn = h('button', { class: 'go', onclick: async () => {
          if (r.joined) return show('chat', r.id);
          btn.disabled = true;
          try { const res = await call('joinPublic', { id: r.id }); toast(res.note); await refresh(); show('chat', r.id); }
          catch (e) { toast(e.message); btn.disabled = false; }
        } }, r.joined ? 'Open' : 'Join');
        list.append(h('div', { class: 'card row' }, h('div', { class: 'grow' }, h('b', {}, r.name), h('div', { class: 'mut' }, d.gateway)), btn));
      }
    } catch (e) { list.replaceChildren(h('p', { class: 'err' }, e.message)); }
  })();
  return box;
}

function viewJoin() {
  const link = h('input', { type: 'text', placeholder: 'pchat://join/…', autocomplete: 'off', spellcheck: 'false' });
  const err = h('p', { class: 'err' });
  const go = async (trust) => {
    err.textContent = '';
    try { const r = await call('joinInvite', link.value.trim(), trust); await refresh(); show('chat', r.id); }
    catch (e) {
      if (e.code === 'UNKNOWN_GATEWAY' && confirm(`${e.message}\n\nAdd it and join?`)) return go(true);
      err.textContent = e.message;
    }
  };
  return h('div', { class: 'pad' }, h('h1', {}, 'Join a private room'),
    h('p', { class: 'mut' }, 'Paste the invite link you were sent. Each link works once.'), link, err,
    h('button', { class: 'go', onclick: () => go(false) }, 'Join room'));
}

function viewNew() {
  const name = h('input', { type: 'text', placeholder: 'Room name', maxlength: '60' });
  const type = h('select', {}, h('option', { value: 'public' }, 'Public: anyone can find and read it'), h('option', { value: 'private' }, 'Private: invite only, messages encrypted'));
  const gws = S.st.settings.gateways;
  const err = h('p', { class: 'err' });
  return h('div', { class: 'pad' }, h('h1', {}, 'New room'),
    h('p', { class: 'mut' }, 'The room lives on the pchat chain. Public rooms are listed by your gateway; private rooms exist only on members\' devices and are joined with invite links.'),
    h('h2', {}, 'Name'), name, h('h2', {}, 'Type'), type, err,
    h('p', {}, h('button', { class: 'go', disabled: !gws.length, onclick: async (ev) => {
      ev.target.disabled = true; err.textContent = '';
      try { const r = await call('createRoom', { name: name.value, type: type.value }); toast(r.note); await refresh(); show('chat', r.id); }
      catch (e) { err.textContent = e.message; ev.target.disabled = false; }
    } }, 'Create room'), gws.length ? '' : h('span', { class: 'warn' }, ' Add a gateway in Settings first.')));
}

function viewProfile() {
  const me = S.st.pubkey;
  const box = h('div', { class: 'pad' }, h('h1', {}, 'Your profile'), h('p', { class: 'mut' }, 'Loading…'));
  (async () => {
    const loaded = await loadProfiles([me]);
    const cur = S.profiles[me] || {};
    let picked; // undefined: unchanged, null: remove, else base64
    const handle = h('input', { type: 'text', maxlength: '64', autocomplete: 'off', placeholder: 'No handle' });
    handle.value = cur.handle || '';
    const pic = h('div', {}, avatarEl(cur, 'large'));
    const msg = h('p', { class: loaded ? 'mut' : 'warn' }, loaded ? '' : "Couldn't read your current profile.");
    const fail = (e) => { msg.className = 'err'; msg.textContent = e.message; };
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
      try {
        if (!file.files[0]) return;
        picked = await shrink(file.files[0]);
        pic.replaceChildren(avatarEl({ avatar: 'data:image/webp;base64,' + picked }, 'large'));
        msg.textContent = '';
      } catch (e) { fail(e); }
      file.value = '';
    } });
    const save = h('button', { class: 'go', onclick: async () => {
      const change = {};
      if (handle.value.trim() !== (cur.handle || '')) change.handle = handle.value;
      if (picked !== undefined) change.avatar = picked;
      if (!Object.keys(change).length) { msg.className = 'mut'; msg.textContent = 'Nothing to change.'; return; }
      save.disabled = true;
      try { await call('setProfile', change); toast('Profile sent to the chain.'); if (S.view === 'profile') show('profile'); }
      catch (e) { fail(e); save.disabled = false; }
    } }, 'Publish');
    box.replaceChildren(h('h1', {}, 'Your profile'),
      h('p', { class: 'mut' }, 'Optional. Your handle and picture are public and permanent: you can replace them, but old ones stay on the chain. They also put a name on your key everywhere it is used, including your activity in private rooms, though not what you say there.'),
      h('p', { class: 'mut' }, "Handles aren't unique. People can tell you apart by your key's fingerprint: ", h('span', { class: 'fp' }, cur.fingerprint || short(me))),
      h('h2', {}, 'Handle'), handle,
      h('h2', {}, 'Picture'),
      h('div', { class: 'row' }, pic, file, h('button', { onclick: () => file.click() }, 'Choose picture…'),
        h('button', { onclick: () => { picked = null; pic.replaceChildren(avatarEl({ handle: handle.value }, 'large')); } }, 'Remove')),
      msg, save);
  })();
  return box;
}

function viewSettings() {
  const s = S.st.settings, c = S.st.setup;
  const gws = h('textarea', { placeholder: 'one gateway per line, e.g. 203.0.113.10', spellcheck: 'false' });
  gws.value = s.gateways.map((g) => g.replace(/:8080$/, '')).join('\n');
  const kom = h('input', { type: 'text', placeholder: 'C:\\komodo\\komodod.exe', spellcheck: 'false' });
  kom.value = s.komodod;
  const thr = h('input', { type: 'number', min: '1', max: '8', value: String(s.threads) });
  const msg = h('p', { class: 'mut' });
  return h('div', { class: 'pad' }, h('h1', {}, 'Settings'),
    h('h2', {}, `Gateways (port ${S.st.gatewayPort})`),
    h('p', { class: 'mut' }, `The first gateway is your home: it lists public rooms, issues invites and starter coins, describes the pchat chain your node runs, and serves messages until your node catches up. pchat contacts gateways on port ${S.st.gatewayPort} and nothing else on the web.`), gws,
    h('h2', {}, 'komodod.exe'),
    h('div', { class: 'row' }, h('div', { class: 'grow' }, kom), h('button', { onclick: async () => {
      const p = await call('pickKomodod');
      if (!p) return;
      kom.value = p;
      try { // save the path at once, so the Found/Not found line reflects it
        S.st = await call('saveSettings', { gateways: s.gateways, komodod: p, threads: s.threads });
        show('settings');
      } catch (e) { msg.className = 'err'; msg.textContent = e.message; }
    } }, 'Browse…')),
    h('p', { class: c.komodod ? 'ok' : 'warn' }, c.komodod ? 'Found.' : 'Not found yet.'),
    h('h2', {}, 'Zcash parameters'),
    h('p', { class: 'mut' }, `komodod needs these files in ${c.paramsDir}`),
    h('ul', {}, c.params.map((p) => h('li', { class: p.found ? 'ok' : 'warn' }, `${p.file}: ${p.found ? 'found' : 'missing'}`))),
    h('h2', {}, 'Mining threads'),
    h('p', { class: 'mut' }, 'More threads find blocks faster and use more CPU.'), thr,
    h('h2', {}, 'Recovery phrase'),
    h('p', {}, h('button', { onclick: async () => { const r = await call('showMnemonic'); if (confirm('Anyone who sees these words can act as you. Show them now?')) alert(r.mnemonic); } }, 'Show recovery phrase'),
      S.st.encrypted ? '' : h('span', { class: 'warn' }, ' Windows credential protection is unavailable, so your key is stored unencrypted.')),
    msg,
    h('button', { class: 'go', onclick: async () => {
      try {
        S.st = await call('saveSettings', { gateways: gws.value.split(/\r?\n/), komodod: kom.value, threads: Number(thr.value) });
        msg.className = 'ok'; msg.textContent = 'Saved.'; renderSide();
      } catch (e) { msg.className = 'err'; msg.textContent = e.message; }
    } }, 'Save settings'));
}

// ---- chat ---------------------------------------------------------------------------------------
function viewChat() {
  const id = S.roomId;
  const r = S.st.rooms.find((x) => x.id === id);
  if (!r) return h('div', { class: 'pad' }, h('p', { class: 'mut' }, 'Room not found.'));
  const status = h('div', { class: 'mut', id: 'chat-status' }, statusText(S.st.chain));
  const actions = h('div', { class: 'row' },
    r.type === 'private'
      ? h('button', { onclick: async () => { try { const { link } = await call('invite', id); showLink(link); } catch (e) { toast(e.message); } } }, 'Invite someone')
      : null,
    h('button', { onclick: async () => { try { await call('faucet'); toast('Starter coins requested.'); } catch (e) { toast(e.message); } } }, 'Get coins'),
    h('button', { class: 'danger', onclick: async () => {
      const warn = r.type === 'private' ? ' This removes the room key from this computer, so you would need a new invite to come back.' : '';
      if (!confirm(`Leave "${r.name}"?${warn}`)) return;
      await call('leaveRoom', id); await refresh(); show('welcome');
    } }, 'Leave'));
  const linkBox = h('div', { id: 'linkbox' });
  const list = h('div', { class: 'msgs', id: 'msgs' });
  const input = h('input', { type: 'text', placeholder: 'Message', maxlength: '2000', autocomplete: 'off' });
  let editing = null;
  const sendBtn = h('button', { class: 'go' }, 'Send');
  const doSend = async () => {
    const t = input.value.trim(); if (!t) return;
    sendBtn.disabled = true;
    try { if (editing) await call('edit', id, editing, t); else await call('send', id, t); input.value = ''; editing = null; sendBtn.textContent = 'Send'; loadMsgs(); }
    catch (e) { toast(e.message); }
    sendBtn.disabled = false; input.focus();
  };
  sendBtn.addEventListener('click', doSend);
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') doSend(); });
  S.startEdit = (m) => { editing = m.id; input.value = m.text || ''; sendBtn.textContent = 'Save'; input.focus(); };
  loadMsgs();
  return h('div', { class: 'chat' },
    h('div', { class: 'chead' }, h('div', { class: 'row' }, h('b', {}, r.name), h('span', { class: 'tag' }, r.type)), status, actions, linkBox),
    list, h('div', { class: 'composer' }, input, sendBtn));
}

function showLink(link) {
  const box = document.getElementById('linkbox');
  if (!box) return;
  box.replaceChildren(h('div', { class: 'card' },
    h('div', { class: 'mut' }, 'Single-use invite link. It contains the room key, so share it only with the person you are inviting.'),
    h('div', { class: 'link' }, link),
    h('button', { onclick: async () => { await navigator.clipboard.writeText(link); toast('Copied.'); } }, 'Copy link')));
}

async function loadMsgs() {
  const id = S.roomId;
  try {
    const msgs = await call('history', id);
    if (S.view !== 'chat' || S.roomId !== id) return;
    S.msgs = msgs;
    renderMsgs();
    if (await loadProfiles(msgs.map((m) => m.from)) && S.view === 'chat' && S.roomId === id) renderMsgs();
  } catch (e) {
    const list = document.getElementById('msgs');
    if (list && !S.msgs.length) list.replaceChildren(h('p', { class: 'mut' }, `Can't load messages yet: ${e.message}`));
  }
}

function renderMsgs() {
  const list = document.getElementById('msgs');
  if (!list) return;
  const me = S.st.pubkey; // senders are identified by public key
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.replaceChildren();
  if (!S.msgs.length) list.append(h('p', { class: 'mut' }, 'No messages yet.'));
  for (const m of S.msgs) {
    const mine = m.from === me;
    const body = m.hidden ? 'Hidden by sender (still on the chain)' : m.text;
    const when = m.pending ? 'Sending…' : new Date((m.time || m.ts || 0) * 1000).toLocaleTimeString();
    const meta = h('div', { class: 'meta' }, when, m.edited ? ' · edited' : '');
    if (mine && !m.hidden && !m.pending) {
      meta.append(h('button', { onclick: () => S.startEdit(m) }, 'Edit'),
        h('button', { onclick: async () => { try { await call('hide', S.roomId, m.id); } catch (e) { toast(e.message); } } }, 'Hide'));
    }
    list.append(h('div', { class: 'msg' + (mine ? ' mine' : '') + (m.hidden ? ' gone' : '') + (m.pending ? ' pending' : '') },
      mine ? null : whoEl(m.from), h('div', { class: 'body' }, body), meta));
  }
  if (atBottom) list.scrollTop = list.scrollHeight;
}

// ---- events -------------------------------------------------------------------------------------
window.pchat.on('status', ({ chain, rooms }) => {
  if (!S.st) return;
  S.st.chain = chain;
  S.st.rooms = rooms;
  renderSide();
  const el = document.getElementById('chat-status');
  if (el) el.textContent = statusText(chain);
});
window.pchat.on('messages', () => { if (S.view === 'chat') loadMsgs(); });
window.pchat.on('toast', (m) => toast(m));

(async () => {
  try { await refresh(); render(); }
  catch (e) { document.getElementById('main').append(h('p', { class: 'err pad' }, e.message)); }
})();
