const jwt = require('jsonwebtoken');
const { JWT_SECRET, JWT_ISSUER, JWT_AUDIENCE } = require('../config/jwt');
const { getRedisClient } = require('../config/redis');
const userModel = require('../models/userModel');
const { logger } = require('../utils/logger');

const DEFAULT_USER_CACHE_TTL_MS = 15000;
const MAX_USER_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_USER_CACHE_ENTRIES = 5000;
const REDIS_USER_PREFIX = 'auth:user:';

function parseCacheTtlMs(raw) {
  const normalized = typeof raw === 'string' ? raw.trim() : raw;
  if (normalized === undefined || normalized === '') return DEFAULT_USER_CACHE_TTL_MS;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_USER_CACHE_TTL_MS;
  return Math.min(Math.floor(parsed), MAX_USER_CACHE_TTL_MS);
}

// Cache singkat hasil pengecekan user di DB (id -> { user, exp }).
// Bila REDIS_URL aktif (multi-instance), cache disimpan di Redis; bila tidak, memakai Map lokal (LRU).
const USER_CACHE_TTL_MS = parseCacheTtlMs(process.env.AUTH_USER_CACHE_TTL_MS);
const userCache = new Map();
// Generasi invalidasi per user: mencegah query DB yang sedang in-flight menulis balik
// data basi ke cache setelah invalidateUser() dipanggil di tengah jalan.
const invalidationGen = new Map();

function getActiveRedis() {
  const redis = getRedisClient();
  return redis && redis.status === 'ready' ? redis : null;
}

async function invalidateUser(id) {
  const key = Number(id);
  if (!Number.isSafeInteger(key) || key <= 0) return;
  userCache.delete(key);
  invalidationGen.set(key, (invalidationGen.get(key) || 0) + 1);
  if (invalidationGen.size > MAX_USER_CACHE_ENTRIES * 2) {
    const oldestKey = invalidationGen.keys().next().value;
    invalidationGen.delete(oldestKey);
  }
  const redis = getActiveRedis();
  if (redis) {
    try {
      await redis.del(`${REDIS_USER_PREFIX}${key}`);
    } catch (err) {
      logger.warn({ err: err && err.message ? err.message : String(err) }, 'invalidateUser: gagal menghapus key di Redis');
    }
  }
}

async function lookupUser(id) {
  const key = Number(id);
  const redisClient = getRedisClient();
  const useRedis = redisClient !== null;
  const redis = redisClient && redisClient.status === 'ready' ? redisClient : null;

  if (USER_CACHE_TTL_MS > 0) {
    if (useRedis) {
      if (redis) {
        try {
          const raw = await redis.get(`${REDIS_USER_PREFIX}${key}`);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && parsed.id !== undefined) {
              return parsed;
            }
          }
        } catch (err) {
          logger.warn({ err: err && err.message ? err.message : String(err) }, 'lookupUser: gagal membaca cache Redis, lanjut ke DB');
        }
      }
      // Jika REDIS_URL aktif namun Redis sedang connecting/reconnecting:
      // JANGAN baca/tulis userCache lokal (rawan basi lintas instance); langsung query DB.
    } else {
      const hit = userCache.get(key);
      if (hit && hit.exp > Date.now()) {
        // Refresh urutan LRU pada cache hit
        userCache.delete(key);
        userCache.set(key, hit);
        return hit.user;
      }
      if (hit) userCache.delete(key);
    }
  }

  const startGen = invalidationGen.get(key) || 0;
  const user = await userModel.findUserById(key);
  if (user) {
    const cachedUser = {
      id: user.id,
      email: user.email,
      role: user.role,
      token_version: Number(user.token_version ?? 0)
    };
    // Hanya tulis ke cache bila tidak ada invalidateUser() yang terjadi selama query berlangsung.
    if (USER_CACHE_TTL_MS > 0 && (invalidationGen.get(key) || 0) === startGen) {
      if (useRedis) {
        if (redis) {
          try {
            await redis.set(`${REDIS_USER_PREFIX}${key}`, JSON.stringify(cachedUser), 'PX', USER_CACHE_TTL_MS);
          } catch (err) {
            logger.warn({ err: err && err.message ? err.message : String(err) }, 'lookupUser: gagal menulis cache Redis');
          }
        }
      } else {
        if (!userCache.has(key) && userCache.size >= MAX_USER_CACHE_ENTRIES) {
          const oldestKey = userCache.keys().next().value;
          userCache.delete(oldestKey);
        }
        userCache.set(key, { user: cachedUser, exp: Date.now() + USER_CACHE_TTL_MS });
      }
    }
    return cachedUser;
  } else {
    userCache.delete(key);
    if (redis) {
      try {
        await redis.del(`${REDIS_USER_PREFIX}${key}`);
      } catch {
        // Abaikan error pembersihan Redis
      }
    }
  }
  return null;
}

