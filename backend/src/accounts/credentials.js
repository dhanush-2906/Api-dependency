const { createHash, randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');

const derive = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const sessionDuration = 12 * 60 * 60 * 1000;
const tokenPattern = /^[a-f0-9]{64}$/;
const token = () => randomBytes(32).toString('hex');
const digest = value => createHash('sha256').update(value).digest('hex');
const validPassword = password => typeof password === 'string' && password.length >= 12 && Buffer.byteLength(password) <= 128;

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const key = await derive(password, salt, 64, scryptOptions);
  return salt + ':' + key.toString('hex');
}

// Run a derivation for an unknown account too, to avoid a timing-based distinction.
async function verifyPassword(password, stored) {
  const [salt, hash] = stored ? stored.split(':') : ['0'.repeat(32), '0'.repeat(128)];
  const candidate = await derive(password, salt, 64, scryptOptions);
  return Boolean(stored && timingSafeEqual(candidate, Buffer.from(hash, 'hex')));
}

module.exports = { token, digest, tokenPattern, sessionDuration, validPassword, hashPassword, verifyPassword };
