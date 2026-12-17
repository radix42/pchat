// 10.0.2.2 reaches the host machine from the Android emulator. Use an https URL in production
// and turn off usesCleartextTraffic in app.json.
export const GATEWAY_URL = 'http://34.94.226.149:8080';

// Data chain new rooms are created on. Only the pchat asset chain is offered in this version;
// the client library also supports 'btc-testnet4' and 'eth-sepolia' for when a chain picker is added.
export const CHAIN = 'pchat';
