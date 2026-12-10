// Test keamanan: otorisasi PUT /api/users/:id dan registrasi publik.
// Semua dependensi DB di-mock, jadi test ini cepat dan tidak menyentuh Supabase.
require('./_env');

jest.mock('../../config/db', () => ({ query: jest.fn(), connect: jest.fn(), on: jest.fn(), end: jest.fn() }));
jest.mock('../../config/supabase', () => ({ from: jest.fn() }));
jest.mock('../../models/userModel');
const pool = require('../../config/db');
const userModel = require('../../models/userModel');
const actualUserModel = jest.requireActual('../../models/userModel');

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { JWT_SECRET, JWT_ISSUER, JWT_AUDIENCE } = require('../../config/jwt');
const userRoutes = require('../../routes/userRoutes');
const authRoutes = require('../../routes/authRoutes');

const app = express();
app.use(express.json());
app.use('/api/users', userRoutes);
app.use('/api/auth', authRoutes);

const tokenFor = (id, role) =>
  jwt.sign({ id, email: `u${id}@x.com`, role }, JWT_SECRET, {
    expiresIn: '5m',
    algorithm: 'HS256',
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE
  });

const DB = {
  1: { id: 1, username: 'boss', email: 'boss@x.com', role: 'SuperAdmin' },
  2: { id: 2, username: 'adm', email: 'adm@x.com', role: 'Admin' },
  3: { id: 3, username: 'cust', email: 'cust@x.com', role: 'Customer' },
  4: { id: 4, username: 'cust2', email: 'cust2@x.com', role: 'Customer' },
  5: { id: 5, username: 'scan', email: 'scan@x.com', role: 'Scanner' }
};

beforeEach(() => {
  jest.resetAllMocks();
  userModel.findUserById.mockImplementation(async (id) => DB[Number(id)] || null);
  userModel.updateUser.mockImplementation(async (id, upd) => ({ ...DB[Number(id)], ...Object.fromEntries(Object.entries(upd).filter(([, v]) => v !== undefined && v !== null)) }));
  userModel.deleteUser.mockImplementation(async (id) => {
    const u = DB[Number(id)];
    return u ? { id: u.id, username: u.username, email: u.email } : null;
  });
  userModel.countByRole.mockImplementation(async (role) => Object.values(DB).filter((u) => u.role === role).length);
});

const put = (actorId, actorRole, targetId, body) =>
  request(app).put(`/api/users/${targetId}`).set('Authorization', `Bearer ${tokenFor(actorId, actorRole)}`).send(body);

describe('PUT /api/users/:id — Customer', () => {
  test('TIDAK bisa menaikkan role dirinya sendiri menjadi SuperAdmin (eksploit #1)', async () => {
    const res = await put(3, 'Customer', 3, { role: 'SuperAdmin' });
    expect(res.status).toBe(403);
    expect(userModel.updateUser).not.toHaveBeenCalled();
  });

  test('TIDAK bisa mengganti password akun SuperAdmin / akun orang lain (account takeover)', async () => {
    const res = await put(3, 'Customer', 1, { password: 'hacked123' });
    expect(res.status).toBe(403);
    expect(userModel.updateUser).not.toHaveBeenCalled();
    // dan tidak membocorkan apakah ID itu ada
    expect(userModel.findUserById).not.toHaveBeenCalled();
  });

  test('boleh mengubah username akun sendiri', async () => {
    const res = await put(3, 'Customer', 3, { username: 'baru-nama' });
    expect(res.status).toBe(200);
    const [, upd] = userModel.updateUser.mock.calls[0];
    expect(upd.username).toBe('baru-nama');
    expect(upd.password).toBeNull();
    expect(upd.token_version).toBeUndefined();
    expect(upd.role).toBeUndefined();
    expect(res.body.data).not.toHaveProperty('token_version');
  });

  test('TIDAK bisa mengganti password akun sendiri lewat PUT /api/users/:id (wajib lewat change-password)', async () => {
    const res = await put(3, 'Customer', 3, { password: 'passwordbaru' });
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/change-password/i);
    expect(userModel.updateUser).not.toHaveBeenCalled();
  });

  test('mengirim role yang sama dengan role sekarang tidak error dan tidak mengubah role', async () => {
    const res = await put(3, 'Customer', 3, { username: 'abc', role: 'Customer' });
    expect(res.status).toBe(200);
    expect(userModel.updateUser.mock.calls[0][1].role).toBeUndefined();
  });

  test('field liar di body dibuang (tidak bisa menyelundupkan kolom lain)', async () => {
    const res = await put(3, 'Customer', 3, { username: 'abc', id: 1, created_at: 'x', is_admin: true });
    expect(res.status).toBe(200);
    expect(Object.keys(userModel.updateUser.mock.calls[0][1]).sort()).toEqual(['email', 'password', 'role', 'username']);
  });

  test('body kosong ditolak 400', async () => {
    const res = await put(3, 'Customer', 3, {});
    expect(res.status).toBe(400);
  });
});

