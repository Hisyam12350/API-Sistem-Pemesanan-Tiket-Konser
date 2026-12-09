// Test auto-sync Midtrans pada GET /api/payments/:orderId:
// - late payment in-memory response (needs_refund + status_order)
// - status non-sukses (expire, cancel, deny)
// - refund / chargeback pada order paid & payment needs_refund=true
// - order expired/cancelled dengan payment masih pending
// - proteksi keamanan (partial_refund, anti-downgrade, terminal skip, amount/order_id mismatch, timeout fallback, race refresh)
require('./_env');
process.env.DATABASE_URL = 'postgres://u:p@127.0.0.1:1/db';
process.env.NODE_ENV = 'test';

jest.mock('../../config/db', () => ({ query: jest.fn(), connect: jest.fn(), on: jest.fn(), end: jest.fn() }));
jest.mock('../../models/userModel');
jest.mock('../../models/orders.js');
jest.mock('../../models/payments.js');
jest.mock('../../utils/midtransService.js', () => ({
  ...jest.requireActual('../../utils/midtransService.js'),
  getTransactionStatus: jest.fn(),
  createTransaction: jest.fn(),
  refundTransaction: jest.fn()
}));

const jwt = require('jsonwebtoken');
const request = require('supertest');
const pool = require('../../config/db');
const userModel = require('../../models/userModel');
const Order = require('../../models/orders.js');
const Payment = require('../../models/payments.js');
const midtrans = require('../../utils/midtransService.js');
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

const TX = 'ORDER-42-1700000000000';

const makeOrder = (over = {}) => ({
  order: {
    id: 42,
    cutsomer_id: 2,
    total_pembayaran: '250000',
    status_order: 'pending',
    batas_waktu_bayar: new Date(Date.now() + 600000).toISOString(),
    ...over
  },
  items: []
});

const makePayment = (over = {}) => ({
  id: 101,
  order_id: 42,
  transaction_id: TX,
  amount: '250000',
  status: 'pending',
  needs_refund: false,
  ...over
});

beforeEach(() => {
  jest.resetAllMocks();
  userModel.findUserById.mockImplementation(async (id) => USERS[Number(id)] || null);
  Payment.getTicketsByOrderId.mockResolvedValue([]);
});

