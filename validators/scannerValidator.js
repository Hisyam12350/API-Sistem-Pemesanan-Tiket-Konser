const { z } = require('zod');

// event_id WAJIB: scanner di pintu event A tidak boleh bisa meng-check-in tiket event B.
const checkInSchema = z.object({
  kode_unik: z.string().trim().min(1, 'kode_unik wajib diisi').max(100, 'kode_unik maksimal 100 karakter'),
  event_id: z.coerce.number({ invalid_type_error: 'event_id harus angka' }).int().positive('event_id wajib diisi dengan angka positif')
});

const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'page minimal 1').max(100000).default(1),
  limit: z.coerce.number().int().min(1, 'limit minimal 1').max(100, 'limit maksimal 100').default(20)
});

const eventScannedQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(100, 'q maksimal 100 karakter').optional(),
  format: z.enum(['json', 'csv']).optional()
});

const eventParamSchema = z.object({
  eventId: z.coerce.number().int().positive('eventId harus angka positif')
});

const assignmentParamsSchema = z.object({
  eventId: z.coerce.number().int().positive('eventId harus angka positif'),
  scannerId: z.coerce.number().int().positive('scannerId harus angka positif')
});

const emptyToNull = (val) => (val === '' ? null : val);

const assignScannerSchema = z.object({
  scanner_id: z.coerce.number().int().positive('scanner_id harus angka positif'),
  gate_label: z.preprocess(emptyToNull, z.string().trim().max(100, 'gate_label maksimal 100 karakter').nullable()).optional()
});

module.exports = {
  checkInSchema,
  pageQuerySchema,
  eventScannedQuerySchema,
  eventParamSchema,
  assignmentParamsSchema,
  assignScannerSchema
};
