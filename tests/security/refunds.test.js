// Test: alur pengajuan refund end-to-end (kelayakan, hybrid Midtrans + fallback manual,
// pemblokiran check-in saat pending, pembatalan, penolakan, otorisasi role, urutan lock anti-deadlock).
require('./_env');
process.env.DATABASE_URL = 'postgres://u:p@127.0.0.1:1/db';
process.env.NODE_ENV = 'test';

jest.mock('../../config/db', () => ({ query: jest.fn(), connect: jest.fn(), on: jest.fn(), end: jest.fn() }));
jest.mock('../../models/userModel');
jest.mock('../../models/refunds.js');
jest.mock('../../models/payments.js');
jest.mock('../../models/scannerAssignments', () => ({
  isAssigned: jest.fn(),
  listAssignedEvents: jest.fn(),
  listScannersForEvent: jest.fn()
}));
jest.mock('../../utils/midtransService.js', () => ({
  ...jest.requireActual('../../utils/midtransService.js'),
  refundTransaction: jest.fn()
}));

const jwt = require('jsonwebtoken');
const request = require('supertest');
const pool = require('../../config/db');
const userModel = require('../../models/userModel');
const Refund = require('../../models/refunds.js');
const Payment = require('../../models/payments.js');
const ScannerAssignment = require('../../models/scannerAssignments');
const midtransService = require('../../utils/midtransService.js');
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
  2: { id: 2, email: 'cust@x.test', role: 'Customer', username: 'Budi' },
  3: { id: 3, email: 'scan@x.test', role: 'Scanner', username: 'Scan' }
};

beforeEach(() => {
  jest.clearAllMocks();
  userModel.findUserById.mockImplementation(async (id) => USERS[Number(id)] || null);
  ScannerAssignment.isAssigned.mockResolvedValue(true);
});

describe('API /api/refunds — Pengajuan & Pembatalan Customer', () => {
  test('Customer dapat mengajukan refund (201); Admin tidak boleh submit via POST /api/refunds (403)', async () => {
    Refund.createRequest.mockResolvedValueOnce({
      id: 10,
      order_id: 55,
      customer_id: 2,
      amount: 500000,
      reason: 'Berhalangan hadir karena jadwal kerja',
      status: 'pending'
    });

    const okRes = await request(app)
      .post('/api/refunds')
      .set('Authorization', `Bearer ${signToken(2)}`)
      .send({ order_id: 55, reason: 'Berhalangan hadir karena jadwal kerja' });
    expect(okRes.status).toBe(201);
    expect(okRes.body.data.status).toBe('pending');
    expect(Refund.createRequest).toHaveBeenCalledWith({
      orderId: 55,
      customerId: 2,
      reason: 'Berhalangan hadir karena jadwal kerja'
    });

    const adminRes = await request(app)
      .post('/api/refunds')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ order_id: 55, reason: 'Admin tidak boleh submit sebagai customer' });
    expect(adminRes.status).toBe(403);
  });

  test('Alasan refund terlalu pendek (<5 karakter) ditolak validator (400)', async () => {
    const res = await request(app)
      .post('/api/refunds')
      .set('Authorization', `Bearer ${signToken(2)}`)
      .send({ order_id: 55, reason: 'abc' });
    expect(res.status).toBe(400);
  });

  test('Customer dapat membatalkan pengajuan pending miliknya sendiri (200)', async () => {
    Refund.cancelRequest.mockResolvedValueOnce({
      outcome: 'cancelled',
      request: { id: 10, order_id: 55, status: 'cancelled' }
    });
    const res = await request(app)
      .post('/api/refunds/10/cancel')
      .set('Authorization', `Bearer ${signToken(2)}`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('cancelled');
  });
});