describe('GET /api/payments/:orderId — Auto-Sync Midtrans', () => {
  test('late payment (settled.outcome === "late") langsung mengembalikan needs_refund=true dan status_order terbaru di respons pertama', async () => {
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'pending' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending', needs_refund: false })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '200',
      gross_amount: '250000.00',
      transaction_status: 'settlement',
      fraud_status: 'accept'
    });
    Payment.settleOrderPaid.mockResolvedValueOnce({ outcome: 'late', order_status: 'expired' });
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'success', needs_refund: true }));

    const res = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);

    expect(res.status).toBe(200);
    expect(Payment.updatePayment).toHaveBeenCalledWith(101, { status: 'success', needs_refund: true });
    expect(res.body.data.order.status_order).toBe('expired');
    expect(res.body.data.payments[0]).toMatchObject({
      id: 101,
      status: 'success',
      needs_refund: true
    });
  });

  test('order sudah expired di DB tetapi payment masih pending -> auto-sync tetap menangkap late payment (needs_refund=true)', async () => {
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'expired' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending', needs_refund: false })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '200',
      gross_amount: '250000.00',
      transaction_status: 'settlement'
    });
    Payment.settleOrderPaid.mockResolvedValueOnce({ outcome: 'late', order_status: 'expired' });
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'success', needs_refund: true }));

    const res = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);

    expect(res.status).toBe(200);
    expect(midtrans.getTransactionStatus).toHaveBeenCalledWith(TX);
    expect(res.body.data.order.status_order).toBe('expired');
    expect(res.body.data.payments[0]).toMatchObject({ status: 'success', needs_refund: true });
  });

  test('status non-sukses Midtrans (expire / cancel / deny) menutup order pending dan memperbarui payment lokal', async () => {
    // 1. expire -> order expired, payment expired
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'pending' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '202',
      gross_amount: '250000.00',
      transaction_status: 'expire'
    });
    Payment.markOrderClosedIfPending.mockResolvedValueOnce(true);
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'expired' }));

    const expRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);

    expect(expRes.status).toBe(200);
    expect(Payment.markOrderClosedIfPending).toHaveBeenCalledWith(42, 'expired');
    expect(Payment.updatePayment).toHaveBeenCalledWith(101, { status: 'expired' });
    expect(expRes.body.data.order.status_order).toBe('expired');
    expect(expRes.body.data.payments[0].status).toBe('expired');

    // 2. cancel -> order cancelled, payment failed
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'pending' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '202',
      gross_amount: '250000.00',
      transaction_status: 'cancel'
    });
    Payment.markOrderClosedIfPending.mockResolvedValueOnce(true);
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'failed' }));

    const cancelRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(2)}`);

    expect(cancelRes.status).toBe(200);
    expect(Payment.markOrderClosedIfPending).toHaveBeenCalledWith(42, 'cancelled');
    expect(Payment.updatePayment).toHaveBeenCalledWith(101, { status: 'failed' });
    expect(cancelRes.body.data.order.status_order).toBe('cancelled');
    expect(cancelRes.body.data.payments[0].status).toBe('failed');

    // 3. deny -> order cancelled, payment failed
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'pending' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '202',
      gross_amount: '250000.00',
      transaction_status: 'deny'
    });
    Payment.markOrderClosedIfPending.mockResolvedValueOnce(true);
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'failed' }));

    const denyRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);

    expect(denyRes.status).toBe(200);
    expect(Payment.markOrderClosedIfPending).toHaveBeenCalledWith(42, 'cancelled');
    expect(Payment.updatePayment).toHaveBeenCalledWith(101, { status: 'failed' });
    expect(denyRes.body.data.order.status_order).toBe('cancelled');
    expect(denyRes.body.data.payments[0].status).toBe('failed');
  });

  test('order paid disinkronkan ke Midtrans (untuk Admin & Customer): mendeteksi refund/chargeback manual', async () => {
    for (const [actorId, txStatus] of [[1, 'refund'], [2, 'chargeback']]) {
      Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'paid' }));
      Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'success', needs_refund: false })]);
      midtrans.getTransactionStatus.mockResolvedValueOnce({
        order_id: TX,
        status_code: '200',
        gross_amount: '250000.00',
        transaction_status: txStatus
      });
      Payment.refundOrder.mockResolvedValueOnce({ outcome: 'refunded', cancelled_tickets: 2, already_scanned_tickets: 0 });
      Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'refunded', needs_refund: false }));

      const res = await request(app)
        .get('/api/payments/42')
        .set('Authorization', `Bearer ${signToken(actorId)}`);

      expect(res.status).toBe(200);
      expect(Payment.refundOrder).toHaveBeenCalledWith(42);
      expect(Payment.updatePayment).toHaveBeenCalledWith(101, { status: 'refunded', needs_refund: false });
      expect(res.body.data.order.status_order).toBe('cancelled');
      expect(res.body.data.payments[0]).toMatchObject({ status: 'refunded', needs_refund: false });
    }
  });

  test('payment success dengan needs_refund=true (order expired) tersinkronkan menjadi refunded saat Midtrans mengembalikan refund', async () => {
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'expired' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'success', needs_refund: true })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '200',
      gross_amount: '250000.00',
      transaction_status: 'refund'
    });
    Payment.refundOrder.mockResolvedValueOnce({ outcome: 'order_not_paid', order_status: 'expired' });
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'refunded', needs_refund: false }));

    const res = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);

    expect(res.status).toBe(200);
    expect(Payment.refundOrder).toHaveBeenCalledWith(42);
    expect(Payment.updatePayment).toHaveBeenCalledWith(101, { status: 'refunded', needs_refund: false });
    expect(res.body.data.order.status_order).toBe('expired');
    expect(res.body.data.payments[0]).toMatchObject({ status: 'refunded', needs_refund: false });
  });

  test('keamanan: partial_refund tidak auto-cancel, payment success tidak diturunkan, terminal tidak panggil Midtrans, mismatch ditolak', async () => {
    // 1. partial_refund -> tidak mengubah order/payment
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'paid' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'success' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '200',
      gross_amount: '250000.00',
      transaction_status: 'partial_refund'
    });
    const partialRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(partialRes.status).toBe(200);
    expect(Payment.refundOrder).not.toHaveBeenCalled();
    expect(Payment.updatePayment).not.toHaveBeenCalled();

    // 2. payment success tidak diturunkan oleh expire/deny/pending
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'paid' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'success' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '202',
      gross_amount: '250000.00',
      transaction_status: 'expire'
    });
    const noDowngrade = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(noDowngrade.status).toBe(200);
    expect(Payment.markOrderClosedIfPending).not.toHaveBeenCalled();
    expect(Payment.updatePayment).not.toHaveBeenCalled();
    expect(noDowngrade.body.data.order.status_order).toBe('paid');

    // 3. payment terminal (refunded / expired / failed) tidak memanggil Midtrans sama sekali
    jest.clearAllMocks();
    userModel.findUserById.mockImplementation(async (id) => USERS[Number(id)] || null);
    Payment.getTicketsByOrderId.mockResolvedValue([]);
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'cancelled' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'refunded', needs_refund: false })]);
    const termRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(termRes.status).toBe(200);
    expect(midtrans.getTransactionStatus).not.toHaveBeenCalled();

    // 4. order_id atau gross_amount tidak cocok -> tidak melunasi order
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'pending' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: 'ORDER-LAIN-999',
      status_code: '200',
      gross_amount: '250000.00',
      transaction_status: 'settlement'
    });
    await request(app).get('/api/payments/42').set('Authorization', `Bearer ${signToken(1)}`);
    expect(Payment.settleOrderPaid).not.toHaveBeenCalled();

    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'pending' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '200',
      gross_amount: '1000.00',
      transaction_status: 'settlement'
    });
    await request(app).get('/api/payments/42').set('Authorization', `Bearer ${signToken(1)}`);
    expect(Payment.settleOrderPaid).not.toHaveBeenCalled();
  });

  test('fallback aman saat Midtrans timeout/gagal & refresh otomatis jika updatePayment terhalang webhook paralel', async () => {
    // 1. Midtrans error/timeout -> tetap 200 dengan data DB
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'paid' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'success' })]);
    midtrans.getTransactionStatus.mockRejectedValueOnce(new Error('The operation was aborted due to timeout'));

    const fallbackRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.body.data.order.status_order).toBe('paid');
    expect(fallbackRes.body.data.payments[0].status).toBe('success');

    // 2. Race condition: updatePayment mengembalikan undefined (terhalang statusGuard oleh webhook refund paralel)
    Order.getOrderById
      .mockResolvedValueOnce(makeOrder({ status_order: 'pending' }))
      .mockResolvedValueOnce(makeOrder({ status_order: 'cancelled' }));
    Payment.findByOrderId
      .mockResolvedValueOnce([makePayment({ status: 'pending' })])
      .mockResolvedValueOnce([makePayment({ status: 'refunded', needs_refund: false })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '202',
      gross_amount: '250000.00',
      transaction_status: 'expire'
    });
    Payment.markOrderClosedIfPending.mockResolvedValueOnce(false);
    Payment.updatePayment.mockResolvedValueOnce(undefined);

    const raceRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(raceRes.status).toBe(200);
    expect(raceRes.body.data.order.status_order).toBe('cancelled');
    expect(raceRes.body.data.payments[0].status).toBe('refunded');

    // 3. Race condition: order dibatalkan paralel (markOrderClosedIfPending=false) tetapi payment masih ter-update ke expired
    Order.getOrderById
      .mockResolvedValueOnce(makeOrder({ status_order: 'pending' }))
      .mockResolvedValueOnce(makeOrder({ status_order: 'cancelled' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '202',
      gross_amount: '250000.00',
      transaction_status: 'expire'
    });
    Payment.markOrderClosedIfPending.mockResolvedValueOnce(false);
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'expired' }));

    const orderRaceRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(orderRaceRes.status).toBe(200);
    expect(orderRaceRes.body.data.order.status_order).toBe('cancelled');
    expect(orderRaceRes.body.data.payments[0].status).toBe('expired');
  });

  test('menyimpan midtransData.payment_type asli ke payments.payment_method (settlement & pending) dan mengabaikan format invalid', async () => {
    // 1. Settlement dengan payment_type: "QRIS" -> dinormalisasi menjadi "qris"
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'pending' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending', payment_method: 'midtrans_snap' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '200',
      gross_amount: '250000.00',
      transaction_status: 'settlement',
      payment_type: '  QRIS  '
    });
    Payment.settleOrderPaid.mockResolvedValueOnce({ outcome: 'paid', tickets: [] });
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'success', payment_method: 'qris' }));

    const settledRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(settledRes.status).toBe(200);
    expect(Payment.updatePayment).toHaveBeenCalledWith(101, { status: 'success', payment_method: 'qris' });
    expect(settledRes.body.data.payments[0].payment_method).toBe('qris');

    // 2. Pending dengan payment_type: "bank_transfer" -> perbarui payment_method saat masih midtrans_snap
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'pending' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending', payment_method: 'midtrans_snap' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '201',
      gross_amount: '250000.00',
      transaction_status: 'pending',
      payment_type: 'bank_transfer'
    });
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'pending', payment_method: 'bank_transfer' }));

    const pendingRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(2)}`);
    expect(pendingRes.status).toBe(200);
    expect(Payment.updatePayment).toHaveBeenCalledWith(101, { status: 'pending', payment_method: 'bank_transfer' });
    expect(pendingRes.body.data.payments[0].payment_method).toBe('bank_transfer');

    // 3. payment_type invalid diabaikan (tidak dikirim ke updatePayment)
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'pending' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'pending', payment_method: 'midtrans_snap' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '200',
      gross_amount: '250000.00',
      transaction_status: 'settlement',
      payment_type: 'bad<script>'
    });
    Payment.settleOrderPaid.mockResolvedValueOnce({ outcome: 'paid', tickets: [] });
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'success', payment_method: 'midtrans_snap' }));

    await request(app).get('/api/payments/42').set('Authorization', `Bearer ${signToken(1)}`);
    expect(Payment.updatePayment).toHaveBeenLastCalledWith(101, { status: 'success' });

    // 4. Order sudah paid dengan payment_method lama 'midtrans_snap' -> backfill ke 'gopay' saat sync
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'paid' }));
    Payment.findByOrderId.mockResolvedValueOnce([makePayment({ status: 'success', payment_method: 'midtrans_snap' })]);
    midtrans.getTransactionStatus.mockResolvedValueOnce({
      order_id: TX,
      status_code: '200',
      gross_amount: '250000.00',
      transaction_status: 'settlement',
      payment_type: 'gopay'
    });
    Payment.updatePayment.mockResolvedValueOnce(makePayment({ status: 'success', payment_method: 'gopay' }));

    const backfillRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(backfillRes.status).toBe(200);
    expect(Payment.updatePayment).toHaveBeenLastCalledWith(101, { status: 'success', payment_method: 'gopay' });
    expect(backfillRes.body.data.payments[0].payment_method).toBe('gopay');
  });
});

