const express = require('express');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const { Server } = require('socket.io');

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
    'Cache-Control': 'no-store',
  });
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
app.get(['/', '/camera', '/monitor', '/admin'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const keyPath = process.env.TLS_KEY_PATH;
const certPath = process.env.TLS_CERT_PATH;
if (Boolean(keyPath) !== Boolean(certPath)) throw new Error('Set both TLS_KEY_PATH and TLS_CERT_PATH to enable HTTPS.');
const server = keyPath
  ? https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, app)
  : http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 100_000 });
const cameras = new Map();
const attempts = new Map();

function release(socket) {
  const session = socket.data.session;
  if (!session) return;
  if (socket.data.role === 'camera') {
    cameras.delete(session.pin);
    if (session.viewer) {
      session.viewer.data.session = null;
      session.viewer.data.role = null;
      session.viewer.emit('peer-left', 'camera');
    }
  } else if (session.viewer === socket) {
    session.viewer = null;
    session.camera.emit('peer-left', 'viewer');
  }
  socket.data.session = null;
  socket.data.role = null;
}

io.on('connection', (socket) => {
  socket.on('start-camera', (reply) => {
    if (typeof reply !== 'function' || socket.data.session) return;
    let pin;
    do { pin = String(randomInt(0, 100_000_000)).padStart(8, '0'); } while (cameras.has(pin));
    const session = { pin, camera: socket, viewer: null };
    cameras.set(pin, session);
    socket.data.session = session;
    socket.data.role = 'camera';
    reply({ ok: true, pin });
  });

  socket.on('join-camera', (pin, reply) => {
    if (typeof reply !== 'function' || socket.data.session) return;
    const address = socket.handshake.address;
    const now = Date.now();
    const recent = (attempts.get(address) || []).filter(time => now - time < 60_000);
    if (recent.length >= 10) return reply({ ok: false, error: 'Too many attempts. Please wait a minute.' });
    recent.push(now);
    attempts.set(address, recent);
    const session = typeof pin === 'string' && /^\d{8}$/.test(pin) ? cameras.get(pin) : null;
    if (!session) return reply({ ok: false, error: 'That PIN is not active. Check your phone and try again.' });
    if (session.viewer) return reply({ ok: false, error: 'This camera already has a viewer.' });
    attempts.delete(address);
    session.viewer = socket;
    socket.data.session = session;
    socket.data.role = 'viewer';
    reply({ ok: true });
    session.camera.emit('viewer-ready');
  });

  socket.on('signal', (message) => {
    const session = socket.data.session;
    if (!session || !message || typeof message !== 'object') return;
    const allowed = socket.data.role === 'camera' ? ['offer', 'candidate'] : ['answer', 'candidate'];
    if (!allowed.includes(message.type) || JSON.stringify(message).length > 50_000) return;
    const peer = socket.data.role === 'camera' ? session.viewer : session.camera;
    if (peer) peer.emit('signal', message);
  });
  socket.on('leave', () => release(socket));
  socket.on('disconnect', () => release(socket));
});

setInterval(() => {
  const cutoff = Date.now() - 60_000;
  for (const [address, times] of attempts) {
    const recent = times.filter(time => time > cutoff);
    if (recent.length) attempts.set(address, recent); else attempts.delete(address);
  }
}, 60_000).unref();

const port = Number(process.env.PORT) || 3000;
server.listen(port, '0.0.0.0', () => console.log(`Nearcast listening on ${keyPath ? 'https' : 'http'}://0.0.0.0:${port}`));