describe('API /api/refunds — Persetujuan Hybrid & Penolakan Admin', () => {
  test('Customer ditolak 403 saat mencoba approve/reject', async () => {
    const appRes = await request(app)
      .post('/api/refunds/10/approve')
      .set('Authorization', `Bearer ${signToken(2)}`)
      .send({});
    expect(appRes.status).toBe(403);

    const rejRes = await request(app)
      .post('/api/refunds/10/reject')
      .set('Authorization', `Bearer ${signToken(2)}`)
      .send({ admin_note: 'Tidak sesuai' });
    expect(rejRes.status).toBe(403);
  });

  test('Approve hybrid sukses otomatis via Midtrans Refund API -> refund_method = midtrans_api', async () => {
    Refund.getApprovalCandidate.mockResolvedValueOnce({
      id: 10,
      order_id: 55,
      amount: 500000,
      reason: 'Berhalangan hadir',
      status: 'pending',
      transaction_id: 'ORDER-55-123',
      scanned_count: 0
    });
    midtransService.refundTransaction.mockResolvedValueOnce({
      ok: true,
      supported: true,
      statusCode: '200',
      refundKey: 'RF-10-55'
    });
    Refund.finalizeApprovedRefund.mockResolvedValueOnce({
      outcome: 'approved',
      request: { id: 10, order_id: 55, status: 'approved', refund_method: 'midtrans_api', refund_reference: 'RF-10-55' }
    });

    const res = await request(app)
      .post('/api/refunds/10/approve')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ mode: 'hybrid', admin_note: 'Disetujui' });

    expect(res.status).toBe(200);
    expect(res.body.data.refund_method).toBe('midtrans_api');
    expect(midtransService.refundTransaction).toHaveBeenCalledWith(
      'ORDER-55-123',
      expect.objectContaining({ refundKey: 'RF-10-55', amount: 500000 })
    );
  });

  test('Approve hybrid saat Midtrans 412 (tidak didukung) -> 422 requires_manual_fallback: true', async () => {
    Refund.getApprovalCandidate.mockResolvedValueOnce({
      id: 10,
      order_id: 55,
      amount: 500000,
      reason: 'Berhalangan hadir',
      status: 'pending',
      transaction_id: 'ORDER-55-123',
      scanned_count: 0
    });
    midtransService.refundTransaction.mockResolvedValueOnce({
      ok: false,
      supported: false,
      statusCode: '412',
      message: 'Transaction cannot be refunded'
    });

    const res = await request(app)
      .post('/api/refunds/10/approve')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ mode: 'hybrid' });

    expect(res.status).toBe(422);
    expect(res.body.requires_manual_fallback).toBe(true);
    expect(Refund.finalizeApprovedRefund).not.toHaveBeenCalled();
  });

  test('Approve mode manual langsung finalisasi tanpa memanggil Midtrans API', async () => {
    Refund.getApprovalCandidate.mockResolvedValueOnce({
      id: 10,
      order_id: 55,
      amount: 500000,
      reason: 'Berhalangan hadir',
      status: 'pending',
      transaction_id: 'ORDER-55-123',
      scanned_count: 0
    });
    Refund.finalizeApprovedRefund.mockResolvedValueOnce({
      outcome: 'approved',
      request: { id: 10, order_id: 55, status: 'approved', refund_method: 'manual', refund_reference: 'TRF-001' }
    });

    const res = await request(app)
      .post('/api/refunds/10/approve')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ mode: 'manual', refund_reference: 'TRF-001', admin_note: 'Sudah ditransfer manual' });

    expect(res.status).toBe(200);
    expect(midtransService.refundTransaction).not.toHaveBeenCalled();
    expect(Refund.finalizeApprovedRefund).toHaveBeenCalledWith(10, 1, {
      refundMethod: 'manual',
      refundReference: 'TRF-001',
      adminNote: 'Sudah ditransfer manual'
    });
  });

  test('Reject mewajibkan admin_note dan meneruskannya ke model', async () => {
    const emptyNote = await request(app)
      .post('/api/refunds/10/reject')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ admin_note: '' });
    expect(emptyNote.status).toBe(400);

    Refund.rejectRequest.mockResolvedValueOnce({
      outcome: 'rejected',
      request: { id: 10, status: 'rejected', admin_note: 'Melewati kebijakan event' }
    });
    const okRes = await request(app)
      .post('/api/refunds/10/reject')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ admin_note: 'Melewati kebijakan event' });
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.status).toBe('rejected');
  });
});

