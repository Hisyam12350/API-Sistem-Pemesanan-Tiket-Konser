const rateLimit = require('express-rate-limit');
const { RedisStore } = require('rate-limit-redis');
const { getRedisClient } = require('../config/redis');
const { logger } = require('../utils/logger');

const rateLimitLogger = {
  error: (err, msg) => logger.error({ err: err && err.message ? err.message : String(err) }, msg || 'rateLimiter store error'),
  warn: (err, msg) => logger.warn({ err: err && err.message ? err.message : String(err) }, msg || 'rateLimiter warning')
};

/**
 * Jika REDIS_URL aktif, buat RedisStore dengan prefix unik per limiter (multi-instance safe).
 * Jika REDIS_URL tidak di-set, kembalikan undefined agar memakai MemoryStore bawaan.
 */
function createLimiterStore(prefix) {
  const redis = getRedisClient();
  if (!redis) return undefined;
  return new RedisStore({
    sendCommand: (...args) => redis.call(...args),
    prefix: `rl:${prefix}:`
  });
}

function createLimiter(prefix, { windowMs, limit, message, skip }) {
  return rateLimit({
    windowMs,
    limit,
    skip,
    standardHeaders: true,
    legacyHeaders: false,
    // Jangan lumpuhkan seluruh API dengan 500 jika Redis mengalami gangguan sesaat;
    // error tetap dicatat lewat rateLimitLogger.
    passOnStoreError: true,
    logger: rateLimitLogger,
    store: createLimiterStore(prefix),
    message: { success: false, message }
  });
}

// Default 600 req/15m di dev/prod agar trafik BFF Next.js dari satu IP tidak mudah terkena 429;
// tetap 100 di NODE_ENV=test agar suite pengujian keamanan rate limiter konsisten.
const GLOBAL_LIMIT =
  Number(process.env.RATE_LIMIT_GLOBAL_MAX) ||
  (process.env.NODE_ENV === 'test' ? 100 : 600);

const globalLimiter = createLimiter('global', {
  windowMs: 15 * 60 * 1000,
  limit: GLOBAL_LIMIT,
  message: 'Terlalu banyak request, coba lagi nanti'
});

const authLimiter = createLimiter('auth', {
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Terlalu banyak percobaan login/registrasi'
});

const seatLockLimiter = createLimiter('seat-lock', {
  windowMs: 5 * 60 * 1000,
  limit: 20,
  message: 'Terlalu banyak request lock kursi, coba lagi nanti'
});

const paymentCreateLimiter = createLimiter('payment-create', {
  windowMs: 5 * 60 * 1000,
  limit: 10,
  message: 'Terlalu banyak request pembayaran, coba lagi nanti'
});

const seatGenerateLimiter = createLimiter('seat-generate', {
  windowMs: 60 * 60 * 1000,
  limit: 10,
  message: 'Terlalu banyak request generate kursi, coba lagi nanti'
});

const orderLimiter = createLimiter('order', {
  windowMs: 5 * 60 * 1000,
  limit: 10,
  message: 'Terlalu banyak pembuatan order, coba lagi nanti'
});

// Hanya batasi request multipart/form-data (upload file); edit teks/status via JSON tidak dihitung.
const uploadLimiter = createLimiter('upload', {
  windowMs: 10 * 60 * 1000,
  limit: 5,
  skip: (req) => !(req.is && req.is('multipart/form-data')),
  message: 'Terlalu banyak upload file, coba lagi nanti'
});

const scannerLimiter = createLimiter('scanner', {
  windowMs: 1 * 60 * 1000,
  limit: 30,
  message: 'Terlalu banyak percobaan scan, coba lagi sebentar'
});

const refundLimiter = createLimiter('refund', {
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Terlalu banyak permintaan refund, coba lagi nanti'
});

module.exports = {
  globalLimiter,
  authLimiter,
  seatLockLimiter,
  paymentCreateLimiter,
  seatGenerateLimiter,
  orderLimiter,
  uploadLimiter,
  scannerLimiter,
  refundLimiter,
  createLimiterStore,
  createLimiter
};