describe('GET /api/payments/needs-refund — Enrichment Event, Metode Bayar, & Filter Opsional', () => {
  const actualPayment = jest.requireActual('../../models/payments.js');

  test('Customer ditolak 403; ?q > 200 ditolak 400; Admin menerima array langsung (tanpa pagination) atau data+pagination', async () => {
    const custRes = await request(app)
      .get('/api/payments/needs-refund')
      .set('Authorization', `Bearer ${signToken(2)}`);
    expect(custRes.status).toBe(403);

    const longQRes = await request(app)
      .get(`/api/payments/needs-refund?q=${'a'.repeat(201)}`)
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(longQRes.status).toBe(400);

    const enrichedRow = {
      id: 101,
      order_id: 42,
      transaction_id: TX,
      payment_method: 'qris',
      amount: '250000',
      status: 'success',
      created_at: '2026-12-01T10:00:00.000Z',
      status_order: 'expired',
      cutsomer_id: 2,
      username: 'Customer',
      email: 'cust@x.test',
      event_id: 7,
      nama_event: 'Coldplay Jakarta',
      waktu_event: '2027-02-16T19:00:00.000Z',
      total_tickets: 2
    };
    Payment.listNeedsRefund.mockResolvedValueOnce([enrichedRow]);

    const plainRes = await request(app)
      .get('/api/payments/needs-refund')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(plainRes.status).toBe(200);
    expect(Array.isArray(plainRes.body.data)).toBe(true);
    expect(plainRes.body.pagination).toBeUndefined();
    expect(plainRes.body.data[0]).toMatchObject({
      payment_method: 'qris',
      event_id: 7,
      nama_event: 'Coldplay Jakarta',
      total_tickets: 2
    });

    Payment.listNeedsRefund.mockResolvedValueOnce({
      rows: [enrichedRow],
      pagination: { page: 1, limit: 10, total: 1, totalPages: 1, total_pages: 1 }
    });
    const pagedRes = await request(app)
      .get('/api/payments/needs-refund?q=Coldplay&page=1&limit=10')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(pagedRes.status).toBe(200);
    expect(Payment.listNeedsRefund).toHaveBeenLastCalledWith({ q: 'Coldplay', page: '1', limit: '10' });
    expect(pagedRes.body.data).toHaveLength(1);
    expect(pagedRes.body.pagination).toMatchObject({ page: 1, limit: 10, total: 1, totalPages: 1 });
  });

  test('Model asli Payment.listNeedsRefund memakai LEFT JOIN LATERAL, escape wildcard ?q=, dan mendukung paginasi', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 101, order_id: 42, payment_method: 'gopay', event_id: 7, nama_event: 'Coldplay', total_tickets: 2 }]
    });
    const unpaged = await actualPayment.listNeedsRefund();
    expect(unpaged).toHaveLength(1);
    const [sql1] = pool.query.mock.calls[0];
    expect(sql1).toMatch(/LEFT JOIN LATERAL/i);
    expect(sql1).toMatch(/p\.payment_method/i);
    expect(sql1).toMatch(/ev\.nama_event/i);
    expect(sql1).toMatch(/ev\.waktu_event/i);
    expect(sql1).toMatch(/total_tickets/i);

    pool.query
      .mockResolvedValueOnce({ rows: [{ total: 3 }] })
      .mockResolvedValueOnce({ rows: [{ id: 101, order_id: 42, payment_method: 'qris' }] });
    const paged = await actualPayment.listNeedsRefund({ q: '100%_vip', page: '2', limit: '2' });
    expect(paged.pagination).toEqual({ page: 2, limit: 2, total: 3, totalPages: 2, total_pages: 2 });
    const [countSql, countParams] = pool.query.mock.calls[1];
    expect(countSql).toMatch(/ESCAPE '\\'/);
    expect(countParams).toEqual(['%100\\%\\_vip%']);
    const [dataSql, dataParams] = pool.query.mock.calls[2];
    expect(dataSql).toMatch(/LIMIT \$2 OFFSET \$3/);
    expect(dataParams).toEqual(['%100\\%\\_vip%', 2, 2]);
  });
});

