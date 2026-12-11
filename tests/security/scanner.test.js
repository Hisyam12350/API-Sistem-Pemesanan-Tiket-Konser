// Test: check-in atomik (eksploit #4b). pg Pool di-mock.
require('./_env');

jest.mock('../../config/db', () => ({ query: jest.fn() }));
jest.mock('../../models/userModel');
jest.mock('../../models/scannerAssignments', () => ({
  isAssigned: jest.fn(),
  listAssignedEvents: jest.fn(),
  listAllEventsForAdmin: jest.fn(),
  getEventGateSummary: jest.fn(),
  listScannersForEvent: jest.fn()
}));
const pool = require('../../config/db');
const userModel = require('../../models/userModel');
const ScannerAssignment = require('../../models/scannerAssignments');
const actualScannerAssignment = jest.requireActual('../../models/scannerAssignments');

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { JWT_SECRET, JWT_ISSUER, JWT_AUDIENCE } = require('../../config/jwt');
const scannerController = require('../../controllers/scannerController');
const scannerRoutes = require('../../routes/scannerRoutes');
const { CHECKIN_OPENS_HOURS_BEFORE, CHECKIN_CLOSES_HOURS_AFTER } = require('../../config/limits');

const app = express();
app.use(express.json());
app.post('/check-in', (req, res, next) => { req.user = { id: 7, role: 'Scanner' }; req.validated = req.body; next(); }, scannerController.checkIn);
app.post('/admin-check-in', (req, res, next) => { req.user = { id: 1, role: 'Admin' }; req.validated = req.body; next(); }, scannerController.checkIn);
app.get('/events/:eventId/scanned', (req, res, next) => {
  req.user = { id: 7, role: 'Scanner' };
  req.validated = { eventId: Number(req.params.eventId), page: 1, limit: 20 };
  next();
}, scannerController.getEventScannedTickets);
app.get('/assigned-events', (req, res, next) => {
  req.user = { id: 7, role: 'Scanner' };
  next();
}, scannerController.getAssignedEvents);
app.get('/admin/events/:eventId/assignments', (req, res, next) => {
  req.user = { id: 1, role: 'Admin' };
  req.validated = { eventId: Number(req.params.eventId) };
  next();
}, scannerController.getEventAssignments);

const ticketRow = (over = {}) => ({
  ticket_id: 1, kode_unik: 'TKT-1-1-ABC', status_tiket: 'active', scanned_at: null, scanned_by: null,
  seat_id: 1, nomor_kursi: 'A1', kategori_id: 1, category_id: 1, nama_kategori: 'VIP',
  event_id: 1, nama_event: 'Konser', waktu_event: new Date(Date.now() + 3600e3).toISOString(), event_status: 'upcoming', order_id: 5, status_order: 'paid',
  venue_id: null, ...over
});

beforeEach(() => {
  pool.query.mockReset();
  ScannerAssignment.isAssigned.mockReset().mockResolvedValue(true);
  ScannerAssignment.listAssignedEvents.mockReset().mockResolvedValue([]);
  ScannerAssignment.listAllEventsForAdmin.mockReset().mockResolvedValue([]);
  ScannerAssignment.getEventGateSummary.mockReset().mockResolvedValue(null);
  ScannerAssignment.listScannersForEvent.mockReset().mockResolvedValue({ event_id: 1, scanners: [] });
});

test('Scanner hanya menerima daftar event dari assignment miliknya', async () => {
  ScannerAssignment.listAssignedEvents.mockResolvedValue([{ id: 4, nama_event: 'Event assigned' }]);
  const res = await request(app).get('/assigned-events');
  expect(res.status).toBe(200);
  expect(res.body.data).toEqual([{ id: 4, nama_event: 'Event assigned' }]);
  expect(ScannerAssignment.listAssignedEvents).toHaveBeenCalledWith(7);
});

test('Admin dapat melihat Scanner yang ditugaskan pada event', async () => {
  const assignments = { event_id: 1, scanners: [{ scanner_id: 7, username: 'petugas', email: 'scanner@example.test' }] };
  ScannerAssignment.listScannersForEvent.mockResolvedValue(assignments);
  const res = await request(app).get('/admin/events/1/assignments');
  expect(res.status).toBe(200);
  expect(res.body.data).toEqual(assignments);
  expect(ScannerAssignment.listScannersForEvent).toHaveBeenCalledWith(1);
});

test('event yang tidak ada memberi 404 saat Admin melihat assignment', async () => {
  ScannerAssignment.listScannersForEvent.mockResolvedValue(null);
  const res = await request(app).get('/admin/events/999/assignments');
  expect(res.status).toBe(404);
});

test('Scanner tanpa assignment tidak dapat check-in event', async () => {
  ScannerAssignment.isAssigned.mockResolvedValue(false);
  const res = await request(app).post('/check-in').send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
  expect(res.status).toBe(403);
  expect(pool.query).not.toHaveBeenCalled();
});

test('Admin dapat check-in tanpa assignment event', async () => {
  pool.query
    .mockResolvedValueOnce({ rows: [ticketRow()] })
    .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 1, kode_unik: 'TKT-1-1-ABC', status_tiket: 'scanned', scanned_at: new Date().toISOString(), scanned_by: 1 }] });
  const res = await request(app).post('/admin-check-in').send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
  expect(res.status).toBe(200);
  expect(ScannerAssignment.isAssigned).not.toHaveBeenCalled();
});

