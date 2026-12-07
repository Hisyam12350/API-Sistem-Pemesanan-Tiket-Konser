// Test: verifyToken (algoritma dikunci, skema Bearer, role dari DB, fail-closed) + login/ganti password.
require('./_env');
jest.mock('../../models/userModel');
const userModel = require('../../models/userModel');

const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const express = require('express');
const request = require('supertest');
const { JWT_SECRET, JWT_ISSUER, JWT_AUDIENCE, validateExpiresIn } = require('../../config/jwt');
const { verifyToken, authorizeRoles, invalidateUser, parseCacheTtlMs } = require('../../middleware/authMiddleware');
const { validate } = require('../../middleware/validationMiddleware');
const authController = require('../../controllers/authController');
const { loginSchema, registerSchema, changePasswordSchema } = require('../../validators/authValidator');
const { updateUserSchema } = require('../../validators/userValidator');
const { hashPassword, verifyPassword, isScryptHash } = require('../../utils/password');

const app = express();
app.use(express.json());
app.get('/who', verifyToken, (req, res) => res.json(req.user));
app.get('/me', verifyToken, authController.getProfile);
app.get('/admin', verifyToken, authorizeRoles('Admin', 'SuperAdmin'), (req, res) => res.json({ ok: true }));
app.get('/no-auth-admin', authorizeRoles('Admin'), (req, res) => res.json({ ok: true }));
app.post('/login', validate(loginSchema), authController.login);
app.post('/register', validate(registerSchema), authController.register);
app.put('/pw', verifyToken, validate(changePasswordSchema), authController.changePassword);
app.post('/logout', verifyToken, authController.logout);

const tok = (payload, opts = {}) =>
  jwt.sign(payload, JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h',
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    ...opts
  });
const DB = {};
beforeEach(() => {
  jest.resetAllMocks();
  for (const k of Object.keys(DB)) delete DB[k];
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].forEach(invalidateUser);
  userModel.findUserById.mockImplementation(async (id) => DB[Number(id)] || null);
});