describe('Audit Refund & Enrichment Detail Order (GET /api/payments/:orderId & Order.getOrderById)', () => {
  const actualPayment = jest.requireActual('../../models/payments.js');
  const actualOrder = jest.requireActual('../../models/orders.js');

  test('GET /api/payments/:orderId menyertakan audit refund penuh untuk Admin, tetapi menyembunyikan refunded_by & refunded_by_name untuk Customer', async () => {
    const refundedPayment = makePayment({
      status: 'refunded',
      needs_refund: false,
      refunded_at: '2026-12-05T11:00:00.000Z',
      refunded_by: 1,
      refunded_by_name: 'Admin',
      refund_reference: 'RF-MANUAL-001',
      refund_note: 'Dana dikembalikan via Midtrans Dashboard'
    });

    // 1. Admin -> semua field audit tampil
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'cancelled', buyer_name: 'Customer', nama_event: 'Coldplay' }));
    Payment.findByOrderId.mockResolvedValueOnce([{ ...refundedPayment }]);
    const adminRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(1)}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data.payments[0]).toMatchObject({
      refunded_at: '2026-12-05T11:00:00.000Z',
      refunded_by: 1,
      refunded_by_name: 'Admin',
      refund_reference: 'RF-MANUAL-001',
      refund_note: 'Dana dikembalikan via Midtrans Dashboard'
    });

    // 2. Customer -> refunded_at, refund_reference, refund_note tampil; refunded_by & refunded_by_name disembunyikan
    Order.getOrderById.mockResolvedValueOnce(makeOrder({ status_order: 'cancelled', buyer_name: 'Customer', nama_event: 'Coldplay' }));
    Payment.findByOrderId.mockResolvedValueOnce([{ ...refundedPayment }]);
    const custRes = await request(app)
      .get('/api/payments/42')
      .set('Authorization', `Bearer ${signToken(2)}`);
    expect(custRes.status).toBe(200);
    expect(custRes.body.data.payments[0]).toMatchObject({
      refunded_at: '2026-12-05T11:00:00.000Z',
      refund_reference: 'RF-MANUAL-001',
      refund_note: 'Dana dikembalikan via Midtrans Dashboard'
    });
    expect(custRes.body.data.payments[0].refunded_by).toBeUndefined();
    expect(custRes.body.data.payments[0].refunded_by_name).toBeUndefined();
  });

  test('Model asli Payment.findByOrderId men-join refunded_by_name dan otomatis fallback 42703 bila kolom audit belum dimigrasi', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 101, status: 'refunded', refunded_by: 1, refunded_by_name: 'Admin', refund_reference: 'RF-1' }]
    });
    const rows = await actualPayment.findByOrderId(42);
    expect(rows[0].refunded_by_name).toBe('Admin');
    const [sql1] = pool.query.mock.calls[0];
    expect(sql1).toMatch(/p\.refunded_at/i);
    expect(sql1).toMatch(/p\.refund_reference/i);
    expect(sql1).toMatch(/p\.refund_note/i);
    expect(sql1).toMatch(/LEFT JOIN users ru ON ru\.id = p\.refunded_by/i);

    // Fallback 42703
    const colErr = Object.assign(new Error('column p.refunded_at does not exist'), { code: '42703' });
    pool.query
      .mockRejectedValueOnce(colErr)
      .mockResolvedValueOnce({ rows: [{ id: 101, status: 'success', needs_refund: false }] });
    const fallbackRows = await actualPayment.findByOrderId(42);
    expect(fallbackRows).toEqual([{ id: 101, status: 'success', needs_refund: false }]);

    // updatePayment status='refunded' mengisi refunded_at dan fallback 42703 dengan aman
    pool.query.mockResolvedValueOnce({ rows: [{ id: 101, status: 'refunded', refunded_at: '2026-12-09T00:00:00.000Z' }] });
    const updRow = await actualPayment.updatePayment(101, { status: 'refunded', needs_refund: false });
    expect(updRow.refunded_at).toBe('2026-12-09T00:00:00.000Z');
    expect(pool.query.mock.calls[3][0]).toMatch(/refunded_at = COALESCE\(refunded_at, NOW\(\)\)/i);

    pool.query
      .mockRejectedValueOnce(colErr)
      .mockResolvedValueOnce({ rows: [{ id: 101, status: 'refunded', needs_refund: false }] });
    const updFallback = await actualPayment.updatePayment(101, { status: 'refunded', needs_refund: false });
    expect(updFallback).toEqual({ id: 101, status: 'refunded', needs_refund: false });
  });

  test('Model asli Order.getOrderById menyertakan buyer_name, buyer_email, nama_event, waktu_event, total_tickets & menolak Customer lain (403)', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [] }) // expireOverdueOrders
      .mockResolvedValueOnce({
        rows: [{
          id: 42,
          cutsomer_id: 2,
          total_pembayaran: '250000',
          status_order: 'paid',
          buyer_name: 'Budi',
          buyer_email: 'budi@x.test',
          event_id: 7,
          nama_event: 'Coldplay Jakarta',
          waktu_event: '2027-02-16T19:00:00.000Z',
          total_tickets: 2
        }]
      })
      .mockResolvedValueOnce({ rows: [] }); // items

    const detail = await actualOrder.getOrderById(42, 2, 'Customer');
    expect(detail.order).toMatchObject({
      buyer_name: 'Budi',
      buyer_email: 'budi@x.test',
      event_id: 7,
      nama_event: 'Coldplay Jakarta',
      total_tickets: 2
    });
    const [orderSql] = pool.query.mock.calls[1];
    expect(orderSql).toMatch(/u\.username AS buyer_name/i);
    expect(orderSql).toMatch(/u\.email AS buyer_email/i);
    expect(orderSql).toMatch(/LEFT JOIN LATERAL/i);
    expect(orderSql).toMatch(/ev\.nama_event/i);

    // Customer non-pemilik tetap ditolak 403
    pool.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 42, cutsomer_id: 2, status_order: 'paid' }] });
    await expect(actualOrder.getOrderById(42, 999, 'Customer')).rejects.toMatchObject({ status: 403 });
  });
});