describe('PUT /api/users/:id — Admin', () => {
  test('tidak boleh mengubah akun SuperAdmin', async () => {
    const res = await put(2, 'Admin', 1, { password: 'hacked123' });
    expect(res.status).toBe(403);
    expect(userModel.updateUser).not.toHaveBeenCalled();
  });

  test('tidak boleh menaikkan Customer menjadi Admin/SuperAdmin', async () => {
    expect((await put(2, 'Admin', 3, { role: 'Admin' })).status).toBe(403);
    expect((await put(2, 'Admin', 3, { role: 'SuperAdmin' })).status).toBe(403);
    expect(userModel.updateUser).not.toHaveBeenCalled();
  });

  test('tidak boleh menaikkan role dirinya sendiri', async () => {
    const res = await put(2, 'Admin', 2, { role: 'SuperAdmin' });
    expect(res.status).toBe(403);
  });

  test('Admin dan SuperAdmin juga TIDAK bisa bypass old_password untuk akun sendiri lewat PUT /api/users/:id', async () => {
    expect((await put(2, 'Admin', 2, { password: 'passwordbaru1' })).status).toBe(403);
    expect((await put(1, 'SuperAdmin', 1, { password: 'passwordbaru1' })).status).toBe(403);
    expect(userModel.updateUser).not.toHaveBeenCalled();
  });

  test('boleh mereset password Customer dan menaikkan token_version target', async () => {
    const res = await put(2, 'Admin', 3, { password: 'passwordreset1' });
    expect(res.status).toBe(200);
    expect(userModel.updateUser.mock.calls[0][1].password).toMatch(/^\$scrypt\$/);
    expect(userModel.updateUser.mock.calls[0][1].token_version).toBe(1);
    expect(res.body.data).not.toHaveProperty('token_version');
  });

  test('jika user target terhapus di tengah update (updateUser -> null) kembalikan 404, bukan 200', async () => {
    userModel.updateUser.mockResolvedValueOnce(null);
    const res = await put(2, 'Admin', 3, { username: 'hilang' });
    expect(res.status).toBe(404);
  });

  test('boleh menjadikan Customer sebagai Scanner (alur resmi membuat akun scanner)', async () => {
    const res = await put(2, 'Admin', 3, { role: 'Scanner' });
    expect(res.status).toBe(200);
    expect(userModel.updateUser.mock.calls[0][1].role).toBe('Scanner');
  });
});

describe('PUT /api/users/:id — SuperAdmin', () => {
  test('boleh mengangkat Customer menjadi Admin', async () => {
    const res = await put(1, 'SuperAdmin', 3, { role: 'Admin' });
    expect(res.status).toBe(200);
    expect(userModel.updateUser.mock.calls[0][1].role).toBe('Admin');
  });

  test('tidak boleh mengubah role dirinya sendiri (anti terkunci)', async () => {
    const res = await put(1, 'SuperAdmin', 1, { role: 'Customer' });
    expect(res.status).toBe(403);
  });

  test('ID tidak valid -> 400, ID tidak ada -> 404', async () => {
    expect((await put(1, 'SuperAdmin', 'abc', { username: 'abc' })).status).toBe(400);
    expect((await put(1, 'SuperAdmin', 999, { username: 'abc' })).status).toBe(404);
  });

  test('email duplikat -> 409 (bukan 500)', async () => {
    userModel.updateUser.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }));
    const res = await put(1, 'SuperAdmin', 3, { email: 'boss@x.com' });
    expect(res.status).toBe(409);
  });
});

