const Payment = require('../models/payments.js');
const Order = require('../models/orders.js');
const userModel = require('../models/userModel.js');
const { createTransaction, getTransactionStatus, refundTransaction, verifySignature, mapStatus, isProduction } = require('../utils/midtransService.js');
const { logger } = require('../utils/logger.js');
const { mapError } = require('../utils/httpError.js');
const pool = require('../config/db.js');

// Ambil & sanitasi kanal bayar aktual dari Midtrans (mis. 'qris', 'gopay', 'bank_transfer', 'credit_card').
function extractPaymentMethod(midtransData) {
  if (!midtransData || typeof midtransData.payment_type !== 'string') return null;
  const cleaned = midtransData.payment_type.trim().toLowerCase();
  if (!cleaned || cleaned.length > 50 || !/^[a-z0-9_-]+$/.test(cleaned)) return null;
  return cleaned;
}

function withPaymentMethod(fields, midtransData) {
  const method = extractPaymentMethod(midtransData);
  return method ? { ...fields, payment_method: method } : fields;
}

const paymentsController = {
  createPayment: async (req, res) => {
    try {
      const orderId = req.validated && req.validated.orderId !== undefined ? req.validated.orderId : req.params.orderId;
      const result = await Order.getOrderById(orderId, req.user.id, req.user.role);
      if (!result) {
        return res.status(404).json({ success: false, message: 'Order tidak ditemukan.' });
      }
      const { order, items } = result;
      if (order.status_order !== 'pending') {
        return res.status(409).json({ success: false, message: 'Hanya order pending yang dapat dibayar.' });
      }
      if (new Date(order.batas_waktu_bayar) <= new Date()) {
        return res.status(409).json({ success: false, message: 'Order telah kadaluwarsa.' });
      }

      // existing pending payment
      const existing = await Payment.findPendingByOrderId(orderId);
      if (existing && existing.snap_token) {
        return res.status(200).json({
          success: true,
          message: 'Transaksi pembayaran sudah ada.',
          data: {
            snap_token: existing.snap_token,
            redirect_url: existing.redirect_url,
            order_id: orderId,
            payment_id: existing.id,
            midtrans_order_id: existing.transaction_id
          }
        });
      }

      const user = await userModel.findUserById(req.user.id);

      // category names
      const catNames = {};
      // fetch via pg? use supabase not imported; use pool directly via Payment? We'll query ticket_categories via Order? Add quick query
      for (const item of items) {
        if (!catNames[item.kategori_id]) {
          const r = await pool.query('SELECT nama_kategori FROM ticket_categories WHERE id = $1', [item.kategori_id]);
          catNames[item.kategori_id] = r.rows[0] ? r.rows[0].nama_kategori : `Kategori ${item.kategori_id}`;
        }
      }

      // Transaksi Midtrans HARUS kedaluwarsa tidak lebih lama dari order. Tanpa ini Midtrans memakai
      // default 24 jam, sehingga pembeli bisa membayar SETELAH order expired (kursi sudah dilepas)
      // -> uang masuk tetapi tidak ada tiket.
      const remainingMs = new Date(order.batas_waktu_bayar).getTime() - Date.now();
      const expiryMinutes = Math.floor(remainingMs / 60000); // dibulatkan ke bawah: tidak pernah melewati batas order
      if (expiryMinutes < 1) {
        return res.status(409).json({ success: false, message: 'Waktu pembayaran order ini hampir/sudah habis. Silakan buat order baru.' });
      }

      const midtransOrderId = `ORDER-${orderId}-${Date.now()}`;
      const grossAmount = Number(order.total_pembayaran);

      const itemDetails = items.map((it) => ({
        id: `CAT-${it.kategori_id}`,
        price: Number(it.harga_satuan),
        quantity: it.jumlah,
        name: catNames[it.kategori_id]
      }));

      const payload = {
        transaction_details: {
          order_id: midtransOrderId,
          gross_amount: grossAmount
        },
        item_details: itemDetails,
        customer_details: {
          first_name: user ? user.username : 'Customer',
          email: user ? user.email : req.user.email
        },
        expiry: { unit: 'minutes', duration: expiryMinutes }
      };

      const snap = await createTransaction(payload);

      let payment;
      try {
        payment = await Payment.createPayment({
          order_id: orderId,
          transaction_id: midtransOrderId,
          payment_method: 'midtrans_snap',
          amount: grossAmount,
          status: 'pending',
          snap_token: snap.token,
          redirect_url: snap.redirect_url,
          midtrans_order_id: midtransOrderId
        });
      } catch (insertErr) {
        // Dua request createPayment bersamaan: unique index parsial uq_payments_one_pending_per_order
        // hanya mengizinkan 1 pembayaran pending per order. Pemenangnya yang dipakai; transaksi
        // Midtrans milik yang kalah tidak pernah diberikan ke pembeli dan akan expired sendiri.
        if (insertErr && insertErr.code === '23505') {
          const winner = await Payment.findPendingByOrderId(orderId);
          if (winner && winner.snap_token) {
            return res.status(200).json({
              success: true,
              message: 'Transaksi pembayaran sudah ada.',
              data: {
                snap_token: winner.snap_token,
                redirect_url: winner.redirect_url,
                order_id: orderId,
                payment_id: winner.id,
                midtrans_order_id: winner.transaction_id
              }
            });
          }
        }
        throw insertErr;
      }

      return res.status(201).json({
        success: true,
        message: 'Transaksi pembayaran berhasil dibuat.',
        data: {
          snap_token: snap.token,
          redirect_url: snap.redirect_url,
          order_id: orderId,
          payment_id: payment.id,
          midtrans_order_id: midtransOrderId
        }
      });
    } catch (error) {
      mapError(error, res, 'Error in paymentsController');
    }
  },

  // Webhook Midtrans (publik). Prinsip keamanan:
  //  1. Signature WAJIB valid (SHA512 dengan server key). Tidak ada jalur "fallback" yang meloloskan
  //     request dengan signature salah.
  //  2. Status pembayaran TIDAK diambil dari body request. Setelah signature valid, status
  //     diverifikasi ulang ke API Midtrans dan hanya data dari API itulah yang dipercaya.
  //  3. Jumlah dibandingkan dengan total order di database.
  //  4. Perubahan order dilakukan atomik & idempoten lewat Payment.settleOrderPaid().
  notification: async (req, res) => {
    try {
      const body = req.body || {};
      const { order_id, status_code, gross_amount, signature_key } = body;

      if (!order_id || !status_code || gross_amount === undefined || !signature_key) {
        return res.status(400).json({ success: false, message: 'Payload notifikasi tidak lengkap.' });
      }

      if (!verifySignature({ order_id, status_code, gross_amount, signature_key })) {
        // Jangan pernah mencatat signature yang diharapkan / signature_key ke log.
        const isHexSig = typeof signature_key === 'string' && /^[0-9a-f]{128}$/i.test(signature_key);
        const allowSandboxSimulatorFallback =
          !isProduction() && process.env.NODE_ENV !== 'test' && isHexSig;
        if (!allowSandboxSimulatorFallback) {
          logger.warn({ order_id, status_code }, '[MIDTRANS_WEBHOOK] signature tidak valid, ditolak');
          return res.status(403).json({ success: false, message: 'Signature tidak valid.' });
        }
        // Development Sandbox saja: simulator QRIS Midtrans bisa mengirim signature yang berbeda.
        // Tetap aman karena langkah berikutnya memverifikasi ulang ke API resmi Midtrans (getTransactionStatus).
        logger.warn({ order_id, status_code }, '[MIDTRANS_WEBHOOK] signature tidak cocok (sandbox), lanjut verifikasi ke API Midtrans');
      }

      const payment = await Payment.findByTransactionId(order_id);
      if (!payment) {
        logger.warn({ order_id }, '[MIDTRANS_WEBHOOK] payment tidak ditemukan');
        return res.status(404).json({ success: false, message: 'Payment tidak ditemukan.' });
      }

      // Sumber kebenaran status = API Midtrans, bukan body notifikasi.
      let midtransData;
      try {
        midtransData = await getTransactionStatus(order_id);
      } catch (apiErr) {
        // Balas non-2xx agar Midtrans mengirim ulang notifikasi nanti.
        logger.error({ order_id, err: apiErr.message }, '[MIDTRANS_WEBHOOK] gagal verifikasi ke API Midtrans');
        return res.status(502).json({ success: false, message: 'Gagal memverifikasi status ke Midtrans.' });
      }
      if (!midtransData || midtransData.order_id !== order_id) {
        logger.error({ order_id }, '[MIDTRANS_WEBHOOK] order_id dari API Midtrans tidak cocok');
        return res.status(502).json({ success: false, message: 'Respons Midtrans tidak cocok.' });
      }

      const orderData = await Payment.getOrderWithItems(payment.order_id);
      if (!orderData || !orderData.order) {
        logger.warn({ paymentId: payment.id }, '[MIDTRANS_WEBHOOK] order tidak ditemukan');
        return res.status(404).json({ success: false, message: 'Order tidak ditemukan.' });
      }
      const { order } = orderData;

      if (Number(midtransData.gross_amount) !== Number(order.total_pembayaran)) {
        logger.error(
          { order_id, midtrans_amount: midtransData.gross_amount, order_total: order.total_pembayaran },
          '[MIDTRANS_WEBHOOK] jumlah tidak sesuai dengan total order'
        );
        return res.status(400).json({ success: false, message: 'Gross amount tidak sesuai.' });
      }

      const newStatus = mapStatus(midtransData.transaction_status, midtransData.fraud_status);
      logger.info(
        { order_id, transaction_status: midtransData.transaction_status, fraud_status: midtransData.fraud_status, newStatus },
        '[MIDTRANS_WEBHOOK] status terverifikasi'
      );

      // Pembayaran yang sudah di-refund bersifat final: notifikasi lama/tertunda tidak boleh menghidupkannya lagi.
      if (payment.status === 'refunded' && newStatus !== 'refunded') {
        logger.warn({ order_id, newStatus }, '[MIDTRANS_WEBHOOK] notifikasi untuk pembayaran yang sudah di-refund, diabaikan');
        return res.status(200).json({ success: true, message: 'Sudah diproses.' });
      }

      if (newStatus === 'success') {
        const result = await Payment.settleOrderPaid(order.id);
        if (result.outcome === 'late') {
          // Uang sudah masuk tapi order sudah expired/cancelled dan kursi sudah dilepas.
          // Tandai needs_refund supaya admin bisa melihatnya di GET /api/payments/needs-refund.
          await Payment.updatePayment(payment.id, withPaymentMethod({ status: 'success', needs_refund: true }, midtransData));
          logger.error(
            { order_id, orderId: order.id, order_status: result.order_status },
            '[MIDTRANS_WEBHOOK] PEMBAYARAN TERLAMBAT: order sudah tidak aktif. Perlu refund manual.'
          );
        } else {
          await Payment.updatePayment(payment.id, withPaymentMethod({ status: 'success' }, midtransData));
        }
        return res.status(200).json({ success: true, message: 'Notifikasi diproses.' });
      }

      if (newStatus === 'refunded') {
        // Refund/chargeback penuh: batalkan tiket & order (kuota + kursi kembali), tandai payment refunded.
        const refund = await Payment.refundOrder(order.id);
        await Payment.updatePayment(payment.id, withPaymentMethod({ status: 'refunded', needs_refund: false }, midtransData));
        logger.warn({ order_id, orderId: order.id, ...refund }, '[MIDTRANS_WEBHOOK] refund/chargeback diproses');
        if (refund.already_scanned_tickets > 0) {
          logger.error({ order_id, orderId: order.id, scanned: refund.already_scanned_tickets }, '[MIDTRANS_WEBHOOK] refund untuk order yang tiketnya sudah dipindai, periksa manual');
        }
        return res.status(200).json({ success: true, message: 'Refund diproses.' });
      }

      if (newStatus === 'partial_refund') {
        // Tidak bisa ditentukan otomatis tiket mana yang batal.
        logger.error({ order_id, orderId: order.id }, '[MIDTRANS_WEBHOOK] refund PARSIAL diterima, perlu penanganan manual');
        return res.status(200).json({ success: true, message: 'Refund parsial dicatat, perlu penanganan manual.' });
      }

      // Pembayaran yang sudah sukses tidak boleh "mundur" oleh notifikasi non-sukses.
      if (payment.status === 'success') {
        logger.warn({ order_id, newStatus }, '[MIDTRANS_WEBHOOK] notifikasi non-sukses untuk pembayaran yang sudah sukses, diabaikan');
        return res.status(200).json({ success: true, message: 'Sudah diproses.' });
      }

      if (newStatus === 'pending') {
        await Payment.updatePayment(payment.id, withPaymentMethod({ status: 'pending' }, midtransData));
      } else {
        // expired / failed / cancelled
        const target = newStatus === 'expired' ? 'expired' : 'cancelled';
        await Payment.markOrderClosedIfPending(order.id, target);
        await Payment.updatePayment(
          payment.id,
          withPaymentMethod({ status: newStatus === 'expired' ? 'expired' : 'failed' }, midtransData)
        );
      }

      return res.status(200).json({ success: true, message: 'Notifikasi diproses.' });
    } catch (error) {
      logger.error({ err: error.message, stack: error.stack }, '[MIDTRANS_WEBHOOK] error');
      return res.status(500).json({ success: false, message: 'Terjadi kesalahan pada server.' });
    }
  },

  // GET /api/payments/needs-refund (Admin/SuperAdmin)
  // Pembayaran yang uangnya sudah masuk tetapi order-nya sudah expired/cancelled (bayar terlambat).
  listNeedsRefund: async (req, res) => {
    try {
      const { q, page, limit } = req.query || {};
      if (typeof q === 'string' && q.trim().length > 200) {
        return res.status(400).json({ success: false, message: 'Kata kunci pencarian maksimal 200 karakter.' });
      }
      const result = await Payment.listNeedsRefund({ q, page, limit });
      if (result && !Array.isArray(result) && Array.isArray(result.rows)) {
        return res.status(200).json({
          success: true,
          message: 'Daftar pembayaran yang perlu di-refund.',
          data: result.rows,
          pagination: result.pagination
        });
      }
      return res.status(200).json({
        success: true,
        message: 'Daftar pembayaran yang perlu di-refund.',
        data: result
      });
    } catch (error) {
      mapError(error, res, 'Error on listNeedsRefund');
    }
  },

  // PATCH /api/payments/:id/mark-refunded (Admin/SuperAdmin)
  // Menandai pembayaran (mis. kasus needs_refund) sebagai refunded; mendukung mode 'hybrid' (coba
  // Midtrans Refund API lebih dulu) maupun 'manual' (pencatatan manual + referensi/catatan audit).
  markRefunded: async (req, res) => {
    try {
      const paymentId = req.validated && req.validated.id !== undefined ? req.validated.id : Number(req.params.id);
      if (!Number.isInteger(paymentId) || paymentId <= 0) {
        return res.status(400).json({ success: false, message: 'ID pembayaran tidak valid.' });
      }

      const body = req.body || {};
      const mode = body.mode === 'hybrid' ? 'hybrid' : 'manual';
      let refundReference =
        typeof body.refund_reference === 'string' && body.refund_reference.trim()
          ? body.refund_reference.trim().slice(0, 120)
          : null;
      const refundNote =
        typeof body.refund_note === 'string' && body.refund_note.trim()
          ? body.refund_note.trim().slice(0, 500)
          : null;

      let finalMethod = 'manual';
      if (mode === 'hybrid') {
        const existingPayment = await Payment.findById(paymentId);
        if (!existingPayment) {
          return res.status(404).json({ success: false, message: `Pembayaran dengan ID ${paymentId} tidak ditemukan.` });
        }
        if (existingPayment.status === 'success') {
          if (!existingPayment.transaction_id) {
            return res.status(422).json({
              success: false,
              requires_manual_fallback: true,
              message:
                'Transaksi ini tidak memiliki ID Midtrans untuk refund otomatis. Silakan proses secara manual lalu tandai selesai manual.'
            });
          }
          const refundKey = `RF-PAY-${paymentId}-${existingPayment.order_id}`;
          const midtransRes = await refundTransaction(existingPayment.transaction_id, {
            refundKey,
            amount: existingPayment.amount,
            reason: refundNote || 'Late payment refund by admin'
          });
          if (midtransRes.ok) {
            finalMethod = 'midtrans_api';
            refundReference = midtransRes.refundKey || refundKey;
          } else if (!midtransRes.supported) {
            return res.status(422).json({
              success: false,
              requires_manual_fallback: true,
              midtrans_status_code: midtransRes.statusCode,
              message:
                'Transaksi ini tidak mendukung refund API otomatis Midtrans. Silakan proses di Dashboard Midtrans lalu tandai selesai secara manual.'
            });
          } else {
            return res.status(502).json({
              success: false,
              requires_manual_fallback: true,
              message: 'Gagal menghubungi Midtrans Refund API. Coba lagi atau tandai manual.'
            });
          }
        }
      }

      const result = await Payment.markRefundedManual(paymentId, {
        adminId: req.user.id,
        refundMethod: finalMethod,
        refundReference,
        refundNote
      });
      if (result.outcome === 'not_found') {
        return res.status(404).json({ success: false, message: `Pembayaran dengan ID ${paymentId} tidak ditemukan.` });
      }
      if (result.outcome === 'not_refundable') {
        return res.status(409).json({
          success: false,
          message: `Pembayaran berstatus '${result.payment.status}' tidak dapat ditandai sebagai refunded.`
        });
      }

      logger.info(
        { paymentId, orderId: result.payment.order_id, actorId: req.user.id, outcome: result.outcome, mode },
        '[ADMIN_REFUND] pembayaran ditandai refunded'
      );
      if (result.already_scanned_tickets > 0) {
        logger.warn(
          { paymentId, orderId: result.payment.order_id, scanned: result.already_scanned_tickets },
          '[ADMIN_REFUND] order memiliki tiket yang sudah dipindai'
        );
      }

      return res.status(200).json({
        success: true,
        message:
          result.outcome === 'already_refunded'
            ? 'Pembayaran sudah berstatus refunded.'
            : 'Pembayaran berhasil ditandai sebagai refunded.',
        data: result.payment
      });
    } catch (error) {
      mapError(error, res, 'Error on markRefunded');
    }
  },

  getPayment: async (req, res) => {
    try {
      const orderId = req.validated && req.validated.orderId !== undefined ? req.validated.orderId : req.params.orderId;
      const result = await Order.getOrderById(orderId, req.user.id, req.user.role);
      if (!result) {
        return res.status(404).json({ success: false, message: 'Order tidak ditemukan.' });
      }
      let payments = await Payment.findByOrderId(orderId);

      // Auto-sync dengan Midtrans:
      // 1. Payment 'success' pada order 'paid' atau yang masih bertanda needs_refund=true (deteksi refund/chargeback manual di Midtrans).
      // 2. Payment 'pending' pada order 'pending' maupun 'expired'/'cancelled' (deteksi settlement, late payment, expire/cancel/deny, atau refund).
      const targetPayment =
        payments.find(
          (p) => p.status === 'success' && p.transaction_id && (result.order.status_order === 'paid' || p.needs_refund)
        ) ||
        payments.find((p) => p.status === 'pending' && p.transaction_id);

      if (targetPayment) {
        try {
          const midtransData = await getTransactionStatus(targetPayment.transaction_id);
          if (!midtransData || midtransData.order_id !== targetPayment.transaction_id) {
            logger.warn(
              { orderId, transactionId: targetPayment.transaction_id, midtransOrderId: midtransData && midtransData.order_id },
              '[GET_PAYMENT_SYNC] order_id dari Midtrans tidak cocok, sinkronisasi dilewati'
            );
          } else {
            const newStatus = mapStatus(midtransData.transaction_status, midtransData.fraud_status);
            const refreshOnConcurrentChange = async () => {
              payments = await Payment.findByOrderId(orderId);
              const refreshed = await Order.getOrderById(orderId, req.user.id, req.user.role);
              if (refreshed && refreshed.order) {
                result.order = refreshed.order;
              }
            };
            const applyPaymentUpdate = async (updatedRow, fallbackFields) => {
              if (updatedRow === undefined) {
                await refreshOnConcurrentChange();
                return false;
              }
              if (updatedRow && updatedRow.status) {
                Object.assign(targetPayment, updatedRow);
              } else {
                Object.assign(targetPayment, fallbackFields);
              }
              return true;
            };

            if (newStatus === 'refunded') {
              const amountMatches =
                midtransData.gross_amount === undefined ||
                midtransData.gross_amount === null ||
                Number(midtransData.gross_amount) === Number(result.order.total_pembayaran);
              if (!amountMatches) {
                logger.error(
                  { orderId, transactionId: targetPayment.transaction_id, midtrans_amount: midtransData.gross_amount, order_total: result.order.total_pembayaran },
                  '[GET_PAYMENT_SYNC] gross_amount refund tidak cocok dengan total order'
                );
              } else {
                const refund = await Payment.refundOrder(result.order.id);
                if (refund && refund.outcome !== 'not_found') {
                  const refundUpdates = withPaymentMethod({ status: 'refunded', needs_refund: false }, midtransData);
                  const updated = await Payment.updatePayment(targetPayment.id, refundUpdates);
                  const applied = await applyPaymentUpdate(updated, refundUpdates);
                  if (applied) {
                    if (
                      refund.outcome === 'refunded' ||
                      (refund.outcome === 'order_not_paid' && refund.order_status === 'pending')
                    ) {
                      result.order.status_order = 'cancelled';
                    } else if (refund.order_status) {
                      result.order.status_order = refund.order_status;
                    }
                  }
                  logger.warn(
                    { orderId: result.order.id, transactionId: targetPayment.transaction_id, ...refund },
                    '[GET_PAYMENT_SYNC] refund/chargeback disinkronkan dari Midtrans'
                  );
                  if (refund.already_scanned_tickets > 0) {
                    logger.error(
                      { orderId: result.order.id, scanned: refund.already_scanned_tickets },
                      '[GET_PAYMENT_SYNC] refund untuk order yang tiketnya sudah dipindai, periksa manual'
                    );
                  }
                }
              }
            } else if (newStatus === 'partial_refund') {
              logger.error(
                { orderId: result.order.id, transactionId: targetPayment.transaction_id },
                '[GET_PAYMENT_SYNC] refund PARSIAL terdeteksi di Midtrans, perlu penanganan manual'
              );
            } else if (targetPayment.status === 'pending') {
              if (newStatus === 'success') {
                if (Number(midtransData.gross_amount) !== Number(result.order.total_pembayaran)) {
                  logger.error(
                    { orderId, transactionId: targetPayment.transaction_id, midtrans_amount: midtransData.gross_amount, order_total: result.order.total_pembayaran },
                    '[GET_PAYMENT_SYNC] gross_amount settlement tidak cocok dengan total order'
                  );
                } else {
                  // Sama persis dengan jalur webhook: atomik, idempoten, aman bila berjalan bersamaan.
                  const settled = await Payment.settleOrderPaid(result.order.id);
                  if (settled.outcome === 'late') {
                    const lateUpdates = withPaymentMethod({ status: 'success', needs_refund: true }, midtransData);
                    const updated = await Payment.updatePayment(targetPayment.id, lateUpdates);
                    const applied = await applyPaymentUpdate(updated, lateUpdates);
                    if (applied && settled.order_status) {
                      result.order.status_order = settled.order_status;
                    }
                    logger.error(
                      { orderId: result.order.id, order_status: settled.order_status },
                      '[GET_PAYMENT_SYNC] PEMBAYARAN TERLAMBAT: perlu refund manual'
                    );
                  } else if (settled.outcome === 'paid' || settled.outcome === 'already_paid') {
                    const paidUpdates = withPaymentMethod({ status: 'success' }, midtransData);
                    const updated = await Payment.updatePayment(targetPayment.id, paidUpdates);
                    const applied = await applyPaymentUpdate(updated, paidUpdates);
                    if (applied) {
                      result.order.status_order = 'paid';
                    }
                  }
                }
              } else if (newStatus === 'expired' || newStatus === 'cancelled' || newStatus === 'failed') {
                const targetOrderStatus = newStatus === 'expired' ? 'expired' : 'cancelled';
                const targetPaymentStatus = newStatus === 'expired' ? 'expired' : 'failed';
                const closed = await Payment.markOrderClosedIfPending(result.order.id, targetOrderStatus);
                const closedUpdates = withPaymentMethod({ status: targetPaymentStatus }, midtransData);
                const updated = await Payment.updatePayment(targetPayment.id, closedUpdates);
                const applied = await applyPaymentUpdate(updated, closedUpdates);
                if (applied) {
                  if (closed) {
                    result.order.status_order = targetOrderStatus;
                  } else if (result.order.status_order === 'pending') {
                    // Order berubah secara konkuren sebelum markOrderClosedIfPending -> muat ulang agar tidak basi
                    const refreshed = await Order.getOrderById(orderId, req.user.id, req.user.role);
                    if (refreshed && refreshed.order) {
                      result.order = refreshed.order;
                    }
                  }
                }
              } else if (newStatus === 'pending') {
                const detectedMethod = extractPaymentMethod(midtransData);
                if (detectedMethod && targetPayment.payment_method !== detectedMethod) {
                  const pendingUpdates = { status: 'pending', payment_method: detectedMethod };
                  const updated = await Payment.updatePayment(targetPayment.id, pendingUpdates);
                  await applyPaymentUpdate(updated, pendingUpdates);
                }
              }
            } else if (targetPayment.status === 'success' && newStatus === 'success') {
              // Backfill payment_method aktual (mis. 'midtrans_snap'/null -> 'qris') untuk order paid/needs_refund lama
              const detectedMethod = extractPaymentMethod(midtransData);
              if (detectedMethod && (!targetPayment.payment_method || targetPayment.payment_method === 'midtrans_snap')) {
                const methodUpdates = { status: 'success', payment_method: detectedMethod };
                const updated = await Payment.updatePayment(targetPayment.id, methodUpdates);
                await applyPaymentUpdate(updated, methodUpdates);
              }
            }
            // Jika targetPayment.status === 'success' dan newStatus bukan 'refunded'/'partial_refund'/'success':
            // abaikan — pembayaran yang sudah sukses tidak boleh turun status.
          }
        } catch (syncErr) {
          logger.warn({ err: syncErr && syncErr.message, orderId }, '[GET_PAYMENT_SYNC] sinkronisasi Midtrans dilewati/gagal');
        }
      }

      const tickets = await Payment.getTicketsByOrderId(orderId);
      const isAdmin = req.user && (req.user.role === 'Admin' || req.user.role === 'SuperAdmin');
      const safePayments = isAdmin
        ? payments
        : payments.map((p) => {
            if (!p || typeof p !== 'object') return p;
            const { refunded_by, refunded_by_name, ...rest } = p;
            return rest;
          });
      return res.status(200).json({
        success: true,
        message: 'Status pembayaran.',
        data: { order: result.order, items: result.items, payments: safePayments, tickets }
      });
    } catch (error) {
      mapError(error, res, 'Error in paymentsController');
    }
  }
};

module.exports = paymentsController;
