// The local UAT HTTPS gateway (started by scripts/uat/uat.mjs; owner approval 2026-12-16, option B2).
//
//   https://<mac>:4310  → the UAT backend on 127.0.0.1:4320 (plain HTTP, reachable only from this Mac)
//   https://<mac>:4311  → the UAT portal build (static files), with the build-time backend placeholder replaced by the
//                         address this phone used, so an IP change needs a new server certificate but no rebuild
//   http://<mac>:4312   → ONLY the public test certificate and a page that shows its fingerprint (no app, no data)
//
// Secure pages, so phone browsers allow location (UAT-GD-03..07, 32). Nothing is exposed beyond the local network: no
// tunnel, no public address. The access log holds time, method, path WITHOUT the query string, status and duration:
// never bodies, headers, codes or sessions.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_PLACEHOLDER, PORTS, apiOriginFor, homePaths, safeStaticPath, uatHome } from './uat-lib.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.webmanifest': 'application/manifest+json', '.map': 'application/json',
};
const REWRITE = new Set(['.html', '.js', '.txt', '.json']);
const SECURITY_HEADERS = { 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' };

const logLine = (log, req, status, started) =>
  log(`${new Date().toISOString()} ${req.method} ${String(req.url || '').split('?')[0].slice(0, 200)} ${status} ${Date.now() - started}ms`);

/** The portal handler: static files from `root`, placeholder swapped for the caller's backend address. */
export function portalHandler({ root, names, fallbackIp, apiPort = PORTS.api, log = () => {} }) {
  return (req, res) => {
    const started = Date.now();
    const send = (status, body, headers = {}) => { res.writeHead(status, { ...SECURITY_HEADERS, ...headers }); res.end(body); logLine(log, req, status, started); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method not allowed', { Allow: 'GET, HEAD' });
    const [urlPath, ...query] = String(req.url || '/').split('?');
    let file = safeStaticPath(root, urlPath);
    if (!file) return send(400, 'Bad path');
    let stat = fs.existsSync(file) ? fs.statSync(file) : null;
    if (stat?.isDirectory()) {
      if (!urlPath.endsWith('/')) return send(308, '', { Location: [`${urlPath}/`, ...query].join('?') }); // keeps ?view=, ?id= …
      file = path.join(file, 'index.html'); stat = fs.existsSync(file) ? fs.statSync(file) : null;
    }
    if (!stat && fs.existsSync(`${file}.html`)) { file = `${file}.html`; stat = fs.statSync(file); }
    let status = 200;
    if (!stat) { status = 404; file = path.join(root, '404.html'); if (!fs.existsSync(file)) return send(404, 'Not found'); }
    const ext = path.extname(file).toLowerCase();
    const headers = { 'Content-Type': TYPES[ext] || 'application/octet-stream' };
    // Pages (and the sign-in page above all) are never cached; hashed build files may be.
    headers['Cache-Control'] = ext === '.html' || urlPath.startsWith('/uat-sign-in') ? 'no-store' : 'public, max-age=300';
    let body = fs.readFileSync(file);
    if (REWRITE.has(ext)) body = Buffer.from(body.toString('utf8').split(API_PLACEHOLDER).join(apiOriginFor(req.headers.host, names, fallbackIp, apiPort)), 'utf8');
    headers['Content-Length'] = body.length;
    send(status, req.method === 'HEAD' ? undefined : body, headers);
  };
}

/** The backend handler: forwards to the backend on this Mac. The caller's address is set here, never taken from them. */
export function apiHandler({ target, log = () => {} }) {
  return (req, res) => {
    const started = Date.now();
    const headers = { ...req.headers, host: `${target.host}:${target.port}`, 'x-forwarded-for': req.socket.remoteAddress || '', 'x-forwarded-proto': 'https' };
    delete headers['x-real-ip'];
    const upstream = http.request({ host: target.host, port: target.port, method: req.method, path: req.url, headers }, (up) => {
      res.writeHead(up.statusCode || 502, { ...up.headers, 'referrer-policy': 'no-referrer' });
      up.pipe(res);
      up.on('end', () => logLine(log, req, up.statusCode, started));
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'uat_backend_unreachable' }));
      logLine(log, req, 502, started);
    });
    req.pipe(upstream);
  };
}

