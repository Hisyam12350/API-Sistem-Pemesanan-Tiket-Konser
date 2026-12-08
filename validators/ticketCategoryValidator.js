const { z } = require('zod');

const emptyToNull = (val) => (val === '' ? null : val);

const createTicketCategorySchema = z.object({
  event_id: z.coerce.number().int().positive('event_id harus angka positif'),
  nama_kategori: z.string().min(1, 'Nama kategori wajib diisi').max(100, 'Nama kategori maksimal 100 karakter'),
  harga: z.coerce.number().min(0, 'Harga tidak boleh negatif'),
  kuota_total: z.coerce.number().int().positive('Kuota total harus bilangan bulat positif'),
  tipe_kursi: z.enum(['numbered', 'standing']).optional().default('numbered'),
  deskripsi_gate: z.preprocess(emptyToNull, z.string().trim().max(255, 'Deskripsi gate maksimal 255 karakter').nullable()).optional()
});

const updateTicketCategorySchema = z.object({
  nama_kategori: z.string().min(1, 'Nama kategori wajib diisi').max(100, 'Nama kategori maksimal 100 karakter').optional(),
  harga: z.coerce.number().min(0, 'Harga tidak boleh negatif').optional(),
  kuota_total: z.coerce.number().int().positive('Kuota total harus bilangan bulat positif').optional(),
  tipe_kursi: z.enum(['numbered', 'standing']).optional(),
  deskripsi_gate: z.preprocess(emptyToNull, z.string().trim().max(255, 'Deskripsi gate maksimal 255 karakter').nullable()).optional()
});

module.exports = {
  createTicketCategorySchema,
  updateTicketCategorySchema
};