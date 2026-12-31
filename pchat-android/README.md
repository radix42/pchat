# pchat for Android (v0.2)

React Native (Expo) app that reuses the client library (`src/pchat`), so keys, signing, and encryption stay on the device.
In this version every room is created on the **pchat asset chain** (`CHAIN` in `src/config.js`).

## Screens

- **Setup:** create an identity and back up its 24-word phrase, or restore from a phrase.
- **Home:** your rooms, the public room directory, create a room (public or private), paste an invite link.
- **Chat:** live messages, send, edit or hide your own (long-press a message), invite to private rooms, your coin
  balance with a Get coins button when it runs low, leave the room (long-press the room name).
- **Your profile:** publish an optional handle and a small picture, replace them, or remove them.
- Opening a `pchat://join/...` link redeems the single-use invite and enters the room.

## Run

1. `npm install` (delete the old `node_modules` and `package-lock.json` first; v0.2 changes the crypto libraries)
2. `npx expo install react react-native expo-secure-store expo-build-properties expo-image-picker expo-image-manipulator react-native-get-random-values react-native-url-polyfill react-native-safe-area-context fast-text-encoding`
   (this picks the versions that match your Expo SDK, so don't edit those by hand)
3. Start the gateway and set `GATEWAY_URL` in `src/config.js` (the emulator reaches your machine at `10.0.2.2`).
4. `npx expo run:android` (a development build, so the `pchat://` scheme works; Expo Go will not handle it).

The client code lives in `src/pchat/`, a plain copy of `pchat-client/src`. It is copied in, not linked, because
Metro (the bundler) struggles with symlinked packages. After changing the client library, copy its whole `src/`
folder here again, including `src/chains/`.

## Before relying on it

- **Not built or run:** this was written without network access or an Android toolchain, so nothing has been
  installed, compiled, or tested. Expect small fixes on the first build.
- **Hermes and BigInt:** The client code uses BigInt for transaction amounts. Use a recent React Native with Hermes.
- **Metro and package exports:** the crypto libraries need package-exports support, on by default in recent Expo SDKs.
- **Pending messages:** the gateway shows a message as soon as it's sent ("Sending...") and again once it's mined.
- **Upgrading from v0.1:** rooms and invite links from v0.1 don't carry over. The v0.2 app keeps rooms under new
  secure-store names and leaves the old entries alone.
- **Checked how:** the app's imports were bundled with esbuild to confirm they resolve, and the room storage was
  tested against a stand-in for the secure store. The app itself hasn't been built or run.
- **Cleartext traffic** is allowed for development only. Use https and remove it in `app.json` for release.
- **Secure storage:** the identity key and room keys sit in the Android Keystore-backed secure store. Add a
  biometric or PIN gate before shipping.
- **Gateway invites:** the gateway does not yet authenticate invite requests (see its README).

## Contact

Jane Diane Mercer, Mercer Heavy Industries

- Email: [jane@stuff.gay](mailto:jane@stuff.gay)
- Telegram, WhatsApp or SMS: +1-520-261-9968
- Mail: 1300 K Street, 2nd Floor, Modesto, CA 95354
- Facebook: https://facebook.com/MercerHeavy

When you get in touch, please introduce yourself and say where you found this contact info
(for example, "Hi, I'm Jack, I saw the pchat README").
