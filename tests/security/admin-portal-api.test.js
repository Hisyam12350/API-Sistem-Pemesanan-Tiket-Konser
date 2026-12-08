// Test: fitur prioritas tinggi Portal Admin (DELETE seats, admin bulk unlock, scanned buyer_name/?q=/csv,
// mark-refunded, ticketCategory tipe_kursi/deskripsi_gate, uploadLimiter skip JSON, filters orders/events/users).
require('./_env');
process.env.DATABASE_URL = 'postgres://u:p@127.0.0.1:1/db';
process.env.NODE_ENV = 'test';

jest.mock('../../config/db', () => ({ query: jest.fn(), connect: jest.fn(), on: jest.fn(), end: jest.fn() }));
jest.mock('../../models/userModel');
jest.mock('../../models/seats.js');
jest.mock('../../models/payments.js');
jest.mock('../../models/orders.js');
jest.mock('../../models/events.js');
jest.mock('../../models/scannerAssignments', () => ({
  isAssigned: jest.fn(),
  listAssignedEvents: jest.fn(),
  listScannersForEvent: jest.fn(),
  assign: jest.fn(),
  unassign: jest.fn()
}));

const jwt = require('jsonwebtoken');
const request = require('supertest');
const pool = require('../../config/db');
const userModel = require('../../models/userModel');
const Seat = require('../../models/seats.js');
const Payment = require('../../models/payments.js');
const Order = require('../../models/orders.js');
const Event = require('../../models/events.js');
const ScannerAssignment = require('../../models/scannerAssignments');
const { JWT_SECRET, JWT_ISSUER, JWT_AUDIENCE } = require('../../config/jwt');
const { createTicketCategorySchema, updateTicketCategorySchema } = require('../../validators/ticketCategoryValidator');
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
  2: { id: 2, email: 'cust@x.test', role: 'Customer', username: 'Cust' },
  3: { id: 3, email: 'scan@x.test', role: 'Scanner', username: 'Scan' }
};

beforeEach(() => {
  jest.clearAllMocks();
  userModel.findUserById.mockImplementation(async (id) => USERS[Number(id)] || null);
  ScannerAssignment.isAssigned.mockResolvedValue(true);
});

describe('Ticket Categories validator (tipe_kursi & deskripsi_gate)', () => {
  test('default tipe_kursi = numbered, menerima standing & deskripsi_gate', () => {
    const def = createTicketCategorySchema.parse({
      event_id: 1,
      nama_kategori: 'VIP',
      harga: 500000,
      kuota_total: 100
    });
    expect(def.tipe_kursi).toBe('numbered');

    const standing = createTicketCategorySchema.parse({
      event_id: 1,
      nama_kategori: 'Festival',
      harga: 300000,
      kuota_total: 200,
      tipe_kursi: 'standing',
      deskripsi_gate: 'Masuk lewat Gate B Utara'
    });
    expect(standing.tipe_kursi).toBe('standing');
    expect(standing.deskripsi_gate).toBe('Masuk lewat Gate B Utara');

    expect(
      updateTicketCategorySchema.safeParse({ tipe_kursi: 'invalid_type' }).success
    ).toBe(false);
  });
});

