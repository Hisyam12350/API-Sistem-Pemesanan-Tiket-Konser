const { z } = require('zod');

const emptyToNull = (val) => (val === '' ? null : val);

const createRefundSchema = z.object({
  order_id: z.coerce.number().int().positive('order_id harus angka positif'),
  reason: z.string().trim().min(5, 'Alasan refund minimal 5 karakter').max(500, 'Alasan refund maksimal 500 karakter')
});

const approveRefundSchema = z.object({
  mode: z.enum(['hybrid', 'manual']).optional().default('hybrid'),
  admin_note: z.preprocess(
    emptyToNull,
    z.string().trim().max(500, 'Catatan admin maksimal 500 karakter').nullable()
  ).optional(),
  refund_reference: z.preprocess(
    emptyToNull,
    z.string().trim().max(120, 'Nomor referensi refund maksimal 120 karakter').nullable()
  ).optional()
});

const rejectRefundSchema = z.object({
  admin_note: z.string().trim().min(3, 'Alasan penolakan minimal 3 karakter').max(500, 'Alasan penolakan maksimal 500 karakter')
});

const refundIdParamSchema = z.object({
  id: z.coerce.number().int().positive('ID refund harus angka positif')
});

const orderIdParamSchema = z.object({
  orderId: z.coerce.number().int().positive('orderId harus angka positif')
});

const listRefundQuerySchema = z.object({
  status: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional()
  ),
  q: z.string().trim().max(100, 'q maksimal 100 karakter').optional(),
  page: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(100000).optional()),
  limit: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(100).optional())
});

module.exports = {
  createRefundSchema,
  approveRefundSchema,
  rejectRefundSchema,
  refundIdParamSchema,
  orderIdParamSchema,
  listRefundQuerySchema
};