test('Scanner tanpa assignment tidak dapat melihat rekap event', async () => {
  ScannerAssignment.isAssigned.mockResolvedValue(false);
  const res = await request(app).get('/events/1/scanned');
  expect(res.status).toBe(403);
  expect(pool.query).not.toHaveBeenCalled();
});

test('check-in sukses memakai UPDATE bersyarat status_tiket=\'active\'', async () => {
  pool.query
    .mockResolvedValueOnce({ rows: [ticketRow()] })
    .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 1, kode_unik: 'TKT-1-1-ABC', status_tiket: 'scanned', scanned_at: new Date().toISOString(), scanned_by: 7 }] });
  const res = await request(app).post('/check-in').send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
  expect(res.status).toBe(200);
  const updateSql = pool.query.mock.calls[1][0];
  expect(updateSql).toMatch(/WHERE id = \$1 AND status_tiket = 'active'/);
});

test('dua scanner bersamaan: yang kalah (0 baris) mendapat 409, BUKAN sukses ganda', async () => {
  // Kedua scanner sama-sama membaca status 'active' (SELECT), tapi UPDATE kedua tidak mengubah baris apa pun.
  pool.query
    .mockResolvedValueOnce({ rows: [ticketRow()] })
    .mockResolvedValueOnce({ rowCount: 0, rows: [] })
    .mockResolvedValueOnce({ rows: [{ status_tiket: 'scanned', scanned_at: '2026-11-12T10:00:00Z' }] });
  const res = await request(app).post('/check-in').send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
  expect(res.status).toBe(409);
  expect(res.body.message).toBe('Tiket sudah dipindai.');
  expect(res.body.scanned_at).toBe('2026-11-12T10:00:00Z');
});


const HOUR = 3600e3;
const scan = (body = { kode_unik: 'TKT-1-1-ABC', event_id: 1 }) => request(app).post('/check-in').send(body);

describe('Scanner: aturan check-in', () => {
  test('tiket event lain ditolak (scanner dikunci ke event yang dijaga)', async () => {
    pool.query.mockResolvedValueOnce({ rows: [ticketRow({ event_id: 2 })] });
    const res = await scan();
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/bukan untuk event/);
    expect(pool.query).toHaveBeenCalledTimes(1); // tidak sampai UPDATE
  });

  test.each(['pending', 'expired', 'cancelled'])('order berstatus %s -> ditolak', async (status_order) => {
    pool.query.mockResolvedValueOnce({ rows: [ticketRow({ status_order })] });
    const res = await scan();
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/lunas/);
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  test('UPDATE check-in juga memastikan order masih paid (tahan terhadap refund yang berbarengan)', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [ticketRow()] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 1, kode_unik: 'x', status_tiket: 'scanned', scanned_at: 'now', scanned_by: 7 }] });
    await scan();
    expect(pool.query.mock.calls[1][0]).toMatch(/status_order = 'paid'/);
  });

  test('check-in sebelum jendela dibuka -> 409', async () => {
    pool.query.mockResolvedValueOnce({ rows: [ticketRow({ waktu_event: new Date(Date.now() + 48 * HOUR).toISOString() })] });
    const res = await scan();
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/belum dibuka/);
  });

  test('check-in lama setelah acara (status event belum diubah) -> 409', async () => {
    pool.query.mockResolvedValueOnce({ rows: [ticketRow({ waktu_event: new Date(Date.now() - 48 * HOUR).toISOString() })] });
    const res = await scan();
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/ditutup/);
  });

  test('event completed -> 409', async () => {
    pool.query.mockResolvedValueOnce({ rows: [ticketRow({ event_status: 'completed' })] });
    expect((await scan()).status).toBe(409);
  });

  test('event_id tidak dikirim -> ditolak validator (400)', async () => {
    const { checkInSchema } = require('../../validators/scannerValidator');
    expect(checkInSchema.safeParse({ kode_unik: 'abc' }).success).toBe(false);
    expect(checkInSchema.safeParse({ kode_unik: 'abc', event_id: 'abc' }).success).toBe(false);
    expect(checkInSchema.safeParse({ kode_unik: 'abc', event_id: '3' }).data.event_id).toBe(3);
  });

  test('error DB tidak membocorkan pesan internal', async () => {
    pool.query.mockRejectedValueOnce(new Error('relation "tickets" does not exist'));
    const res = await scan();
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/relation|tickets/);
  });
});

