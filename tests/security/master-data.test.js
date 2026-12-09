// Test: batas :id INT4 pada /api/venues/:id serta CRUD, validasi, otorisasi,
// dan usage count (venue_count / event_count) pada /api/venue-types & /api/genres.
require('./_env');
process.env.DATABASE_URL = 'postgres://u:p@127.0.0.1:1/db';
process.env.NODE_ENV = 'test';

jest.mock('../../config/db', () => ({ query: jest.fn(), connect: jest.fn(), on: jest.fn(), end: jest.fn() }));
jest.mock('../../config/supabase', () => ({
  from: jest.fn(),
  storage: { from: jest.fn() }
}));
jest.mock('../../models/userModel');
jest.mock('../../models/venues.js');
jest.mock('../../models/venueTypes.js');
jest.mock('../../models/genres.js');

const jwt = require('jsonwebtoken');
const request = require('supertest');
const pool = require('../../config/db');
const supabase = require('../../config/supabase');
const userModel = require('../../models/userModel');
const Venue = require('../../models/venues.js');
const VenueType = require('../../models/venueTypes.js');
const Genre = require('../../models/genres.js');
const { JWT_SECRET, JWT_ISSUER, JWT_AUDIENCE } = require('../../config/jwt');
const app = require('../../app');

const signToken = (id) =>
  jwt.sign({ id }, JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h',
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE
  });

const USERS = {
  1: { id: 1, email: 'admin@x.test', role: 'Admin', username: 'Admin' },
  2: { id: 2, email: 'cust@x.test', role: 'Customer', username: 'Customer' }
};

beforeEach(() => {
  jest.clearAllMocks();
  userModel.findUserById.mockImplementation(async (id) => USERS[Number(id)] || null);
  VenueType.findByNormalizedName.mockResolvedValue(null);
  Genre.findByNormalizedName.mockResolvedValue(null);
});

describe('Validasi parameter :id batas INT4 (<= 2147483647) pada /api/venues/:id', () => {
  test('GET/PUT/DELETE /api/venues/2147483648 ditolak 400 tanpa menyentuh model', async () => {
    const g = await request(app).get('/api/venues/2147483648');
    expect(g.status).toBe(400);

    const p = await request(app)
      .put('/api/venues/2147483648')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_venue: 'Test' });
    expect(p.status).toBe(400);

    const d = await request(app)
      .delete('/api/venues/2147483648')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(d.status).toBe(400);

    expect(Venue.getVenueById).not.toHaveBeenCalled();
  });
});

