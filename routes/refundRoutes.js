const express = require('express');
const router = express.Router();
const refundsController = require('../controllers/refundsController');
const { verifyToken, authorizeRoles } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validationMiddleware');
const { refundLimiter } = require('../middleware/rateLimiter');
const {
  createRefundSchema,
  approveRefundSchema,
  rejectRefundSchema,
  refundIdParamSchema,
  orderIdParamSchema,
  listRefundQuerySchema
} = require('../validators/refundValidator');

// Customer mengajukan refund full order
router.post(
  '/',
  verifyToken,
  authorizeRoles('Customer'),
  refundLimiter,
  validate(createRefundSchema),
  refundsController.createRefund
);

// Daftar pengajuan refund (Customer: milik sendiri; Admin/SuperAdmin: semua)
router.get(
  '/',
  verifyToken,
  authorizeRoles('Customer', 'Admin', 'SuperAdmin'),
  validate(listRefundQuerySchema, 'query'),
  refundsController.listRefunds
);

// Status pengajuan refund terakhir untuk satu order (di atas /:id)
router.get(
  '/order/:orderId',
  verifyToken,
  authorizeRoles('Customer', 'Admin', 'SuperAdmin'),
  validate(orderIdParamSchema, 'params'),
  refundsController.getByOrderId
);

// Customer membatalkan pengajuan pending miliknya sendiri
router.post(
  '/:id/cancel',
  verifyToken,
  authorizeRoles('Customer'),
  validate(refundIdParamSchema, 'params'),
  refundsController.cancelRefund
);

// Admin/SuperAdmin menyetujui refund (hybrid Midtrans API + fallback manual)
router.post(
  '/:id/approve',
  verifyToken,
  authorizeRoles('Admin', 'SuperAdmin'),
  validate(refundIdParamSchema, 'params'),
  validate(approveRefundSchema),
  refundsController.approveRefund
);

// Admin/SuperAdmin menolak pengajuan refund dengan catatan wajib
router.post(
  '/:id/reject',
  verifyToken,
  authorizeRoles('Admin', 'SuperAdmin'),
  validate(refundIdParamSchema, 'params'),
  validate(rejectRefundSchema),
  refundsController.rejectRefund
);

module.exports = router;
