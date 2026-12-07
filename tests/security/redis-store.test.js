// Test jalur Redis pada authMiddleware (shared cache & invalidation) dan rateLimiter (passOnStoreError).
require('./_env');

jest.mock('../../models/userModel');
jest.mock('../../config/redis', () => ({
  getRedisClient: jest.fn(),
  isRedisEnabled: jest.fn(),
  closeRedis: jest.fn()
}));

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const userModel = require('../../models/userModel');
const redisConfig = require('../../config/redis');
const { JWT_SECRET, JWT_ISSUER, JWT_AUDIENCE } = require('../../config/jwt');
const { verifyToken, invalidateUser } = require('../../middleware/authMiddleware');
const { createLimiterStore, createLimiter } = require('../../middleware/rateLimiter');

const app = express();
app.get('/who', verifyToken, (req, res) => res.json(req.user));

const tok = (payload) =>
  jwt.sign(payload, JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h',
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE
  });

function createMockRedis(status = 'ready') {
  const store = new Map();
  return {
    status,
    __store: store,
    get: jest.fn(async (k) => (store.has(k) ? store.get(k) : null)),
    set: jest.fn(async (k, v) => {
      store.set(k, v);
      return 'OK';
    }),
    del: jest.fn(async (k) => {
      store.delete(k);
      return 1;
    }),
    call: jest.fn()
  };
}

beforeEach(() => {
  jest.resetAllMocks();
});

describe('authMiddleware dengan Redis store', () => {
  test('cache miss -> baca DB & tulis ke Redis (PX); request kedua hit Redis tanpa query DB; invalidateUser hapus key Redis', async () => {
    const mockRedis = createMockRedis('ready');
    redisConfig.getRedisClient.mockReturnValue(mockRedis);
    userModel.findUserById.mockResolvedValue({ id: 1, email: 'a@x.com', role: 'Admin', token_version: 0 });

    const token = tok({ id: 1, ver: 0 });
    const res1 = await request(app).get('/who').set('Authorization', `Bearer ${token}`);
    expect(res1.status).toBe(200);
    expect(userModel.findUserById).toHaveBeenCalledTimes(1);
    expect(mockRedis.set).toHaveBeenCalledWith(
      'auth:user:1',
      expect.stringContaining('"token_version":0'),
      'PX',
      expect.any(Number)
    );

    // Request kedua: dilayani langsung dari Redis tanpa query DB
    const res2 = await request(app).get('/who').set('Authorization', `Bearer ${token}`);
    expect(res2.status).toBe(200);
    expect(userModel.findUserById).toHaveBeenCalledTimes(1);

    // invalidateUser menghapus key di Redis -> request ketiga query DB lagi
    await invalidateUser(1);
    expect(mockRedis.del).toHaveBeenCalledWith('auth:user:1');
    userModel.findUserById.mockResolvedValueOnce({ id: 1, email: 'a@x.com', role: 'Admin', token_version: 1 });
    const res3 = await request(app).get('/who').set('Authorization', `Bearer ${token}`);
    expect(res3.status).toBe(401);
    expect(userModel.findUserById).toHaveBeenCalledTimes(2);
  });

  test('Redis error saat get/set -> fallback aman ke DB (200), dan tetap fail-closed (503) bila DB ikut gagal', async () => {
    const mockRedis = createMockRedis('ready');
    mockRedis.get.mockRejectedValue(new Error('ECONNRESET'));
    mockRedis.set.mockRejectedValue(new Error('ECONNRESET'));
    redisConfig.getRedisClient.mockReturnValue(mockRedis);

    userModel.findUserById.mockResolvedValueOnce({ id: 2, email: 'b@x.com', role: 'Customer', token_version: 0 });
    const resOk = await request(app).get('/who').set('Authorization', `Bearer ${tok({ id: 2, ver: 0 })}`);
    expect(resOk.status).toBe(200);

    userModel.findUserById.mockRejectedValueOnce(new Error('db down'));
    const resDown = await request(app).get('/who').set('Authorization', `Bearer ${tok({ id: 2, ver: 0 })}`);
    expect(resDown.status).toBe(503);
  });

  test('saat REDIS_URL aktif tetapi Redis reconnecting -> tidak memakai cache lokal (selalu query DB)', async () => {
    const mockRedis = createMockRedis('reconnecting');
    redisConfig.getRedisClient.mockReturnValue(mockRedis);
    userModel.findUserById.mockResolvedValue({ id: 3, email: 'c@x.com', role: 'Customer', token_version: 0 });

    const token = tok({ id: 3, ver: 0 });
    expect((await request(app).get('/who').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    expect((await request(app).get('/who').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    // Kedua request langsung ke DB karena Redis sedang reconnecting (tidak memakai Map lokal yang rawan basi)
    expect(userModel.findUserById).toHaveBeenCalledTimes(2);
    expect(mockRedis.get).not.toHaveBeenCalled();
    expect(mockRedis.set).not.toHaveBeenCalled();
  });
});

describe('rateLimiter dengan Redis store', () => {
  test('createLimiterStore membuat RedisStore dengan prefix unik dan passOnStoreError mencegah 500 saat Redis error', async () => {
    const mockRedis = createMockRedis('ready');
    mockRedis.call.mockRejectedValue(new Error('READONLY You cannot write against a read only replica.'));
    redisConfig.getRedisClient.mockReturnValue(mockRedis);

    const store = createLimiterStore('test-prefix');
    expect(store).toBeDefined();
    expect(store.prefix).toBe('rl:test-prefix:');

    const limiterApp = express();
    limiterApp.use(createLimiter('resilient', { windowMs: 60_000, limit: 5, message: 'Terlalu banyak' }));
    limiterApp.get('/ping', (_req, res) => res.json({ ok: true }));

    // Meski redis.call selalu gagal, passOnStoreError: true menjaga endpoint tetap 200 (bukan 500)
    const res = await request(limiterApp).get('/ping');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(mockRedis.call).toHaveBeenCalled();
  });
});
