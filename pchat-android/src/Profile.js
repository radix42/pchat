import { useEffect, useState } from 'react';
import { ScrollView, View, Text, TextInput, Pressable } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { CHAIN } from './config';
import { useTheme } from './theme';
import Avatar from './Avatar';
import { avatarBytes, fingerprint, MAX_AVATAR } from './pchat/profile';

// Lets the user pick and crop a picture, then shrinks it to a 64x64 WebP (base64). Null if they cancel.
// Redrawing also drops metadata such as the place a photo was taken.
async function pickAvatar() {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1 });
  if (r.canceled) return null;
  const { uri, width, height } = r.assets[0];
  const side = Math.min(width, height);
  const img = await ImageManipulator.manipulate(uri)
    .crop({ originX: Math.floor((width - side) / 2), originY: Math.floor((height - side) / 2), width: side, height: side })
    .resize({ width: 64, height: 64 })
    .renderAsync();
  for (const compress of [0.85, 0.7, 0.5, 0.3, 0.1]) {
    const { base64 } = await img.saveAsync({ format: SaveFormat.WEBP, compress, base64: true });
    const b64 = base64.replace(/\s/g, '');
    if ((b64.length * 3) / 4 <= MAX_AVATAR) return b64;
  }
  throw new Error('That picture is too detailed to shrink. Try another one.');
}

export default function Profile({ pc, back }) {
  const { s, c } = useTheme();
  const [cur, setCur] = useState(null);
  const [handle, setHandle] = useState('');
  const [picked, setPicked] = useState(undefined); // undefined: unchanged, null: remove, else base64
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    pc.profile(CHAIN)
      .then((p) => { setCur(p); setHandle(p.handle || ''); })
      .catch((e) => { setErr(e.message); setCur({ handle: null, avatar: null }); });
  }, [pc]);

  const run = async (fn) => {
    setBusy(true); setErr(''); setNote('');
    try { await fn(); } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  const choose = () => run(async () => { const b = await pickAvatar(); if (b) setPicked(b); });

  const publish = () => run(async () => {
    const newHandle = handle.trim() !== (cur.handle || '');
    if (!newHandle && picked === undefined) return setNote('Nothing to change.');
    try {
      if (newHandle) await pc.setHandle(CHAIN, handle);
      if (picked !== undefined) await pc.setAvatar(CHAIN, picked && avatarBytes(picked));
    } catch (e) {
      if (e.code !== 'FUNDS') throw e;
      const f = await pc.fund(CHAIN);
      return setNote(f?.error ? `Not enough coins to publish, and the faucet said: ${f.error}` : 'Publishing costs a few coins. Starter coins are on their way; try again in a moment.');
    }
    const p = await pc.profile(CHAIN);
    setCur(p); setHandle(p.handle || ''); setPicked(undefined);
    setNote('Profile sent to the chain.');
  });

  const shown = { handle, avatar: picked === undefined ? cur?.avatar : picked && `data:image/webp;base64,${picked}` };
  return (
    <ScrollView style={s.screen} contentContainerStyle={[s.pad, { gap: 12 }]} keyboardShouldPersistTaps="handled">
      <View style={s.row}>
        <Pressable onPress={back} style={{ paddingVertical: 6 }}><Text style={s.text}>Back</Text></Pressable>
        <Text style={s.h1}>Your profile</Text>
      </View>
      <Text style={s.mut}>
        Optional. Your handle and picture are public and permanent: you can replace them, but old ones stay on the chain.
        They also put a name on your key everywhere it is used, including your activity in private rooms, though not what you say there.
      </Text>
      <Text style={s.mut}>Handles aren't unique. People can tell you apart by your key's fingerprint: {fingerprint(pc.key.pubHex)}</Text>
      <TextInput style={s.input} value={handle} onChangeText={setHandle} placeholder={cur ? 'No handle' : 'Loading...'} placeholderTextColor={c.mut} maxLength={64} editable={!!cur} />
      <View style={s.row}>
        <Avatar profile={shown} size={64} />
        <Pressable style={s.ghost} onPress={choose} disabled={busy}><Text style={s.text}>Choose picture</Text></Pressable>
        <Pressable style={s.ghost} onPress={() => setPicked(null)} disabled={busy}><Text style={s.text}>Remove</Text></Pressable>
      </View>
      {!!err && <Text style={s.err}>{err}</Text>}
      {!!note && <Text style={s.mut}>{note}</Text>}
      <Pressable style={s.btn} onPress={publish} disabled={busy || !cur}><Text style={s.btnText}>{busy ? 'Working...' : 'Publish'}</Text></Pressable>
    </ScrollView>
  );
}