describe('Manajemen Kursi: DELETE seats & Admin bulk unlock', () => {
  test('DELETE /api/seats/:id — Admin bisa hapus kursi available; 409 bila sedang dipakai; 404 bila tidak ada', async () => {
    Seat.deleteSeatById.mockResolvedValueOnce({
      outcome: 'deleted',
      seat: { id: 10, kategori_id: 1, nomor_kursi: 'A10', status_kursi: 'available' }
    });
    const okRes = await request(app)
      .delete('/api/seats/10')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.nomor_kursi).toBe('A10');

    Seat.deleteSeatById.mockResolvedValueOnce({ outcome: 'in_use' });
    const busyRes = await request(app)
      .delete('/api/seats/11')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(busyRes.status).toBe(409);

    Seat.deleteSeatById.mockResolvedValueOnce({ outcome: 'not_found' });
    const missingRes = await request(app)
      .delete('/api/seats/999')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(missingRes.status).toBe(404);
  });

  test('DELETE /api/seats (bulk) — Customer ditolak 403; Admin dapat hapus massal dengan daftar skipped', async () => {
    const custRes = await request(app)
      .delete('/api/seats')
      .set('Authorization', `Bearer ${signToken(2)}`)
      .send({ seat_ids: [1, 2] });
    expect(custRes.status).toBe(403);

    Seat.deleteSeatsBulk.mockResolvedValueOnce([{ id: 1, nomor_kursi: 'A1' }]);
    const adminRes = await request(app)
      .delete('/api/seats')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ seat_ids: [1, 2] });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data.deleted).toHaveLength(1);
    expect(adminRes.body.data.skipped).toEqual([2]);
  });

  test('POST /api/seats/unlock — Admin boleh > 6 kursi, Customer tetap ditolak > 6 kursi', async () => {
    const tenSeats = Array.from({ length: 10 }, (_, i) => i + 1);

    const custRes = await request(app)
      .post('/api/seats/unlock')
      .set('Authorization', `Bearer ${signToken(2)}`)
      .send({ seat_ids: tenSeats });
    expect(custRes.status).toBe(400);

    Seat.unlockSeats.mockResolvedValueOnce(tenSeats.map((id) => ({ id })));
    const adminRes = await request(app)
      .post('/api/seats/unlock')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ seat_ids: tenSeats });
    expect(adminRes.status).toBe(200);
    expect(Seat.unlockSeats).toHaveBeenCalledWith(tenSeats, null);
  });
});

