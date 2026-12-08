const pool = require('../config/db.js');
const { REFUND_CUTOFF_HOURS } = require('../config/limits.js');

const isAdminRole = (role) => role === 'Admin' || role === 'SuperAdmin';
const HOUR_MS = 3600 * 1000;

const httpErr = (status, message) => Object.assign(new Error(message), { status });

function escapeLike(str) {
  return String(str).replace(/[\\%_]/g, '\\$&');
}

const REFUND_COLUMNS = `
  id, order_id, payment_id, customer_id, amount, reason, status,
  refund_method, refund_reference, admin_note, processed_by, processed_at,
  created_at, updated_at
`;

const Refund = {
  /**
   * Customer mengajukan refund penuh (full order).
   * Aturan:
   *  - Order milik customer & berstatus 'paid'
   *  - Event masih 'upcoming' & waktu_event >= NOW() + REFUND_CUTOFF_HOURS
   *  - Belum ada satu pun tiket yang dipindai (scanned = 0)
   *  - Tidak ada pengajuan pending lain untuk order ini (juga ditegakkan partial unique index)
   */
  async createRequest({ orderId, customerId, reason }) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const orderRes = await client.query(
        'SELECT id, cutsomer_id, total_pembayaran, status_order FROM orders WHERE id = $1 FOR UPDATE',
        [orderId]
      );
      if (orderRes.rows.length === 0) {
        throw httpErr(404, 'Order tidak ditemukan.');
      }

      const order = orderRes.rows[0];
      if (Number(order.cutsomer_id) !== Number(customerId)) {
        throw httpErr(403, 'Akses ditolak. Anda bukan pemilik order ini.');
      }
      if (order.status_order !== 'paid') {
        throw httpErr(409, 'Hanya pesanan yang sudah lunas (paid) yang dapat diajukan refund.');
      }

      const existingPending = await client.query(
        "SELECT id FROM refund_requests WHERE order_id = $1 AND status = 'pending' LIMIT 1",
        [orderId]
      );
      if (existingPending.rows.length > 0) {
        throw httpErr(409, 'Pengajuan refund untuk pesanan ini sedang menunggu persetujuan admin.');
      }

      const eventRes = await client.query(
        `SELECT e.id, e.nama_event, e.waktu_event, e.status
           FROM order_items oi
           JOIN ticket_categories tc ON tc.id = oi.kategori_id
           JOIN events e ON e.id = tc.event_id
          WHERE oi.order_id = $1
          LIMIT 1`,
        [orderId]
      );
      if (eventRes.rows.length === 0) {
        throw httpErr(404, 'Event untuk pesanan ini tidak ditemukan.');
      }

      const ev = eventRes.rows[0];
      if (ev.status !== 'upcoming') {
        throw httpErr(409, 'Refund hanya dapat diajukan untuk konser yang belum dimulai (status upcoming).');
      }
      const eventMs = new Date(ev.waktu_event).getTime();
      if (!Number.isFinite(eventMs) || eventMs - Date.now() < REFUND_CUTOFF_HOURS * HOUR_MS) {
        throw httpErr(
          409,
          `Pengajuan refund maksimal dilakukan ${REFUND_CUTOFF_HOURS} jam sebelum konser dimulai.`
        );
      }

      const scannedRes = await client.query(
        "SELECT COUNT(*)::int AS n FROM tickets WHERE order_id = $1 AND status_tiket = 'scanned'",
        [orderId]
      );
      if ((scannedRes.rows[0]?.n || 0) > 0) {
        throw httpErr(409, 'Tiket pada pesanan ini sudah dipindai (check-in) sehingga tidak dapat di-refund.');
      }

      const alreadyRefundedPay = await client.query(
        "SELECT id FROM payments WHERE order_id = $1 AND status = 'refunded' LIMIT 1",
        [orderId]
      );
      if (alreadyRefundedPay.rows.length > 0) {
        throw httpErr(409, 'Pembayaran untuk pesanan ini sudah di-refund sebelumnya.');
      }

      const payRes = await client.query(
        "SELECT id, amount FROM payments WHERE order_id = $1 AND status = 'success' ORDER BY created_at DESC LIMIT 1",
        [orderId]
      );
      const payment = payRes.rows[0] || null;
      const refundAmount = payment ? Number(payment.amount) : Number(order.total_pembayaran);

      const ins = await client.query(
        `INSERT INTO refund_requests (order_id, payment_id, customer_id, amount, reason, status)
         VALUES ($1, $2, $3, $4, $5, 'pending')
         RETURNING ${REFUND_COLUMNS}`,
        [orderId, payment ? payment.id : null, customerId, refundAmount, reason]
      );

      await client.query('COMMIT');
      return ins.rows[0];
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_) { /* abaikan */ }
      if (err && err.code === '23505') {
        throw httpErr(409, 'Pengajuan refund untuk pesanan ini sedang menunggu persetujuan admin.');
      }
      throw err;
    } finally {
      client.release();
    }
  },

  async listRequests({ userId, role, status, q, page, limit } = {}) {
    const whereParts = [];
    const params = [];

    if (!isAdminRole(role)) {
      params.push(userId);
      whereParts.push(`rr.customer_id = $${params.length}`);
    }

    if (status) {
      params.push(status);
      whereParts.push(`rr.status = $${params.length}`);
    }

    const searchTerm = typeof q === 'string' && q.trim() ? `%${escapeLike(q.trim())}%` : null;
    if (searchTerm) {
      params.push(searchTerm);
      const idx = params.length;
      whereParts.push(
        `(rr.order_id::text ILIKE $${idx} ESCAPE '\\' OR COALESCE(u.username, '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(u.email, '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(ev.nama_event, '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(p.transaction_id, '') ILIKE $${idx} ESCAPE '\\' OR COALESCE(rr.reason, '') ILIKE $${idx} ESCAPE '\\')`
      );
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
    const baseJoins = `
      FROM refund_requests rr
      JOIN orders o ON o.id = rr.order_id
      LEFT JOIN payments p ON p.id = rr.payment_id
      LEFT JOIN users u ON u.id = rr.customer_id
      LEFT JOIN users proc ON proc.id = rr.processed_by
      LEFT JOIN LATERAL (
        SELECT e.id AS event_id,
               e.nama_event,
               e.waktu_event,
               COALESCE(SUM(oi.jumlah), 0)::int AS total_tickets
          FROM order_items oi
          JOIN ticket_categories tc ON tc.id = oi.kategori_id
          JOIN events e ON e.id = tc.event_id
         WHERE oi.order_id = rr.order_id
         GROUP BY e.id, e.nama_event, e.waktu_event
         LIMIT 1
      ) ev ON TRUE`;

    const selectSql = `
      SELECT rr.id, rr.order_id, rr.payment_id, rr.customer_id, rr.amount, rr.reason, rr.status,
             rr.refund_method, rr.refund_reference, rr.admin_note, rr.processed_by, rr.processed_at,
             rr.created_at, rr.updated_at,
             o.status_order, o.total_pembayaran,
             p.transaction_id, p.payment_method, p.status AS payment_status,
             u.username AS buyer_name, u.email AS buyer_email,
             proc.username AS processed_by_name,
             ev.event_id, ev.nama_event, ev.waktu_event,
             COALESCE(ev.total_tickets, 0)::int AS total_tickets
        ${baseJoins}
        ${whereSql}
       ORDER BY CASE WHEN rr.status = 'pending' THEN 0 ELSE 1 END, rr.created_at DESC`;

    const hasPagination =
      (page !== undefined && page !== '') || (limit !== undefined && limit !== '');

    if (hasPagination) {
      const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
      const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
      const offset = (safePage - 1) * safeLimit;

      const countRes = await pool.query(`SELECT COUNT(*)::int AS total ${baseJoins} ${whereSql}`, params);
      const total = countRes.rows[0].total;

      const dataRes = await pool.query(
        `${selectSql} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, safeLimit, offset]
      );
      const totalPages = Math.ceil(total / safeLimit);
      return {
        rows: dataRes.rows,
        pagination: { page: safePage, limit: safeLimit, total, totalPages, total_pages: totalPages }
      };
    }

    const res = await pool.query(selectSql, params);
    return res.rows;
  },

  async getLatestByOrderId(orderId, userId, role) {
    const orderRes = await pool.query('SELECT id, cutsomer_id FROM orders WHERE id = $1', [orderId]);
    if (orderRes.rows.length === 0) return { found: false };

    if (!isAdminRole(role) && Number(orderRes.rows[0].cutsomer_id) !== Number(userId)) {
      throw httpErr(403, 'Akses ditolak.');
    }

    const res = await pool.query(
      `SELECT ${REFUND_COLUMNS}
         FROM refund_requests
        WHERE order_id = $1
        ORDER BY created_at DESC
        LIMIT 1`,
      [orderId]
    );
    return { found: true, request: res.rows[0] || null };
  },

  async cancelRequest(id, customerId) {
    const res = await pool.query(
      `UPDATE refund_requests
          SET status = 'cancelled', updated_at = NOW()
        WHERE id = $1 AND customer_id = $2 AND status = 'pending'
    RETURNING ${REFUND_COLUMNS}`,
      [id, customerId]
    );
    if (res.rows.length > 0) return { outcome: 'cancelled', request: res.rows[0] };

    const check = await pool.query('SELECT id, customer_id, status FROM refund_requests WHERE id = $1', [id]);
    if (check.rows.length === 0) return { outcome: 'not_found' };
    if (Number(check.rows[0].customer_id) !== Number(customerId)) return { outcome: 'forbidden' };
    return { outcome: 'not_pending', status: check.rows[0].status };
  },

  async rejectRequest(id, adminId, adminNote) {
    const res = await pool.query(
      `UPDATE refund_requests
          SET status = 'rejected',
              admin_note = $2,
              processed_by = $3,
              processed_at = NOW(),
              updated_at = NOW()
        WHERE id = $1 AND status = 'pending'
    RETURNING ${REFUND_COLUMNS}`,
      [id, adminNote, adminId]
    );
    if (res.rows.length > 0) return { outcome: 'rejected', request: res.rows[0] };

    const check = await pool.query('SELECT id, status FROM refund_requests WHERE id = $1', [id]);
    if (check.rows.length === 0) return { outcome: 'not_found' };
    return { outcome: 'not_pending', status: check.rows[0].status };
  },

  /**
   * Langkah 1 (read-only preflight sebelum memanggil Midtrans API) agar row lock DB
   * tidak ditahan selama HTTP request ke Midtrans.
   */
  async getApprovalCandidate(id) {
    const res = await pool.query(
      `SELECT rr.id, rr.order_id, rr.payment_id, rr.customer_id, rr.amount, rr.reason, rr.status,
              o.status_order,
              p.id AS resolved_payment_id, p.transaction_id, p.status AS payment_status,
              (SELECT COUNT(*)::int FROM tickets t WHERE t.order_id = rr.order_id AND t.status_tiket = 'scanned') AS scanned_count
         FROM refund_requests rr
         JOIN orders o ON o.id = rr.order_id
         LEFT JOIN payments p ON p.id = COALESCE(
           rr.payment_id,
           (SELECT id FROM payments p2 WHERE p2.order_id = rr.order_id AND p2.status = 'success' ORDER BY p2.created_at DESC LIMIT 1)
         )
        WHERE rr.id = $1`,
      [id]
    );
    return res.rows[0] || null;
  },

  /**
   * Langkah 2 (transaksi atomik dengan urutan lock konsisten: orders -> payments -> refund_requests):
   * membatalkan tiket & order (trigger DB memulihkan kuota & kursi), menandai payment refunded,
   * dan menandai refund_requests approved.
   */
  async finalizeApprovedRefund(id, adminId, { refundMethod, refundReference = null, adminNote = null }) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const lookup = await client.query(
        'SELECT id, order_id, payment_id, status FROM refund_requests WHERE id = $1',
        [id]
      );
      if (lookup.rows.length === 0) {
        await client.query('ROLLBACK');
        return { outcome: 'not_found' };
      }

      const orderId = lookup.rows[0].order_id;
      const orderRes = await client.query(
        'SELECT id, status_order FROM orders WHERE id = $1 FOR UPDATE',
        [orderId]
      );
      if (orderRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return { outcome: 'not_found' };
      }

      const paymentId =
        lookup.rows[0].payment_id ||
        (
          await client.query(
            "SELECT id FROM payments WHERE order_id = $1 AND status = 'success' ORDER BY created_at DESC LIMIT 1",
            [orderId]
          )
        ).rows[0]?.id ||
        null;

      let lockedPayment = null;
      if (paymentId) {
        const pLock = await client.query('SELECT id, status FROM payments WHERE id = $1 FOR UPDATE', [paymentId]);
        lockedPayment = pLock.rows[0] || null;
      }

      const rrRes = await client.query(
        `SELECT ${REFUND_COLUMNS} FROM refund_requests WHERE id = $1 FOR UPDATE`,
        [id]
      );
      const rr = rrRes.rows[0];
      if (!rr) {
        await client.query('ROLLBACK');
        return { outcome: 'not_found' };
      }
      if (rr.status !== 'pending') {
        await client.query('ROLLBACK');
        return { outcome: 'not_pending', status: rr.status, request: rr };
      }
      if (orderRes.rows[0].status_order !== 'paid') {
        await client.query('ROLLBACK');
        return { outcome: 'order_not_paid', order_status: orderRes.rows[0].status_order };
      }
      if (lockedPayment && lockedPayment.status === 'refunded') {
        await client.query('ROLLBACK');
        return { outcome: 'already_refunded' };
      }

      const scannedRes = await client.query(
        "SELECT COUNT(*)::int AS n FROM tickets WHERE order_id = $1 AND status_tiket = 'scanned'",
        [orderId]
      );
      if ((scannedRes.rows[0]?.n || 0) > 0) {
        await client.query('ROLLBACK');
        return { outcome: 'already_scanned' };
      }

      await client.query(
        "UPDATE tickets SET status_tiket = 'cancelled' WHERE order_id = $1 AND status_tiket = 'active'",
        [orderId]
      );
      // Trigger trigger_kembalikan_kuota otomatis mengembalikan kuota & membebaskan kursi
      await client.query("UPDATE orders SET status_order = 'cancelled' WHERE id = $1", [orderId]);

      if (paymentId) {
        await client.query(
          `UPDATE payments
              SET status = 'refunded',
                  needs_refund = FALSE,
                  refunded_at = NOW(),
                  refunded_by = $2,
                  refund_reference = COALESCE($3, refund_reference),
                  refund_note = COALESCE($4, refund_note)
            WHERE id = $1`,
          [paymentId, adminId, refundReference, adminNote]
        );
      }

      const upd = await client.query(
        `UPDATE refund_requests
            SET status = 'approved',
                payment_id = COALESCE(payment_id, $2),
                refund_method = $3,
                refund_reference = $4,
                admin_note = $5,
                processed_by = $6,
                processed_at = NOW(),
                updated_at = NOW()
          WHERE id = $1
      RETURNING ${REFUND_COLUMNS}`,
        [id, paymentId, refundMethod, refundReference, adminNote, adminId]
      );

      await client.query('COMMIT');
      return { outcome: 'approved', request: upd.rows[0] };
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_) { /* abaikan */ }
      throw err;
    } finally {
      client.release();
    }
  }
};

module.exports = Refund;
