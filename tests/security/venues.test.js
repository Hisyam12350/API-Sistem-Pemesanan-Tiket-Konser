// Test: kontrak Venue API (req.validated, normalisasi kota/kapasitas kosong,
// gambar_url eksternal http/https, prioritas req.file, hapus foto + cleanup bucket venues,
// serta pengamanan storageService.deleteFile).
require('./_env');
process.env.DATABASE_URL = 'postgres://u:p@127.0.0.1:1/db';
process.env.NODE_ENV = 'test';

jest.mock('../../config/db', () => ({ query: jest.fn(), connect: jest.fn(), on: jest.fn(), end: jest.fn() }));
jest.mock('../../config/supabase', () => {
  const remove = jest.fn().mockResolvedValue({ error: null });
  const upload = jest.fn().mockResolvedValue({ error: null });
  const from = jest.fn(() => ({
    upload,
    remove,
    getPublicUrl: (p) => ({
      data: { publicUrl: `${process.env.SUPABASE_URL}/storage/v1/object/public/venues/${p}` }
    }),
    update: jest.fn(),
    select: jest.fn()
  }));
  return {
    storage: { from },
    from: jest.fn(),
    __storageRemove: remove,
    __storageUpload: upload
  };
});
jest.mock('../../models/userModel');
jest.mock('../../models/venues.js');
jest.mock('../../models/venueTypes.js');
jest.mock('../../utils/storageService', () => ({
  ...jest.requireActual('../../utils/storageService'),
  uploadFile: jest.fn(),
  deleteFile: jest.fn()
}));

const jwt = require('jsonwebtoken');
const request = require('supertest');
const pool = require('../../config/db');
const supabase = require('../../config/supabase');
const userModel = require('../../models/userModel');
const Venue = require('../../models/venues.js');
const VenueType = require('../../models/venueTypes.js');
const storageService = require('../../utils/storageService');
const { JWT_SECRET, JWT_ISSUER, JWT_AUDIENCE } = require('../../config/jwt');
const app = require('../../app');

const signToken = (id) =>
  jwt.sign({ id }, JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: '1h',
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE
  });

const ADMIN_USER = { id: 1, email: 'admin@x.test', role: 'Admin', username: 'Admin' };
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);
const SUPABASE_VENUE_IMG =
  'http://localhost:54321/storage/v1/object/public/venues/venues/old_photo.png';

beforeEach(() => {
  jest.clearAllMocks();
  userModel.findUserById.mockResolvedValue(ADMIN_USER);
  VenueType.getTypeById.mockResolvedValue({ id: 1, nama_tipe: 'Stadion' });
  storageService.uploadFile.mockResolvedValue(
    'http://localhost:54321/storage/v1/object/public/venues/venues/new_upload.png'
  );
  storageService.deleteFile.mockResolvedValue();
});

