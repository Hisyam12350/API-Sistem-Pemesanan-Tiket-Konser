const { z } = require('zod');
const { strictPositiveInt, MAX_PG_INT } = require('./venueValidator');

const optionalPositiveInt = (label) =>
  z.preprocess(
    (val) => (val === undefined || (typeof val === 'string' && val.trim() === '') ? undefined : val),
    strictPositiveInt(label, MAX_PG_INT).optional()
  );

// event_id WAJIB: scanner di pintu event A tidak boleh bisa meng-check-in tiket event B.
const checkInSchema = z.object({
  kode_unik: z.string().trim().min(1, 'kode_unik wajib diisi').max(100, 'kode_unik maksimal 100 karakter'),
  event_id: strictPositiveInt('event_id', MAX_PG_INT)
});

const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'page minimal 1').max(100000).default(1),
  limit: z.coerce.number().int().min(1, 'limit minimal 1').max(100, 'limit maksimal 100').default(20)
});

const myScannedQuerySchema = pageQuerySchema.extend({
  event_id: optionalPositiveInt('event_id'),
  q: z.string().trim().max(100, 'q maksimal 100 karakter').optional(),
  format: z.enum(['json', 'csv']).optional()
});

const eventScannedQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().max(100, 'q maksimal 100 karakter').optional(),
  format: z.enum(['json', 'csv']).optional()
});

const eventParamSchema = z.object({
  eventId: strictPositiveInt('eventId', MAX_PG_INT)
});

const assignmentParamsSchema = z.object({
  eventId: strictPositiveInt('eventId', MAX_PG_INT),
  scannerId: strictPositiveInt('scannerId', MAX_PG_INT)
});

const emptyToNull = (val) => (val === '' ? null : val);

const assignScannerSchema = z.object({
  scanner_id: strictPositiveInt('scanner_id', MAX_PG_INT),
  gate_label: z.preprocess(emptyToNull, z.string().trim().max(100, 'gate_label maksimal 100 karakter').nullable()).optional()
});

module.exports = {
  checkInSchema,
  pageQuerySchema,
  myScannedQuerySchema,
  eventScannedQuerySchema,
  eventParamSchema,
  assignmentParamsSchema,
  assignScannerSchema
};
