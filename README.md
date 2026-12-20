# pchat

A chat app that utilizes Komodo blockchain technology.

| Folder | What it is |
| --- | --- |
| `pchat-gateway/` | Node.js gateway: indexes and relays messages on shared data chains (the pchat assetchain, Bitcoin testnet4, Ethereum Sepolia), faucets, public room directory, invites, WebSocket |
| `pchat-client/` | Shared JavaScript client library: keys, transaction signing, encryption, API client |
| `pchat-android/` | React Native (Expo) Android app. `src/pchat` is a copy of `pchat-client/src` |
| `pchat-desktop/` | Electron app for Windows: runs one local node for the pchat assetchain, which carries every room, and mines for it. `src/pchat` is a copy of `pchat-client/src` |
| `docs/` | Browser prototype (`pchat-prototype.html`) and the session export |

Each folder has its own README with setup steps. Gateway code lives in `pchat-gateway/src/`; run it from
`pchat-gateway/` with `npm start`. The Android and desktop apps both need the v0.2 gateway in this repository.

## Mercer Heavy Industries

pchat is the first project of **Mercer Heavy Industries**, done in collaboration with Peter Dhaliwal.

Mercer Heavy Industries is a General Partnership formed in Modesto, California on April 2, 2025 by
Jane Diane Mercer to market, develop and exploit her work, inventions and ideas. It is owned 51% by her,
12% by each of her four brothers (Scott, Jeff and Steven Mercer and Joseph Dixon) and 1% by her spiritual
advisor Tori. Liability is held 100% by Jane, with profits apportioned by ownership; management decisions
are Jane's.

- About: https://janedianemercer.blog/mercer-heavy-industries/
- Facebook: https://facebook.com/MercerHeavy
- Accounts payable: https://venmo.com/u/mercerheavy

Mercer Heavy Industries is registered with the IRS and has an EIN available upon request for legitimate
business needs.

## Contact

Jane Diane Mercer, Mercer Heavy Industries

- Email: [jane@stuff.gay](mailto:jane@stuff.gay)
- Telegram, WhatsApp or SMS: +1-520-261-9968
- Mail: 1300 K Street, 2nd Floor, Modesto, CA 95354
- Facebook: https://facebook.com/MercerHeavy

When you get in touch, please introduce yourself and say where you found this contact info
(for example, "Hi, I'm Jack, I saw the pchat README").
