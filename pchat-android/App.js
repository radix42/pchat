import { useEffect, useState, useCallback } from 'react';
import { ActivityIndicator, BackHandler, Linking, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { PchatClient, Key } from './src/pchat';
import { GATEWAY_URL } from './src/config';
import { store, loadKeyHex, saveKeyHex } from './src/storage';
import { useTheme } from './src/theme';
import Setup from './src/Setup';
import Home from './src/Home';
import Chat from './src/Chat';
import Profile from './src/Profile';
import KeyboardLift from './src/KeyboardLift';

function Root() {
  const { s } = useTheme();
  const [phase, setPhase] = useState('loading');
  const [pc, setPc] = useState(null);
  const [rooms, setRooms] = useState([]);
  const [cur, setCur] = useState(null);
  const [profile, setProfile] = useState(false); // showing the profile screen
  const [note, setNote] = useState('');

  const start = useCallback(async (key) => {
    const client = new PchatClient({ gateway: GATEWAY_URL, key, store });
    setRooms(await client.rooms());
    setPc(client);
    setPhase('main');
  }, []);

  useEffect(() => {
    (async () => {
      const h = await loadKeyHex();
      if (h) await start(Key.fromHex(h)); else setPhase('setup');
    })().catch((e) => { setNote(e.message); setPhase('setup'); });
  }, [start]);

  const onKey = async (key) => { await saveKeyHex(key.toHex()); await start(key); };

  // Re-reads the room list from storage after the client library has added or removed a room.
  const reload = useCallback(async () => { if (pc) setRooms(await pc.rooms()); }, [pc]);

  const joinLink = useCallback(async (url) => {
    const r = await pc.redeemInvite(url);
    await reload();
    setCur(r);
  }, [pc, reload]);

  // pchat://join/<token>?g=<gateway>#<room details> opens the app and redeems the single-use invite
  useEffect(() => {
    if (!pc) return;
    const handle = (url) => { if (url && url.startsWith('pchat://join')) joinLink(url).catch((e) => setNote(e.message)); };
    Linking.getInitialURL().then(handle);
    const sub = Linking.addEventListener('url', (e) => handle(e.url));
    return () => sub.remove();
  }, [pc, joinLink]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (cur) { setCur(null); return true; }
      if (profile) { setProfile(false); return true; }
      return false;
    });
    return () => sub.remove();
  }, [cur, profile]);

  if (phase === 'loading') return <View style={[s.screen, { justifyContent: 'center' }]}><ActivityIndicator /></View>;
  if (phase === 'setup') return <Setup onKey={onKey} />;
  return (
    <View style={s.screen}>
      {!!note && <Text style={[s.err, { paddingHorizontal: 16 }]} onPress={() => setNote('')}>{note}</Text>}
      {cur
        ? <Chat pc={pc} room={cur} back={() => setCur(null)} left={async () => { setCur(null); await reload(); }} />
        : profile ? <Profile pc={pc} back={() => setProfile(false)} />
        : <Home openProfile={() => setProfile(true)} pc={pc} rooms={rooms} reload={reload} open={setCur} joinLink={joinLink} />}
    </View>
  );
}

export default function App() {
  const { s } = useTheme();
  return (
    <SafeAreaProvider>
      <SafeAreaView style={s.screen}><KeyboardLift><Root /></KeyboardLift></SafeAreaView>
    </SafeAreaProvider>
  );
}
