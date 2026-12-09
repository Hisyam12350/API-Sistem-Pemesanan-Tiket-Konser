const { z } = require('zod');
const { emptyStringToNull, strictPositiveInt, MAX_PG_INT } = require('./venueValidator');

const genreIdParamSchema = z.object({
  id: strictPositiveInt('ID genre', MAX_PG_INT)
});

const createGenreSchema = z.object({
  nama_genre: z.string().trim().min(1, 'Nama genre wajib diisi').max(100, 'Nama genre maksimal 100 karakter'),
  deskripsi: z.preprocess(
    emptyStringToNull,
    z.string().trim().max(500, 'Deskripsi maksimal 500 karakter').nullable()
  ).optional()
});

const updateGenreSchema = createGenreSchema
  .partial()
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'Minimal satu field (nama_genre, deskripsi) harus diisi untuk diperbarui.'
  });

module.exports = {
  genreIdParamSchema,
  createGenreSchema,
  updateGenreSchema
};