describe('Scanner Check-In diblokir saat ada pengajuan refund pending', () => {
  test('POST /api/scanner/check-in menolak 409 bila has_pending_refund = true', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [
        {
          ticket_id: 1,
          kode_unik: 'TKT-55-1-ABC',
          status_tiket: 'active',
          seat_id: 1,
          nomor_kursi: 'A1',
          category_id: 1,
          nama_kategori: 'VIP',
          event_id: 5,
          nama_event: 'Konser',
          waktu_event: new Date(Date.now() + 3600e3).toISOString(),
          event_status: 'upcoming',
          venue_id: null,
          order_id: 55,
          status_order: 'paid',
          has_pending_refund: true
        }
      ]
    });

    const res = await request(app)
      .post('/api/scanner/check-in')
      .set('Authorization', `Bearer ${signToken(3)}`)
      .send({ kode_unik: 'TKT-55-1-ABC', event_id: 5 });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/pengajuan refund/i);
    expect(pool.query).toHaveBeenCalledTimes(1); // tidak sampai UPDATE
  });
});

describe('Model Refund — aturan kelayakan & urutan lock anti-deadlock', () => {
  const actualRefund = jest.requireActual('../../models/refunds.js');

  test('createRequest menolak 409 bila waktu event kurang dari batas H-1 (24 jam)', async () => {
    const client = {
      query: jest.fn(async (sql) => {
        if (/FROM orders WHERE id = \$1 FOR UPDATE/.test(sql)) {
          return { rows: [{ id: 55, cutsomer_id: 2, total_pembayaran: 500000, status_order: 'paid' }] };
        }
        if (/FROM refund_requests WHERE order_id/.test(sql)) return { rows: [] };
        if (/FROM order_items oi/.test(sql)) {
          return { rows: [{ id: 5, nama_event: 'Konser', waktu_event: new Date(Date.now() + 2 * 3600e3).toISOString(), status: 'upcoming' }] };
        }
        return { rows: [] };
      }),
      release: jest.fn()
    };
    pool.connect.mockResolvedValueOnce(client);

    await expect(
      actualRefund.createRequest({ orderId: 55, customerId: 2, reason: 'Berhalangan hadir' })
    ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/24 jam/) });
  });

  test('finalizeApprovedRefund mengunci orders -> payments -> refund_requests secara berurutan', async () => {
    const executedSql = [];
    const client = {
      query: jest.fn(async (sql) => {
        executedSql.push(sql);
        if (/SELECT id, order_id, payment_id, status FROM refund_requests/.test(sql)) {
          return { rows: [{ id: 10, order_id: 55, payment_id: 99, status: 'pending' }] };
        }
        if (/FROM orders WHERE id = \$1 FOR UPDATE/.test(sql)) {
          return { rows: [{ id: 55, status_order: 'paid' }] };
        }
        if (/FROM payments WHERE id = \$1 FOR UPDATE/.test(sql)) {
          return { rows: [{ id: 99, status: 'success' }] };
        }
        if (/FROM refund_requests WHERE id = \$1 FOR UPDATE/.test(sql)) {
          return { rows: [{ id: 10, order_id: 55, payment_id: 99, status: 'pending' }] };
        }
        if (/COUNT\(\*\)::int AS n FROM tickets/.test(sql)) return { rows: [{ n: 0 }] };
        if (/UPDATE refund_requests/.test(sql)) {
          return { rows: [{ id: 10, order_id: 55, status: 'approved', refund_method: 'manual' }] };
        }
        return { rows: [] };
      }),
      release: jest.fn()
    };
    pool.connect.mockResolvedValueOnce(client);

    const res = await actualRefund.finalizeApprovedRefund(10, 1, {
      refundMethod: 'manual',
      refundReference: 'TRF-99',
      adminNote: 'OK'
    });
    expect(res.outcome).toBe('approved');
    const orderIdx = executedSql.findIndex((s) => /FROM orders WHERE id = \$1 FOR UPDATE/.test(s));
    const payIdx = executedSql.findIndex((s) => /FROM payments WHERE id = \$1 FOR UPDATE/.test(s));
    const rrIdx = executedSql.findIndex((s) => /FROM refund_requests WHERE id = \$1 FOR UPDATE/.test(s));
    expect(orderIdx).toBeGreaterThan(-1);
    expect(payIdx).toBeGreaterThan(orderIdx);
    expect(rrIdx).toBeGreaterThan(payIdx);
  });
});

