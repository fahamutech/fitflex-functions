// Loaded with `node --import` by scripts/uat/uat.mjs for the UAT backend only. The BFast runner listens on every network
// address and has no option to choose one; this makes a listen() that names no address listen on 127.0.0.1 instead,
// so the plain-HTTP backend is reachable only from this Mac. Phones reach it only through the HTTPS gateway.
import net from 'node:net';

export const LOCAL_HOST = '127.0.0.1';

/** The listen() arguments with 127.0.0.1 added when no address was given. Paths (sockets) and explicit hosts are kept. */
export function withLocalHost(args) {
  const a = [...args];
  if (typeof a[0] === 'number' || (typeof a[0] === 'string' && /^\d+$/.test(a[0]))) {
    if (typeof a[1] !== 'string') a.splice(1, 0, LOCAL_HOST);
  } else if (a[0] && typeof a[0] === 'object' && !a[0].path && !a[0].host && a[0].port !== undefined) {
    a[0] = { ...a[0], host: LOCAL_HOST };
  }
  return a;
}

if (process.env.FITFLEX_UAT_BIND_LOCAL === '1') {
  const listen = net.Server.prototype.listen;
  net.Server.prototype.listen = function localListen(...args) { return listen.apply(this, withLocalHost(args)); };
}
