const { z } = require('zod');
const { emptyStringToNull, strictPositiveInt, MAX_PG_INT } = require('./venueValidator');

const ICON_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const venueTypeIdParamSchema = z.object({
  id: strictPositiveInt('ID tipe tempat', MAX_PG_INT)
});

const createVenueTypeSchema = z.object({
  nama_tipe: z.string().trim().min(1, 'Nama tipe wajib diisi').max(100, 'Nama tipe maksimal 100 karakter'),
  deskripsi: z.preprocess(
    emptyStringToNull,
    z.string().trim().max(500, 'Deskripsi maksimal 500 karakter').nullable()
  ).optional(),
  ikon: z.preprocess(
    emptyStringToNull,
    z.string()
      .trim()
      .max(50, 'Ikon maksimal 50 karakter')
      .regex(ICON_SLUG_REGEX, 'Ikon hanya boleh berisi huruf kecil, angka, dan tanda hubung (-)')
      .nullable()
  ).optional()
});

const updateVenueTypeSchema = createVenueTypeSchema
  .partial()
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'Minimal satu field (nama_tipe, deskripsi, ikon) harus diisi untuk diperbarui.'
  });

module.exports = {
  venueTypeIdParamSchema,
  createVenueTypeSchema,
  updateVenueTypeSchema,
  ICON_SLUG_REGEX
};
