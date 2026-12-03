const express = require('express');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHmac, randomBytes } = require('node:crypto');
const { Server } = require('socket.io');
const { port, pinLifetimeMs, keyPath, certPath, stunUrl } = require('./config');

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN', 'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()', 'Cache-Control': 'no-store' });
  next();
});
app.get('/client-config', (_, res) => res.json({ iceServers: /^stuns?:[^\s]+$/.test(stunUrl) ? [{ urls: stunUrl }] : [] }));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
for (const [route, file] of [['/', 'index.html'], ['/camera', 'camera.html'], ['/monitor', 'monitor.html']]) app.get(route, (_, res) => res.sendFile(path.join(__dirname, 'public', file)));
if (Boolean(keyPath) !== Boolean(certPath)) throw new Error('Set both TLS_KEY_PATH and TLS_CERT_PATH.');
const server = keyPath ? https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, app) : http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 50000,
  allowRequest: (req, done) => {
    const origin = req.headers.origin;
    if (!origin) return done(null, true);
    try { done(null, new URL(origin).host === req.headers.host); } catch { done(null, false); }
  },
});
const pepper = randomBytes(32);
const pins = new Map();
const attempts = new Map();
const hashPin = pin => createHmac('sha256', pepper).update(pin).digest('hex');
const error = 'Invalid, expired, or already-used PIN. Generate a new PIN on the camera.';

function clearPin(session) {
  if (session.pinHash) pins.delete(session.pinHash);
  session.pinHash = null;
  session.expiresAt = 0;
}
function endSession(session, reason) {
  if (!session || session.ended) return;
  session.ended = true;
  clearPin(session);
  for (const peer of [session.camera, session.monitor]) {
    if (!peer) continue;
    peer.data.session = null;
    peer.data.role = null;
    peer.emit('session-ended', reason);
  }
}
function rateAllowed(address, kind, limit, windowMs) {
  const key = `${kind}:${address}`;
  const now = Date.now();
  const recent = (attempts.get(key) || []).filter(t => now - t < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now);
  attempts.set(key, recent);
  return true;
}
io.on('connection', socket => {
  socket.on('register-pin', (pin, reply) => {
    if (typeof reply !== 'function') return;
    if (!rateAllowed(socket.handshake.address, 'register', 30, 60000)) return reply({ ok: false, error: 'Too many PIN requests. Wait a minute.' });
    if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) return reply({ ok: false, error: 'Invalid PIN format.' });
    let session = socket.data.session;
    if (session && (socket.data.role !== 'camera' || session.monitor)) return reply({ ok: false, error: 'Disconnect the monitor before generating a new PIN.' });
    if (!session) {
      session = { camera: socket, monitor: null, pinHash: null, expiresAt: 0, ended: false };
      socket.data.session = session;
      socket.data.role = 'camera';
    }
    const hash = hashPin(pin);
    const existing = pins.get(hash);
    if (existing && existing !== session && existing.expiresAt > Date.now()) return reply({ ok: false, collision: true });
    clearPin(session);
    session.pinHash = hash;
    session.expiresAt = Date.now() + pinLifetimeMs;
    pins.set(hash, session);
    reply({ ok: true, expiresAt: session.expiresAt });
  });
  socket.on('join-camera', (pin, reply) => {
    if (typeof reply !== 'function') return;
    if (socket.data.session) return reply({ ok: false, error: 'This device is already connected.' });
    if (!rateAllowed(socket.handshake.address, 'join', 5, 60000)) return reply({ ok: false, error: 'Too many attempts. Wait one minute and try again.' });
    const hash = typeof pin === 'string' && /^\d{6}$/.test(pin) ? hashPin(pin) : '';
    const session = pins.get(hash);
    if (!session || session.expiresAt <= Date.now() || session.ended || !session.camera.connected || session.monitor) {
      if (session && session.expiresAt <= Date.now()) clearPin(session);
      return reply({ ok: false, error });
    }
    clearPin(session);
    session.monitor = socket;
    socket.data.session = session;
    socket.data.role = 'monitor';
    reply({ ok: true });
    session.camera.emit('monitor-connected');
  });
  socket.on('signal', message => {
    const session = socket.data.session;
    if (!session || session.ended || !session.monitor || !message || typeof message !== 'object') return;
    const validTypes = socket.data.role === 'monitor' ? ['offer', 'candidate'] : ['answer', 'candidate'];
    if (!validTypes.includes(message.type) || JSON.stringify(message).length > 45000) return;
    if (message.type === 'candidate' && (!message.candidate || typeof message.candidate.candidate !== 'string')) return;
    if (message.type !== 'candidate' && (!message.description || message.description.type !== message.type || typeof message.description.sdp !== 'string')) return;
    const other = socket.data.role === 'monitor' ? session.camera : session.monitor;
    if (other?.connected) other.emit('signal', message);
  });
  socket.on('leave', () => endSession(socket.data.session, 'The other device disconnected. Start a new session to reconnect.'));
  socket.on('disconnect', () => endSession(socket.data.session, 'The other device disconnected. Start a new session to reconnect.'));
});
setInterval(() => {
  const now = Date.now();
  for (const session of pins.values()) if (session.expiresAt <= now) { clearPin(session); session.camera.emit('pin-expired'); }
  for (const [key, times] of attempts) { const recent = times.filter(t => now - t < 60000); if (recent.length) attempts.set(key, recent); else attempts.delete(key); }
}, 1000).unref();
server.listen(port, '0.0.0.0', () => {
  const scheme = keyPath ? 'https' : 'http';
  console.log(`Local CCTV: ${scheme}://localhost:${port}`);
  for (const entries of Object.values(os.networkInterfaces())) for (const address of entries || []) if (address.family === 'IPv4' && !address.internal) console.log(`Local network: ${scheme}://${address.address}:${port}`);
  if (!keyPath) console.log('Camera access on a phone requires a trusted HTTPS certificate.');
});