describe('verifyToken', () => {
  test('token dengan alg "none" ditolak', async () => {
    DB[1] = { id: 1, email: 'a@x.com', role: 'SuperAdmin' };
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const forged = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ id: 1, role: 'SuperAdmin' })}.`;
    expect((await request(app).get('/who').set('Authorization', `Bearer ${forged}`)).status).toBe(401);
  });

  test('token HS512 (algoritma lain) ditolak walau secret benar', async () => {
    DB[1] = { id: 1, email: 'a@x.com', role: 'Customer' };
    const t = jwt.sign({ id: 1 }, JWT_SECRET, { algorithm: 'HS512' });
    expect((await request(app).get('/who').set('Authorization', `Bearer ${t}`)).status).toBe(401);
  });

  test.each(['BearerXYZ', 'Basic abc', 'Bearer', 'bearer'])('header "%s" ditolak', async (h) => {
    expect((await request(app).get('/who').set('Authorization', h)).status).toBe(401);
  });

  test('token valid + user ada -> 200', async () => {
    DB[1] = { id: 1, email: 'a@x.com', role: 'Customer' };
    const res = await request(app).get('/who').set('Authorization', `Bearer ${tok({ id: 1, role: 'Customer' })}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 1, email: 'a@x.com', role: 'Customer' });
  });

  test('role diambil dari DB, bukan dari token: token lama "Admin" milik user yang sudah di-demote -> 403', async () => {
    DB[2] = { id: 2, email: 'b@x.com', role: 'Customer' }; // sudah di-demote
    const stale = tok({ id: 2, role: 'Admin' });
    expect((await request(app).get('/admin').set('Authorization', `Bearer ${stale}`)).status).toBe(403);
  });

  test('token milik user yang sudah dihapus -> 401', async () => {
    const res = await request(app).get('/who').set('Authorization', `Bearer ${tok({ id: 3, role: 'SuperAdmin' })}`);
    expect(res.status).toBe(401);
  });

  test('perubahan role berlaku segera setelah invalidateUser (tanpa menunggu TTL cache)', async () => {
    DB[4] = { id: 4, email: 'd@x.com', role: 'Admin' };
    const t = tok({ id: 4 });
    expect((await request(app).get('/admin').set('Authorization', `Bearer ${t}`)).status).toBe(200);
    DB[4].role = 'Customer';
    invalidateUser(4);
    expect((await request(app).get('/admin').set('Authorization', `Bearer ${t}`)).status).toBe(403);
  });

  test('DB error saat cek user -> 503 (fail closed), bukan lolos memakai role dari token', async () => {
    userModel.findUserById.mockRejectedValue(new Error('db down'));
    const res = await request(app).get('/admin').set('Authorization', `Bearer ${tok({ id: 5, role: 'SuperAdmin' })}`);
    expect(res.status).toBe(503);
  });

  test('hasil cek user di-cache (satu query untuk beberapa request)', async () => {
    DB[6] = { id: 6, email: 'f@x.com', role: 'Customer' };
    const t = tok({ id: 6 });
    await request(app).get('/who').set('Authorization', `Bearer ${t}`);
    await request(app).get('/who').set('Authorization', `Bearer ${t}`);
    expect(userModel.findUserById).toHaveBeenCalledTimes(1);
  });

  test('token lama tanpa klaim ver sah saat token_version=0, tetapi ditolak 401 saat token_version>=1', async () => {
    DB[10] = { id: 10, email: 'v@x.com', role: 'Customer', token_version: 0 };
    const legacyToken = tok({ id: 10 });
    expect((await request(app).get('/who').set('Authorization', `Bearer ${legacyToken}`)).status).toBe(200);

    DB[10].token_version = 1;
    invalidateUser(10);
    expect((await request(app).get('/who').set('Authorization', `Bearer ${legacyToken}`)).status).toBe(401);
  });

  test.each(['0', -1, null, 1.5])('klaim ver tidak valid (%p) ditolak 401 tanpa query DB', async (badVer) => {
    DB[10] = { id: 10, email: 'v@x.com', role: 'Customer', token_version: 0 };
    const res = await request(app).get('/who').set('Authorization', `Bearer ${tok({ id: 10, ver: badVer })}`);
    expect(res.status).toBe(401);
    expect(userModel.findUserById).not.toHaveBeenCalled();
  });

  test('GET /me tidak membocorkan kolom internal token_version', async () => {
    DB[10] = { id: 10, username: 'vuser', email: 'v@x.com', role: 'Customer', token_version: 2 };
    const res = await request(app).get('/me').set('Authorization', `Bearer ${tok({ id: 10, ver: 2 })}`);
    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty('token_version');
  });

  test('token tanpa iss/aud atau dengan iss/aud salah ditolak 401', async () => {
    DB[1] = { id: 1, email: 'a@x.com', role: 'Customer' };
    const noClaims = jwt.sign({ id: 1 }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const wrongIss = tok({ id: 1 }, { issuer: 'other-service' });
    const wrongAud = tok({ id: 1 }, { audience: 'other-client' });
    expect((await request(app).get('/who').set('Authorization', `Bearer ${noClaims}`)).status).toBe(401);
    expect((await request(app).get('/who').set('Authorization', `Bearer ${wrongIss}`)).status).toBe(401);
    expect((await request(app).get('/who').set('Authorization', `Bearer ${wrongAud}`)).status).toBe(401);
  });

  test.each([undefined, null, 'abc', 0, -5, 1.5, ''])('decoded.id tidak valid (%p) -> 401 tanpa query DB (bukan 503)', async (badId) => {
    const res = await request(app).get('/who').set('Authorization', `Bearer ${tok({ id: badId })}`);
    expect(res.status).toBe(401);
    expect(userModel.findUserById).not.toHaveBeenCalled();
  });

  test('header Authorization dengan spasi trailing wajar tetap diterima 200', async () => {
    DB[1] = { id: 1, email: 'a@x.com', role: 'Customer' };
    const res = await request(app).get('/who').set('Authorization', `Bearer ${tok({ id: 1 })}   `);
    expect(res.status).toBe(200);
  });

  test('race condition: invalidateUser saat lookupUser in-flight mencegah data basi meracuni cache', async () => {
    let resolveFirstQuery;
    let notifyStarted;
    const firstQueryStarted = new Promise((resolve) => { notifyStarted = resolve; });
    userModel.findUserById
      .mockImplementationOnce(() => {
        notifyStarted();
        return new Promise((resolve) => { resolveFirstQuery = resolve; });
      })
      .mockResolvedValueOnce({ id: 12, email: 'race@x.com', role: 'Customer', token_version: 1 });

    const oldToken = tok({ id: 12, ver: 0 });
    // Mulai request supertest secara eksplisit agar masuk ke findUserById
    const inFlightPromise = Promise.resolve(
      request(app).get('/who').set('Authorization', `Bearer ${oldToken}`)
    );
    await firstQueryStarted;

    // Simulasikan changePassword / demote terjadi saat query pertama masih berjalan
    invalidateUser(12);
    resolveFirstQuery({ id: 12, email: 'race@x.com', role: 'Admin', token_version: 0 });
    await inFlightPromise;

    // Request berikutnya TIDAK boleh menerima data cache basi (Admin, ver=0); harus query DB baru (ver=1 -> 401)
    const nextRes = await request(app).get('/who').set('Authorization', `Bearer ${oldToken}`);
    expect(nextRes.status).toBe(401);
    expect(userModel.findUserById).toHaveBeenCalledTimes(2);
  });

  test('rejection non-Error (null) di lookupUser tetap menghasilkan 503 (bukan 500)', async () => {
    userModel.findUserById.mockRejectedValueOnce(null);
    const res = await request(app).get('/who').set('Authorization', `Bearer ${tok({ id: 5 })}`);
    expect(res.status).toBe(503);
  });
});

