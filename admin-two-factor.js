const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const { Secret, TOTP } = require('otpauth');

function encryptionKey() {
  const value = process.env.ADMIN_2FA_ENCRYPTION_KEY || '';
  return /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : null;
}

function authenticator(username, secret) {
  return new TOTP({ issuer: 'Snap & Snacks', label: username, secret: Secret.fromBase32(secret) });
}

function encryptSecret(secret, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(value => value.toString('hex')).join('.');
}

function decryptSecret(value, key) {
  const [iv, tag, ciphertext] = value.split('.').map(part => Buffer.from(part, 'hex'));
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function codeStep(totp, code) {
  if (!/^\d{6}$/.test(code)) return null;
  const timestamp = Date.now();
  const delta = totp.validate({ token: code, timestamp, window: 1 });
  return delta === null ? null : Math.floor(timestamp / 30000) + delta;
}

function recoveryHash(code) {
  return createHash('sha256').update(code.toLowerCase().replace(/-/g, '')).digest('hex');
}

function recoveryCodes() {
  return Array.from({ length: 8 }, () => randomBytes(12).toString('hex').match(/.{6}/g).join('-'));
}

module.exports = {
  encryptionKey, authenticator, encryptSecret, decryptSecret, codeStep,
  recoveryHash, recoveryCodes, newSecret: () => new Secret({ size: 20 }).base32
};
