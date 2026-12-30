# pchat gateway (v0.2, multi-chain)

Node.js gateway for pchat. Rooms no longer get a chain each: every room picks a **data chain** when it's
created, and many rooms share it. The gateway follows each data chain, indexes every pchat message by its
8-byte room tag, relays transactions that users signed on their own devices, and runs a faucet per chain.

| Chain id | What it is | Backend |
| --- | --- | --- |
| `pchat` | Our assetchain, 1,000,000,000 coins premined to the faucet key, mined by the gateway's two nodes and by desktop nodes | two local `komodod` nodes |
| `btc-testnet4` | Bitcoin testnet4 | an Esplora API (mempool.space by default) |
| `eth-sepolia` | Ethereum Sepolia; messages are transactions to a fixed inbox address | any JSON-RPC URL (Alchemy for development) |

## Run

```
npm install            # needs ../pchat-client next to this folder
node ../pchat-client/scripts/faucet-key.js    # prints FAUCET_KEY and the faucet's address on each chain
export FAUCET_KEY=<hex key>
export RPC_PASS=<strong password>
export ETH_RPC_URL=https://eth-sepolia.g.alchemy.com/v2/<your key>
npm start
```

Then fund the faucet's testnet addresses (printed by `faucet-key.js` and logged at startup) from a public
testnet4 faucet and a Sepolia faucet. The asset chain's faucet funds itself from the premine once block 101 is
reached (about 17 minutes at 10-second blocks). To run without a chain, leave it out of `CHAINS`, e.g.
`CHAINS=pchat,btc-testnet4`.

`npm test` runs offline: the client library, this gateway, and mock Bitcoin and Ethereum backends end to end.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `CHAINS` | `pchat,btc-testnet4,eth-sepolia` | Data chains to serve |
| `FAUCET_KEY` | (required) | 32-byte hex key used on every chain (`FAUCET_WIF` from v0.1 also works) |
| `FAUCET_COOLDOWN_MS` | 3600000 | One drip per address per chain per hour |
| `AC_NAME` / `AC_SUPPLY` / `AC_REWARD` / `AC_BLOCKTIME` | `PCHAT` / 1000000000 / 100000000 / 10 | Asset chain identity: changing any of these makes a different chain |
| `KOMODOD_BIN`, `RPC_USER`, `RPC_PASS` | `komodod`, `pchat`, `change-me` | Asset chain nodes |
| `RPC_PORT_BASE` / `P2P_PORT_BASE` | 18000 / 19000 | Node a uses the base port, node b base+1 |
| `BIND_HOST` / `PUBLIC_HOST` | 127.0.0.1 | Set `0.0.0.0` and your public address to let desktop nodes connect and mine |
| `PCHAT_DRIP` | 10 | Coins per asset chain drip |
| `ESPLORA_URL` | `https://mempool.space/testnet4/api` | Bitcoin backend |
| `BTC_DRIP` / `BTC_MIN_FEE_RATE` | 20000 sats / 1 sat/vB | |
| `ETH_RPC_URL` | (required for Sepolia) | Alchemy URL, or a local Helios RPC that checks the provider's answers |
| `ETH_INBOX` | `0x7063686174000000000000000000000000000000` | Address messages are sent to |
| `ETH_DRIP_WEI` | 2000000000000000 (0.002 ETH) | |
| `*_MAX_PAYLOAD` | pchat 200, BTC 80, ETH 1024 | Bytes per transaction; longer messages are split |
| `*_WINDOW` | pchat 360, BTC 6, ETH 300 blocks | Private-room tag rotation (about an hour each) |
| `BTC_START_HEIGHT` / `ETH_START_BLOCK` | the tip at first start | Where indexing begins |

## API

| Method and path | Purpose |
| --- | --- |
| `GET /chains` | Data chains: kind, limits, tag window, faucet, and for `pchat` the flags and peers a desktop node needs |
| `GET /chains/:chain/tip` | Last indexed height |
| `GET /chains/:chain/accounts/:address` | UTXOs and fee rate (asset chain, Bitcoin) or nonce, balance and fees (Ethereum) |
| `POST /chains/:chain/tx` `{hex}` | Broadcast a signed transaction; its messages show up as pending at once |
| `POST /chains/:chain/messages` `{tags, from}` | Messages with any of these tags, from a height; pending ones last |
| `POST /chains/:chain/faucet` `{address}` | Starter coins (rate limited) |
| `GET /directory`, `POST /rooms` `{name, chain}`, `GET /rooms/:id` | Public room directory |
| `POST /invites` `{chain}`, `POST /invites/redeem` `{token, address}` | Single-use starter coins for invitees |
| `WS /ws` | Send `{chain, tags}`; receive `{chain, item}` for each matching message |

Private rooms are never registered with the gateway. It only sees rotating tags and sealed bytes.

## Upgrading from v0.1

- The pool of per-room chains is gone, and old rooms don't carry over. Stop the old pool nodes
  (`pkill -f 'ac_name=pool_'`) and delete `data/chains/pool_*` when you no longer need them.
- `FAUCET_PUBKEY` is no longer used; the public key comes from `FAUCET_KEY` (or `FAUCET_WIF`).
- Use the v0.2 Android and desktop apps in this repository. v0.1 builds of the apps speak the old API and
  message format, so they won't work with this gateway.

## Before relying on it

- **Not yet run against live chains.** Tests cover the client and gateway against mock Bitcoin and Ethereum
  backends, and the asset chain's frame reader against komodod's JSON shape. Run `scripts/smoke.js` on each chain.
- **Asset chain:** the Komodo transaction builder is byte-for-byte the v0.1 one that passed on a live chain, but
  this is a new chain (`-ac_reward` added, 1B supply). Check the premine lands on the faucet key and that
  a long message relays. komodod refuses more than 205 bytes of data per transaction by default
  (`64: scriptpubkey`), so keep `PCHAT_MAX_PAYLOAD` at 200 unless every node runs with a larger `-datacarriersize`.
- **Bitcoin:** 80 bytes per transaction is the conservative default. Nodes on Bitcoin Core 30 or later relay much
  larger OP_RETURNs; raise `BTC_MAX_PAYLOAD` only after a larger test message confirms on testnet4.
- **Ethereum:** sender public keys come from `eth_getRawTransactionByHash`. If your RPC lacks it, messages
  still index, with the sender's address instead of their key.
- **Not done yet:** invite creation has no member authentication, rotating sender keys aren't implemented
  (senders' keys can link their messages), the index is a JSON-lines file (fine for development, not for scale),
  and nothing stops the public from spamming the Ethereum inbox (frames are validated, everything else ignored).

## Contact

Jane Diane Mercer, Mercer Heavy Industries

- Email: [jane@stuff.gay](mailto:jane@stuff.gay)
- Telegram, WhatsApp or SMS: +1-520-261-9968
- Mail: 1300 K Street, 2nd Floor, Modesto, CA 95354
- Facebook: https://facebook.com/MercerHeavy

When you get in touch, please introduce yourself and say where you found this contact info
(for example, "Hi, I'm Jack, I saw the pchat README").
