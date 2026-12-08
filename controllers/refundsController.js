const Refund = require('../models/refunds.js');
const { refundTransaction } = require('../utils/midtransService.js');
const { logger } = require('../utils/logger.js');
const { mapError } = require('../utils/httpError.js');

const refundsController = {
  // POST /api/refunds (Customer)
  createRefund: async (req, res) => {
    try {
      const { order_id, reason } = req.validated;
      const created = await Refund.createRequest({
        orderId: order_id,
        customerId: req.user.id,
        reason
      });

      logger.info(
        { refundId: created.id, orderId: order_id, customerId: req.user.id },
        '[REFUND] pengajuan refund dibuat'
      );

      return res.status(201).json({
        success: true,
        message: 'Pengajuan refund berhasil dikirim dan menunggu peninjauan admin.',
        data: created
      });
    } catch (error) {
      return mapError(error, res, 'Error on createRefund');
    }
  },

  // GET /api/refunds (Customer sees own; Admin/SuperAdmin sees all)
  listRefunds: async (req, res) => {
    try {
      const { status, q, page, limit } = req.validated || {};
      const result = await Refund.listRequests({
        userId: req.user.id,
        role: req.user.role,
        status,
        q,
        page,
        limit
      });

      if (result && !Array.isArray(result) && Array.isArray(result.rows)) {
        return res.status(200).json({
          success: true,
          message: 'Daftar pengajuan refund.',
          data: result.rows,
          pagination: result.pagination
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Daftar pengajuan refund.',
        data: result
      });
    } catch (error) {
      return mapError(error, res, 'Error on listRefunds');
    }
  },

  // GET /api/refunds/order/:orderId
  getByOrderId: async (req, res) => {
    try {
      const { orderId } = req.validated;
      const result = await Refund.getLatestByOrderId(orderId, req.user.id, req.user.role);
      if (!result.found) {
        return res.status(404).json({ success: false, message: 'Order tidak ditemukan.' });
      }
      return res.status(200).json({
        success: true,
        message: 'Status pengajuan refund order.',
        data: result.request
      });
    } catch (error) {
      return mapError(error, res, 'Error on getRefundByOrderId');
    }
  },

  // POST /api/refunds/:id/cancel (Customer)
  cancelRefund: async (req, res) => {
    try {
      const { id } = req.validated;
      const result = await Refund.cancelRequest(id, req.user.id);
      if (result.outcome === 'not_found') {
        return res.status(404).json({ success: false, message: 'Pengajuan refund tidak ditemukan.' });
      }
      if (result.outcome === 'forbidden') {
        return res.status(403).json({ success: false, message: 'Anda tidak berhak membatalkan pengajuan ini.' });
      }
      if (result.outcome === 'not_pending') {
        return res.status(409).json({
          success: false,
          message: `Pengajuan berstatus '${result.status}' tidak dapat dibatalkan.`
        });
      }

      logger.info({ refundId: id, customerId: req.user.id }, '[REFUND] pengajuan dibatalkan customer');

      return res.status(200).json({
        success: true,
        message: 'Pengajuan refund berhasil dibatalkan. Tiket Anda kembali aktif.',
        data: result.request
      });
    } catch (error) {
      return mapError(error, res, 'Error on cancelRefund');
    }
  },

  // POST /api/refunds/:id/reject (Admin/SuperAdmin)
  rejectRefund: async (req, res) => {
    try {
      const { id, admin_note } = req.validated;
      const result = await Refund.rejectRequest(id, req.user.id, admin_note);
      if (result.outcome === 'not_found') {
        return res.status(404).json({ success: false, message: 'Pengajuan refund tidak ditemukan.' });
      }
      if (result.outcome === 'not_pending') {
        return res.status(409).json({
          success: false,
          message: `Pengajuan berstatus '${result.status}' tidak dapat ditolak.`
        });
      }

      logger.info({ refundId: id, adminId: req.user.id }, '[REFUND] pengajuan ditolak admin');

      return res.status(200).json({
        success: true,
        message: 'Pengajuan refund ditolak. Tiket pembeli kembali aktif.',
        data: result.request
      });
    } catch (error) {
      return mapError(error, res, 'Error on rejectRefund');
    }
  },

  // POST /api/refunds/:id/approve (Admin/SuperAdmin)
  // Mode hybrid (default): coba Midtrans Refund API otomatis; jika metode bayar/sandbox tidak
  // mendukung (412/414), kembalikan 422 dengan requires_manual_fallback: true agar Admin dapat
  // memproses refund manual dan mengirim ulang dengan mode: 'manual'.
  approveRefund: async (req, res) => {
    try {
      const { id, mode = 'hybrid', admin_note = null, refund_reference = null } = req.validated;

      const candidate = await Refund.getApprovalCandidate(id);
      if (!candidate) {
        return res.status(404).json({ success: false, message: 'Pengajuan refund tidak ditemukan.' });
      }
      if (candidate.status !== 'pending') {
        return res.status(409).json({
          success: false,
          message: `Pengajuan berstatus '${candidate.status}' tidak dapat disetujui.`
        });
      }
      if (candidate.status_order && candidate.status_order !== 'paid') {
        return res.status(409).json({
          success: false,
          message: `Order berstatus '${candidate.status_order}' tidak dapat di-refund.`
        });
      }
      if (candidate.payment_status === 'refunded') {
        return res.status(409).json({
          success: false,
          message: 'Pembayaran untuk pesanan ini sudah berstatus refunded.'
        });
      }
      if (Number(candidate.scanned_count || 0) > 0) {
        return res.status(409).json({
          success: false,
          message: 'Refund tidak dapat disetujui karena tiket pada pesanan ini sudah dipindai.'
        });
      }

      let finalMethod = 'manual';
      let finalRef = refund_reference || null;

      if (mode === 'hybrid') {
        if (!candidate.transaction_id) {
          return res.status(422).json({
            success: false,
            requires_manual_fallback: true,
            message:
              'Transaksi ini tidak memiliki ID Midtrans untuk refund otomatis. Silakan proses pengembalian dana secara manual lalu klik "Selesaikan Manual".'
          });
        }

        const refundKey = `RF-${candidate.id}-${candidate.order_id}`;
        const midtransRes = await refundTransaction(candidate.transaction_id, {
          refundKey,
          amount: candidate.amount,
          reason: candidate.reason
        });

        if (midtransRes.ok) {
          finalMethod = 'midtrans_api';
          finalRef = midtransRes.refundKey || refundKey;
        } else if (!midtransRes.supported) {
          logger.warn(
            { refundId: id, txId: candidate.transaction_id, statusCode: midtransRes.statusCode },
            '[REFUND] Midtrans Refund API tidak didukung untuk transaksi ini; perlu fallback manual'
          );
          return res.status(422).json({
            success: false,
            requires_manual_fallback: true,
            midtrans_status_code: midtransRes.statusCode,
            message:
              'Metode pembayaran/sandbox Midtrans tidak mendukung refund API otomatis untuk transaksi ini. Silakan proses refund melalui Dashboard Midtrans lalu klik "Selesaikan Manual".'
          });
        } else {
          logger.error(
            { refundId: id, txId: candidate.transaction_id, statusCode: midtransRes.statusCode },
            '[REFUND] Midtrans Refund API gagal'
          );
          return res.status(502).json({
            success: false,
            requires_manual_fallback: true,
            message: 'Gagal menghubungi Midtrans Refund API. Coba lagi atau gunakan penyelesaian manual.'
          });
        }
      }

      const finalized = await Refund.finalizeApprovedRefund(id, req.user.id, {
        refundMethod: finalMethod,
        refundReference: finalRef,
        adminNote: admin_note
      });

      if (finalized.outcome !== 'approved' && finalMethod === 'midtrans_api') {
        logger.error(
          { refundId: id, orderId: candidate.order_id, outcome: finalized.outcome, refundRef: finalRef },
          '[REFUND] PERINGATAN: Midtrans refund API sudah sukses tetapi finalisasi DB mengembalikan outcome non-approved (rekonsiliasi akan ditangani webhook Midtrans)'
        );
      }

      if (finalized.outcome === 'not_found') {
        return res.status(404).json({ success: false, message: 'Pengajuan refund tidak ditemukan.' });
      }
      if (finalized.outcome === 'not_pending') {
        return res.status(409).json({
          success: false,
          message: `Pengajuan sudah berstatus '${finalized.status}'.`
        });
      }
      if (finalized.outcome === 'already_scanned') {
        return res.status(409).json({
          success: false,
          message: 'Refund dibatalkan karena tiket terdeteksi sudah dipindai.'
        });
      }
      if (finalized.outcome === 'order_not_paid') {
        return res.status(409).json({
          success: false,
          message: `Order berstatus '${finalized.order_status}' tidak dapat di-refund.`
        });
      }
      if (finalized.outcome === 'already_refunded') {
        return res.status(409).json({
          success: false,
          message: 'Pembayaran untuk pesanan ini sudah berstatus refunded.'
        });
      }

      logger.info(
        { refundId: id, orderId: candidate.order_id, adminId: req.user.id, method: finalMethod },
        '[REFUND] pengajuan refund disetujui & selesai'
      );

      return res.status(200).json({
        success: true,
        message:
          finalMethod === 'midtrans_api'
            ? 'Refund berhasil diproses otomatis melalui Midtrans. Tiket dibatalkan & kuota kursi dipulihkan.'
            : 'Refund manual berhasil dicatat. Tiket dibatalkan & kuota kursi dipulihkan.',
        data: finalized.request
      });
    } catch (error) {
      return mapError(error, res, 'Error on approveRefund');
    }
  }
};

module.exports = refundsController;