describe('Scanner / tanpa token', () => {
  test('Scanner tidak punya akses ke PUT /api/users/:id', async () => {
    expect((await put(5, 'Scanner', 5, { username: 'abc' })).status).toBe(403);
  });
  test('tanpa token -> 401', async () => {
    const res = await request(app).put('/api/users/3').send({ role: 'SuperAdmin' });
    expect(res.status).toBe(401);
  });
});

describe('POST /api/auth/register — role dari klien diabaikan (eksploit #2)', () => {
  beforeEach(() => {
    userModel.findUserByEmail.mockResolvedValue(null);
    userModel.createUser.mockImplementation(async (u) => ({ id: 50, username: u.username, email: u.email, role: u.role }));
  });

  test.each(['Scanner', 'Admin', 'SuperAdmin', 'Customer'])('role "%s" dari klien -> akun tetap Customer', async (role) => {
    const res = await request(app).post('/api/auth/register').send({ username: 'penyerang', email: 'a@x.com', password: 'password123', role });
    expect(res.status).toBe(201);
    expect(userModel.createUser).toHaveBeenCalledTimes(1);
    expect(userModel.createUser.mock.calls[0][0].role).toBe('Customer');
    expect(res.body.user.role).toBe('Customer');
    expect(jwt.verify(res.body.token, JWT_SECRET).role).toBe('Customer');
  });

  test('registrasi tanpa role tetap Customer', async () => {
    const res = await request(app).post('/api/auth/register').send({ username: 'biasa', email: 'b@x.com', password: 'password123' });
    expect(res.status).toBe(201);
    expect(userModel.createUser.mock.calls[0][0].role).toBe('Customer');
  });

  test('race email duplikat (unique DB) -> 400, bukan 500', async () => {
    userModel.createUser.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }));
    const res = await request(app).post('/api/auth/register').send({ username: 'biasa', email: 'b@x.com', password: 'password123' });
    expect(res.status).toBe(400);
  });

  test('error 23505 dari constraint non-email -> 409 dengan pesan netral (tidak salah sebut email)', async () => {
    userModel.createUser.mockRejectedValueOnce(
      Object.assign(new Error('duplicate key value violates unique constraint "users_username_key"'), {
        code: '23505',
        constraint: 'users_username_key'
      })
    );
    const res = await request(app).post('/api/auth/register').send({ username: 'biasa', email: 'b@x.com', password: 'password123' });
    expect(res.status).toBe(409);
    expect(res.body.message).not.toMatch(/email/i);
  });
});