describe('authorizeRoles & hardening config/validator', () => {
  test('authorizeRoles gagal cepat saat startup bila kosong atau diberi array', () => {
    expect(() => authorizeRoles()).toThrow();
    expect(() => authorizeRoles(['Admin', 'SuperAdmin'])).toThrow();
    expect(() => authorizeRoles('')).toThrow();
  });

  test('authorizeRoles tanpa verifyToken mengembalikan 401 (bukan 403)', async () => {
    const res = await request(app).get('/no-auth-admin');
    expect(res.status).toBe(401);
  });

  test('pesan 403 authorizeRoles bersifat generik dan tidak membocorkan nama role internal', async () => {
    DB[1] = { id: 1, email: 'c@x.com', role: 'Customer' };
    const res = await request(app).get('/admin').set('Authorization', `Bearer ${tok({ id: 1 })}`);
    expect(res.status).toBe(403);
    expect(res.body.message).not.toMatch(/Admin|SuperAdmin/);
  });

  test('password Unicode/emoji > 72 byte UTF-8 (meski <= 72 karakter) ditolak validator', () => {
    const emojiPw = '🔐'.repeat(20); // 40 UTF-16 code units, 80 byte UTF-8
    expect(emojiPw.length).toBeLessThanOrEqual(72);
    expect(Buffer.byteLength(emojiPw, 'utf8')).toBeGreaterThan(72);
    expect(registerSchema.safeParse({ username: 'abc', email: 'a@x.com', password: emojiPw }).success).toBe(false);
    expect(changePasswordSchema.safeParse({ old_password: 'lama-password', new_password: emojiPw }).success).toBe(false);
    expect(updateUserSchema.safeParse({ password: emojiPw }).success).toBe(false);
    // 18 emoji = 72 byte tepat -> diterima
    const exact72Bytes = '🔐'.repeat(18);
    expect(Buffer.byteLength(exact72Bytes, 'utf8')).toBe(72);
    expect(registerSchema.safeParse({ username: 'abc', email: 'a@x.com', password: exact72Bytes }).success).toBe(true);
  });

  test('validateExpiresIn menolak angka murni, overflow & format rusak, menerima durasi valid', () => {
    expect(validateExpiresIn('1d')).toBe('1d');
    expect(validateExpiresIn(' 15m ')).toBe('15m');
    expect(() => validateExpiresIn('3600')).toThrow();
    expect(() => validateExpiresIn('0d')).toThrow();
    expect(() => validateExpiresIn('99999y')).toThrow();
    expect(() => validateExpiresIn('1hari')).toThrow();
    expect(() => validateExpiresIn('')).toThrow();
  });

  test('parseCacheTtlMs menangani nilai valid, 0, spasi, NaN, negatif, dan batas maksimum', () => {
    expect(parseCacheTtlMs(undefined)).toBe(15000);
    expect(parseCacheTtlMs('')).toBe(15000);
    expect(parseCacheTtlMs('   ')).toBe(15000);
    expect(parseCacheTtlMs('0')).toBe(0);
    expect(parseCacheTtlMs('15s')).toBe(15000);
    expect(parseCacheTtlMs('-100')).toBe(15000);
    expect(parseCacheTtlMs('999999999')).toBe(300000);
  });

  test('hashPassword & verifyPassword memakai scrypt non-blocking + tolak parameter korup', async () => {
    const h = await hashPassword('super-rahasia-123');
    expect(isScryptHash(h)).toBe(true);
    expect(await verifyPassword('super-rahasia-123', h)).toEqual({ valid: true, needsRehash: false });
    expect(await verifyPassword('salah-password', h)).toEqual({ valid: false, needsRehash: false });
    expect(await verifyPassword('apa-saja', '$scrypt$n=999999999,r=8,p=1$aaaaaaaaaaaaaaaaaaaaaa==$bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb=')).toEqual({ valid: false, needsRehash: false });
  });
});

