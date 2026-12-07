const crypto = require('crypto');
const bcrypt = require('bcryptjs');

// Parameter scrypt standar OWASP yang aman dan cepat di libuv thread pool Node.js
// (~25-40ms di worker thread tanpa memblokir main event loop).
const DEFAULT_N = 16384; // 2^14
const DEFAULT_R = 8;
const DEFAULT_P = 1;
const DEFAULT_KEYLEN = 64;
const SALT_BYTES = 16;
const MAX_SCRYPT_MEM = 64 * 1024 * 1024; // 64 MB batas memori keras anti-DoS

const BCRYPT_HASH_RE = /^\$2[aby]\$(0[4-9]|1[0-5])\$[./A-Za-z0-9]{53}$/;
const SCRYPT_HASH_RE = /^\$scrypt\$n=(\d+),r=(\d+),p=(\d+)\$([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+)$/;

function scryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) return reject(err);
      return resolve(derivedKey);
    });
  });
}

// Hash umpan untuk waktu respons konstan saat user tidak ditemukan atau hash di DB korup/null.
const DUMMY_SALT = crypto.randomBytes(SALT_BYTES);
const DUMMY_HASH = crypto.scryptSync('dummy-password-untuk-timing', DUMMY_SALT, DEFAULT_KEYLEN, {
  N: DEFAULT_N,
  r: DEFAULT_R,
  p: DEFAULT_P,
  maxmem: MAX_SCRYPT_MEM
});

function isBcryptHash(storedHash) {
  return typeof storedHash === 'string' && BCRYPT_HASH_RE.test(storedHash);
}

function parseScryptHash(storedHash) {
  if (typeof storedHash !== 'string') return null;
  const match = SCRYPT_HASH_RE.exec(storedHash);
  if (!match) return null;

  const N = Number(match[1]);
  const r = Number(match[2]);
  const p = Number(match[3]);
  // N harus pangkat 2 dalam rentang aman; batas memori mencegah DoS bila kolom DB rusak.
  if (
    !Number.isSafeInteger(N) || N < 1024 || N > 65536 || (N & (N - 1)) !== 0 ||
    !Number.isSafeInteger(r) || r < 1 || r > 16 ||
    !Number.isSafeInteger(p) || p < 1 || p > 8 ||
    128 * N * (r + p + 2) > MAX_SCRYPT_MEM
  ) {
    return null;
  }

  const salt = Buffer.from(match[4], 'base64');
  const hash = Buffer.from(match[5], 'base64');
  if (salt.length < 16 || salt.length > 64 || hash.length < 32 || hash.length > 64) {
    return null;
  }

  return { N, r, p, salt, hash };
}

function isScryptHash(storedHash) {
  return parseScryptHash(storedHash) !== null;
}

/**
 * Hash password memakai crypto.scrypt (berjalan di thread pool libuv, tidak memblokir event loop).
 */
async function hashPassword(plainPassword) {
  if (typeof plainPassword !== 'string') {
    throw new Error('Password harus berupa string.');
  }
  const salt = crypto.randomBytes(SALT_BYTES);
  const derived = await scryptAsync(plainPassword, salt, DEFAULT_KEYLEN, {
    N: DEFAULT_N,
    r: DEFAULT_R,
    p: DEFAULT_P,
    maxmem: MAX_SCRYPT_MEM
  });
  return `$scrypt$n=${DEFAULT_N},r=${DEFAULT_R},p=${DEFAULT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

/**
 * Verifikasi password terhadap hash scrypt baru maupun hash bcrypt lama ($2a$/$2b$/$2y$).
 * Mengembalikan `{ valid, needsRehash }` dan tidak pernah crash 500 pada hash null/korup.
 */
async function verifyPassword(plainPassword, storedHash) {
  if (typeof plainPassword !== 'string') {
    return { valid: false, needsRehash: false };
  }

  const parsedScrypt = parseScryptHash(storedHash);
  if (parsedScrypt) {
    try {
      const derived = await scryptAsync(plainPassword, parsedScrypt.salt, parsedScrypt.hash.length, {
        N: parsedScrypt.N,
        r: parsedScrypt.r,
        p: parsedScrypt.p,
        maxmem: MAX_SCRYPT_MEM
      });
      const valid = derived.length === parsedScrypt.hash.length && crypto.timingSafeEqual(derived, parsedScrypt.hash);
      const needsRehash = valid && (parsedScrypt.N < DEFAULT_N || parsedScrypt.r < DEFAULT_R);
      return { valid, needsRehash };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  if (isBcryptHash(storedHash)) {
    try {
      const valid = await bcrypt.compare(plainPassword, storedHash);
      return { valid, needsRehash: valid };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  // Hash null/tidak dikenal/korup: tetap lakukan kerja scrypt umpan (anti timing leak).
  try {
    await scryptAsync(plainPassword, DUMMY_SALT, DUMMY_HASH.length, {
      N: DEFAULT_N,
      r: DEFAULT_R,
      p: DEFAULT_P,
      maxmem: MAX_SCRYPT_MEM
    });
  } catch {
    // Abaikan kegagalan dummy
  }
  return { valid: false, needsRehash: false };
}

module.exports = {
  hashPassword,
  verifyPassword,
  isScryptHash,
  isBcryptHash,
  parseScryptHash
};