describe('PATCH /api/payments/:id/mark-refunded — mode hybrid', () => {
  test('mode hybrid saat Midtrans tidak mendukung -> 422 requires_manual_fallback', async () => {
    Payment.findById.mockResolvedValueOnce({
      id: 77,
      order_id: 88,
      transaction_id: 'ORDER-88-1',
      amount: 300000,
      status: 'success'
    });
    midtransService.refundTransaction.mockResolvedValueOnce({
      ok: false,
      supported: false,
      statusCode: '412',
      message: 'Not supported'
    });

    const res = await request(app)
      .patch('/api/payments/77/mark-refunded')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ mode: 'hybrid' });

    expect(res.status).toBe(422);
    expect(res.body.requires_manual_fallback).toBe(true);
    expect(Payment.markRefundedManual).not.toHaveBeenCalled();
  });
});

describe('Regresi — state guard, missing transaction_id, & SAVEPOINT fallback 42703', () => {
  const actualPayment = jest.requireActual('../../models/payments.js');

  test('Approve menolak 409 jika order bukan paid atau payment sudah refunded tanpa memanggil Midtrans', async () => {
    Refund.getApprovalCandidate.mockResolvedValueOnce({
      id: 10,
      order_id: 55,
      amount: 500000,
      reason: 'Berhalangan hadir',
      status: 'pending',
      status_order: 'cancelled',
      payment_status: 'refunded',
      transaction_id: 'ORDER-55-123',
      scanned_count: 0
    });

    const res = await request(app)
      .post('/api/refunds/10/approve')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ mode: 'hybrid' });

    expect(res.status).toBe(409);
    expect(midtransService.refundTransaction).not.toHaveBeenCalled();
    expect(Refund.finalizeApprovedRefund).not.toHaveBeenCalled();
  });

  test('Approve mode hybrid tanpa transaction_id mengembalikan 422 requires_manual_fallback', async () => {
    Refund.getApprovalCandidate.mockResolvedValueOnce({
      id: 10,
      order_id: 55,
      amount: 500000,
      reason: 'Berhalangan hadir',
      status: 'pending',
      status_order: 'paid',
      payment_status: 'success',
      transaction_id: null,
      scanned_count: 0
    });

    const res = await request(app)
      .post('/api/refunds/10/approve')
      .set('Authorization', `Bearer ${signToken(1)}`)
      .send({ mode: 'hybrid' });

    expect(res.status).toBe(422);
    expect(res.body.requires_manual_fallback).toBe(true);
    expect(midtransService.refundTransaction).not.toHaveBeenCalled();
    expect(Refund.finalizeApprovedRefund).not.toHaveBeenCalled();
  });

  test('Payment.markRefundedManual memakai SAVEPOINT dan ROLLBACK TO SAVEPOINT saat 42703', async () => {
    const executedSql = [];
    const client = {
      query: jest.fn(async (sql) => {
        executedSql.push(sql);
        if (/SELECT id, order_id FROM payments WHERE id = \$1/.test(sql)) {
          return { rows: [{ id: 77, order_id: 88 }] };
        }
        if (/FROM orders WHERE id = \$1 FOR UPDATE/.test(sql)) {
          return { rows: [{ id: 88, status_order: 'expired' }] };
        }
        if (/FROM payments WHERE id = \$1 FOR UPDATE/.test(sql)) {
          return { rows: [{ id: 77, order_id: 88, status: 'success', needs_refund: true }] };
        }
        if (/refunded_at = NOW\(\)/.test(sql)) {
          const err = new Error('column "refunded_at" does not exist');
          err.code = '42703';
          throw err;
        }
        if (/SET status = 'refunded', needs_refund = FALSE/.test(sql)) {
          return { rows: [{ id: 77, order_id: 88, status: 'refunded', needs_refund: false }] };
        }
        return { rows: [] };
      }),
      release: jest.fn()
    };
    pool.connect.mockResolvedValueOnce(client);

    const res = await actualPayment.markRefundedManual(77, { adminId: 1 });
    expect(res.outcome).toBe('refunded');
    expect(executedSql).toContain('SAVEPOINT sp_payment_refund_audit');
    expect(executedSql).toContain('ROLLBACK TO SAVEPOINT sp_payment_refund_audit');
    expect(executedSql).toContain('COMMIT');
  });
});
