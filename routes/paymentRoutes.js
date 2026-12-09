const express = require('express');
const router = express.Router();
const paymentsController = require('../controllers/paymentsController');
const { verifyToken, authorizeRoles } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validationMiddleware');
const {
  paymentIdParamSchema,
  paymentOrderIdParamSchema,
  createPaymentSchema
} = require('../validators/paymentValidator');

// Public webhook (must be before /:orderId to avoid capture)
router.post('/notification', paymentsController.notification);

// Admin: pembayaran yang perlu di-refund manual (bayar setelah order expired). Harus di atas '/:orderId'.
router.get(
  '/needs-refund',
  verifyToken,
  authorizeRoles('Admin', 'SuperAdmin'),
  paymentsController.listNeedsRefund
);

// Admin: tandai pembayaran sudah selesai di-refund manual
router.patch(
  '/:id/mark-refunded',
  verifyToken,
  authorizeRoles('Admin', 'SuperAdmin'),
  validate(paymentIdParamSchema, 'params'),
  paymentsController.markRefunded
);

router.post(
  '/:orderId/create',
  verifyToken,
  authorizeRoles('Customer', 'Admin', 'SuperAdmin'),
  validate(paymentOrderIdParamSchema, 'params'),
  validate(createPaymentSchema),
  paymentsController.createPayment
);

router.get(
  '/:orderId',
  verifyToken,
  authorizeRoles('Customer', 'Admin', 'SuperAdmin'),
  validate(paymentOrderIdParamSchema, 'params'),
  paymentsController.getPayment
);

module.exports = router;
