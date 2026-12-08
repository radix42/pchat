import { useEffect, useRef, useState } from 'react';
import { Keyboard, View } from 'react-native';

// Wraps a whole screen and shrinks it so nothing sits under the keyboard. KeyboardAvoidingView came up
// short on Android, so this measures: the gap between the bottom of the wrapped area and the top of the
// keyboard, both in window coordinates, becomes bottom padding.
export default function KeyboardLift({ style, children }) {
  const box = useRef(null);
  const [lift, setLift] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      box.current?.measureInWindow((x, y, w, h) => setLift(Math.max(0, Math.round(y + h - e.endCoordinates.screenY))));
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setLift(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return <View ref={box} collapsable={false} style={[{ flex: 1 }, style, { paddingBottom: lift }]}>{children}</View>;
}