describe('API /api/venue-types — CRUD lengkap, deskripsi, ikon slug, & validasi :id', () => {
  test('GET /api/venue-types & GET /api/venue-types/:id bersifat publik + menolak :id invalid', async () => {
    VenueType.getAllTypes.mockResolvedValueOnce([
      { id: 1, nama_tipe: 'Stadion', deskripsi: 'Stadion besar', ikon: 'trophy', venue_count: 3 }
    ]);
    const listRes = await request(app).get('/api/venue-types');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data[0].venue_count).toBe(3);

    VenueType.getTypeById.mockResolvedValueOnce({
      id: 1,
      nama_tipe: 'Stadion',
      deskripsi: 'Stadion besar',
      ikon: 'trophy',
      venue_count: 3
    });
    const detailRes = await request(app).get('/api/venue-types/1');
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.id).toBe(1);

    const badRes = await request(app).get('/api/venue-types/abc');
    expect(badRes.status).toBe(400);

    const overflowRes = await request(app).get('/api/venue-types/2147483648');
    expect(overflowRes.status).toBe(400);
  });

  test('POST & PUT /api/venue-types menerima deskripsi & ikon slug, menormalisasi "" -> null, dan menolak ikon invalid', async () => {
    VenueType.createType.mockImplementationOnce(async (payload) => ({ id: 5, ...payload }));
    const createRes = await request(app)
      .post('/api/venue-types')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_tipe: '  Ballroom  ', deskripsi: '  Aula hotel  ', ikon: 'building-2' });

    expect(createRes.status).toBe(201);
    expect(createRes.body.data.venue_count).toBe(0);
    expect(VenueType.createType).toHaveBeenCalledWith({
      nama_tipe: 'Ballroom',
      deskripsi: 'Aula hotel',
      ikon: 'building-2'
    });

    VenueType.getTypeById.mockResolvedValueOnce({ id: 5, nama_tipe: 'Ballroom', deskripsi: 'Aula hotel', ikon: 'building-2', venue_count: 3 });
    VenueType.updateType.mockImplementationOnce(async (id, payload) => ({ id, ...payload }));
    const putRes = await request(app)
      .put('/api/venue-types/5')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_tipe: 'Grand Ballroom', deskripsi: '   ', ikon: '' });

    expect(putRes.status).toBe(200);
    expect(putRes.body.data.venue_count).toBe(3);
    expect(VenueType.updateType).toHaveBeenCalledWith(5, {
      nama_tipe: 'Grand Ballroom',
      deskripsi: null,
      ikon: null
    });

    for (const badIcon of ['Trophy!', '<svg>', 'building 2', 'UPPER', '---', '-trophy', 'trophy-', 'a--b']) {
      const badIconRes = await request(app)
        .post('/api/venue-types')
        .set('Authorization', `Bearer ${signToken(1)}`)
        .send({ nama_tipe: 'Tipe Baru', ikon: badIcon });
      expect(badIconRes.status).toBe(400);
    }
  });

  test('Customer ditolak 403; duplikat nama 23505 -> 409; DELETE 23503 -> 409', async () => {
    const custRes = await request(app)
      .put('/api/venue-types/1')
      .set('Authorization', `Bearer ${signToken(2)}`)
      .send({ nama_tipe: 'Ubah' });
    expect(custRes.status).toBe(403);

    VenueType.getTypeById.mockResolvedValueOnce({ id: 1, nama_tipe: 'Stadion', venue_count: 1 });
    VenueType.updateType.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }));
    const dupRes = await request(app)
      .put('/api/venue-types/1')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_tipe: 'Indoor' });
    expect(dupRes.status).toBe(409);

    // Guard aplikasi: venue_count > 0 -> 409 tanpa menyentuh deleteType
    VenueType.getTypeById.mockResolvedValueOnce({ id: 1, nama_tipe: 'Stadion', venue_count: 2 });
    const delGuardRes = await request(app)
      .delete('/api/venue-types/1')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(delGuardRes.status).toBe(409);
    expect(VenueType.deleteType).not.toHaveBeenCalled();

    // Guard DB (race condition): venue_count 0 saat cek awal, tetapi 23503 saat DELETE -> 409
    VenueType.getTypeById.mockResolvedValueOnce({ id: 1, nama_tipe: 'Stadion', venue_count: 0 });
    VenueType.deleteType.mockRejectedValueOnce(Object.assign(new Error('fk'), { code: '23503' }));
    const delRes = await request(app)
      .delete('/api/venue-types/1')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(delRes.status).toBe(409);
  });

  test('POST & PUT /api/venue-types menolak duplikat beda kapitalisasi (409) namun izinkan ubah kapitalisasi baris sendiri', async () => {
    VenueType.findByNormalizedName.mockResolvedValueOnce({ id: 1, nama_tipe: 'Stadion' });
    const postDup = await request(app)
      .post('/api/venue-types')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_tipe: '  stadion  ' });
    expect(postDup.status).toBe(409);
    expect(VenueType.createType).not.toHaveBeenCalled();

    VenueType.getTypeById.mockResolvedValueOnce({ id: 5, nama_tipe: 'Ballroom', venue_count: 0 });
    VenueType.findByNormalizedName.mockResolvedValueOnce({ id: 1, nama_tipe: 'Stadion' });
    const putDup = await request(app)
      .put('/api/venue-types/5')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_tipe: 'STADION' });
    expect(putDup.status).toBe(409);
    expect(VenueType.findByNormalizedName).toHaveBeenCalledWith('STADION', 5);
    expect(VenueType.updateType).not.toHaveBeenCalled();

    // Baris sendiri (id=1) ubah kapitalisasi 'stadion' -> 'Stadion' diizinkan
    VenueType.getTypeById.mockResolvedValueOnce({ id: 1, nama_tipe: 'stadion', venue_count: 1 });
    VenueType.findByNormalizedName.mockResolvedValueOnce(null);
    VenueType.updateType.mockResolvedValueOnce({ id: 1, nama_tipe: 'Stadion', deskripsi: null, ikon: null });
    const putSelf = await request(app)
      .put('/api/venue-types/1')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_tipe: 'Stadion' });
    expect(putSelf.status).toBe(200);
    expect(VenueType.findByNormalizedName).toHaveBeenCalledWith('Stadion', 1);
  });

  test('Validasi ketat: body kosong {} / spasi / panjang maks ditolak 400, spasi deskripsi/ikon -> null, race .maybeSingle() -> 404', async () => {
    const emptyPut = await request(app)
      .put('/api/venue-types/1')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({});
    expect(emptyPut.status).toBe(400);
    expect(emptyPut.body.message).toMatch(/Minimal satu field/i);
    expect(emptyPut.body.formErrors).toHaveLength(1);
    expect(VenueType.getTypeById).not.toHaveBeenCalled();

    const unknownOnlyPut = await request(app)
      .put('/api/venue-types/1')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ foo: 'bar' });
    expect(unknownOnlyPut.status).toBe(400);
    expect(unknownOnlyPut.body.message).toMatch(/Minimal satu field/i);

    const blankNamePut = await request(app)
      .put('/api/venue-types/1')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_tipe: '   ' });
    expect(blankNamePut.status).toBe(400);

    const longDescPost = await request(app)
      .post('/api/venue-types')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_tipe: 'Hall', deskripsi: 'a'.repeat(501) });
    expect(longDescPost.status).toBe(400);

    const longIconPost = await request(app)
      .post('/api/venue-types')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_tipe: 'Hall', ikon: 'a'.repeat(51) });
    expect(longIconPost.status).toBe(400);

    // POST dengan deskripsi & ikon hanya spasi tersanitasi ke null
    VenueType.createType.mockImplementationOnce(async (payload) => ({ id: 8, ...payload }));
    const blankOptPost = await request(app)
      .post('/api/venue-types')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_tipe: 'Hall', deskripsi: '   ', ikon: '   ' });
    expect(blankOptPost.status).toBe(201);
    expect(VenueType.createType).toHaveBeenCalledWith({ nama_tipe: 'Hall', deskripsi: null, ikon: null });

    // Race condition: baris terhapus bersamaan saat PUT/DELETE (.maybeSingle() -> null) => 404
    VenueType.getTypeById.mockResolvedValueOnce({ id: 5, nama_tipe: 'Ballroom', venue_count: 0 });
    VenueType.updateType.mockResolvedValueOnce(null);
    const racePut = await request(app)
      .put('/api/venue-types/5')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ deskripsi: 'Update' });
    expect(racePut.status).toBe(404);

    VenueType.getTypeById.mockResolvedValueOnce({ id: 5, nama_tipe: 'Ballroom', venue_count: 0 });
    VenueType.deleteType.mockResolvedValueOnce(null);
    const raceDel = await request(app)
      .delete('/api/venue-types/5')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(raceDel.status).toBe(404);
  });
});