describe('POST /api/venues — req.validated, multipart kosong & gambar_url eksternal', () => {
  test('multipart dengan kapasitas="" dan kota="" lolos 201 dan meneruskan null ke model', async () => {
    Venue.createVenue.mockImplementationOnce(async (payload) => ({ id: 10, ...payload }));

    const res = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .field('venue_type_id', '1')
      .field('nama_venue', '  Gelora Bung Karno  ')
      .field('alamat', '  Jl. Pintu Satu Senayan  ')
      .field('kota', '   ')
      .field('kapasitas', '');

    expect(res.status).toBe(201);
    expect(Venue.createVenue).toHaveBeenCalledWith({
      venue_type_id: 1,
      nama_venue: 'Gelora Bung Karno',
      alamat: 'Jl. Pintu Satu Senayan',
      kota: null,
      kapasitas: null,
      gambar_url: null
    });
    expect(storageService.uploadFile).not.toHaveBeenCalled();
  });

  test('menyimpan gambar_url eksternal https:// tanpa memanggil uploadFile', async () => {
    const extUrl = 'https://images.unsplash.com/photo-12345?auto=format&w=1200';
    Venue.createVenue.mockImplementationOnce(async (payload) => ({ id: 11, ...payload }));

    const res = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({
        venue_type_id: 1,
        nama_venue: 'Indonesia Arena',
        alamat: 'Jl. Asia Afrika',
        kota: 'Jakarta Pusat',
        kapasitas: 16500,
        gambar_url: extUrl
      });

    expect(res.status).toBe(201);
    expect(Venue.createVenue).toHaveBeenCalledWith(
      expect.objectContaining({ gambar_url: extUrl, kapasitas: 16500 })
    );
    expect(storageService.uploadFile).not.toHaveBeenCalled();
  });

  test.each([
    'javascript:alert(1)',
    'data:image/png;base64,iVBORw0KGgo=',
    'ftp://cdn.example.com/venue.jpg',
    'file:///etc/passwd'
  ])('menolak protokol gambar_url tidak aman (%s) dengan 400', async (badUrl) => {
    const res = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({
        venue_type_id: 1,
        nama_venue: 'Venue Test',
        alamat: 'Jl. Test',
        gambar_url: badUrl
      });

    expect(res.status).toBe(400);
    expect(Venue.createVenue).not.toHaveBeenCalled();
  });

  test('memprioritaskan req.file bila upload file dan gambar_url dikirim bersamaan', async () => {
    Venue.createVenue.mockImplementationOnce(async (payload) => ({ id: 12, ...payload }));

    const res = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .field('venue_type_id', '1')
      .field('nama_venue', 'JIS Jakarta')
      .field('alamat', 'Tanjung Priok')
      .field('gambar_url', 'https://cdn.example.com/ignored.jpg')
      .attach('gambar', VALID_PNG, { filename: 'jis.png', contentType: 'image/png' });

    expect(res.status).toBe(201);
    expect(storageService.uploadFile).toHaveBeenCalledTimes(1);
    expect(Venue.createVenue).toHaveBeenCalledWith(
      expect.objectContaining({
        gambar_url: 'http://localhost:54321/storage/v1/object/public/venues/venues/new_upload.png'
      })
    );
  });
});