/** The certificate download (plain HTTP: it is public, and a phone must fetch it before it can trust HTTPS). */
export function caHandler({ caPem, caDer, fingerprint, log = () => {} }) {
  return (req, res) => {
    const started = Date.now();
    const p = String(req.url || '/').split('?')[0];
    const send = (status, body, type) => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SECURITY_HEADERS }); res.end(body); logLine(log, req, status, started); };
    if (p === '/fitflex-uat-ca.crt') return send(200, caPem, 'application/x-x509-ca-cert');
    if (p === '/fitflex-uat-ca.cer') return send(200, caDer, 'application/pkix-cert');
    if (p === '/') {
      return send(200, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FitFlex UAT test certificate</title><body style="font-family:system-ui;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.5">
<h1>FitFlex UAT test certificate</h1><p>For test phones only. Install it only if the fingerprint matches what the operator reads out from the Mac.</p>
<p>SHA-256 fingerprint:<br><code style="word-break:break-all">${fingerprint}</code></p>
<ul><li>iPhone: <a href="/fitflex-uat-ca.crt">download for iPhone</a></li><li>Android: <a href="/fitflex-uat-ca.cer">download for Android</a></li></ul>
<p>Remove it when testing ends (instructions: docs/gym-directory/47-uat-device-connection.md).</p></body>`, 'text/html; charset=utf-8');
    }
    send(404, 'Not found', 'text/plain');
  };
}

/** Start the three listeners. Returns them, for stopping (and for the specs). */
export function createGateway({ key, cert, caPem, caDer, fingerprint, portalRoot, memberRoot = null, names, fallbackIp, ports = PORTS, host = '0.0.0.0', target = { host: '127.0.0.1', port: ports.backendInternal }, log = () => {} }) {
  const tls = { key, cert, minVersion: 'TLSv1.2' };
  const apiPort = ports.api || PORTS.api;
  const api = https.createServer(tls, apiHandler({ target, log }));
  const portal = https.createServer(tls, portalHandler({ root: portalRoot, names, fallbackIp, apiPort, log }));
  const ca = http.createServer(caHandler({ caPem, caDer, fingerprint, log }));
  // M6f Safari route: the member web app (a Flutter web build made against API_PLACEHOLDER), same rules as the portal.
  const member = memberRoot ? https.createServer(tls, portalHandler({ root: memberRoot, names, fallbackIp, apiPort, log })) : null;
  api.listen(ports.api, host); portal.listen(ports.portal, host); ca.listen(ports.caDownload, host);
  if (member) member.listen(ports.member ?? PORTS.member, host);
  const all = [api, portal, ca, ...(member ? [member] : [])];
  return { api, portal, ca, member, close: () => Promise.all(all.map(s => new Promise(r => s.close(() => r())))) };
}

async function main() {
  const p = homePaths(uatHome());
  const names = JSON.parse(fs.readFileSync(p.serverNames, 'utf8'));
  const portalRoot = process.env.FITFLEX_UAT_PORTAL_OUT;
  if (!portalRoot || !fs.existsSync(path.join(portalRoot, 'index.html'))) { console.error('FITFLEX_UAT_PORTAL_OUT must be the built portal (out/).'); process.exit(2); }
  const fingerprint = process.env.FITFLEX_UAT_CA_FINGERPRINT || '';
  // The operator passes the instance's ports (api,portal,caDownload,backendInternal); without it, the default stack's.
  const given = String(process.env.FITFLEX_UAT_PORTS || '').split(',').map(Number);
  const ports = given.length === 5 && given.every(n => Number.isInteger(n) && n >= 1024 && n <= 65535)
    ? { api: given[0], portal: given[1], caDownload: given[2], member: given[3], backendInternal: given[4] } : PORTS;
  const memberRoot = process.env.FITFLEX_UAT_MEMBER_OUT || null;
  if (memberRoot && !fs.existsSync(path.join(memberRoot, 'index.html'))) { console.error('FITFLEX_UAT_MEMBER_OUT must be the built member web app (build/web).'); process.exit(2); }
  const gw = createGateway({ ports, memberRoot,
    key: fs.readFileSync(p.serverKey), cert: fs.readFileSync(p.serverCert), caPem: fs.readFileSync(p.caCert), caDer: fs.readFileSync(p.caDer),
    fingerprint, portalRoot, names, fallbackIp: names.ips[0], log: (l) => console.log(l),
  });
  console.log(`[uat-gateway] https :${ports.api} -> 127.0.0.1:${ports.backendInternal}; https :${ports.portal} -> ${portalRoot}; http :${ports.caDownload} certificate only${memberRoot ? `; https :${ports.member} -> ${memberRoot}` : ''}`);
  const stop = () => gw.close().then(() => process.exit(0));
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
