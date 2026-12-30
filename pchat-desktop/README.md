# pchat for Windows (v0.2)

Desktop app that runs one Komodo node on your computer for the **pchat asset chain**, which carries every room,
and mines blocks for it. Your key, signing, and private room keys stay on this machine.

## What it talks to

| Traffic | Where | Notes |
| --- | --- | --- |
| Web requests | Your home gateway (the first in Settings), **port 8080 only** | Chain details, public room list, room creation, faucet coins, invites; messages until your node catches up |
| Chain peer connections | The peers the gateway publishes for the pchat chain | Made by `komodod` itself, outbound only |
| Everything else | Nothing | No DNS seeds, no Komodo mainnet, no port mapping, no listening socket |

The app window cannot make web requests at all. Everything goes through the main process, which refuses any
address that is not in your gateway list and any port other than 8080.

**Reading and sending.** Once your node has caught up with the chain, messages are read from its own index and
sent through it. Until then (a new install has to download the chain first), the app reads and sends through
your home gateway, and the sidebar says so.

## What you need

1. Windows 10 or 11 and Node.js 20+ (to run or build the app).
2. `komodod.exe` for Windows, with its DLLs in the same folder. Choose it in Settings.
3. The Zcash parameter files in `%APPDATA%\ZcashParams`: `sapling-spend.params`, `sapling-output.params`, and
   `sprout-groth16.params`. Settings shows which are missing.
4. The address of a pchat v0.2 gateway that serves the `pchat` chain.

## Run or build

```
npm install
npm start          # run the app
npm test           # unit and end-to-end tests (no Electron needed)
npm run dist       # builds a Windows installer into dist/
```

## Using it

- **First run:** create an identity and write down the 24-word recovery phrase, or restore from one.
- **Settings:** add your gateway, pick `komodod.exe`, set mining threads. The node starts as soon as all three
  are in place.
- **Sidebar:** shows the pchat chain node's state (starting, waiting for peers, syncing, mining with block height,
  peers and your coin balance) and a **Mine** switch.
- **Browse public rooms / New room / Join with invite link:** rooms are created on the pchat chain. Private rooms
  are never registered with the gateway; their key travels only in the invite link's `#` part.
- **In a room:** sent messages show as "Sending…" until a block includes them. Edit or hide your own messages.
  **Get coins** asks the faucet and shows its answer if it refuses.
- Closing the app stops the node cleanly. After a crash, a leftover node is stopped on the next start.

## How it fits together

- `src/core.js` holds the app logic. `main.js` is the Electron shell, `preload.cjs` is the only bridge to the page.
- `src/nodes.js` starts `komodod` (random local RPC port and password, loopback only) and tracks its state.
- `src/indexer.js` (the gateway's tag indexer) and `src/localchain.js` index pchat messages from the local node
  by room tag, with reorg handling. The index is kept under the app's data folder, so restarts resume.
- `src/localgateway.js` gives the shared client library (`src/pchat`, a copy of `pchat-client/src`) the gateway
  interface it expects, serving chain data from the local node once it has caught up.
- `src/validate.js` checks everything a gateway sends (chain flags, peers, room ids, invite links) before it
  reaches a command line, a file path, or the screen.

## Upgrading from v0.1

v0.1 ran one node per room and used a different message format, so v0.1 rooms don't carry over. Leave old rooms
or ignore them: v0.2 keeps its rooms in a new place in the vault. You can delete the old per-room folders
(`pool_*`) under `%APPDATA%\pchat\chains` to reclaim space. v0.1 invite links no longer work.

## Before relying on it

- **Not run in Electron or on Windows.** The tests run the app logic (`core.js`) end to end against the real
  v0.2 gateway and a stand-in for komodod, both through the gateway and through a "local node". The Electron
  shell and screens have only had a syntax check.
- **A desktop node joining the live chain hasn't been tested.** It uses `-connect` to the peers the gateway
  publishes, so the gateway needs `BIND_HOST=0.0.0.0`, `PUBLIC_HOST` set, and ports 19000-19001 open.
- **Disk:** the node stores the whole pchat chain, all rooms' messages included.

## Profiles

**Your profile** publishes an optional handle and a small picture on the pchat chain, signed with your key. Pictures are
cropped and shrunk to 64x64 WebP on this computer first. Handles aren't unique, so messages show the key's
fingerprint beside them. Old handles and pictures stay on the chain after you replace them.

## Contact

Jane Diane Mercer, Mercer Heavy Industries

- Email: [jane@stuff.gay](mailto:jane@stuff.gay)
- Telegram, WhatsApp or SMS: +1-520-261-9968
- Mail: 1300 K Street, 2nd Floor, Modesto, CA 95354
- Facebook: https://facebook.com/MercerHeavy

When you get in touch, please introduce yourself and say where you found this contact info
(for example, "Hi, I'm Jack, I saw the pchat README").
