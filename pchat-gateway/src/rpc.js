// JSON-RPC helpers: komodod (basic auth, loopback) and Ethereum (any URL).
export async function jsonRpc(url, method, params = [], headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); } catch { throw new Error(`${method}: HTTP ${res.status} ${text.slice(0, 120)}`); }
  if (j.error) throw new Error(`${method}: ${j.error.message || JSON.stringify(j.error)}`);
  return j.result;
}

export function komodoRpc({ rpcUser, rpcPass }) {
  const auth = { authorization: 'Basic ' + Buffer.from(`${rpcUser}:${rpcPass}`).toString('base64') };
  return (port, method, params = []) => jsonRpc(`http://127.0.0.1:${port}/`, method, params, auth);
}

// A queue that runs one task at a time, so faucet payments never pick the same coins or nonce twice.
export function serial() {
  let last = Promise.resolve();
  return (fn) => {
    const run = last.then(fn, fn);
    last = run.catch(() => {});
    return run;
  };
}
