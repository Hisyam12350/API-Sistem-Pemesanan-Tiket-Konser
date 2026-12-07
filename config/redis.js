const Redis = require('ioredis');
const { logger } = require('../utils/logger');

let client = null;
let initialized = false;

/**
 * Mengembalikan singleton ioredis bila REDIS_URL diisi (dan bukan NODE_ENV=test).
 * Bila REDIS_URL kosong, mengembalikan null sehingga middleware otomatis fallback ke in-memory.
 */
function getRedisClient() {
  if (initialized) return client;
  initialized = true;

  if (process.env.NODE_ENV === 'test') {
    return null;
  }

  const redisUrl = typeof process.env.REDIS_URL === 'string' ? process.env.REDIS_URL.trim() : '';
  if (!redisUrl) {
    return null;
  }

  // Jangan pernah log redisUrl (bisa mengandung password kredensial).
  client = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    retryStrategy(times) {
      return Math.min(times * 200, 3000);
    }
  });

  client.on('ready', () => {
    logger.info('Redis connected and ready for shared auth cache & rate limiting');
  });

  client.on('error', (err) => {
    logger.error({ err: err && err.message ? err.message : String(err) }, 'Redis client error');
  });

  return client;
}

function isRedisEnabled() {
  return getRedisClient() !== null;
}

async function closeRedis() {
  if (client) {
    const active = client;
    client = null;
    initialized = false;
    try {
      await active.quit();
    } catch {
      active.disconnect();
    }
  }
}

module.exports = {
  getRedisClient,
  isRedisEnabled,
  closeRedis
};