describe('Scanner: parameter daftar tiket', () => {
  const {
    checkInSchema,
    pageQuerySchema,
    myScannedQuerySchema,
    eventParamSchema,
    assignmentParamsSchema,
    assignScannerSchema
  } = require('../../validators/scannerValidator');

  test('page/limit diberi batas & default; nilai ngawur ditolak', () => {
    expect(pageQuerySchema.parse({})).toEqual({ page: 1, limit: 20 });
    expect(pageQuerySchema.safeParse({ limit: '1000' }).success).toBe(false);
    expect(pageQuerySchema.safeParse({ page: '-1' }).success).toBe(false);
    expect(pageQuerySchema.safeParse({ page: 'abc' }).success).toBe(false);
    expect(eventParamSchema.safeParse({ eventId: "1; DROP TABLE tickets" }).success).toBe(false);
  });

  test('seluruh validator ID scanner menolak overflow INT4 (> 2147483647), boolean, desimal, & notasi eksponensial', () => {
    const badIds = ['abc', '0', '-1', '1.5', '1e3', '2147483648', 2147483648, true];
    for (const bad of badIds) {
      expect(checkInSchema.safeParse({ kode_unik: 'TKT-1', event_id: bad }).success).toBe(false);
      expect(eventParamSchema.safeParse({ eventId: bad }).success).toBe(false);
      expect(assignmentParamsSchema.safeParse({ eventId: bad, scannerId: 1 }).success).toBe(false);
      expect(assignmentParamsSchema.safeParse({ eventId: 1, scannerId: bad }).success).toBe(false);
      expect(assignScannerSchema.safeParse({ scanner_id: bad }).success).toBe(false);
      expect(myScannedQuerySchema.safeParse({ event_id: bad }).success).toBe(false);
    }

    // Batas atas valid INT4 (2147483647) & event_id kosong di query diterima
    expect(checkInSchema.safeParse({ kode_unik: 'TKT-1', event_id: '2147483647' }).data.event_id).toBe(2147483647);
    expect(eventParamSchema.safeParse({ eventId: '2147483647' }).data.eventId).toBe(2147483647);
    expect(myScannedQuerySchema.parse({ event_id: '' })).toEqual({ page: 1, limit: 20, event_id: undefined });
    expect(myScannedQuerySchema.parse({ event_id: '42', q: '  VIP  ' })).toEqual({
      page: 1,
      limit: 20,
      event_id: 42,
      q: 'VIP'
    });
  });
});

