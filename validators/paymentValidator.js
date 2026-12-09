const { z } = require('zod');
const { strictPositiveInt, MAX_PG_INT } = require('./venueValidator');

const paymentIdParamSchema = z.object({
  id: strictPositiveInt('ID pembayaran', MAX_PG_INT)
});

const paymentOrderIdParamSchema = z.object({
  orderId: strictPositiveInt('ID order', MAX_PG_INT)
});

const createPaymentSchema = z.object({}).strict();

module.exports = {
  paymentIdParamSchema,
  paymentOrderIdParamSchema,
  createPaymentSchema
};