const authMiddleware = {
  async verifyToken(req, res, next) {
    const authHeader = req.headers.authorization;
    // Skema "Bearer" + SPASI (izinkan spasi trailing wajar, tolak "BearerXYZ").
    const match = typeof authHeader === 'string' ? /^Bearer +(\S+)\s*$/i.exec(authHeader) : null;
    if (!match) {
      return res.status(401).json({
        success: false,
        message: 'Akses ditolak. Token tidak ditemukan atau format salah (Bearer token).'
      });
    }

    let decoded;
    try {
      // Algoritma dikunci ke HS256 + verifikasi issuer & audience (mencegah token lintas konteks/"none").
      decoded = jwt.verify(match[1], JWT_SECRET, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE
      });
    } catch (error) {
      return res.status(401).json({
        success: false,
        message: 'Token tidak valid atau telah kadaluwarsa.'
      });
    }

    if (!decoded || typeof decoded !== 'object') {
      return res.status(401).json({
        success: false,
        message: 'Token tidak valid atau telah kadaluwarsa.'
      });
    }

    // Validasi decoded.id sebelum menyentuh DB (mencegah NaN/non-integer memicu error DB 503).
    const userId = typeof decoded.id === 'number'
      ? decoded.id
      : (typeof decoded.id === 'string' && /^\d+$/.test(decoded.id) ? Number(decoded.id) : NaN);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return res.status(401).json({
        success: false,
        message: 'Token tidak valid atau telah kadaluwarsa.'
      });
    }

    // Transisi mulus: token lama tanpa klaim `ver` dianggap versi 0.
    // Jika klaim `ver` ada tetapi bukan integer non-negatif, langsung tolak.
    const rawVer = decoded.ver;
    if (rawVer !== undefined && (!Number.isSafeInteger(rawVer) || rawVer < 0)) {
      return res.status(401).json({
        success: false,
        message: 'Token tidak valid atau telah kadaluwarsa.'
      });
    }
    const tokenVer = rawVer === undefined ? 0 : rawVer;

    try {
      // Role & token_version diambil dari DB (bukan dipercaya dari token): user yang dihapus,
      // di-demote, atau sudah mengganti password langsung kehilangan akses pada token lama.
      const user = await lookupUser(userId);
      if (!user) {
        return res.status(401).json({ success: false, message: 'Akun tidak ditemukan atau sudah dihapus.' });
      }
      if (tokenVer !== user.token_version) {
        return res.status(401).json({ success: false, message: 'Sesi tidak valid atau telah berakhir. Silakan login kembali.' });
      }
      req.user = { id: user.id, email: user.email, role: user.role };
      return next();
    } catch (error) {
      // Gagal memverifikasi user = tolak (fail closed), jangan diloloskan dengan role dari token.
      const errMsg = error && typeof error === 'object' && error.message ? error.message : String(error);
      logger.error({ err: errMsg }, 'verifyToken: gagal memeriksa user di database');
      return res.status(503).json({ success: false, message: 'Layanan sementara tidak tersedia. Coba lagi sebentar.' });
    }
  },

  invalidateUser,

  authorizeRoles(...allowedRoles) {
    if (
      allowedRoles.length === 0 ||
      allowedRoles.some((role) => typeof role !== 'string' || role.trim() === '')
    ) {
      throw new Error('authorizeRoles membutuhkan minimal satu nama role (string non-kosong), bukan array atau kosong.');
    }
    const normalizedRoles = allowedRoles.map((role) => role.trim());

    return (req, res, next) => {
      if (!req.user) {
        return res.status(401).json({
          success: false,
          message: 'Akses ditolak. Autentikasi diperlukan.'
        });
      }
      if (!normalizedRoles.includes(req.user.role)) {
        return res.status(403).json({
          success: false,
          message: 'Akses dilarang. Anda tidak memiliki hak akses untuk tindakan ini.'
        });
      }
      next();
    };
  },

  parseCacheTtlMs
};

module.exports = authMiddleware;
