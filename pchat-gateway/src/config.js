const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : +v);
const opt = (v) => (v === undefined || v === '' ? null : +v);

export const cfg = {
  port: num(env.PORT, 8080),
  dataDir: env.DATA_DIR || './data',
  // One faucet key for every chain (32-byte hex). Print one with: node ../pchat-client/scripts/faucet-key.js
  // FAUCET_WIF from v0.1 still works for the asset chain's key.
  faucetKey: env.FAUCET_KEY || null,
  faucetWif: env.FAUCET_WIF || null,
  faucetCooldownMs: num(env.FAUCET_COOLDOWN_MS, 3600_000),
  // Which data chains this gateway serves.
  chains: (env.CHAINS || 'pchat,btc-testnet4,eth-sepolia').split(',').map((s) => s.trim()).filter(Boolean),

  // Our premined assetchain, mined by the gateway's two nodes and by desktop nodes.
  pchat: {
    id: 'pchat',
    komodod: env.KOMODOD_BIN || 'komodod',
    acName: env.AC_NAME || 'PCHAT',
    acSupply: num(env.AC_SUPPLY, 1_000_000_000), // coins premined to the faucet key at block 1
    acReward: num(env.AC_REWARD, 100_000_000), // satoshis per block for miners (1 coin); part of the chain's identity
    acBlocktime: num(env.AC_BLOCKTIME, 10),
    rpcUser: env.RPC_USER || 'pchat',
    rpcPass: env.RPC_PASS || 'change-me',
    rpcBase: num(env.RPC_PORT_BASE, 18000), // node a uses the base port, node b base+1
    p2pBase: num(env.P2P_PORT_BASE, 19000),
    bindHost: env.BIND_HOST || '127.0.0.1', // 0.0.0.0 lets desktop nodes connect in
    publicHost: env.PUBLIC_HOST || '127.0.0.1', // address desktop nodes are told to connect to
    readyHeight: num(env.READY_HEIGHT, 101), // the premine matures after 100 blocks
    extraFlags: (env.KOMODOD_FLAGS || '').split(' ').filter(Boolean),
    // komodod relays at most 208 bytes of OP_RETURN script on asset chains (205 of data) unless every node
    // on the chain, desktops included, runs with a larger -datacarriersize.
    maxPayload: num(env.PCHAT_MAX_PAYLOAD, 200),
    window: num(env.PCHAT_WINDOW, 360), // blocks per private-tag window (1 hour at 10 s blocks)
    drip: num(env.PCHAT_DRIP, 10), // coins
    pollMs: num(env.PCHAT_POLL_MS, 2000),
    startHeight: num(env.PCHAT_START_HEIGHT, 1),
  },

  btc: {
    id: 'btc-testnet4',
    network: env.BTC_NETWORK || 'testnet4',
    esplora: (env.ESPLORA_URL || 'https://mempool.space/testnet4/api').replace(/\/$/, ''),
    maxPayload: num(env.BTC_MAX_PAYLOAD, 80),
    window: num(env.BTC_WINDOW, 6), // about an hour of blocks
    drip: num(env.BTC_DRIP, 20_000), // satoshis
    minFeeRate: num(env.BTC_MIN_FEE_RATE, 1), // sat/vB
    pollMs: num(env.BTC_POLL_MS, 30_000),
    startHeight: opt(env.BTC_START_HEIGHT), // default: the tip when the gateway first starts
  },

  eth: {
    id: 'eth-sepolia',
    rpcUrl: env.ETH_RPC_URL || null, // e.g. https://eth-sepolia.g.alchemy.com/v2/<key>, or a local Helios RPC
    chainId: num(env.ETH_CHAIN_ID, 11155111),
    inbox: (env.ETH_INBOX || '0x7063686174000000000000000000000000000000').toLowerCase(),
    maxPayload: num(env.ETH_MAX_PAYLOAD, 1024),
    window: num(env.ETH_WINDOW, 300), // about an hour of 12 s blocks
    drip: BigInt(env.ETH_DRIP_WEI || '2000000000000000'), // 0.002 ETH
    pollMs: num(env.ETH_POLL_MS, 6000),
    startHeight: opt(env.ETH_START_BLOCK),
  },
};
