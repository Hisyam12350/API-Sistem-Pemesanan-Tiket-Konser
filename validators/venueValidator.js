const { z } = require('zod');

const MAX_PG_INT = 2147483647;

const emptyStringToNull = (val) =>
  typeof val === 'string' && val.trim() === '' ? null : val;

// Tolak boolean/array/objek sebelum parsing angka agar { kapasitas: true } tidak berubah jadi 1
const strictNumericOrNull = (val) => {
  if (val === undefined || val === null) return val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '') return null;
    if (!/^\d+$/.test(trimmed)) return NaN;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : NaN;
  }
  if (typeof val === 'number') {
    return Number.isSafeInteger(val) ? val : NaN;
  }
  return NaN;
};

const strictPositiveInt = (label, maxVal = Number.MAX_SAFE_INTEGER) => {
  const numSchema = z
    .number({ invalid_type_error: `${label} harus berupa angka bulat positif` })
    .int(`${label} harus bilangan bulat`)
    .positive(`${label} harus angka positif`)
    .max(maxVal, `${label} melebihi batas maksimum`);

  return z.preprocess((val) => {
    if (typeof val === 'number') return Number.isSafeInteger(val) ? val : NaN;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!/^\d+$/.test(trimmed)) return NaN;
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) ? parsed : NaN;
    }
    return NaN;
  }, numSchema);
};

const isValidHttpUrl = (val) => {
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

// Mendukung layout_zones sebagai array JSON (application/json) maupun string JSON (multipart/form-data)
const parseJsonArrayOrNull = (val) => {
  if (val === undefined || val === null) return val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed === '') return null;
    try {
      return JSON.parse(trimmed);
    } catch {
      return '__INVALID_JSON__';
    }
  }
  return val;
};

const layoutZoneItemSchema = z.object({
  name: z.string().trim().min(1, 'Nama zona wajib diisi').max(100, 'Nama zona maksimal 100 karakter'),
  code: z.preprocess(emptyStringToNull, z.string().trim().max(30, 'Kode zona maksimal 30 karakter').nullable()).optional(),
  color: z.preprocess(emptyStringToNull, z.string().trim().max(30, 'Warna zona maksimal 30 karakter').nullable()).optional(),
  capacity: z.preprocess(
    strictNumericOrNull,
    z.number({ invalid_type_error: 'Kapasitas zona harus berupa angka bulat positif' })
      .int('Kapasitas zona harus bilangan bulat')
      .positive('Kapasitas zona harus angka positif')
      .max(MAX_PG_INT, 'Kapasitas zona melebihi batas maksimum')
      .nullable()
  ).optional(),
  row: z.preprocess(
    strictNumericOrNull,
    z.number({ invalid_type_error: 'Baris zona harus berupa angka bulat positif' })
      .int('Baris zona harus bilangan bulat')
      .positive('Baris zona harus angka positif')
      .max(20, 'Baris zona maksimal 20')
      .nullable()
  ).optional()
});

const venueIdParamSchema = z.object({
  id: strictPositiveInt('ID venue', MAX_PG_INT)
});

const createVenueSchema = z.object({
  venue_type_id: strictPositiveInt('venue_type_id', MAX_PG_INT),
  nama_venue: z.string().trim().min(1, 'Nama venue wajib diisi').max(255, 'Nama venue maksimal 255 karakter'),
  alamat: z.string().trim().min(1, 'Alamat wajib diisi').max(1000, 'Alamat maksimal 1000 karakter'),
  kota: z.preprocess(emptyStringToNull, z.string().trim().max(100, 'Kota maksimal 100 karakter').nullable()).optional(),
  kapasitas: z.preprocess(
    strictNumericOrNull,
    z.number({ invalid_type_error: 'Kapasitas harus berupa angka bulat positif' })
      .int('Kapasitas harus bilangan bulat')
      .positive('Kapasitas harus angka positif')
      .max(MAX_PG_INT, 'Kapasitas melebihi batas maksimum')
      .nullable()
  ).optional(),
  gambar_url: z.preprocess(
    emptyStringToNull,
    z.string()
      .trim()
      .max(2048, 'URL gambar maksimal 2048 karakter')
      .refine(isValidHttpUrl, 'URL gambar harus berupa URL http:// atau https:// yang valid')
      .nullable()
  ).optional(),
  jumlah_gerbang: z.preprocess(
    strictNumericOrNull,
    z.number({ invalid_type_error: 'Jumlah gerbang harus berupa angka bulat positif' })
      .int('Jumlah gerbang harus bilangan bulat')
      .positive('Jumlah gerbang harus angka positif')
      .max(MAX_PG_INT, 'Jumlah gerbang melebihi batas maksimum')
      .nullable()
  ).optional(),
  denah_url: z.preprocess(
    emptyStringToNull,
    z.string()
      .trim()
      .max(2048, 'URL denah maksimal 2048 karakter')
      .refine(isValidHttpUrl, 'URL denah harus berupa URL http:// atau https:// yang valid')
      .nullable()
  ).optional(),
  layout_zones: z.preprocess(
    parseJsonArrayOrNull,
    z.array(layoutZoneItemSchema, { invalid_type_error: 'layout_zones harus berupa array JSON yang valid' })
      .max(50, 'Maksimal 50 zona pada denah')
      .nullable()
  ).optional()
});

const updateVenueSchema = createVenueSchema.partial();

module.exports = {
  venueIdParamSchema,
  createVenueSchema,
  updateVenueSchema,
  isValidHttpUrl,
  emptyStringToNull,
  strictPositiveInt,
  MAX_PG_INT
};