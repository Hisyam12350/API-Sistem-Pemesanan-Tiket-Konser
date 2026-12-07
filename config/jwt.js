require('dotenv').config();

// SATU SUMBER KEBENARAN untuk JWT.
// JWT_SECRET WAJIB di-set di .env. Tidak ada nilai fallback: secret yang tertanam di kode
// bisa dibaca siapa pun yang melihat repo, lalu dipakai untuk memalsukan token Admin/SuperAdmin.
const KNOWN_WEAK_SECRETS = [
  'supersecretkey_tiket_konser_ukk_2026', // fallback lama yang pernah ada di kode ini
  'ganti_dengan_string_acak_yang_panjang_dan_rahasia', // placeholder dari .env.example
  'rahasia_string_jwt_anda_yang_sangat_panjang_dan_aman' // placeholder dari README
];

const JWT_DURATION_RE = /^[1-9]\d{0,3}(s|m|h|d|w|y)$/i;

function validateExpiresIn(rawValue) {
  if (typeof rawValue !== 'string') {
    throw new Error('JWT_EXPIRES_IN harus berupa string durasi yang valid (contoh: 15m, 1h, 1d, 7d).');
  }
  const value = rawValue.trim();
  if (!JWT_DURATION_RE.test(value)) {
    throw new Error(
      `JWT_EXPIRES_IN tidak valid ("${rawValue}"). Gunakan format durasi positif dengan satuan s/m/h/d/w/y (contoh: 1h, 1d). ` +
      'Hindari angka murni tanpa satuan karena dibaca sebagai milidetik oleh jsonwebtoken.'
    );
  }
  return value;
}

const secret = process.env.JWT_SECRET;

if (!secret || !secret.trim()) {
  throw new Error(
    'JWT_SECRET belum di-set. Isi di file .env dengan string acak minimal 32 karakter. ' +
    'Contoh membuatnya: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"'
  );
}
if (KNOWN_WEAK_SECRETS.includes(secret.trim())) {
  throw new Error('JWT_SECRET masih memakai nilai contoh/lama yang sudah diketahui publik. Ganti dengan string acak baru.');
}
if (secret.trim().length < 32) {
  throw new Error('JWT_SECRET terlalu pendek. Gunakan minimal 32 karakter acak (tanpa menghitung spasi di awal/akhir).');
}

const JWT_SECRET = secret;
const JWT_EXPIRES_IN = validateExpiresIn(process.env.JWT_EXPIRES_IN || '1d');
const JWT_ISSUER = (process.env.JWT_ISSUER || 'api-tiket-konser').trim();
const JWT_AUDIENCE = (process.env.JWT_AUDIENCE || 'tiket-konser-client').trim();

if (!JWT_ISSUER || !JWT_AUDIENCE) {
  throw new Error('JWT_ISSUER dan JWT_AUDIENCE tidak boleh kosong.');
}

module.exports = {
  JWT_SECRET,
  JWT_EXPIRES_IN,
  JWT_ISSUER,
  JWT_AUDIENCE,
  validateExpiresIn
};
