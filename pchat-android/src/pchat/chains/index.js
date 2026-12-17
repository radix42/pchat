import * as komodo from './komodo.js';
import * as bitcoin from './bitcoin.js';
import * as ethereum from './ethereum.js';

// Chain kinds the gateway can describe (GET /chains). Each has address(pub, desc) and buildTx({priv, desc, account, payload}).
export const kinds = { komodo, bitcoin, ethereum };

export function kindOf(desc) {
  const k = kinds[desc?.kind];
  if (!k) throw new Error(`Unsupported chain kind: ${desc?.kind}`);
  return k;
}
