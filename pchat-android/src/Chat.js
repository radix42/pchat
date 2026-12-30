import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, FlatList, Alert, Share } from 'react-native';
import { useTheme } from './theme';
import Avatar from './Avatar';
import { fingerprint } from './pchat/profile';

const coins = (sat) => (sat / 1e8).toFixed(sat % 1e6 === 0 ? 2 : 4).replace(/\.?0+$/, '') || '0';

export default function Chat({ pc, room, back, left }) {
  const { s, c } = useTheme();
  const [msgs, setMsgs] = useState([]);
  const [people, setPeople] = useState(new Map()); // public key -> { handle, avatar }
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [bal, setBal] = useState(null);
  const me = pc.key.pubHex; // senders are identified by public key on every chain
  const loading = useRef(false);

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      const list = await pc.history(room.id);
      setMsgs(list.reverse());
      pc.profiles(room.chain, list.map((m) => m.from)).then(setPeople).catch(() => {}); // messages still show without names
      setBal(await pc.balance(room.chain));
    } catch (e) { setErr(e.message); }
    loading.current = false;
  }, [pc, room.id, room.chain]);

  useEffect(() => {
    load();
    // The gateway pushes each message twice: as pending right after it's sent, then again once mined.
    let stop = () => {};
    try { stop = pc.subscribe(room.id, () => load()); } catch {}
    const t = setInterval(load, 20000);
    return () => { stop(); clearInterval(t); };
  }, [load]);

  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true); setErr('');
    try {
      if (editing) await pc.edit(room.id, editing, body);
      else await pc.send(room.id, body);
      setText(''); setEditing(null);
      load();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  const getCoins = async () => {
    try {
      const r = await pc.fund(room.chain);
      setErr(r?.error ? `The faucet said: ${r.error}` : '');
      if (!r?.error) setTimeout(load, 15000);
    } catch (e) { setErr(e.message); }
  };

  const invite = async () => {
    try { await Share.share({ message: await pc.createInvite(room.id) }); } catch (e) { setErr(e.message); }
  };

  const leave = () => Alert.alert(`Leave "${room.name}"?`, room.type === 'private'
    ? 'This removes the room key from this phone. You will need a new invite to come back.'
    : 'You can rejoin from Public rooms.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Leave', style: 'destructive', onPress: async () => { await pc.leaveRoom(room.id); left(); } },
  ]);

  const actions = (m) => {
    if (m.from !== me || m.hidden || m.pending) return;
    Alert.alert('Your message', undefined, [
      { text: 'Edit', onPress: () => { setEditing(m.id); setText(m.text || ''); } },
      { text: 'Hide', style: 'destructive', onPress: () => pc.hide(room.id, m.id).then(load).catch((e) => setErr(e.message)) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  return (
    <View style={s.screen}>
      <View style={[s.row, s.pad, { alignItems: 'center' }]}>
        <Pressable onPress={back} style={{ flexShrink: 0, paddingVertical: 6 }}><Text style={s.text}>Back</Text></Pressable>
        {/* flex:1 and minWidth:0 let a long name shrink and end in "...", so the buttons on either side stay visible */}
        <Pressable onLongPress={leave} style={{ flex: 1, minWidth: 0, marginHorizontal: 8 }}>
          <Text style={[s.h1, { textAlign: 'center' }]} numberOfLines={1} ellipsizeMode="tail">{room.name}</Text>
        </Pressable>
        {room.type === 'private'
          ? <Pressable onPress={invite} style={{ flexShrink: 0, paddingVertical: 6 }}><Text style={s.text}>Invite</Text></Pressable>
          : <View style={{ width: 40 }} />}
      </View>
      <View style={[s.row, { paddingHorizontal: 16, justifyContent: 'space-between' }]}>
        <Text style={s.mut}>{bal === null ? '' : `${coins(Number(bal))} coins`}</Text>
        {bal !== null && Number(bal) < 20000 && <Pressable style={s.ghost} onPress={getCoins}><Text style={s.text}>Get coins</Text></Pressable>}
      </View>
      {!!err && <Text style={[s.err, { paddingHorizontal: 16 }]} onPress={() => setErr('')}>{err}</Text>}
      <FlatList
        inverted
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 12 }}
        data={msgs}
        extraData={people}
        keyExtractor={(m) => m.id}
        ListEmptyComponent={<Text style={[s.mut, { textAlign: 'center' }]}>No messages yet.</Text>}
        renderItem={({ item: m }) => {
          const mine = m.from === me;
          return (
            <Pressable onLongPress={() => actions(m)} style={[s.card, { alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '85%', backgroundColor: mine ? c.mine : c.card }]}>
              {!mine && (
                <View style={[s.row, { gap: 6, marginBottom: 4 }]}>
                  <Avatar profile={people.get(m.from)} />
                  {/* handles aren't unique, so the key's fingerprint always stands next to one */}
                  {!!people.get(m.from)?.handle && <Text style={[s.text, { fontWeight: '600', flexShrink: 1 }]} numberOfLines={1}>{people.get(m.from).handle}</Text>}
                  <Text style={[s.mut, { flexShrink: 0 }]}>{fingerprint(m.from)}</Text>
                </View>
              )}
              <Text style={m.hidden ? s.mut : s.text}>{m.hidden ? 'Hidden by sender (still on the chain)' : m.text}</Text>
              <Text style={s.mut}>{m.pending ? 'Sending...' : m.edited ? 'Edited' : ''}</Text>
            </Pressable>
          );
        }}
      />
      {editing && <Text style={[s.mut, { paddingHorizontal: 16 }]} onPress={() => { setEditing(null); setText(''); }}>Editing a message (tap to cancel)</Text>}
      <View style={[s.row, s.pad]}>
        <TextInput style={[s.input, { flex: 1 }]} value={text} onChangeText={setText} placeholder="Message" placeholderTextColor={c.mut} onSubmitEditing={send} maxLength={2000} />
        <Pressable style={s.btn} onPress={send} disabled={busy}><Text style={s.btnText}>{editing ? 'Save' : 'Send'}</Text></Pressable>
      </View>
    </View>
  );
}
