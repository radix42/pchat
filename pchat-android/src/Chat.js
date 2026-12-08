import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, FlatList, Alert, Share, Keyboard } from 'react-native';
import { useTheme } from './theme';

export default function Chat({ pc, room, back }) {
  const { s, c } = useTheme();
  const [msgs, setMsgs] = useState([]);
  const [pending, setPending] = useState([]);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  // Keep the text box above the keyboard. KeyboardAvoidingView came up short on Android, so measure instead:
  // the gap between the bottom of this screen and the top of the keyboard, both in window coordinates.
  const box = useRef(null);
  const [lift, setLift] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      box.current?.measureInWindow((x, y, w, h) => setLift(Math.max(0, Math.round(y + h - e.endCoordinates.screenY))));
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setLift(0));
    return () => { show.remove(); hide.remove(); };
  }, []);

  const load = useCallback(async () => {
    try {
      const list = await pc.history(room.id);
      setMsgs(list.reverse());
      // a sent message shows as pending until its block is mined and it appears in history
      setPending((p) => p.filter((x) => Date.now() - x.at < 120000 &&
        !list.some((m) => m.from === pc.key.address && m.text === x.text && m.time >= Math.floor(x.at / 1000) - 2)));
    } catch (e) { setErr(e.message); }
  }, [pc, room.id]);

  useEffect(() => {
    load();
    let stop = () => {};
    try { stop = pc.subscribe(room.id, () => load()); } catch {}
    const t = setInterval(load, 15000);
    return () => { stop(); clearInterval(t); };
  }, [load]);

  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true); setErr('');
    try {
      if (editing) await pc.edit(room.id, editing, body);
      else { await pc.send(room.id, body); setPending((p) => [...p, { at: Date.now(), text: body }]); }
      setText(''); setEditing(null);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  const getCoins = async () => {
    try { await pc.joinPublic(room.id); setErr(''); } catch (e) { setErr(e.message); }
  };

  const invite = async () => {
    try { await Share.share({ message: await pc.createInvite(room.id) }); } catch (e) { setErr(e.message); }
  };

  const actions = (m) => {
    if (m.from !== pc.key.address || m.hidden) return;
    Alert.alert('Your message', undefined, [
      { text: 'Edit', onPress: () => { setEditing(m.id); setText(m.text || ''); } },
      { text: 'Hide', style: 'destructive', onPress: () => pc.hide(room.id, m.id).catch((e) => setErr(e.message)) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const rows = [...pending.map((p) => ({ id: 'p' + p.at, pending: true, text: p.text, from: pc.key.address })), ...msgs];

  return (
    <View ref={box} collapsable={false} style={[s.screen, { paddingBottom: lift }]}>
      <View style={[s.row, s.pad, { alignItems: 'center' }]}>
        <Pressable onPress={back} style={{ flexShrink: 0, paddingVertical: 6 }}><Text style={s.text}>Back</Text></Pressable>
        {/* flex:1 and minWidth:0 let a long name shrink and end in "...", so the buttons on either side stay visible */}
        <Text style={[s.h1, { flex: 1, minWidth: 0, textAlign: 'center', marginHorizontal: 8 }]} numberOfLines={1} ellipsizeMode="tail">{room.name}</Text>
        {room.type === 'private'
          ? <Pressable onPress={invite} style={{ flexShrink: 0, paddingVertical: 6 }}><Text style={s.text}>Invite</Text></Pressable>
          : <View style={{ width: 40 }} />}
      </View>
      {!!err && (
        <View style={[s.row, { paddingHorizontal: 16 }]}>
          <Text style={[s.err, { flex: 1 }]}>{err}</Text>
          {room.type === 'public' && /coins/i.test(err) && <Pressable style={s.ghost} onPress={getCoins}><Text style={s.text}>Get coins</Text></Pressable>}
        </View>
      )}
      <FlatList
        inverted
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 12 }}
        data={rows}
        keyExtractor={(m) => m.id}
        ListEmptyComponent={<Text style={[s.mut, { textAlign: 'center' }]}>No messages yet.</Text>}
        renderItem={({ item: m }) => {
          const mine = m.from === pc.key.address;
          return (
            <Pressable onLongPress={() => actions(m)} style={[s.card, { alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '85%', backgroundColor: mine ? c.mine : c.card }]}>
              {!mine && <Text style={s.mut}>{m.from.slice(0, 8)}</Text>}
              <Text style={m.hidden || m.text === null ? s.mut : s.text}>
                {m.hidden ? 'Hidden by sender (still on the chain)' : m.text === null ? 'Cannot decrypt this message' : m.text}
              </Text>
              <Text style={s.mut}>{m.pending ? 'Sending to the chain...' : m.edited ? 'Edited' : ''}</Text>
            </Pressable>
          );
        }}
      />
      {editing && <Text style={[s.mut, { paddingHorizontal: 16 }]}>Editing a message</Text>}
      <View style={[s.row, s.pad]}>
        <TextInput style={[s.input, { flex: 1 }]} value={text} onChangeText={setText} placeholder="Message" placeholderTextColor={c.mut} onSubmitEditing={send} />
        <Pressable style={s.btn} onPress={send} disabled={busy}><Text style={s.btnText}>{editing ? 'Save' : 'Send'}</Text></Pressable>
      </View>
    </View>
  );
}