describe('Scanner Events API: enrichment, Admin Override, checkin_window, & filter scanned-tickets', () => {
  const routeApp = express();
  routeApp.use(express.json());
  routeApp.use('/api/scanner', scannerRoutes);

  const USERS = {
    1: { id: 1, username: 'sa', email: 'sa@x.com', role: 'SuperAdmin' },
    2: { id: 2, username: 'adm', email: 'adm@x.com', role: 'Admin' },
    3: { id: 3, username: 'cust', email: 'cust@x.com', role: 'Customer' },
    7: { id: 7, username: 'scan', email: 'scan@x.com', role: 'Scanner' }
  };

  const signToken = (id) =>
    jwt.sign({ id, role: USERS[id].role }, JWT_SECRET, {
      expiresIn: '5m',
      algorithm: 'HS256',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE
    });

  beforeEach(() => {
    userModel.findUserById.mockReset().mockImplementation(async (id) => USERS[Number(id)] || null);
  });

  test('GET /api/scanner/assigned-events mengembalikan checkin_window & server_time, mendukung Scanner + Admin Override, dan menolak Customer (403)', async () => {
    const sampleEvent = {
      id: 4,
      nama_event: 'Konser Akbar',
      waktu_event: '2026-12-20T12:00:00.000Z',
      status: 'upcoming',
      gate_label: 'Gate A',
      banner_url: 'https://cdn.example.com/banner.jpg',
      venues: { id: 10, nama_venue: 'GBK', alamat: 'Senayan', kota: 'Jakarta' },
      genres: { id: 2, nama_genre: 'Pop' },
      total_quota: 500,
      sold_tickets: 320,
      categories_count: 3,
      scanned_count: 45
    };
    ScannerAssignment.listAssignedEvents.mockResolvedValueOnce([sampleEvent]);
    ScannerAssignment.listAllEventsForAdmin.mockResolvedValue([{ ...sampleEvent, gate_label: null }]);

    // Customer -> 403
    const custRes = await request(routeApp)
      .get('/api/scanner/assigned-events')
      .set('Authorization', `Bearer ${signToken(3)}`);
    expect(custRes.status).toBe(403);

    // Scanner -> listAssignedEvents(7) + metadata checkin_window & server_time
    const scanRes = await request(routeApp)
      .get('/api/scanner/assigned-events')
      .set('Authorization', `Bearer ${signToken(7)}`);
    expect(scanRes.status).toBe(200);
    expect(ScannerAssignment.listAssignedEvents).toHaveBeenCalledWith(7);
    expect(ScannerAssignment.listAllEventsForAdmin).not.toHaveBeenCalled();
    expect(scanRes.body.data).toEqual([sampleEvent]);
    expect(scanRes.body.checkin_window).toEqual({
      opens_hours_before: CHECKIN_OPENS_HOURS_BEFORE,
      closes_hours_after: CHECKIN_CLOSES_HOURS_AFTER
    });
    expect(Number.isFinite(Date.parse(scanRes.body.server_time))).toBe(true);

    // Admin & SuperAdmin -> Mode Admin Override (listAllEventsForAdmin)
    for (const actorId of [2, 1]) {
      const admRes = await request(routeApp)
        .get('/api/scanner/assigned-events')
        .set('Authorization', `Bearer ${signToken(actorId)}`);
      expect(admRes.status).toBe(200);
      expect(admRes.body.data[0].gate_label).toBeNull();
      expect(admRes.body.checkin_window.opens_hours_before).toBe(CHECKIN_OPENS_HOURS_BEFORE);
    }
    expect(ScannerAssignment.listAllEventsForAdmin).toHaveBeenCalledTimes(2);
  });

  test('unit test SQL asli ScannerAssignment.listAssignedEvents (termasuk fallback 42703) & listAllEventsForAdmin', async () => {
    const rawPgRow = {
      id: '12',
      nama_event: 'Festival Indie',
      waktu_event: '2026-12-25T13:00:00.000Z',
      status: 'upcoming',
      banner_url: 'https://cdn.example.com/b.png',
      lokasi: 'Jakarta',
      detail_lokasi: 'Hall A',
      venue_id: '5',
      genre_id: '3',
      gate_label: 'Gate VIP',
      venue_nama: 'JIExpo',
      venue_alamat: 'Kemayoran',
      venue_kota: 'Jakarta Pusat',
      genre_nama: 'Indie',
      total_quota: '200',
      sold_tickets: '150',
      categories_count: '2',
      scanned_count: '80'
    };

    // 1) listAssignedEvents normal
    pool.query.mockResolvedValueOnce({ rows: [rawPgRow] });
    const assigned = await actualScannerAssignment.listAssignedEvents(7);
    expect(pool.query).toHaveBeenCalledTimes(1);
    const [sql1, params1] = pool.query.mock.calls[0];
    expect(sql1).toMatch(/LEFT JOIN venues/i);
    expect(sql1).toMatch(/LEFT JOIN genres/i);
    expect(sql1).toMatch(/LEFT JOIN LATERAL/i);
    expect(sql1).toContain('WHERE sea.scanner_id = $1');
    expect(params1).toEqual([7]);
    expect(assigned[0]).toEqual({
      id: 12,
      nama_event: 'Festival Indie',
      waktu_event: '2026-12-25T13:00:00.000Z',
      status: 'upcoming',
      gate_label: 'Gate VIP',
      banner_url: 'https://cdn.example.com/b.png',
      lokasi: 'Jakarta',
      detail_lokasi: 'Hall A',
      venue_id: 5,
      genre_id: 3,
      venues: { id: 5, nama_venue: 'JIExpo', alamat: 'Kemayoran', kota: 'Jakarta Pusat' },
      genres: { id: 3, nama_genre: 'Indie' },
      total_quota: 200,
      sold_tickets: 150,
      categories_count: 2,
      scanned_count: 80
    });

    // 2) Fallback 42703 bila kolom gate_label belum ada
    pool.query.mockReset();
    pool.query
      .mockRejectedValueOnce(Object.assign(new Error('column sea.gate_label does not exist'), { code: '42703' }))
      .mockResolvedValueOnce({ rows: [{ ...rawPgRow, gate_label: null }] });
    const fallbackRows = await actualScannerAssignment.listAssignedEvents(7);
    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(pool.query.mock.calls[1][0]).toContain('NULL::varchar AS gate_label');
    expect(fallbackRows[0].gate_label).toBeNull();

    // 3) listAllEventsForAdmin (tanpa filter scanner_event_assignments)
    pool.query.mockReset();
    pool.query.mockResolvedValueOnce({ rows: [{ ...rawPgRow, gate_label: null, venue_id: null, genre_id: null }] });
    const allEvents = await actualScannerAssignment.listAllEventsForAdmin();
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][0]).not.toContain('scanner_event_assignments');
    expect(allEvents[0].venues).toBeNull();
    expect(allEvents[0].genres).toBeNull();
  });

  test('GET /api/scanner/scanned-tickets mendukung ?event_id=, ?q= (escape wildcard), mengembalikan buyer_name tanpa email, dan menolak input invalid 400', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ total: 1 }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 99,
            kode_unik: 'TKT-100%_VIP',
            status_tiket: 'scanned',
            scanned_at: '2026-12-10T10:00:00.000Z',
            scanned_by: 7,
            buyer_name: 'budi_santoso',
            seat_id: 11,
            nomor_kursi: 'A-01',
            kategori_id: 3,
            nama_kategori: 'VIP',
            event_id: 5,
            nama_event: 'Konser Rock',
            waktu_event: '2026-12-10T12:00:00.000Z'
          }
        ]
      });

    const res = await request(routeApp)
      .get('/api/scanner/scanned-tickets?event_id=5&q=100%25_VIP&page=1&limit=10')
      .set('Authorization', `Bearer ${signToken(7)}`);

    expect(res.status).toBe(200);
    expect(ScannerAssignment.isAssigned).not.toHaveBeenCalled();
    const [countSql, countParams] = pool.query.mock.calls[0];
    expect(countSql).toContain('e.id = $2');
    expect(countSql).toContain("ESCAPE '\\'");
    expect(countParams).toEqual([7, 5, '%100\\%\\_VIP%']);
    expect(res.body.data[0].buyer_name).toBe('budi_santoso');
    expect(res.body.data[0].buyer).toEqual({ username: 'budi_santoso' });
    expect(JSON.stringify(res.body.data[0])).not.toMatch(/email/i);
    expect(res.body.pagination).toEqual({ page: 1, limit: 10, total: 1, totalPages: 1 });

    // Input invalid -> 400 tanpa menyentuh DB
    pool.query.mockClear();
    expect(
      (await request(routeApp).get('/api/scanner/scanned-tickets?event_id=2147483648').set('Authorization', `Bearer ${signToken(7)}`)).status
    ).toBe(400);
    expect(
      (await request(routeApp).get(`/api/scanner/scanned-tickets?q=${'x'.repeat(101)}`).set('Authorization', `Bearer ${signToken(7)}`)).status
    ).toBe(400);
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('POST /api/scanner/check-in (200 OK): menyertakan buyer_name, buyer, & scanned_by_name tanpa membocorkan email', async () => {
    pool.query
      .mockResolvedValueOnce({
        rows: [ticketRow({ ticket_id: '10', seat_id: '22', category_id: '3', event_id: '1', buyer_name: 'siti_rahma' })]
      })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ id: '10', kode_unik: 'TKT-1-1-ABC', status_tiket: 'scanned', scanned_at: '2026-12-10T11:00:00.000Z', scanned_by: '7', scanned_by_name: 'scan' }]
      });

    const res = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });

    expect(res.status).toBe(200);
    const [selectSql] = pool.query.mock.calls[0];
    const [updateSql] = pool.query.mock.calls[1];
    expect(selectSql).toMatch(/LEFT JOIN users buyer ON buyer\.id = o\.cutsomer_id/i);
    expect(selectSql).toMatch(/LEFT JOIN users scanner ON scanner\.id = t\.scanned_by/i);
    expect(updateSql).toMatch(/AS scanned_by_name/i);
    expect(res.body.ticket).toEqual({
      id: 10,
      kode_unik: 'TKT-1-1-ABC',
      status_tiket: 'scanned',
      scanned_at: '2026-12-10T11:00:00.000Z',
      scanned_by: 7,
      scanned_by_name: 'scan',
      buyer_name: 'siti_rahma',
      buyer: { username: 'siti_rahma' },
      seat: { id: 22, nomor_kursi: 'A1' },
      category: { id: 3, nama_kategori: 'VIP' }
    });
    expect(JSON.stringify(res.body)).not.toMatch(/email/i);
  });

  test('POST /api/scanner/check-in (409 Double Entry jalur utama): mengembalikan scanned_at, scanned_by, scanned_by_name, & ticket lengkap dalam 1 query', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [
        ticketRow({
          ticket_id: '15',
          status_tiket: 'scanned',
          scanned_at: '2026-12-10T10:30:00.000Z',
          scanned_by: '9',
          scanned_by_name: 'petugas_gate_a',
          buyer_name: 'andi_wijaya'
        })
      ]
    });

    const res = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });

    expect(res.status).toBe(409);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(res.body).toEqual({
      success: false,
      reason: 'already_scanned',
      message: 'Tiket sudah dipindai.',
      scanned_at: '2026-12-10T10:30:00.000Z',
      scanned_by: 9,
      scanned_by_name: 'petugas_gate_a',
      ticket: {
        id: 15,
        kode_unik: 'TKT-1-1-ABC',
        status_tiket: 'scanned',
        scanned_at: '2026-12-10T10:30:00.000Z',
        scanned_by: 9,
        scanned_by_name: 'petugas_gate_a',
        buyer_name: 'andi_wijaya',
        buyer: { username: 'andi_wijaya' },
        seat: { id: 1, nomor_kursi: 'A1' },
        category: { id: 1, nama_kategori: 'VIP' }
      }
    });
  });

  test('POST /api/scanner/check-in (409 tiket cancelled jalur utama): scanned_at/scanned_by null & info ticket tetap dikirim', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [
        ticketRow({
          status_tiket: 'cancelled',
          scanned_at: '2026-12-10T09:00:00.000Z',
          scanned_by: 9,
          scanned_by_name: 'petugas_lama',
          buyer_name: 'budi'
        })
      ]
    });

    const res = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Tiket sudah tidak aktif.');
    expect(res.body.scanned_at).toBeNull();
    expect(res.body.scanned_by).toBeNull();
    expect(res.body.scanned_by_name).toBeNull();
    expect(res.body.ticket.status_tiket).toBe('cancelled');
    expect(res.body.ticket.buyer_name).toBe('budi');
  });

  test('POST /api/scanner/check-in (409 Double Entry race-condition): menyertakan scanned_at, scanned_by, scanned_by_name, & ticket konsisten', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [ticketRow({ buyer_name: 'dewi_lestari' })] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({
        rows: [
          {
            status_tiket: 'scanned',
            scanned_at: '2026-12-10T11:15:00.000Z',
            scanned_by: '8',
            scanned_by_name: 'petugas_gate_b',
            has_pending_refund: false
          }
        ]
      });

    const res = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Tiket sudah dipindai.');
    expect(res.body.scanned_at).toBe('2026-12-10T11:15:00.000Z');
    expect(res.body.scanned_by).toBe(8);
    expect(res.body.scanned_by_name).toBe('petugas_gate_b');
    expect(res.body.ticket).toMatchObject({
      id: 1,
      status_tiket: 'scanned',
      scanned_at: '2026-12-10T11:15:00.000Z',
      scanned_by: 8,
      scanned_by_name: 'petugas_gate_b',
      buyer_name: 'dewi_lestari',
      buyer: { username: 'dewi_lestari' }
    });
  });

  test('scannerLimiter (per req.user.id): kuota petugas A habis (429) dari 1 IP BFF TIDAK memblokir petugas B (200)', async () => {
    const { createLimiter, userOrIpKeyGenerator, parsePositiveIntEnv } = require('../../middleware/rateLimiter');

    const testLimiter = createLimiter('scanner-test-per-user', {
      windowMs: 60 * 1000,
      limit: 2,
      keyGenerator: userOrIpKeyGenerator,
      message: 'Terlalu banyak percobaan scan, coba lagi sebentar'
    });

    const limitApp = express();
    limitApp.post(
      '/scan',
      (req, res, next) => {
        const uid = req.headers['x-test-user-id'];
        if (uid) req.user = { id: Number(uid), role: 'Scanner' };
        next();
      },
      testLimiter,
      (req, res) => res.status(200).json({ ok: true, uid: req.user ? req.user.id : null })
    );

    // Petugas A (id 7): 2 request sukses, ke-3 -> 429
    expect((await request(limitApp).post('/scan').set('x-test-user-id', '7')).status).toBe(200);
    expect((await request(limitApp).post('/scan').set('x-test-user-id', '7')).status).toBe(200);
    const blockedA = await request(limitApp).post('/scan').set('x-test-user-id', '7');
    expect(blockedA.status).toBe(429);
    expect(blockedA.body.success).toBe(false);

    // Petugas B (id 8) dari IP lokal yang SAMA: tetap dapat kuota penuh (200)
    expect((await request(limitApp).post('/scan').set('x-test-user-id', '8')).status).toBe(200);
    expect((await request(limitApp).post('/scan').set('x-test-user-id', '8')).status).toBe(200);
    expect((await request(limitApp).post('/scan').set('x-test-user-id', '8')).status).toBe(429);

    // Fallback tanpa req.user (IPv4 & IPv6) bekerja tanpa error validasi express-rate-limit v8
    expect(userOrIpKeyGenerator({ user: { id: 7 }, ip: '127.0.0.1' })).toBe('user:7');
    expect(userOrIpKeyGenerator({ ip: '127.0.0.1' })).toBe('ip:127.0.0.1');
    expect(userOrIpKeyGenerator({ ip: '2001:db8::1' })).toMatch(/^ip:/);
    expect((await request(limitApp).post('/scan')).status).toBe(200);

    // Parser env RATE_LIMIT_SCANNER_MAX (valid vs invalid/overflow -> fallback 60)
    const prev = process.env.RATE_LIMIT_SCANNER_MAX;
    try {
      delete process.env.RATE_LIMIT_SCANNER_MAX;
      expect(parsePositiveIntEnv('RATE_LIMIT_SCANNER_MAX', 60, { min: 1, max: 600 })).toBe(60);
      process.env.RATE_LIMIT_SCANNER_MAX = '120';
      expect(parsePositiveIntEnv('RATE_LIMIT_SCANNER_MAX', 60, { min: 1, max: 600 })).toBe(120);
      for (const bad of ['', 'abc', '60abc', '0', '-10', '60.5', '9999']) {
        process.env.RATE_LIMIT_SCANNER_MAX = bad;
        expect(parsePositiveIntEnv('RATE_LIMIT_SCANNER_MAX', 60, { min: 1, max: 600 })).toBe(60);
      }
    } finally {
      if (prev === undefined) delete process.env.RATE_LIMIT_SCANNER_MAX;
      else process.env.RATE_LIMIT_SCANNER_MAX = prev;
    }
  });

  test('GET /api/scanner/events/:eventId/summary: otorisasi, validasi INT4, Admin Override, 404, & metadata checkin_window', async () => {
    const sampleSummary = {
      event: {
        id: 5,
        nama_event: 'Konser Akbar',
        waktu_event: '2026-12-20T12:00:00.000Z',
        status: 'upcoming',
        gate_label: 'Gate A',
        total_quota: 300,
        sold_tickets: 180,
        categories_count: 2,
        scanned_count: 95
      },
      categories: [
        {
          id: 1,
          event_id: 5,
          nama_kategori: 'VIP',
          harga: 1500000,
          kuota_total: 100,
          kuota_tersedia: 20,
          sold_tickets: 80,
          active_tickets: 30,
          scanned_count: 50,
          tipe_kursi: 'numbered',
          deskripsi_gate: 'Gate A'
        }
      ],
      my_scanned_count: 25
    };

    // Customer -> 403
    expect(
      (await request(routeApp).get('/api/scanner/events/5/summary').set('Authorization', `Bearer ${signToken(3)}`)).status
    ).toBe(403);

    // Invalid eventId -> 400 tanpa menyentuh DB
    expect(
      (await request(routeApp).get('/api/scanner/events/abc/summary').set('Authorization', `Bearer ${signToken(7)}`)).status
    ).toBe(400);
    expect(
      (await request(routeApp).get('/api/scanner/events/2147483648/summary').set('Authorization', `Bearer ${signToken(7)}`)).status
    ).toBe(400);

    // Scanner tidak ditugaskan -> 403 tanpa memanggil getEventGateSummary
    ScannerAssignment.isAssigned.mockResolvedValueOnce(false);
    const unassignedRes = await request(routeApp)
      .get('/api/scanner/events/5/summary')
      .set('Authorization', `Bearer ${signToken(7)}`);
    expect(unassignedRes.status).toBe(403);
    expect(ScannerAssignment.getEventGateSummary).not.toHaveBeenCalled();

    // Scanner tertugas -> 200 dengan event + categories + my_scanned_count + checkin_window + server_time
    ScannerAssignment.isAssigned.mockResolvedValueOnce(true);
    ScannerAssignment.getEventGateSummary.mockResolvedValueOnce(sampleSummary);
    const scanRes = await request(routeApp)
      .get('/api/scanner/events/5/summary')
      .set('Authorization', `Bearer ${signToken(7)}`);
    expect(scanRes.status).toBe(200);
    expect(ScannerAssignment.getEventGateSummary).toHaveBeenCalledWith(5, 7, { isAdminOverride: false });
    expect(scanRes.body.data).toEqual(sampleSummary);
    expect(scanRes.body.checkin_window).toEqual({
      opens_hours_before: CHECKIN_OPENS_HOURS_BEFORE,
      closes_hours_after: CHECKIN_CLOSES_HOURS_AFTER
    });
    expect(Number.isFinite(Date.parse(scanRes.body.server_time))).toBe(true);

    // Admin Override -> tidak panggil isAssigned; null -> 404
    ScannerAssignment.isAssigned.mockClear();
    ScannerAssignment.getEventGateSummary.mockResolvedValueOnce(null);
    const notFoundRes = await request(routeApp)
      .get('/api/scanner/events/999/summary')
      .set('Authorization', `Bearer ${signToken(2)}`);
    expect(notFoundRes.status).toBe(404);
    expect(ScannerAssignment.isAssigned).not.toHaveBeenCalled();
    expect(ScannerAssignment.getEventGateSummary).toHaveBeenCalledWith(999, 2, { isAdminOverride: true });
  });

  test('unit test SQL asli ScannerAssignment.getEventGateSummary(): breakdown kategori, konsistensi total, & fallback 42703', async () => {
    const rawEvent = {
      id: '5',
      nama_event: 'Konser Akbar',
      waktu_event: '2026-12-20T12:00:00.000Z',
      status: 'ongoing',
      banner_url: 'https://cdn.example.com/b.jpg',
      lokasi: 'Jakarta',
      detail_lokasi: 'GBK',
      venue_id: '10',
      genre_id: '2',
      gate_label: 'Gate VIP',
      venue_nama: 'GBK',
      venue_alamat: 'Senayan',
      venue_kota: 'Jakarta',
      genre_nama: 'Pop'
    };
    const rawCategories = [
      {
        id: '1',
        event_id: '5',
        nama_kategori: 'VIP',
        harga: '1500000',
        kuota_total: '100',
        kuota_tersedia: '20',
        tipe_kursi: 'numbered',
        deskripsi_gate: 'Gate A - VIP',
        sold_tickets: '80',
        active_tickets: '35',
        scanned_count: '45'
      },
      {
        id: '2',
        event_id: '5',
        nama_kategori: 'Festival',
        harga: '500000',
        kuota_total: '200',
        kuota_tersedia: '50',
        tipe_kursi: 'standing',
        deskripsi_gate: '   ',
        sold_tickets: '150',
        active_tickets: '100',
        scanned_count: '50'
      }
    ];

    // 1) Jalur normal Scanner
    pool.query
      .mockResolvedValueOnce({ rows: [rawEvent] })
      .mockResolvedValueOnce({ rows: rawCategories })
      .mockResolvedValueOnce({ rows: [{ my_scanned_count: '18' }] });

    const summary = await actualScannerAssignment.getEventGateSummary(5, 7, { isAdminOverride: false });
    expect(pool.query).toHaveBeenCalledTimes(3);
    expect(summary.event).toMatchObject({
      id: 5,
      gate_label: 'Gate VIP',
      total_quota: 300,
      sold_tickets: 230,
      categories_count: 2,
      scanned_count: 95
    });
    expect(summary.categories).toEqual([
      {
        id: 1,
        event_id: 5,
        nama_kategori: 'VIP',
        harga: 1500000,
        kuota_total: 100,
        kuota_tersedia: 20,
        sold_tickets: 80,
        active_tickets: 35,
        scanned_count: 45,
        tipe_kursi: 'numbered',
        deskripsi_gate: 'Gate A - VIP'
      },
      {
        id: 2,
        event_id: 5,
        nama_kategori: 'Festival',
        harga: 500000,
        kuota_total: 200,
        kuota_tersedia: 50,
        sold_tickets: 150,
        active_tickets: 100,
        scanned_count: 50,
        tipe_kursi: 'standing',
        deskripsi_gate: null
      }
    ]);
    expect(summary.my_scanned_count).toBe(18);

    // 2) Fallback 42703 bila gate_label & tipe_kursi/deskripsi_gate belum ada
    pool.query.mockReset();
    pool.query
      .mockRejectedValueOnce(Object.assign(new Error('column sea.gate_label does not exist'), { code: '42703' }))
      .mockResolvedValueOnce({ rows: [{ ...rawEvent, gate_label: null }] })
      .mockRejectedValueOnce(Object.assign(new Error('column tc.tipe_kursi does not exist'), { code: '42703' }))
      .mockResolvedValueOnce({ rows: [{ my_scanned_count: '0' }] })
      .mockResolvedValueOnce({ rows: [{ ...rawCategories[0], tipe_kursi: 'numbered', deskripsi_gate: null }] });

    const fallbackSummary = await actualScannerAssignment.getEventGateSummary(5, 7, { isAdminOverride: false });
    expect(fallbackSummary.event.gate_label).toBeNull();
    expect(fallbackSummary.categories[0].tipe_kursi).toBe('numbered');
    expect(fallbackSummary.categories[0].deskripsi_gate).toBeNull();

    // 3) Event tidak ditemukan -> null
    pool.query.mockReset();
    pool.query.mockResolvedValueOnce({ rows: [] });
    expect(await actualScannerAssignment.getEventGateSummary(999, 2, { isAdminOverride: true })).toBeNull();
  });

  test('POST /api/scanner/check-in (409 non-duplikat): menyertakan reason, ticket, & konteks (salah event, belum lunas, pending refund, jendela/status)', async () => {
    // 1) Salah event -> wrong_event + ticket_event_id/name/time + ticket
    pool.query.mockResolvedValueOnce({
      rows: [
        ticketRow({
          event_id: '2',
          nama_event: 'Konser Lain',
          waktu_event: '2026-12-25T13:00:00.000Z',
          buyer_name: 'rina_sari'
        })
      ]
    });
    const wrongEv = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
    expect(wrongEv.status).toBe(409);
    expect(wrongEv.body).toMatchObject({
      success: false,
      reason: 'wrong_event',
      ticket_event_id: 2,
      ticket_event_name: 'Konser Lain',
      ticket_event_time: '2026-12-25T13:00:00.000Z',
      ticket: {
        id: 1,
        kode_unik: 'TKT-1-1-ABC',
        buyer_name: 'rina_sari',
        seat: { id: 1, nomor_kursi: 'A1' },
        category: { id: 1, nama_kategori: 'VIP' }
      }
    });

    // 2) Order belum lunas -> order_not_paid + order_status + ticket
    pool.query.mockResolvedValueOnce({
      rows: [ticketRow({ status_order: 'pending', buyer_name: 'joko' })]
    });
    const unpaid = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
    expect(unpaid.status).toBe(409);
    expect(unpaid.body.reason).toBe('order_not_paid');
    expect(unpaid.body.order_status).toBe('pending');
    expect(unpaid.body.ticket.buyer_name).toBe('joko');

    // 3) Pending refund jalur utama -> pending_refund + ticket
    pool.query.mockResolvedValueOnce({
      rows: [ticketRow({ has_pending_refund: true, buyer_name: 'dina' })]
    });
    const pendingRef = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
    expect(pendingRef.status).toBe(409);
    expect(pendingRef.body.reason).toBe('pending_refund');
    expect(pendingRef.body.ticket.buyer_name).toBe('dina');

    // 4) Pending refund jalur race-condition -> pending_refund + ticket
    pool.query
      .mockResolvedValueOnce({ rows: [ticketRow({ buyer_name: 'dina_race' })] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rows: [{ status_tiket: 'active', has_pending_refund: true }] });
    const pendingRace = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
    expect(pendingRace.status).toBe(409);
    expect(pendingRace.body.reason).toBe('pending_refund');
    expect(pendingRace.body.ticket.buyer_name).toBe('dina_race');

    // 5) Event completed, window_not_open, & window_closed -> masing-masing menyertakan reason & ticket
    pool.query.mockResolvedValueOnce({ rows: [ticketRow({ event_status: 'completed', buyer_name: 'a' })] });
    const completed = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
    expect(completed.body.reason).toBe('event_not_open');
    expect(completed.body.ticket.buyer_name).toBe('a');

    pool.query.mockResolvedValueOnce({ rows: [ticketRow({ waktu_event: new Date(Date.now() + 48 * HOUR).toISOString(), buyer_name: 'b' })] });
    const early = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
    expect(early.body.reason).toBe('window_not_open');
    expect(early.body.ticket.buyer_name).toBe('b');

    pool.query.mockResolvedValueOnce({ rows: [ticketRow({ waktu_event: new Date(Date.now() - 48 * HOUR).toISOString(), buyer_name: 'c' })] });
    const late = await request(routeApp)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(7)}`)
      .send({ kode_unik: 'TKT-1-1-ABC', event_id: 1 });
    expect(late.body.reason).toBe('window_closed');
    expect(late.body.ticket.buyer_name).toBe('c');
  });

  test('GET /api/scanner/scanned-tickets?format=csv: ekspor CSV dengan filter, proteksi CSV injection, & tolak format invalid (400)', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [
        {
          id: 99,
          kode_unik: 'TKT-CSV-1',
          nama_event: 'Konser "Rock", 2026',
          buyer_name: '=SUM(A1:A2)',
          nama_kategori: 'VIP',
          nomor_kursi: 'A-01',
          scanned_at: '2026-12-10T10:00:00.000Z'
        }
      ]
    });

    const res = await request(routeApp)
      .get('/api/scanner/scanned-tickets?event_id=5&q=VIP&format=csv')
      .set('Authorization', `Bearer ${signToken(7)}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/i);
    expect(res.headers['content-disposition']).toContain('filename="my-scanned-tickets-event-5.csv"');
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][1]).toEqual([7, 5, '%VIP%']);
    const lines = res.text.split('\n');
    expect(lines[0]).toBe('Ticket ID,Kode Unik,Event,Nama Pembeli,Kategori,Nomor Kursi,Waktu Check-In');
    expect(lines[1]).toContain('99,TKT-CSV-1,"Konser ""Rock"", 2026",\'=SUM(A1:A2),VIP,A-01,2026-12-10T10:00:00.000Z');

    // Tanpa event_id -> filename default my-scanned-tickets.csv
    pool.query.mockResolvedValueOnce({ rows: [] });
    const allCsv = await request(routeApp)
      .get('/api/scanner/scanned-tickets?format=csv')
      .set('Authorization', `Bearer ${signToken(7)}`);
    expect(allCsv.status).toBe(200);
    expect(allCsv.headers['content-disposition']).toContain('filename="my-scanned-tickets.csv"');

    // Format invalid -> 400 tanpa menyentuh DB
    pool.query.mockClear();
    const badFmt = await request(routeApp)
      .get('/api/scanner/scanned-tickets?format=xml')
      .set('Authorization', `Bearer ${signToken(7)}`);
    expect(badFmt.status).toBe(400);
    expect(pool.query).not.toHaveBeenCalled();
  });
});