describe('PUT /api/venues/:id — hapus foto, ganti URL eksternal, & normalisasi kosong', () => {
  test('PUT JSON gambar_url: null menghapus foto & membersihkan file lama di bucket venues', async () => {
    Venue.getVenueById.mockResolvedValueOnce({
      id: 20,
      venue_type_id: 1,
      nama_venue: 'GBK',
      alamat: 'Senayan',
      kota: 'Jakarta',
      kapasitas: 70000,
      gambar_url: SUPABASE_VENUE_IMG
    });
    Venue.updateVenue.mockImplementationOnce(async (_id, payload) => ({ id: 20, ...payload }));

    const res = await request(app)
      .put('/api/venues/20')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ kota: '', kapasitas: '', gambar_url: null });

    expect(res.status).toBe(200);
    expect(Venue.updateVenue).toHaveBeenCalledWith(
      20,
      expect.objectContaining({ kota: null, kapasitas: null, gambar_url: null })
    );
    expect(storageService.deleteFile).toHaveBeenCalledWith(SUPABASE_VENUE_IMG, 'venues');
  });

  test('PUT multipart dengan kota="", kapasitas="", gambar_url="" mengosongkan ketiganya & hapus file lama', async () => {
    Venue.getVenueById.mockResolvedValueOnce({
      id: 21,
      venue_type_id: 1,
      nama_venue: 'Istora',
      alamat: 'Senayan',
      kota: 'Jakarta',
      kapasitas: 7000,
      gambar_url: SUPABASE_VENUE_IMG
    });
    Venue.updateVenue.mockImplementationOnce(async (_id, payload) => ({ id: 21, ...payload }));

    const res = await request(app)
      .put('/api/venues/21')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .field('kota', '')
      .field('kapasitas', '')
      .field('gambar_url', '');

    expect(res.status).toBe(200);
    expect(Venue.updateVenue).toHaveBeenCalledWith(
      21,
      expect.objectContaining({ kota: null, kapasitas: null, gambar_url: null })
    );
    expect(storageService.deleteFile).toHaveBeenCalledWith(SUPABASE_VENUE_IMG, 'venues');
  });

  test('PUT mengganti foto bucket dengan URL eksternal membersihkan file lama di bucket', async () => {
    const newExternalUrl = 'https://cdn.example.com/stadium-new.webp';
    Venue.getVenueById.mockResolvedValueOnce({
      id: 22,
      venue_type_id: 1,
      nama_venue: 'ICE BSD',
      alamat: 'Tangerang',
      kota: 'Tangerang',
      kapasitas: 10000,
      gambar_url: SUPABASE_VENUE_IMG
    });
    Venue.updateVenue.mockImplementationOnce(async (_id, payload) => ({ id: 22, ...payload }));

    const res = await request(app)
      .put('/api/venues/22')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ gambar_url: newExternalUrl });

    expect(res.status).toBe(200);
    expect(Venue.updateVenue).toHaveBeenCalledWith(
      22,
      expect.objectContaining({ gambar_url: newExternalUrl })
    );
    expect(storageService.deleteFile).toHaveBeenCalledWith(SUPABASE_VENUE_IMG, 'venues');
  });

  test('PUT tanpa gambar_url dan tanpa file mempertahankan foto lama tanpa memanggil deleteFile', async () => {
    Venue.getVenueById.mockResolvedValueOnce({
      id: 23,
      venue_type_id: 1,
      nama_venue: 'Tennis Indoor',
      alamat: 'Senayan',
      kota: 'Jakarta',
      kapasitas: 3500,
      gambar_url: SUPABASE_VENUE_IMG
    });
    Venue.updateVenue.mockResolvedValueOnce({
      id: 23,
      nama_venue: 'Tennis Indoor Baru',
      gambar_url: SUPABASE_VENUE_IMG
    });

    const res = await request(app)
      .put('/api/venues/23')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ nama_venue: 'Tennis Indoor Baru' });

    expect(res.status).toBe(200);
    expect(Venue.updateVenue).toHaveBeenCalledWith(
      23,
      expect.objectContaining({ nama_venue: 'Tennis Indoor Baru', gambar_url: undefined })
    );
    expect(storageService.deleteFile).not.toHaveBeenCalled();
  });
});

