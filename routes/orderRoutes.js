const express = require('express');
const router = express.Router();
const ordersController = require('../controllers/ordersController');
const { verifyToken, authorizeRoles } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validationMiddleware');
const { orderIdParamSchema, createOrderSchema } = require('../validators/orderValidator');
const { orderLimiter } = require('../middleware/rateLimiter');

router.post(
  '/',
  verifyToken,
  authorizeRoles('Customer', 'Admin', 'SuperAdmin'),
  orderLimiter,
  validate(createOrderSchema),
  ordersController.createOrder
);

router.get(
  '/',
  verifyToken,
  authorizeRoles('Customer', 'Admin', 'SuperAdmin'),
  ordersController.getOrders
);

router.get(
  '/:id',
  verifyToken,
  authorizeRoles('Customer', 'Admin', 'SuperAdmin'),
  validate(orderIdParamSchema, 'params'),
  ordersController.getOrderById
);

router.post(
  '/:id/cancel',
  verifyToken,
  authorizeRoles('Customer', 'Admin', 'SuperAdmin'),
  validate(orderIdParamSchema, 'params'),
  ordersController.cancelOrder
);

module.exports = router;