describe('API /api/genres — validasi :id INT4, req.validated, normalisasi deskripsi, & event_count', () => {
  test('GET/PUT/DELETE menolak :id non-angka & overflow INT4 dengan 400', async () => {
    expect((await request(app).get('/api/genres/abc')).status).toBe(400);
    expect((await request(app).get('/api/genres/2147483648')).status).toBe(400);
    expect(
      (await request(app).put('/api/genres/abc').set('Authorization', `Bearer ${signToken(1)}`).send({ nama_genre: 'Rock' })).status
    ).toBe(400);
    expect(
      (await request(app).delete('/api/genres/2147483648').set('Authorization', `Bearer ${signToken(1)}`)).status
    ).toBe(400);
  });

  test('POST & PUT membaca req.validated, trim nama_genre, dan menormalisasi deskripsi "" -> null', async () => {
    Genre.createGenre.mockImplementationOnce(async (payload) => ({ id: 9, ...payload }));
    const postRes = await request(app)
      .post('/api/genres')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_genre: '  Indie Pop  ', deskripsi: '   ' });
    expect(postRes.status).toBe(201);
    expect(postRes.body.data.event_count).toBe(0);
    expect(Genre.createGenre).toHaveBeenCalledWith({ nama_genre: 'Indie Pop', deskripsi: null });

    Genre.getGenreById.mockResolvedValueOnce({ id: 9, nama_genre: 'Indie Pop', deskripsi: 'Lama', event_count: 2 });
    Genre.updateGenre.mockImplementationOnce(async (id, payload) => ({ id, ...payload }));
    const putRes = await request(app)
      .put('/api/genres/9')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_genre: '  Synth Pop ', deskripsi: '' });
    expect(putRes.status).toBe(200);
    expect(putRes.body.data.event_count).toBe(2);
    expect(Genre.updateGenre).toHaveBeenCalledWith(9, { nama_genre: 'Synth Pop', deskripsi: null });
  });

  test('DELETE /api/genres/:id menolak 409 jika dipakai event (guard aplikasi & race 23503) dan izinkan jika 0 event', async () => {
    // Guard aplikasi: event_count > 0 -> 409 tanpa memanggil deleteGenre
    Genre.getGenreById.mockResolvedValueOnce({ id: 2, nama_genre: 'Pop', event_count: 3 });
    const guardRes = await request(app)
      .delete('/api/genres/2')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(guardRes.status).toBe(409);
    expect(Genre.deleteGenre).not.toHaveBeenCalled();

    // Guard DB ON DELETE RESTRICT (race condition 23503) -> 409
    Genre.getGenreById.mockResolvedValueOnce({ id: 2, nama_genre: 'Pop', event_count: 0 });
    Genre.deleteGenre.mockRejectedValueOnce(Object.assign(new Error('fk restrict'), { code: '23503' }));
    const fkRes = await request(app)
      .delete('/api/genres/2')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(fkRes.status).toBe(409);

    // 0 event -> berhasil 200
    Genre.getGenreById.mockResolvedValueOnce({ id: 3, nama_genre: 'Jazz', event_count: 0 });
    Genre.deleteGenre.mockResolvedValueOnce({ id: 3, nama_genre: 'Jazz' });
    const okRes = await request(app)
      .delete('/api/genres/3')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(okRes.status).toBe(200);
  });

  test('POST & PUT /api/genres menolak duplikat beda kapitalisasi (409) namun izinkan ubah kapitalisasi baris sendiri', async () => {
    Genre.findByNormalizedName.mockResolvedValueOnce({ id: 2, nama_genre: 'Pop' });
    const postDup = await request(app)
      .post('/api/genres')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_genre: '  pop  ' });
    expect(postDup.status).toBe(409);
    expect(Genre.createGenre).not.toHaveBeenCalled();

    Genre.getGenreById.mockResolvedValueOnce({ id: 9, nama_genre: 'Indie', event_count: 0 });
    Genre.findByNormalizedName.mockResolvedValueOnce({ id: 2, nama_genre: 'Pop' });
    const putDup = await request(app)
      .put('/api/genres/9')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_genre: 'POP' });
    expect(putDup.status).toBe(409);
    expect(Genre.findByNormalizedName).toHaveBeenCalledWith('POP', 9);
    expect(Genre.updateGenre).not.toHaveBeenCalled();

    // Baris sendiri (id=2) ubah kapitalisasi 'pop' -> 'Pop' diizinkan
    Genre.getGenreById.mockResolvedValueOnce({ id: 2, nama_genre: 'pop', event_count: 1 });
    Genre.findByNormalizedName.mockResolvedValueOnce(null);
    Genre.updateGenre.mockResolvedValueOnce({ id: 2, nama_genre: 'Pop', deskripsi: null });
    const putSelf = await request(app)
      .put('/api/genres/2')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_genre: 'Pop' });
    expect(putSelf.status).toBe(200);
    expect(Genre.findByNormalizedName).toHaveBeenCalledWith('Pop', 2);
  });

  test('Validasi ketat PUT /api/genres/:id: body kosong {} / spasi ditolak 400 & race .maybeSingle() -> 404', async () => {
    const emptyPut = await request(app)
      .put('/api/genres/1')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({});
    expect(emptyPut.status).toBe(400);
    expect(emptyPut.body.message).toMatch(/Minimal satu field/i);
    expect(emptyPut.body.formErrors).toHaveLength(1);
    expect(Genre.getGenreById).not.toHaveBeenCalled();

    const unknownOnlyPut = await request(app)
      .put('/api/genres/1')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ unknown_key: 123 });
    expect(unknownOnlyPut.status).toBe(400);
    expect(unknownOnlyPut.body.message).toMatch(/Minimal satu field/i);

    const blankNamePut = await request(app)
      .put('/api/genres/1')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_genre: '   ' });
    expect(blankNamePut.status).toBe(400);

    // Race condition: baris terhapus bersamaan saat PUT/DELETE (.maybeSingle() -> null) => 404
    Genre.getGenreById.mockResolvedValueOnce({ id: 9, nama_genre: 'Indie', event_count: 0 });
    Genre.updateGenre.mockResolvedValueOnce(null);
    const racePut = await request(app)
      .put('/api/genres/9')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ deskripsi: 'Baru' });
    expect(racePut.status).toBe(404);

    Genre.getGenreById.mockResolvedValueOnce({ id: 9, nama_genre: 'Indie', event_count: 0 });
    Genre.deleteGenre.mockResolvedValueOnce(null);
    const raceDel = await request(app)
      .delete('/api/genres/9')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(raceDel.status).toBe(404);
  });
});

