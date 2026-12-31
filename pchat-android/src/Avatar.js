import { Image, Text, View } from 'react-native';
import { useTheme } from './theme';

// A key's picture, or a circle with the first letter of its handle. profile.avatar is a checked data: URL.
export default function Avatar({ profile, size = 24 }) {
  const { c } = useTheme();
  const round = { width: size, height: size, borderRadius: size / 2, backgroundColor: c.line };
  if (profile?.avatar) return <Image source={{ uri: profile.avatar }} style={round} />;
  return (
    <View style={[round, { alignItems: 'center', justifyContent: 'center' }]}>
      <Text style={{ color: c.fg, fontSize: size * 0.45, fontWeight: '600' }}>{profile?.handle ? [...profile.handle][0].toUpperCase() : ''}</Text>
    </View>
  );
}
