#!/usr/bin/env node
/** Dependency-free local/LAN server. Sessions exist until this process stops. */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, basename } from 'node:path';
import { Readable } from 'node:stream';
import { networkInterfaces } from 'node:os';
import { createRelayHandler, MemoryStore } from './relay.mjs';

const args = process.argv.slice(2);
let host = '0.0.0.0';
let port = 8787;
for (let index = 0; index < args.length; index += 1) {
  const [flag, inline] = args[index].split('=', 2);
  if (flag === '--strictPort') continue;
  if (flag === '--host') host = inline || args[++index];
  else if (flag === '--port') port = Number(inline || args[++index]);
  else throw new Error(`Unknown option: ${flag}`);
}
if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Provide a valid --host and --port.');

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const api = createRelayHandler(new MemoryStore(), { allowedOrigins: process.env.ALLOWED_ORIGINS || '' });
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};
const assets = new Set([
  'index.html', 'style.css', 'app.js', 'timer-core.js', 'run-state.js', 'browser-support.js', 'bell-sample.js', 'bell-audio.js', 'bell-controller.js',
  'handover-state.js', 'session-sync.js', 'qrcode.js', 'peerjs.min.js', 'peer-sync.js', 'guide.html', 'guide.ja.html', 'guide.css', 'guide.js', 'third-party-notices.txt',
  'timer-overview-en.svg', 'timer-overview-ja.svg',
  'config.js', 'icon.svg', 'favicon.ico', 'manifest.webmanifest'
]);

const server = createServer(async (incoming, outgoing) => {
  try {
    const protocol = incoming.socket.encrypted ? 'https' : 'http';
    const url = new URL(incoming.url || '/', `${protocol}://${incoming.headers.host || `localhost:${port}`}`);
    if (url.pathname.startsWith('/api/')) {
      const init = { method: incoming.method, headers: incoming.headers };
      if (!['GET', 'HEAD'].includes(incoming.method || 'GET')) {
        init.body = Readable.toWeb(incoming);
        init.duplex = 'half';
      }
      const response = await api(new Request(url, init));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    if (!['GET', 'HEAD'].includes(incoming.method || 'GET')) {
      outgoing.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
      outgoing.end();
      return;
    }
    let name = decodeURIComponent(url.pathname);
    if (name === '/') name = '/index.html';
    name = name.slice(1);
    if (name !== basename(name) || !assets.has(name)) {
      outgoing.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      outgoing.end('Not found');
      return;
    }
    let contents;
    try { contents = await readFile(resolve(dist, name)); }
    catch (_) {
      outgoing.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      outgoing.end('Not found');
      return;
    }
    const extension = name.slice(name.lastIndexOf('.'));
    outgoing.writeHead(200, {
      'Content-Type': MIME[extension] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': contents.length
    });
    outgoing.end(incoming.method === 'HEAD' ? undefined : contents);
  } catch (_) {
    if (!outgoing.headersSent) outgoing.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    outgoing.end('Invalid request');
  }
});

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : 'The local timer server could not start.');
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log(`Presentation Timer listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  if (host === '0.0.0.0' || host === '::') {
    let interfaces = {};
    try { interfaces = networkInterfaces(); }
    catch (_) { /* Address discovery is optional in restricted environments. */ }
    const addresses = new Set(Object.values(interfaces).flat().filter(address => address && !address.internal && address.family === 'IPv4').map(address => address.address));
    for (const address of addresses) console.log(`Other computers on this network: http://${address}:${port}`);
    if (!addresses.size) console.log('No LAN address detected. Connect to a network to share with another computer.');
  }
  console.log('Session data is held in memory and is cleared when this server stops.');
});