describe('Model Venue & storageService.deleteFile — unit hardening', () => {
  const actualVenue = jest.requireActual('../../models/venues.js');
  const actualStorage = jest.requireActual('../../utils/storageService');

  test('Venue.updateVenue menormalisasi kota="" / "   " menjadi null', async () => {
    const maybeSingle = jest.fn().mockResolvedValue({ data: { id: 5, kota: null }, error: null });
    const select = jest.fn(() => ({ maybeSingle }));
    const eq = jest.fn(() => ({ select }));
    const update = jest.fn(() => ({ eq }));
    supabase.from.mockReturnValueOnce({ update });

    await actualVenue.updateVenue(5, { kota: '   ', kapasitas: '' });

    expect(update).toHaveBeenCalledWith({ kota: null, kapasitas: null });
  });

  test('storageService.deleteFile melewati URL eksternal, query-string spoof, dan menghapus URL Supabase asli (termasuk #hash)', async () => {
    await actualStorage.deleteFile('https://cdn.example.com/venues/external.jpg', 'venues');
    expect(supabase.__storageRemove).not.toHaveBeenCalled();

    await actualStorage.deleteFile(
      'https://evil.example.com/storage/v1/object/public/venues/venues/fake.png',
      'venues'
    );
    expect(supabase.__storageRemove).not.toHaveBeenCalled();

    await actualStorage.deleteFile(
      'http://localhost:54321/other?redirect=/storage/v1/object/public/venues/venues/victim.png',
      'venues'
    );
    expect(supabase.__storageRemove).not.toHaveBeenCalled();

    await actualStorage.deleteFile(`${SUPABASE_VENUE_IMG}?t=123#section`, 'venues');
    expect(supabase.__storageRemove).toHaveBeenCalledWith(['venues/old_photo.png']);
  });

  test('validator menolak kapasitas overflow INT4, boolean true, dan param :id bukan angka dengan 400', async () => {
    const overflowRes = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({
        venue_type_id: 1,
        nama_venue: 'Stadion',
        alamat: 'Jl. Test',
        kapasitas: 2147483648
      });
    expect(overflowRes.status).toBe(400);

    const boolRes = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({
        venue_type_id: 1,
        nama_venue: 'Stadion',
        alamat: 'Jl. Test',
        kapasitas: true
      });
    expect(boolRes.status).toBe(400);

    const badIdRes = await request(app).get('/api/venues/abc');
    expect(badIdRes.status).toBe(400);

    const badFilterRes = await request(app).get('/api/venues?venue_type_id=abc');
    expect(badFilterRes.status).toBe(400);

    const overflowIdRes = await request(app).get('/api/venues/99999999999999999999');
    expect(overflowIdRes.status).toBe(400);

    const hexCapRes = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({
        venue_type_id: 1,
        nama_venue: 'Stadion',
        alamat: 'Jl. Test',
        kapasitas: '0x10'
      });
    expect(hexCapRes.status).toBe(400);
  });

  test('PUT mengembalikan 404 & menghapus file baru bila venue terhapus bersamaan sebelum update selesai', async () => {
    Venue.getVenueById.mockResolvedValueOnce({
      id: 24,
      venue_type_id: 1,
      nama_venue: 'Venue Race',
      alamat: 'Senayan',
      gambar_url: SUPABASE_VENUE_IMG
    });
    Venue.updateVenue.mockResolvedValueOnce(null);

    const res = await request(app)
      .put('/api/venues/24')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .attach('gambar', VALID_PNG, { filename: 'race.png', contentType: 'image/png' });

    expect(res.status).toBe(404);
    expect(storageService.deleteFile).toHaveBeenCalledWith(
      'http://localhost:54321/storage/v1/object/public/venues/venues/new_upload.png',
      'venues'
    );
  });
});