describe('Model asli VenueType & Genre — LEFT JOIN usage count, updated_at, & fallback migrasi 013', () => {
  const actualVenueType = jest.requireActual('../../models/venueTypes.js');
  const actualGenre = jest.requireActual('../../models/genres.js');

  test('VenueType.getAllTypes mengembalikan venue_count + updated_at dan updateType menyertakan updated_at + normalisasi "" -> null', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [
        {
          id: '1',
          nama_tipe: 'Stadion',
          deskripsi: null,
          ikon: 'trophy',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-02T00:00:00.000Z',
          venue_count: '4'
        }
      ]
    });
    const list = await actualVenueType.getAllTypes();
    expect(list[0]).toMatchObject({
      id: 1,
      nama_tipe: 'Stadion',
      ikon: 'trophy',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-02T00:00:00.000Z',
      venue_count: 4
    });

    const maybeSingle = jest.fn().mockResolvedValue({
      data: {
        id: 1,
        nama_tipe: 'Stadion',
        deskripsi: null,
        ikon: null,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-03T00:00:00.000Z'
      },
      error: null
    });
    const select = jest.fn(() => ({ maybeSingle }));
    const eq = jest.fn(() => ({ select }));
    const update = jest.fn(() => ({ eq }));
    supabase.from.mockReturnValueOnce({ update });

    const updated = await actualVenueType.updateType(1, { nama_tipe: '  Stadion  ', deskripsi: ' ', ikon: '' });
    expect(update).toHaveBeenCalledWith({
      nama_tipe: 'Stadion',
      deskripsi: null,
      ikon: null,
      updated_at: expect.any(String)
    });
    expect(updated.updated_at).toBe('2026-01-03T00:00:00.000Z');
  });

  test('Genre.getAllGenres mengembalikan event_count + updated_at dan updateGenre menyertakan updated_at + normalisasi deskripsi "" -> null', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [
        {
          id: '2',
          nama_genre: 'Pop',
          deskripsi: 'Musik pop',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-05T00:00:00.000Z',
          event_count: '5'
        }
      ]
    });
    const list = await actualGenre.getAllGenres();
    expect(list[0]).toMatchObject({
      id: 2,
      nama_genre: 'Pop',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-05T00:00:00.000Z',
      event_count: 5
    });

    const maybeSingle = jest.fn().mockResolvedValue({
      data: {
        id: 2,
        nama_genre: 'Pop',
        deskripsi: null,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-06T00:00:00.000Z'
      },
      error: null
    });
    const select = jest.fn(() => ({ maybeSingle }));
    const eq = jest.fn(() => ({ select }));
    const update = jest.fn(() => ({ eq }));
    supabase.from.mockReturnValueOnce({ update });

    const updated = await actualGenre.updateGenre(2, { deskripsi: '   ' });
    expect(update).toHaveBeenCalledWith({
      deskripsi: null,
      updated_at: expect.any(String)
    });
    expect(updated.updated_at).toBe('2026-01-06T00:00:00.000Z');
  });

  test('Fallback 42703 pada GET genres & venue_types ketika kolom updated_at belum dimigrasi', async () => {
    const colErr = Object.assign(new Error('column g.updated_at does not exist'), { code: '42703' });

    pool.query
      .mockRejectedValueOnce(colErr)
      .mockResolvedValueOnce({
        rows: [{ id: '3', nama_genre: 'Jazz', deskripsi: null, created_at: '2026-02-01T00:00:00.000Z', event_count: '2' }]
      });
    const genres = await actualGenre.getAllGenres();
    expect(genres[0]).toMatchObject({
      id: 3,
      nama_genre: 'Jazz',
      created_at: '2026-02-01T00:00:00.000Z',
      updated_at: '2026-02-01T00:00:00.000Z',
      event_count: 2
    });

    pool.query
      .mockRejectedValueOnce(colErr)
      .mockResolvedValueOnce({
        rows: [{ id: '3', nama_genre: 'Jazz', deskripsi: null, created_at: '2026-02-01T00:00:00.000Z', event_count: '2' }]
      });
    const genreDetail = await actualGenre.getGenreById(3);
    expect(genreDetail.updated_at).toBe('2026-02-01T00:00:00.000Z');

    pool.query
      .mockRejectedValueOnce(colErr)
      .mockResolvedValueOnce({
        rows: [{ id: '4', nama_tipe: 'Outdoor', deskripsi: null, ikon: 'trees', created_at: '2026-02-02T00:00:00.000Z', venue_count: '1' }]
      });
    const types = await actualVenueType.getAllTypes();
    expect(types[0]).toMatchObject({
      id: 4,
      nama_tipe: 'Outdoor',
      created_at: '2026-02-02T00:00:00.000Z',
      updated_at: '2026-02-02T00:00:00.000Z',
      venue_count: 1
    });

    pool.query
      .mockRejectedValueOnce(colErr)
      .mockResolvedValueOnce({
        rows: [{ id: '4', nama_tipe: 'Outdoor', deskripsi: null, ikon: 'trees', created_at: '2026-02-02T00:00:00.000Z', venue_count: '1' }]
      });
    const typeDetail = await actualVenueType.getTypeById(4);
    expect(typeDetail.updated_at).toBe('2026-02-02T00:00:00.000Z');
  });

  test('Fallback PGRST204 pada create & update genres/venue_types + update kosong tidak memutasi updated_at', async () => {
    const pgrstErr = { code: 'PGRST204', message: "Could not find the 'updated_at' column in the schema cache" };

    // Genre.createGenre fallback
    const gInsertFail = jest.fn(() => ({
      select: jest.fn(() => ({ single: jest.fn().mockResolvedValue({ data: null, error: pgrstErr }) }))
    }));
    const gInsertOk = jest.fn(() => ({
      select: jest.fn(() => ({
        single: jest.fn().mockResolvedValue({
          data: { id: 10, nama_genre: 'Rock', deskripsi: null, created_at: '2026-03-01T00:00:00.000Z' },
          error: null
        })
      }))
    }));
    supabase.from
      .mockReturnValueOnce({ insert: gInsertFail })
      .mockReturnValueOnce({ insert: gInsertOk });

    const createdGenre = await actualGenre.createGenre({ nama_genre: 'Rock', deskripsi: '' });
    expect(createdGenre.updated_at).toBe('2026-03-01T00:00:00.000Z');

    // Genre.updateGenre fallback (mengirim baseUpdates tanpa updated_at)
    const gUpdateFail = jest.fn(() => ({
      eq: jest.fn(() => ({
        select: jest.fn(() => ({ maybeSingle: jest.fn().mockResolvedValue({ data: null, error: pgrstErr }) }))
      }))
    }));
    const gUpdateOk = jest.fn(() => ({
      eq: jest.fn(() => ({
        select: jest.fn(() => ({
          maybeSingle: jest.fn().mockResolvedValue({
            data: { id: 10, nama_genre: 'Hard Rock', deskripsi: null, created_at: '2026-03-01T00:00:00.000Z' },
            error: null
          })
        }))
      }))
    }));
    supabase.from
      .mockReturnValueOnce({ update: gUpdateFail })
      .mockReturnValueOnce({ update: gUpdateOk });

    const updatedGenre = await actualGenre.updateGenre(10, { nama_genre: 'Hard Rock' });
    expect(gUpdateOk).toHaveBeenCalledWith({ nama_genre: 'Hard Rock' });
    expect(updatedGenre.updated_at).toBe('2026-03-01T00:00:00.000Z');

    // VenueType.createType fallback
    const vtInsertFail = jest.fn(() => ({
      select: jest.fn(() => ({ single: jest.fn().mockResolvedValue({ data: null, error: pgrstErr }) }))
    }));
    const vtInsertOk = jest.fn(() => ({
      select: jest.fn(() => ({
        single: jest.fn().mockResolvedValue({
          data: { id: 11, nama_tipe: 'Teater', deskripsi: null, ikon: 'theater', created_at: '2026-03-02T00:00:00.000Z' },
          error: null
        })
      }))
    }));
    supabase.from
      .mockReturnValueOnce({ insert: vtInsertFail })
      .mockReturnValueOnce({ insert: vtInsertOk });

    const createdType = await actualVenueType.createType({ nama_tipe: 'Teater', ikon: 'theater' });
    expect(createdType.updated_at).toBe('2026-03-02T00:00:00.000Z');

    // VenueType.updateType fallback (mengirim baseUpdates tanpa updated_at)
    const vtUpdateFail = jest.fn(() => ({
      eq: jest.fn(() => ({
        select: jest.fn(() => ({ maybeSingle: jest.fn().mockResolvedValue({ data: null, error: pgrstErr }) }))
      }))
    }));
    const vtUpdateOk = jest.fn(() => ({
      eq: jest.fn(() => ({
        select: jest.fn(() => ({
          maybeSingle: jest.fn().mockResolvedValue({
            data: { id: 11, nama_tipe: 'Teater Utama', deskripsi: null, ikon: 'theater', created_at: '2026-03-02T00:00:00.000Z' },
            error: null
          })
        }))
      }))
    }));
    supabase.from
      .mockReturnValueOnce({ update: vtUpdateFail })
      .mockReturnValueOnce({ update: vtUpdateOk });

    const updatedType = await actualVenueType.updateType(11, { nama_tipe: 'Teater Utama' });
    expect(vtUpdateOk).toHaveBeenCalledWith({ nama_tipe: 'Teater Utama' });
    expect(updatedType.updated_at).toBe('2026-03-02T00:00:00.000Z');

    // Empty update {} tidak memanggil supabase.from(...).update(...)
    const prevCalls = supabase.from.mock.calls.length;
    pool.query.mockResolvedValueOnce({
      rows: [{ id: '10', nama_genre: 'Hard Rock', deskripsi: null, created_at: '2026-03-01T00:00:00.000Z', updated_at: '2026-03-01T00:00:00.000Z', event_count: '0' }]
    });
    const noopGenre = await actualGenre.updateGenre(10, {});
    expect(noopGenre.id).toBe(10);

    pool.query.mockResolvedValueOnce({
      rows: [{ id: '11', nama_tipe: 'Teater Utama', deskripsi: null, ikon: 'theater', created_at: '2026-03-02T00:00:00.000Z', updated_at: '2026-03-02T00:00:00.000Z', venue_count: '0' }]
    });
    const noopType = await actualVenueType.updateType(11, {});
    expect(noopType.id).toBe(11);
    expect(supabase.from.mock.calls.length).toBe(prevCalls);
  });

  test('findByNormalizedName mencocokkan LOWER(TRIM(...)) dengan opsi excludeId pada Genre & VenueType', async () => {
    expect(await actualGenre.findByNormalizedName('   ')).toBeNull();
    expect(await actualVenueType.findByNormalizedName('   ')).toBeNull();
    expect(pool.query).not.toHaveBeenCalled();

    pool.query.mockResolvedValueOnce({ rows: [{ id: '2', nama_genre: 'Pop' }] });
    const foundGenre = await actualGenre.findByNormalizedName('  pop  ', 9);
    expect(foundGenre).toEqual({ id: 2, nama_genre: 'Pop' });
    expect(pool.query).toHaveBeenLastCalledWith(
      expect.stringMatching(/LOWER\(TRIM\(nama_genre\)\)\s*=\s*LOWER\(\$1\).*id <> \$2/i),
      ['pop', 9]
    );

    pool.query.mockResolvedValueOnce({ rows: [{ id: '1', nama_tipe: 'Stadion' }] });
    const foundType = await actualVenueType.findByNormalizedName('  STADION  ');
    expect(foundType).toEqual({ id: 1, nama_tipe: 'Stadion' });
    expect(pool.query).toHaveBeenLastCalledWith(
      expect.stringMatching(/LOWER\(TRIM\(nama_tipe\)\)\s*=\s*LOWER\(\$1\)/i),
      ['STADION']
    );
  });
});
