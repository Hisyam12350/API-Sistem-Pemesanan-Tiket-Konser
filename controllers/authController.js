const jwt = require('jsonwebtoken');
const { JWT_SECRET, JWT_EXPIRES_IN, JWT_ISSUER, JWT_AUDIENCE } = require('../config/jwt');
const userModel = require('../models/userModel');
const { invalidateUser } = require('../middleware/authMiddleware');
const { mapError } = require('../utils/httpError');
const { hashPassword, verifyPassword } = require('../utils/password');
const { logger } = require('../utils/logger');

// Buang field internal (seperti token_version) sebelum data user dikirim ke klien.
function toPublicUser(user) {
  const result = {
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role
  };
  if (user.created_at !== undefined) result.created_at = user.created_at;
  return result;
}

function signToken(user) {
  // Payload minimal; role & ver dicek ulang terhadap DB di verifyToken.
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      ver: Number(user.token_version ?? 0)
    },
    JWT_SECRET,
    {
      expiresIn: JWT_EXPIRES_IN,
      algorithm: 'HS256',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE
    }
  );
}

const authController = {
  async register(req, res) {
    try {
      // Pakai data hasil validasi Zod (req.validated), bukan req.body mentah.
      // `role` sengaja TIDAK dibaca dari klien: registrasi publik selalu menghasilkan 'Customer'.
      // Role Scanner/Admin hanya bisa diberikan lewat PUT /api/users/:id oleh SuperAdmin/Admin.
      if (!req.validated) {
        throw new Error('Validation middleware belum dijalankan untuk register.');
      }
      const { username, email, password } = req.validated;

      const existingUser = await userModel.findUserByEmail(email);
      if (existingUser) {
        return res.status(400).json({
          success: false,
          message: 'Email sudah terdaftar. Silakan gunakan email lain atau login.'
        });
      }

      const hashedPassword = await hashPassword(password);

      const newUser = await userModel.createUser({
        username,
        email,
        password: hashedPassword,
        role: 'Customer'
      });

      const token = signToken(newUser);
      const publicUser = toPublicUser(newUser);

      return res.status(201).json({
        success: true,
        message: 'Registrasi berhasil.',
        token,
        user: {
          id: publicUser.id,
          username: publicUser.username,
          email: publicUser.email,
          role: publicUser.role
        },
        data: publicUser
      });
    } catch (error) {
      // Dua registrasi bersamaan dengan data unik yang sama: unique constraint DB yang menang.
      if (error && error.code === '23505') {
        const hint = `${error.constraint || ''} ${error.details || ''} ${error.message || ''}`.toLowerCase();
        const isNonEmailConstraint = Boolean(error.constraint || error.details) && !hint.includes('email');
        if (!isNonEmailConstraint) {
          return res.status(400).json({
            success: false,
            message: 'Email sudah terdaftar. Silakan gunakan email lain atau login.'
          });
        }
        return res.status(409).json({
          success: false,
          message: 'Data sudah terdaftar dan bentrok dengan akun lain.'
        });
      }
      return mapError(error, res, 'Error on register');
    }
  },

  async login(req, res) {
    try {
      if (!req.validated) {
        throw new Error('Validation middleware belum dijalankan untuk login.');
      }
      const { email, password } = req.validated;

      const user = await userModel.findUserByEmail(email);
      const { valid: isPasswordValid, needsRehash } = await verifyPassword(password, user ? user.password : null);

      if (!user || !isPasswordValid) {
        return res.status(401).json({
          success: false,
          message: 'Email atau password salah.'
        });
      }

      // Transparent rehash: hash bcrypt lama otomatis di-upgrade ke scrypt non-blocking saat login.
      let tokenUser = user;
      if (needsRehash) {
        try {
          const upgradedHash = await hashPassword(password);
          const updated = await userModel.updateUser(user.id, { password: upgradedHash });
          if (updated) {
            tokenUser = updated;
            await invalidateUser(user.id);
          }
        } catch (rehashErr) {
          logger.warn(
            { err: rehashErr && rehashErr.message ? rehashErr.message : String(rehashErr) },
            'login: gagal rehash password lama ke scrypt'
          );
        }
      }

      const token = signToken(tokenUser);

      return res.status(200).json({
        success: true,
        message: 'Login berhasil.',
        token,
        user: {
          id: user.id,
          username: user.username,
          email: user.email,
          role: user.role
        }
      });
    } catch (error) {
      return mapError(error, res, 'Error on login');
    }
  },

  async getProfile(req, res) {
    try {
      if (!req.user || !req.user.id) {
        return res.status(401).json({ success: false, message: 'Autentikasi diperlukan.' });
      }
      const user = await userModel.findUserById(req.user.id);

      if (!user) {
        return res.status(404).json({ success: false, message: 'User tidak ditemukan.' });
      }

      return res.status(200).json({ success: true, data: toPublicUser(user) });
    } catch (error) {
      return mapError(error, res, 'Error on getProfile');
    }
  },

  // PUT /api/auth/change-password — user mengganti password sendiri (wajib menyertakan password lama).
  async changePassword(req, res) {
    try {
      if (!req.user || !req.user.id) {
        return res.status(401).json({ success: false, message: 'Autentikasi diperlukan.' });
      }
      if (!req.validated) {
        throw new Error('Validation middleware belum dijalankan untuk changePassword.');
      }
      const { old_password, new_password } = req.validated;

      const record = await userModel.getPasswordHashById(req.user.id);
      if (!record) {
        return res.status(404).json({ success: false, message: 'User tidak ditemukan.' });
      }

      const { valid: ok } = await verifyPassword(old_password, record.password);
      if (!ok) {
        return res.status(401).json({ success: false, message: 'Password lama salah.' });
      }

      const hashed = await hashPassword(new_password);
      const nextTokenVersion = Number(record.token_version ?? 0) + 1;
      const updatedUser = await userModel.updateUser(req.user.id, {
        password: hashed,
        token_version: nextTokenVersion
      });
      if (!updatedUser) {
        return res.status(404).json({ success: false, message: 'User tidak ditemukan.' });
      }
      await invalidateUser(req.user.id);

      const token = signToken({
        id: req.user.id,
        email: updatedUser.email || req.user.email,
        role: updatedUser.role || req.user.role,
        token_version: updatedUser.token_version ?? nextTokenVersion
      });

      return res.status(200).json({
        success: true,
        message: 'Password berhasil diubah.',
        token
      });
    } catch (error) {
      return mapError(error, res, 'Error on changePassword');
    }
  },

  // POST /api/auth/logout — cabut seluruh JWT aktif user di sisi server dengan menaikkan token_version.
  async logout(req, res) {
    try {
      if (!req.user || !req.user.id) {
        return res.status(401).json({ success: false, message: 'Autentikasi diperlukan.' });
      }

      const user = await userModel.findUserById(req.user.id);
      if (user) {
        const nextTokenVersion = Number(user.token_version ?? 0) + 1;
        await userModel.updateUser(req.user.id, { token_version: nextTokenVersion });
      }
      await invalidateUser(req.user.id);

      return res.status(200).json({
        success: true,
        message: 'Logout berhasil. Sesi telah diakhiri.'
      });
    } catch (error) {
      return mapError(error, res, 'Error on logout');
    }
  }
};

module.exports = authController;