describe('POST /api/users — Pembuatan Akun Staf & Pengguna Atomik (Admin/SuperAdmin)', () => {
  const postUser = (actorId, actorRole, body) =>
    request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${tokenFor(actorId, actorRole)}`)
      .send(body);

  beforeEach(() => {
    userModel.findUserByEmail.mockResolvedValue(null);
    userModel.createUser.mockImplementation(async (u) => ({
      id: 77,
      username: u.username,
      email: u.email,
      role: u.role,
      token_version: 0,
      created_at: '2026-12-10T00:00:00.000Z'
    }));
  });

  test('tanpa token -> 401; Customer & Scanner -> 403 tanpa menyentuh userModel', async () => {
    const noAuth = await request(app)
      .post('/api/users')
      .send({ username: 'petugas1', email: 'p1@x.com', password: 'password123', role: 'Scanner' });
    expect(noAuth.status).toBe(401);

    const custRes = await postUser(3, 'Customer', { username: 'petugas1', email: 'p1@x.com', password: 'password123', role: 'Customer' });
    expect(custRes.status).toBe(403);

    const scanRes = await postUser(5, 'Scanner', { username: 'petugas1', email: 'p1@x.com', password: 'password123', role: 'Scanner' });
    expect(scanRes.status).toBe(403);

    expect(userModel.findUserByEmail).not.toHaveBeenCalled();
    expect(userModel.createUser).not.toHaveBeenCalled();
  });

  test('Admin boleh membuat akun Scanner & Customer (termasuk default role Customer), password di-hash scrypt, tanpa bocor token_version/password', async () => {
    const scanRes = await postUser(2, 'Admin', {
      username: '  Gate A Staff  ',
      email: '  GATE.A@Example.com  ',
      password: 'password123',
      role: 'Scanner',
      id: 999,
      token_version: 9
    });
    expect(scanRes.status).toBe(201);
    expect(userModel.createUser).toHaveBeenCalledTimes(1);
    const createdArg = userModel.createUser.mock.calls[0][0];
    expect(createdArg.username).toBe('Gate A Staff');
    expect(createdArg.email).toBe('gate.a@example.com');
    expect(createdArg.role).toBe('Scanner');
    expect(createdArg.password).toMatch(/^\$scrypt\$/);
    expect(createdArg.password).not.toBe('password123');
    expect(Object.keys(createdArg).sort()).toEqual(['email', 'password', 'role', 'username']);
    expect(scanRes.body.data).toMatchObject({ id: 77, username: 'Gate A Staff', email: 'gate.a@example.com', role: 'Scanner' });
    expect(scanRes.body.data).not.toHaveProperty('token_version');
    expect(scanRes.body.data).not.toHaveProperty('password');

    // Default role = Customer bila field role tidak dikirim
    const defaultRes = await postUser(2, 'Admin', {
      username: 'pembeli_baru',
      email: 'pembeli@example.com',
      password: 'password123'
    });
    expect(defaultRes.status).toBe(201);
    expect(userModel.createUser.mock.calls[1][0].role).toBe('Customer');
    expect(defaultRes.body.data.role).toBe('Customer');
  });

  test('Admin TIDAK boleh membuat akun Admin atau SuperAdmin (403 sebelum query email/insert)', async () => {
    const admRes = await postUser(2, 'Admin', {
      username: 'admin_baru',
      email: 'admin2@x.com',
      password: 'password123',
      role: 'Admin'
    });
    expect(admRes.status).toBe(403);

    const saRes = await postUser(2, 'Admin', {
      username: 'boss_baru',
      email: 'boss2@x.com',
      password: 'password123',
      role: 'SuperAdmin'
    });
    expect(saRes.status).toBe(403);
    expect(userModel.findUserByEmail).not.toHaveBeenCalled();
    expect(userModel.createUser).not.toHaveBeenCalled();
  });

  test.each(['SuperAdmin', 'Admin', 'Customer', 'Scanner'])('SuperAdmin boleh membuat akun dengan role "%s"', async (role) => {
    const res = await postUser(1, 'SuperAdmin', {
      username: `user_${role.toLowerCase()}`,
      email: `${role.toLowerCase()}@x.com`,
      password: 'password123',
      role
    });
    expect(res.status).toBe(201);
    expect(userModel.createUser.mock.calls[0][0].role).toBe(role);
    expect(res.body.data.role).toBe(role);
  });

  test('email duplikat (pre-check findUserByEmail maupun race 23505) mengembalikan 409 Conflict', async () => {
    userModel.findUserByEmail.mockResolvedValueOnce({ id: 3, email: 'cust@x.com' });
    const dupPre = await postUser(1, 'SuperAdmin', {
      username: 'duplikat',
      email: 'CUST@x.com',
      password: 'password123',
      role: 'Scanner'
    });
    expect(dupPre.status).toBe(409);
    expect(userModel.createUser).not.toHaveBeenCalled();

    userModel.findUserByEmail.mockResolvedValueOnce(null);
    userModel.createUser.mockRejectedValueOnce(Object.assign(new Error('dup email'), { code: '23505' }));
    const dupRace = await postUser(2, 'Admin', {
      username: 'duplikat_race',
      email: 'race@x.com',
      password: 'password123',
      role: 'Scanner'
    });
    expect(dupRace.status).toBe(409);
    expect(dupRace.body.message).toMatch(/email/i);

    userModel.findUserByEmail.mockResolvedValueOnce(null);
    userModel.createUser.mockRejectedValueOnce(
      Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'users_username_key' })
    );
    const dupOther = await postUser(1, 'SuperAdmin', {
      username: 'duplikat_other',
      email: 'other@x.com',
      password: 'password123',
      role: 'Scanner'
    });
    expect(dupOther.status).toBe(409);
    expect(dupOther.body.message).not.toMatch(/email/i);
  });

  test('validasi ketat menolak username < 3, email invalid, password < 8 / > 72 byte UTF-8, & role tidak dikenal (400)', async () => {
    const badPayloads = [
      { username: 'ab', email: 'ok@x.com', password: 'password123' },
      { username: 'valid_user', email: 'bukan-email', password: 'password123' },
      { username: 'valid_user', email: 'ok@x.com', password: '123' },
      { username: 'valid_user', email: 'ok@x.com', password: '😀'.repeat(19) }, // 76 byte UTF-8
      { username: 'valid_user', email: 'ok@x.com', password: 'password123', role: 'Owner' }
    ];
    for (const payload of badPayloads) {
      const res = await postUser(1, 'SuperAdmin', payload);
      expect(res.status).toBe(400);
    }
    expect(userModel.createUser).not.toHaveBeenCalled();
  });
});

describe('Validasi parameter :id (INT4 strict) pada GET/PUT/DELETE /api/users/:id', () => {
  test('menolak abc, 0, -1, 1.5, 1e3, dan 2147483648 dengan 400 tanpa menyentuh target di userModel', async () => {
    const invalidIds = ['abc', '0', '-1', '1.5', '1e3', '2147483648'];
    for (const badId of invalidIds) {
      expect(
        (await request(app).get(`/api/users/${badId}`).set('Authorization', `Bearer ${tokenFor(1, 'SuperAdmin')}`)).status
      ).toBe(400);
      expect(
        (await request(app).put(`/api/users/${badId}`).set('Authorization', `Bearer ${tokenFor(1, 'SuperAdmin')}`).send({ username: 'valid' })).status
      ).toBe(400);
      expect(
        (await request(app).delete(`/api/users/${badId}`).set('Authorization', `Bearer ${tokenFor(1, 'SuperAdmin')}`)).status
      ).toBe(400);
    }
    const lookedUpIds = userModel.findUserById.mock.calls.map(([id]) => id);
    expect(lookedUpIds.every((id) => id === 1)).toBe(true);
    expect(userModel.updateUser).not.toHaveBeenCalled();
    expect(userModel.deleteUser).not.toHaveBeenCalled();
  });

  test('batas atas valid MAX_PG_INT (2147483647) lolos validasi dan mengembalikan 404 bila tidak ditemukan', async () => {
    const res = await request(app)
      .get('/api/users/2147483647')
      .set('Authorization', `Bearer ${tokenFor(1, 'SuperAdmin')}`);
    expect(res.status).toBe(404);
    expect(userModel.findUserById).toHaveBeenCalledWith(2147483647);
  });
});

describe('DELETE /api/users/:id — Proteksi SuperAdmin Terakhir & Pesan 23503 Spesifik', () => {
  const del = (actorId, actorRole, targetId) =>
    request(app)
      .delete(`/api/users/${targetId}`)
      .set('Authorization', `Bearer ${tokenFor(actorId, actorRole)}`);

  test('Admin & Customer tidak boleh mengakses DELETE /api/users/:id (403)', async () => {
    expect((await del(2, 'Admin', 3)).status).toBe(403);
    expect((await del(3, 'Customer', 4)).status).toBe(403);
    expect(userModel.deleteUser).not.toHaveBeenCalled();
    expect(userModel.countByRole).not.toHaveBeenCalled();
  });

  test('SuperAdmin tidak boleh menghapus akunnya sendiri (403 tanpa menyentuh deleteUser)', async () => {
    const res = await del(1, 'SuperAdmin', 1);
    expect(res.status).toBe(403);
    expect(userModel.deleteUser).not.toHaveBeenCalled();
  });

  test('target tidak ditemukan -> 404 tanpa menyentuh deleteUser', async () => {
    const res = await del(1, 'SuperAdmin', 999);
    expect(res.status).toBe(404);
    expect(userModel.deleteUser).not.toHaveBeenCalled();
  });

  test('hapus Customer/Scanner berhasil 200 dan tidak perlu memanggil countByRole', async () => {
    const res = await del(1, 'SuperAdmin', 3);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: 3, username: 'cust', email: 'cust@x.com' });
    expect(userModel.countByRole).not.toHaveBeenCalled();
    expect(userModel.deleteUser).toHaveBeenCalledWith(3);
  });

  test('menghapus SuperAdmin terakhir (countByRole <= 1 atau non-integer fail-closed) ditolak 409 tanpa menyentuh deleteUser', async () => {
    const extraSuperAdmin = { id: 10, username: 'boss2', email: 'boss2@x.com', role: 'SuperAdmin' };
    userModel.findUserById.mockImplementation(async (id) => (Number(id) === 10 ? extraSuperAdmin : DB[Number(id)] || null));

    for (const badCount of [1, 0, NaN, null]) {
      userModel.countByRole.mockResolvedValueOnce(badCount);
      const res = await del(1, 'SuperAdmin', 10);
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/SuperAdmin terakhir/i);
    }
    expect(userModel.deleteUser).not.toHaveBeenCalled();
  });

  test('menghapus SuperAdmin lain saat masih tersisa >= 2 SuperAdmin diizinkan (200)', async () => {
    const extraSuperAdmin = { id: 10, username: 'boss2', email: 'boss2@x.com', role: 'SuperAdmin' };
    userModel.findUserById.mockImplementation(async (id) => (Number(id) === 10 ? extraSuperAdmin : DB[Number(id)] || null));
    userModel.countByRole.mockResolvedValueOnce(2);
    userModel.deleteUser.mockResolvedValueOnce({ id: 10, username: 'boss2', email: 'boss2@x.com' });

    const res = await del(1, 'SuperAdmin', 10);
    expect(res.status).toBe(200);
    expect(userModel.countByRole).toHaveBeenCalledWith('SuperAdmin');
    expect(userModel.deleteUser).toHaveBeenCalledWith(10);
  });

  test('error FK 23503 (terikat orders/refund_requests) mengembalikan 409 dengan pesan spesifik pesanan/refund', async () => {
    userModel.deleteUser.mockRejectedValueOnce(
      Object.assign(new Error('update or delete on table "users" violates foreign key constraint'), { code: '23503' })
    );
    const res = await del(1, 'SuperAdmin', 3);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Akun tidak dapat dihapus karena masih memiliki riwayat pesanan atau pengajuan refund.');
  });

  test('race condition: target hilang di antara findUserById dan deleteUser -> 404', async () => {
    userModel.deleteUser.mockResolvedValueOnce(null);
    const res = await del(1, 'SuperAdmin', 3);
    expect(res.status).toBe(404);
  });
});

describe('PUT /api/users/:id — Defensive Guard SuperAdmin Terakhir', () => {
  test('menurunkan role SuperAdmin terakhir (countByRole <= 1 atau non-integer fail-closed) ditolak 409 tanpa menyentuh updateUser', async () => {
    const extraSuperAdmin = { id: 10, username: 'boss2', email: 'boss2@x.com', role: 'SuperAdmin' };
    userModel.findUserById.mockImplementation(async (id) => (Number(id) === 10 ? extraSuperAdmin : DB[Number(id)] || null));

    for (const badCount of [1, NaN]) {
      userModel.countByRole.mockResolvedValueOnce(badCount);
      const res = await put(1, 'SuperAdmin', 10, { role: 'Admin' });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/SuperAdmin terakhir/i);
    }
    expect(userModel.updateUser).not.toHaveBeenCalled();
  });

  test('mengubah username SuperAdmin lain tanpa ubah role tidak memanggil countByRole dan sukses 200', async () => {
    const extraSuperAdmin = { id: 10, username: 'boss2', email: 'boss2@x.com', role: 'SuperAdmin' };
    userModel.findUserById.mockImplementation(async (id) => (Number(id) === 10 ? extraSuperAdmin : DB[Number(id)] || null));
    userModel.updateUser.mockResolvedValueOnce({ ...extraSuperAdmin, username: 'boss2_new' });

    const res = await put(1, 'SuperAdmin', 10, { username: 'boss2_new' });
    expect(res.status).toBe(200);
    expect(userModel.countByRole).not.toHaveBeenCalled();
  });

  test('menurunkan role SuperAdmin lain saat tersisa >= 2 SuperAdmin diizinkan (200)', async () => {
    const extraSuperAdmin = { id: 10, username: 'boss2', email: 'boss2@x.com', role: 'SuperAdmin' };
    userModel.findUserById.mockImplementation(async (id) => (Number(id) === 10 ? extraSuperAdmin : DB[Number(id)] || null));
    userModel.countByRole.mockResolvedValueOnce(2);
    userModel.updateUser.mockResolvedValueOnce({ ...extraSuperAdmin, role: 'Admin' });

    const res = await put(1, 'SuperAdmin', 10, { role: 'Admin' });
    expect(res.status).toBe(200);
    expect(res.body.data.role).toBe('Admin');
    expect(userModel.countByRole).toHaveBeenCalledWith('SuperAdmin');
  });
});

describe('GET /api/users/summary & Skalabilitas GET /api/users', () => {
  test('GET /api/users/summary: tanpa token -> 401; Customer/Scanner -> 403; Admin/SuperAdmin -> 200 (tidak tertangkap /:id)', async () => {
    const summaryMock = {
      total: 1250,
      by_role: { SuperAdmin: 2, Admin: 5, Customer: 1230, Scanner: 13 },
      admin_group: 7,
      joined_last_7_days: 45
    };
    userModel.getSummary.mockResolvedValue(summaryMock);

    expect((await request(app).get('/api/users/summary')).status).toBe(401);
    expect(
      (await request(app).get('/api/users/summary').set('Authorization', `Bearer ${tokenFor(3, 'Customer')}`)).status
    ).toBe(403);
    expect(
      (await request(app).get('/api/users/summary').set('Authorization', `Bearer ${tokenFor(5, 'Scanner')}`)).status
    ).toBe(403);

    const admRes = await request(app)
      .get('/api/users/summary')
      .set('Authorization', `Bearer ${tokenFor(2, 'Admin')}`);
    expect(admRes.status).toBe(200);
    expect(admRes.body).toEqual({ success: true, data: summaryMock });

    const saRes = await request(app)
      .get('/api/users/summary')
      .set('Authorization', `Bearer ${tokenFor(1, 'SuperAdmin')}`);
    expect(saRes.status).toBe(200);
    expect(saRes.body.data.total).toBe(1250);
  });

  test('GET /api/users menerima ?role=admin_group, menolak role tidak dikenal & ?q > 200 karakter dengan 400', async () => {
    userModel.getAllUsers.mockResolvedValueOnce({
      rows: [DB[1], DB[2]],
      pagination: { page: 1, limit: 10, total: 2, totalPages: 1, total_pages: 1 }
    });

    const okRes = await request(app)
      .get('/api/users?role=admin_group&q=%231&page=1&limit=10')
      .set('Authorization', `Bearer ${tokenFor(2, 'Admin')}`);
    expect(okRes.status).toBe(200);
    expect(okRes.body.data).toHaveLength(2);
    expect(okRes.body.pagination.total).toBe(2);
    expect(userModel.getAllUsers).toHaveBeenCalledWith({
      role: 'admin_group',
      q: '#1',
      search: undefined,
      page: '1',
      limit: '10'
    });

    const badRole = await request(app)
      .get('/api/users?role=Owner')
      .set('Authorization', `Bearer ${tokenFor(1, 'SuperAdmin')}`);
    expect(badRole.status).toBe(400);

    const tooLongQ = await request(app)
      .get(`/api/users?q=${'a'.repeat(201)}`)
      .set('Authorization', `Bearer ${tokenFor(1, 'SuperAdmin')}`);
    expect(tooLongQ.status).toBe(400);
  });

  test('unit test SQL asli userModel.getSummary(): 1 query COUNT FILTER atomik', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ total: 1500, super_admin: 2, admin: 3, customer: 1480, scanner: 15, joined_last_7_days: 28 }]
    });

    const summary = await actualUserModel.getSummary();
    expect(pool.query).toHaveBeenCalledTimes(1);
    const [sql] = pool.query.mock.calls[0];
    expect(sql).toMatch(/COUNT\(\*\)\s+FILTER/i);
    expect(sql).toMatch(/INTERVAL '7 days'/i);
    expect(summary).toEqual({
      total: 1500,
      by_role: { SuperAdmin: 2, Admin: 3, Customer: 1480, Scanner: 15 },
      admin_group: 5,
      joined_last_7_days: 28
    });
  });

  test('unit test SQL asli userModel.getAllUsers(): admin_group, pencarian ID (#42 & 42), konversi id BIGINT string -> number, & batas MAX_PG_INT', async () => {
    // 1) Paginasi + role=admin_group + q=#42 (simulasikan pg mengembalikan id BIGINT sebagai string '42')
    pool.query
      .mockResolvedValueOnce({ rows: [{ total: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: '42', username: 'ops', email: 'ops@x.com', role: 'Admin', created_at: '2026-12-10T00:00:00Z' }] });

    const paged = await actualUserModel.getAllUsers({ role: 'admin_group', q: '#42', page: '2', limit: '10' });
    expect(pool.query).toHaveBeenCalledTimes(2);
    const [countSql, countParams] = pool.query.mock.calls[0];
    expect(countSql).toContain("role IN ('Admin', 'SuperAdmin')");
    expect(countSql).toMatch(/id = \$\d+/);
    expect(countSql).toMatch(/id::text ILIKE \$\d+ ESCAPE '\\'/);
    expect(countParams).toContain('%#42%');
    expect(countParams).toContain('%42%');
    expect(countParams).toContain(42);
    const [dataSql, dataParams] = pool.query.mock.calls[1];
    expect(dataSql).toMatch(/LIMIT \$\d+ OFFSET \$\d+/);
    expect(dataParams.slice(-2)).toEqual([10, 10]);
    expect(paged).toEqual({
      rows: [{ id: 42, username: 'ops', email: 'ops@x.com', role: 'Admin', created_at: '2026-12-10T00:00:00Z' }],
      pagination: { page: 2, limit: 10, total: 1, totalPages: 1, total_pages: 1 }
    });
    expect(typeof paged.rows[0].id).toBe('number');

    // 2) Tanpa paginasi + karakter wildcard %_ (id string -> number)
    pool.query.mockClear();
    pool.query.mockResolvedValueOnce({ rows: [{ id: '7', username: '100%_ok', email: 'a@b.com', role: 'Customer', created_at: '2026-12-10T00:00:00Z' }] });
    const list = await actualUserModel.getAllUsers({ role: 'Customer', search: '100%_ok' });
    expect(pool.query).toHaveBeenCalledTimes(1);
    const [listSql, listParams] = pool.query.mock.calls[0];
    expect(listSql).not.toMatch(/LIMIT/i);
    expect(listParams).toEqual(['Customer', '%100\\%\\_ok%']);
    expect(Array.isArray(list)).toBe(true);
    expect(list[0].id).toBe(7);

    // 3) Pencarian angka > MAX_PG_INT tidak memicu id = $N (tetap aman via ILIKE tanpa PG 22003)
    pool.query.mockClear();
    pool.query.mockResolvedValueOnce({ rows: [] });
    await actualUserModel.getAllUsers({ q: '9999999999' });
    const [bigSql] = pool.query.mock.calls[0];
    expect(bigSql).not.toMatch(/\bid = \$\d+/);
    expect(bigSql).toMatch(/id::text ILIKE/);
  });
});