describe('Validasi parameter route :id & :orderId (INT4 strict) pada orders, payments, & refunds', () => {
  const invalidIds = ['abc', '0', '-1', '1.5', '1e3', '2147483648'];

  test('GET /api/orders/:id & POST /api/orders/:id/cancel menolak :id tidak valid (400) tanpa menyentuh model', async () => {
    for (const badId of invalidIds) {
      const getRes = await request(app)
        .get(`/api/orders/${badId}`)
        .set('Authorization', `Bearer ${signToken(1)}`);
      expect(getRes.status).toBe(400);

      const cancelRes = await request(app)
        .post(`/api/orders/${badId}/cancel`)
        .set('Authorization', `Bearer ${signToken(1)}`);
      expect(cancelRes.status).toBe(400);
    }
    expect(Order.getOrderById).not.toHaveBeenCalled();
    expect(Order.cancelOrder).not.toHaveBeenCalled();
  });

  test('GET /api/payments/:orderId, POST /:orderId/create, & PATCH /:id/mark-refunded menolak parameter invalid (400)', async () => {
    for (const badId of invalidIds) {
      const getRes = await request(app)
        .get(`/api/payments/${badId}`)
        .set('Authorization', `Bearer ${signToken(1)}`);
      expect(getRes.status).toBe(400);

      const createRes = await request(app)
        .post(`/api/payments/${badId}/create`)
        .set('Authorization', `Bearer ${signToken(1)}`)
        .send({});
      expect(createRes.status).toBe(400);

      const markRes = await request(app)
        .patch(`/api/payments/${badId}/mark-refunded`)
        .set('Authorization', `Bearer ${signToken(1)}`)
        .send({ mode: 'manual' });
      expect(markRes.status).toBe(400);
    }
    expect(Order.getOrderById).not.toHaveBeenCalled();
    expect(Payment.markRefundedManual).not.toHaveBeenCalled();
  });

  test('Rute /api/refunds menolak :id, :orderId, & body order_id overflow INT4 / notasi ilmiah / boolean (400)', async () => {
    for (const badId of ['abc', '1e3', '2147483648']) {
      expect(
        (await request(app).get(`/api/refunds/order/${badId}`).set('Authorization', `Bearer ${signToken(1)}`)).status
      ).toBe(400);
      expect(
        (await request(app).post(`/api/refunds/${badId}/cancel`).set('Authorization', `Bearer ${signToken(2)}`)).status
      ).toBe(400);
      expect(
        (await request(app).post(`/api/refunds/${badId}/approve`).set('Authorization', `Bearer ${signToken(1)}`).send({ mode: 'hybrid' })).status
      ).toBe(400);
      expect(
        (await request(app).post(`/api/refunds/${badId}/reject`).set('Authorization', `Bearer ${signToken(1)}`).send({ admin_note: 'Ditolak' })).status
      ).toBe(400);
    }

    const overflowBody = await request(app)
      .post('/api/refunds')
      .set('Authorization', `Bearer ${signToken(2)}`)
      .send({ order_id: 2147483648, reason: 'Berhalangan hadir' });
    expect(overflowBody.status).toBe(400);

    const boolBody = await request(app)
      .post('/api/refunds')
      .set('Authorization', `Bearer ${signToken(2)}`)
      .send({ order_id: true, reason: 'Berhalangan hadir' });
    expect(boolBody.status).toBe(400);
  });
});