describe('GET /api/venues/summary, join venue_types + active_event, search ID, & metadata gerbang/denah', () => {
  const actualVenue = jest.requireActual('../../models/venues.js');

  test('GET /api/venues/summary bersifat publik dan tidak tertangkap route /:id', async () => {
    Venue.getSummary.mockResolvedValueOnce({
      total_venues: 5,
      max_capacity: 77193,
      by_type: [
        { id: 1, nama_tipe: 'Stadion', deskripsi: 'Stadion besar', ikon: 'trophy', count: 2, sample_names: ['GBK', 'JIS'] }
      ],
      cities: ['Bandung', 'Jakarta Pusat']
    });

    const res = await request(app).get('/api/venues/summary');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.total_venues).toBe(5);
    expect(res.body.data.cities).toEqual(['Bandung', 'Jakarta Pusat']);
    expect(Venue.getVenueById).not.toHaveBeenCalled();
  });

  test('POST & PUT mendukung jumlah_gerbang, denah_url, dan layout_zones (JSON & multipart) serta menolak input invalid', async () => {
    const zones = [
      { name: 'VIP Centre', code: 'VIP', color: 'purple', capacity: 500, row: 1 },
      { name: 'Festival A', code: 'FESTA', color: 'emerald', capacity: 2000, row: 1 }
    ];
    Venue.createVenue.mockImplementationOnce(async (payload) => ({ id: 30, ...payload }));

    const okJson = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({
        venue_type_id: 1,
        nama_venue: 'GBK Utama',
        alamat: 'Senayan',
        jumlah_gerbang: 8,
        denah_url: 'https://cdn.example.com/gbk-map.webp',
        layout_zones: zones
      });
    expect(okJson.status).toBe(201);
    expect(Venue.createVenue).toHaveBeenCalledWith(
      expect.objectContaining({
        jumlah_gerbang: 8,
        denah_url: 'https://cdn.example.com/gbk-map.webp',
        layout_zones: zones
      })
    );

    const badDenah = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({
        venue_type_id: 1,
        nama_venue: 'GBK',
        alamat: 'Senayan',
        denah_url: 'javascript:alert(1)'
      });
    expect(badDenah.status).toBe(400);

    const badZones = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({
        venue_type_id: 1,
        nama_venue: 'GBK',
        alamat: 'Senayan',
        layout_zones: '{bukan-json-valid'
      });
    expect(badZones.status).toBe(400);

    const badGates = await request(app)
      .post('/api/venues')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({
        venue_type_id: 1,
        nama_venue: 'GBK',
        alamat: 'Senayan',
        jumlah_gerbang: 0
      });
    expect(badGates.status).toBe(400);
  });

  test('Venue.getVenues (model asli) mengembalikan venue_types, linked_event_count, active_event & cocokkan search ID', async () => {
    const queries = [];
    pool.query.mockImplementation(async (sql, params) => {
      queries.push({ sql, params });
      if (/SELECT COUNT\(\*\)::int AS total FROM venues/.test(sql)) {
        return { rows: [{ total: 1 }] };
      }
      return {
        rows: [
          {
            id: 12,
            venue_type_id: 1,
            nama_venue: 'Indonesia Arena',
            alamat: 'Senayan',
            kota: 'Jakarta Pusat',
            kapasitas: 16500,
            gambar_url: null,
            jumlah_gerbang: 8,
            denah_url: 'https://cdn.example.com/map.png',
            layout_zones: [{ name: 'VIP Centre' }],
            created_at: '2026-01-01T00:00:00Z',
            vt_id: 1,
            vt_nama_tipe: 'Indoor',
            vt_ikon: 'building-2',
            linked_event_count: 3,
            active_event_id: 99,
            active_event_nama: 'Coldplay Live',
            active_event_status: 'ongoing',
            active_event_waktu: '2026-12-20T19:00:00Z'
          }
        ]
      };
    });

    const result = await actualVenue.getVenues({ search: '12', page: 1, limit: 10 });

    expect(result.pagination).toEqual({
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
      total_pages: 1
    });
    expect(result.data[0]).toMatchObject({
      id: 12,
      jumlah_gerbang: 8,
      denah_url: 'https://cdn.example.com/map.png',
      layout_zones: [{ name: 'VIP Centre' }],
      venue_types: { id: 1, nama_tipe: 'Indoor', ikon: 'building-2' },
      linked_event_count: 3,
      active_event: {
        id: 99,
        nama_event: 'Coldplay Live',
        status: 'ongoing',
        waktu_event: '2026-12-20T19:00:00Z'
      }
    });
    expect(queries[0].sql).toMatch(/v\.id = \$2/);
    expect(queries[0].params).toContain(12);
  });

  test('Venue.getVenues otomatis fallback jika kolom migrasi 012 belum ada (42703)', async () => {
    let selectAttempts = 0;
    pool.query.mockImplementation(async (sql) => {
      if (/SELECT COUNT\(\*\)::int AS total FROM venues/.test(sql)) {
        return { rows: [{ total: 1 }] };
      }
      selectAttempts += 1;
      if (selectAttempts === 1) {
        const err = new Error('column v.jumlah_gerbang does not exist');
        err.code = '42703';
        throw err;
      }
      return {
        rows: [
          {
            id: 1,
            venue_type_id: 1,
            nama_venue: 'GBK',
            alamat: 'Senayan',
            kota: 'Jakarta',
            kapasitas: 70000,
            gambar_url: null,
            created_at: '2026-01-01T00:00:00Z',
            vt_id: 1,
            vt_nama_tipe: 'Stadion',
            vt_ikon: 'trophy',
            linked_event_count: 0,
            active_event_id: null
          }
        ]
      };
    });

    const result = await actualVenue.getVenues({ page: 1, limit: 10 });
    expect(selectAttempts).toBe(2);
    expect(result.data[0].jumlah_gerbang).toBeNull();
    expect(result.data[0].denah_url).toBeNull();
    expect(result.data[0].layout_zones).toBeNull();
    expect(result.data[0].venue_types).toEqual({ id: 1, nama_tipe: 'Stadion', ikon: 'trophy' });
  });

  test('Venue.getSummary (model asli) mengagregasi by_type, total_venues, max_capacity, dan cities', async () => {
    pool.query
      .mockResolvedValueOnce({
        rows: [
          { id: 1, nama_tipe: 'Stadion', deskripsi: null, ikon: 'trophy', count: 2, sample_names: ['GBK', 'JIS'] },
          { id: 2, nama_tipe: 'Indoor', deskripsi: null, ikon: 'building-2', count: 0, sample_names: [] }
        ]
      })
      .mockResolvedValueOnce({
        rows: [{ total_venues: 2, max_capacity: 77193 }]
      })
      .mockResolvedValueOnce({
        rows: [{ city: 'Bandung' }, { city: 'Jakarta Pusat' }]
      });

    const summary = await actualVenue.getSummary();
    expect(summary).toEqual({
      total_venues: 2,
      max_capacity: 77193,
      by_type: [
        { id: 1, nama_tipe: 'Stadion', deskripsi: null, ikon: 'trophy', count: 2, sample_names: ['GBK', 'JIS'] },
        { id: 2, nama_tipe: 'Indoor', deskripsi: null, ikon: 'building-2', count: 0, sample_names: [] }
      ],
      cities: ['Bandung', 'Jakarta Pusat']
    });
  });

  test('Venue.createVenue melempar 503 informatif jika field fasilitas diisi sebelum migrasi 012', async () => {
    const single = jest.fn().mockResolvedValue({
      data: null,
      error: { code: 'PGRST204', message: "Could not find the 'jumlah_gerbang' column of 'venues' in the schema cache" }
    });
    const select = jest.fn(() => ({ single }));
    const insert = jest.fn(() => ({ select }));
    supabase.from.mockReturnValueOnce({ insert });

    await expect(
      actualVenue.createVenue({
        venue_type_id: 1,
        nama_venue: 'GBK',
        alamat: 'Senayan',
        jumlah_gerbang: 8
      })
    ).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/012_venue_facility_metadata/) });
  });

  test('GET /api/venues menolak search > 200 karakter & PUT tidak menghapus file bila masih dipakai gambar_url/denah_url lainnya', async () => {
    const longSearchRes = await request(app).get(`/api/venues?search=${'a'.repeat(201)}`);
    expect(longSearchRes.status).toBe(400);

    Venue.getVenueById.mockResolvedValueOnce({
      id: 25,
      venue_type_id: 1,
      nama_venue: 'Shared Asset Venue',
      alamat: 'Senayan',
      gambar_url: SUPABASE_VENUE_IMG,
      denah_url: SUPABASE_VENUE_IMG
    });
    Venue.updateVenue.mockResolvedValueOnce({
      id: 25,
      gambar_url: SUPABASE_VENUE_IMG,
      denah_url: null
    });

    const clearDenahRes = await request(app)
      .put('/api/venues/25')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ denah_url: null });
    expect(clearDenahRes.status).toBe(200);
    expect(storageService.deleteFile).not.toHaveBeenCalled();
  });
});