describe('login', () => {
  const legacyBcryptHash = bcrypt.hashSync('rahasia123', 4);
  test('email dinormalisasi huruf kecil sebelum dicari & hash bcrypt lama otomatis di-rehash ke scrypt', async () => {
    userModel.findUserByEmail.mockResolvedValue({ id: 1, username: 'u', email: 'budi@x.com', password: legacyBcryptHash, role: 'Customer', token_version: 0 });
    userModel.updateUser.mockResolvedValueOnce({ id: 1, username: 'u', email: 'budi@x.com', role: 'Customer', token_version: 1 });
    const res = await request(app).post('/login').send({ email: '  Budi@X.com ', password: 'rahasia123' });
    expect(res.status).toBe(200);
    expect(userModel.findUserByEmail).toHaveBeenCalledWith('budi@x.com');
    expect(userModel.updateUser).toHaveBeenCalledTimes(1);
    expect(isScryptHash(userModel.updateUser.mock.calls[0][1].password)).toBe(true);
    expect(jwt.decode(res.body.token).id).toBe(1);
    expect(jwt.decode(res.body.token).ver).toBe(1);
  });

  test('email tidak terdaftar & password salah memberi respons identik (tidak membocorkan email terdaftar)', async () => {
    userModel.findUserByEmail.mockResolvedValueOnce(null);
    const a = await request(app).post('/login').send({ email: 'nope@x.com', password: 'apa-saja' });
    userModel.findUserByEmail.mockResolvedValueOnce({ id: 1, email: 'budi@x.com', password: legacyBcryptHash, role: 'Customer' });
    const b = await request(app).post('/login').send({ email: 'budi@x.com', password: 'salah-salah' });
    expect(a.status).toBe(401); expect(b.status).toBe(401);
    expect(a.body).toEqual(b.body);
  });

  test('password lama 6 karakter tetap bisa login (min 8 hanya untuk password baru)', () => {
    expect(loginSchema.safeParse({ email: 'a@x.com', password: '123456' }).success).toBe(true);
    expect(registerSchema.safeParse({ username: 'abc', email: 'a@x.com', password: '123456' }).success).toBe(false);
    expect(registerSchema.safeParse({ username: 'abc', email: 'a@x.com', password: 'x'.repeat(73) }).success).toBe(false);
  });

  test('error server tidak membocorkan pesan internal', async () => {
    userModel.findUserByEmail.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432'));
    const res = await request(app).post('/login').send({ email: 'a@x.com', password: 'abcdefgh' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|10\.0\.0\.5/);
  });

  test.each([
    null,
    undefined,
    '',
    'plaintext-bukan-bcrypt',
    `$2b$99$${'a'.repeat(53)}`,
    `$2b$31$${'a'.repeat(53)}`,
    `$2b$12$${'!'.repeat(53)}`
  ])('password DB %p tidak crash 500, tetap 401 identik', async (badHash) => {
    userModel.findUserByEmail.mockResolvedValueOnce({ id: 1, username: 'u', email: 'budi@x.com', password: badHash, role: 'Customer', token_version: 0 });
    const res = await request(app).post('/login').send({ email: 'budi@x.com', password: 'password123' });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ success: false, message: 'Email atau password salah.' });
  });
});

