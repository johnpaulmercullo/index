module.exports = {
  port: Number(process.env.PORT) || 3000,
  pinLifetimeMs: 5 * 60 * 1000,
  keyPath: process.env.TLS_KEY_PATH,
  certPath: process.env.TLS_CERT_PATH,
  stunUrl: process.env.STUN_URL || '',
};
