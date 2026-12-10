const { z } = require('zod');
const { strictPositiveInt, MAX_PG_INT } = require('./venueValidator');

const USER_ROLES = ['SuperAdmin', 'Admin', 'Customer', 'Scanner'];

const userIdParamSchema = z.object({
  id: strictPositiveInt('ID user', MAX_PG_INT)
});

const usernameField = z
  .string()
  .trim()
  .min(3, 'Username minimal 3 karakter')
  .max(50, 'Username maksimal 50 karakter');

const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .email('Format email tidak valid')
  .max(254, 'Email terlalu panjang');

const passwordField = z
  .string()
  .min(8, 'Password minimal 8 karakter')
  .refine(
    (val) => Buffer.byteLength(val, 'utf8') <= 72,
    'Password maksimal 72 byte (karakter non-ASCII/emoji memakan lebih dari 1 byte)'
  );

// Validasi untuk POST /api/users (khusus Admin & SuperAdmin)
// - Field di luar daftar ini otomatis dibuang oleh Zod.
// - Aturan RBAC role apa yang boleh dibuat oleh Admin vs SuperAdmin ditegakkan di userController.
const createUserSchema = z.object({
  username: usernameField,
  email: emailField,
  password: passwordField,
  role: z.enum(USER_ROLES).optional().default('Customer')
});

// Validasi untuk PUT /api/users/:id
// - Semua field opsional, tetapi minimal satu harus dikirim.
// - Field di luar daftar ini otomatis dibuang oleh Zod (tidak bisa "menyelundupkan" kolom lain).
// - Aturan SIAPA yang boleh mengubah role/akun siapa ada di userController (butuh konteks req.user).
const updateUserSchema = z
  .object({
    username: usernameField.optional(),
    email: emailField.optional(),
    password: passwordField.optional(),
    role: z.enum(USER_ROLES).optional()
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Minimal satu field (username, email, password, role) harus dikirim.'
  });

module.exports = { userIdParamSchema, createUserSchema, updateUserSchema };