describe('ganti password', () => {
  test('password lama salah -> 401, tidak ada update', async () => {
    DB[7] = { id: 7, email: 'g@x.com', role: 'Customer' };
    userModel.getPasswordHashById.mockResolvedValue({ id: 7, password: bcrypt.hashSync('lama-lama-1', 4) });
    const res = await request(app).put('/pw').set('Authorization', `Bearer ${tok({ id: 7 })}`).send({ old_password: 'bukan-itu', new_password: 'baru-baru-1' });
    expect(res.status).toBe(401);
    expect(userModel.updateUser).not.toHaveBeenCalled();
  });

  test('sukses: password baru di-hash, token_version naik, token lama ditolak & token baru berlaku', async () => {
    DB[8] = { id: 8, email: 'h@x.com', role: 'Customer', token_version: 0 };
    const oldToken = tok({ id: 8, ver: 0 });
    userModel.getPasswordHashById.mockResolvedValue({ id: 8, password: bcrypt.hashSync('lama-lama-1', 4), token_version: 0 });
    userModel.updateUser.mockImplementation(async (id, upd) => {
      DB[id].token_version = upd.token_version;
      return { ...DB[id] };
    });

    const res = await request(app).put('/pw').set('Authorization', `Bearer ${oldToken}`).send({ old_password: 'lama-lama-1', new_password: 'baru-baru-1' });
    expect(res.status).toBe(200);
    const saved = userModel.updateUser.mock.calls[0][1];
    expect(saved.password).not.toBe('baru-baru-1');
    expect(isScryptHash(saved.password)).toBe(true);
    expect((await verifyPassword('baru-baru-1', saved.password)).valid).toBe(true);
    expect(saved.token_version).toBe(1);

    // Token baru dikembalikan di respons dengan ver terbaru
    expect(typeof res.body.token).toBe('string');
    expect(jwt.decode(res.body.token).ver).toBe(1);

    // Token lama langsung ditolak 401, token baru diterima 200
    expect((await request(app).get('/who').set('Authorization', `Bearer ${oldToken}`)).status).toBe(401);
    expect((await request(app).get('/who').set('Authorization', `Bearer ${res.body.token}`)).status).toBe(200);
  });

  test('password DB null/korup saat changePassword -> 401, bukan 500', async () => {
    DB[11] = { id: 11, email: 'k@x.com', role: 'Customer', token_version: 0 };
    userModel.getPasswordHashById.mockResolvedValue({ id: 11, password: null, token_version: 0 });
    const res = await request(app).put('/pw').set('Authorization', `Bearer ${tok({ id: 11, ver: 0 })}`).send({ old_password: 'lama-lama-1', new_password: 'baru-baru-1' });
    expect(res.status).toBe(401);
    expect(userModel.updateUser).not.toHaveBeenCalled();
  });

  test('password baru sama dengan yang lama / terlalu pendek -> 400', async () => {
    DB[9] = { id: 9, email: 'i@x.com', role: 'Customer' };
    const h = { Authorization: `Bearer ${tok({ id: 9 })}` };
    expect((await request(app).put('/pw').set(h).send({ old_password: 'sama-sama-1', new_password: 'sama-sama-1' })).status).toBe(400);
    expect((await request(app).put('/pw').set(h).send({ old_password: 'x', new_password: 'pendek' })).status).toBe(400);
  });

  test('POST /logout menaikkan token_version dan langsung mencabut token lama (401)', async () => {
    DB[12] = { id: 12, email: 'out@x.com', role: 'Admin', token_version: 0 };
    const activeToken = tok({ id: 12, ver: 0 });
    userModel.updateUser.mockImplementation(async (id, upd) => {
      DB[id].token_version = upd.token_version;
      return { ...DB[id] };
    });

    const outRes = await request(app).post('/logout').set('Authorization', `Bearer ${activeToken}`);
    expect(outRes.status).toBe(200);
    expect(userModel.updateUser).toHaveBeenCalledWith(12, { token_version: 1 });
    expect((await request(app).get('/who').set('Authorization', `Bearer ${activeToken}`)).status).toBe(401);
  });
});