describe('Scanner & Check-In: buyer_name, ?q=, ?format=csv, & gate_label', () => {
  test('GET /api/scanner/events/:eventId/scanned menyertakan buyer_name dan meneruskan filter ?q=', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ total: 1 }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 50,
            kode_unik: 'TKT-1-1-XYZ',
            status_tiket: 'scanned',
            scanned_at: '2026-12-08T10:00:00Z',
            scanned_by: 3,
            username: 'Scan',
            buyer_name: 'Budi Pembeli',
            seat_id: 9,
            nomor_kursi: 'A1',
            kategori_id: 2,
            nama_kategori: 'VIP',
            event_id: 5,
            nama_event: 'Konser',
            waktu_event: '2026-12-08T12:00:00Z'
          }
        ]
      });

    const res = await request(app)
      .get('/api/scanner/events/5/scanned?q=Budi')
      .set('Authorization', `Bearer ${signToken(1)}`);

    expect(res.status).toBe(200);
    expect(res.body.data[0].buyer_name).toBe('Budi Pembeli');
    expect(res.body.data[0].buyer).toEqual({ username: 'Budi Pembeli' });
    expect(pool.query.mock.calls[0][1]).toEqual([5, '%Budi%']);
  });

  test('GET /api/scanner/events/:eventId/scanned?format=csv mengekspor CSV aman dari formula injection', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [
        {
          id: 51,
          kode_unik: 'TKT-1-2-CSV',
          buyer_name: '=CMD|calc',
          nama_kategori: 'VIP',
          nomor_kursi: 'A2',
          scanner_username: 'Scan',
          scanned_at: '2026-12-08T10:00:00Z'
        }
      ]
    });

    const res = await request(app)
      .get('/api/scanner/events/5/scanned?format=csv')
      .set('Authorization', `Bearer ${signToken(1)}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text).toContain("'=CMD|calc");
    expect(res.text).toContain('TKT-1-2-CSV');
  });

  test('POST /api/scanner/events/:eventId/assignments meneruskan gate_label', async () => {
    ScannerAssignment.assign.mockResolvedValueOnce({ scanner_id: 3, event_id: 5, gate_label: 'Gate VIP A' });
    const res = await request(app)
      .post('/api/scanner/events/5/assignments')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ scanner_id: 3, gate_label: 'Gate VIP A' });
    expect(res.status).toBe(201);
    expect(ScannerAssignment.assign).toHaveBeenCalledWith(3, 5, 1, 'Gate VIP A');
  });
});

describe('Refund Manual: PATCH /api/payments/:id/mark-refunded', () => {
  test('Customer ditolak 403; Admin dapat menandai refunded; 404/409 ditangani benar', async () => {
    const custRes = await request(app)
      .patch('/api/payments/10/mark-refunded')
      .set('Authorization', `Bearer ${signToken(2)}`);
    expect(custRes.status).toBe(403);

    Payment.markRefundedManual.mockResolvedValueOnce({
      outcome: 'refunded',
      payment: { id: 10, order_id: 99, status: 'refunded', needs_refund: false }
    });
    const okRes = await request(app)
      .patch('/api/payments/10/mark-refunded')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.status).toBe('refunded');
    expect(okRes.body.data.needs_refund).toBe(false);

    Payment.markRefundedManual.mockResolvedValueOnce({
      outcome: 'not_refundable',
      payment: { id: 11, status: 'pending' }
    });
    const conflictRes = await request(app)
      .patch('/api/payments/11/mark-refunded')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(conflictRes.status).toBe(409);

    Payment.markRefundedManual.mockResolvedValueOnce({ outcome: 'not_found' });
    const notFoundRes = await request(app)
      .patch('/api/payments/999/mark-refunded')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(notFoundRes.status).toBe(404);
  });
});

describe('List filters & uploadLimiter JSON skip', () => {
  test('GET /api/orders, /api/events, /api/users meneruskan filter & pagination', async () => {
    Order.getOrders.mockResolvedValueOnce({
      rows: [{ id: 1, buyer_name: 'Budi', nama_event: 'Konser', total_tickets: 2 }],
      pagination: { page: 1, limit: 10, total: 1, totalPages: 1 }
    });
    const orderRes = await request(app)
      .get('/api/orders?status=paid&q=Budi&page=1&limit=10')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(orderRes.status).toBe(200);
    expect(orderRes.body.pagination.total).toBe(1);
    expect(Order.getOrders).toHaveBeenCalledWith(1, 'Admin', { status: 'paid', q: 'Budi', page: '1', limit: '10' });

    Event.getAllEvents.mockResolvedValueOnce({
      rows: [{ id: 1, nama_event: 'Konser', venues: { nama_venue: 'GBK' }, genres: { nama_genre: 'Pop' } }],
      pagination: { page: 1, limit: 5, total: 1, totalPages: 1 }
    });
    const eventRes = await request(app).get('/api/events?status=upcoming&search=Konser&page=1&limit=5');
    expect(eventRes.status).toBe(200);
    expect(eventRes.body.data[0].venues.nama_venue).toBe('GBK');
    expect(eventRes.body.pagination.total).toBe(1);

    userModel.getAllUsers.mockResolvedValueOnce([{ id: 3, username: 'Scan', role: 'Scanner' }]);
    const userRes = await request(app)
      .get('/api/users?role=Scanner')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(userRes.status).toBe(200);
    expect(userModel.getAllUsers).toHaveBeenCalledWith({
      role: 'Scanner',
      q: undefined,
      search: undefined,
      page: undefined,
      limit: undefined
    });
  });

  test('uploadLimiter TIDAK membatasi edit event via JSON (lebih dari 5 request tetap 200)', async () => {
    Event.getEventById.mockResolvedValue({ id: 1, nama_event: 'Lama', venue_id: null, banner_url: null });
    Event.updateEvents.mockResolvedValue({ id: 1, nama_event: 'Baru', status: 'ongoing' });

    let lastRes;
    for (let i = 0; i < 8; i++) {
      lastRes = await request(app)
        .put('/api/events/1')
        .set('Authorization', `Bearer ${signToken(1)}`)
        .send({ status: 'ongoing' });
    }
    expect(lastRes.status).toBe(200);
  });

  test('filter status/role tidak valid ditolak 400 (tidak mengembalikan semua baris diam-diam)', async () => {
    const badOrder = await request(app)
      .get('/api/orders?status=invalid_status')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(badOrder.status).toBe(400);

    const badEvent = await request(app).get('/api/events?status=invalid_status');
    expect(badEvent.status).toBe(400);

    const badUser = await request(app)
      .get('/api/users?role=SuperAdminn')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(badUser.status).toBe(400);
  });

  test('pencarian ?q= di /scanned men-escape karakter wildcard % dan _', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ total: 0 }] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await request(app)
      .get('/api/scanner/events/5/scanned?q=100%25_VIP')
      .set('Authorization', `Bearer ${signToken(1)}`);

    expect(res.status).toBe(200);
    expect(pool.query.mock.calls[0][1]).toEqual([5, '%100\\%\\_VIP%']);
  });
});

describe('Regresi model: assign gate_label & lock order markRefundedManual', () => {
  test('ScannerAssignment.assign tidak menimpa gate_label lama bila gateLabel tidak dikirim (undefined)', async () => {
    const actualScannerAssignment = jest.requireActual('../../models/scannerAssignments');
    const client = {
      query: jest.fn(async (sql) => {
        if (/SELECT role FROM users/.test(sql)) return { rows: [{ role: 'Scanner' }] };
        if (/SELECT id FROM events/.test(sql)) return { rows: [{ id: 5 }] };
        if (/INSERT INTO scanner_event_assignments/.test(sql)) {
          return { rows: [{ scanner_id: 3, event_id: 5, gate_label: 'Gate Lama' }] };
        }
        return { rows: [] };
      }),
      release: jest.fn()
    };
    pool.connect.mockResolvedValueOnce(client);

    const res = await actualScannerAssignment.assign(3, 5, 1, undefined);
    expect(res.gate_label).toBe('Gate Lama');
    const insertCall = client.query.mock.calls.find(([sql]) => /INSERT INTO scanner_event_assignments/.test(sql));
    expect(insertCall[1][4]).toBe(false); // $5 = gateLabel !== undefined -> false
  });

  test('Payment.markRefundedManual mengunci orders terlebih dahulu sebelum payments (anti-deadlock)', async () => {
    const actualPayment = jest.requireActual('../../models/payments.js');
    const executedSql = [];
    const client = {
      query: jest.fn(async (sql) => {
        executedSql.push(sql);
        if (/SELECT id, order_id FROM payments/.test(sql)) return { rows: [{ id: 10, order_id: 77 }] };
        if (/FROM orders WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: [{ id: 77, status_order: 'expired' }] };
        if (/FROM payments WHERE id = \$1 FOR UPDATE/.test(sql)) {
          return { rows: [{ id: 10, order_id: 77, status: 'success', needs_refund: true }] };
        }
        if (/UPDATE payments/.test(sql)) {
          return { rows: [{ id: 10, order_id: 77, status: 'refunded', needs_refund: false }] };
        }
        return { rows: [] };
      }),
      release: jest.fn()
    };
    pool.connect.mockResolvedValueOnce(client);

    const res = await actualPayment.markRefundedManual(10);
    expect(res.outcome).toBe('refunded');
    const orderLockIdx = executedSql.findIndex((s) => /FROM orders WHERE id = \$1 FOR UPDATE/.test(s));
    const paymentLockIdx = executedSql.findIndex((s) => /FROM payments WHERE id = \$1 FOR UPDATE/.test(s));
    expect(orderLockIdx).toBeGreaterThan(-1);
    expect(paymentLockIdx).toBeGreaterThan(orderLockIdx);
  });
});
