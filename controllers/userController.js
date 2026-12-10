const userModel = require('../models/userModel');
const { mapError } = require('../utils/httpError');
const { invalidateUser } = require('../middleware/authMiddleware');
const { hashPassword } = require('../utils/password');
const { MAX_PG_INT } = require('../validators/venueValidator');

// Role yang boleh dikelola oleh Admin (bukan SuperAdmin). Admin tidak boleh menyentuh
// akun Admin/SuperAdmin, dan tidak boleh menaikkan siapa pun menjadi Admin/SuperAdmin.
const ADMIN_MANAGEABLE_ROLES = ['Customer', 'Scanner'];

function forbidden(res, message) {
  return res.status(403).json({ success: false, message });
}

function toPublicUser(user) {
  if (!user) return user;
  const { token_version, password, ...publicFields } = user;
  return publicFields;
}

const userController = {
  /**
   * POST /api/users
   *
   * Pembuatan akun baru secara atomik 1 langkah oleh SuperAdmin atau Admin:
   *  - Admin      : hanya boleh membuat role Customer atau Scanner.
   *  - SuperAdmin : boleh membuat seluruh 4 role (SuperAdmin, Admin, Customer, Scanner).
   */
  async createUser(req, res) {
    try {
      const actor = req.user;
      if (!actor || (actor.role !== 'SuperAdmin' && actor.role !== 'Admin')) {
        return forbidden(res, 'Hanya Admin atau SuperAdmin yang dapat membuat akun pengguna.');
      }
      const { username, email, password, role } = req.validated;
      const targetRole = role || 'Customer';

      if (actor.role === 'Admin' && !ADMIN_MANAGEABLE_ROLES.includes(targetRole)) {
        return forbidden(res, 'Admin hanya dapat membuat akun dengan role Customer atau Scanner.');
      }

      const existingUser = await userModel.findUserByEmail(email);
      if (existingUser) {
        return res.status(409).json({
          success: false,
          message: 'Email sudah dipakai akun lain.'
        });
      }

      const hashedPassword = await hashPassword(password);
      const createdUser = await userModel.createUser({
        username,
        email,
        password: hashedPassword,
        role: targetRole
      });

      return res.status(201).json({
        success: true,
        message: `User '${createdUser.username}' berhasil dibuat dengan role ${createdUser.role}.`,
        data: toPublicUser(createdUser)
      });
    } catch (error) {
      if (error && error.code === '23505') {
        const hint = `${error.constraint || ''} ${error.details || ''} ${error.message || ''}`.toLowerCase();
        const isNonEmailConstraint = Boolean(error.constraint || error.details) && !hint.includes('email');
        return res.status(409).json({
          success: false,
          message: isNonEmailConstraint
            ? 'Data sudah terdaftar dan bentrok dengan akun lain.'
            : 'Email sudah dipakai akun lain.'
        });
      }
      return mapError(error, res, 'Error on createUser');
    }
  },

  async getUsersSummary(req, res) {
    try {
      const summary = await userModel.getSummary();
      return res.status(200).json({
        success: true,
        data: summary
      });
    } catch (error) {
      return mapError(error, res, 'Error on getUsersSummary');
    }
  },

  async getAllUsers(req, res) {
    try {
      const { role, q, search, page, limit } = req.query || {};
      const allowedRoles = ['SuperAdmin', 'Admin', 'Customer', 'Scanner', 'admin_group'];
      if (role !== undefined && role !== '' && (typeof role !== 'string' || !allowedRoles.includes(role))) {
        return res.status(400).json({ success: false, message: 'Filter role tidak valid.' });
      }
      if ((q !== undefined && typeof q !== 'string') || (search !== undefined && typeof search !== 'string')) {
        return res.status(400).json({ success: false, message: 'Parameter pencarian tidak valid.' });
      }
      const rawSearch = (typeof q === 'string' && q.trim() ? q : search) || '';
      if (rawSearch.length > 200) {
        return res.status(400).json({ success: false, message: 'Parameter pencarian maksimal 200 karakter.' });
      }
      const result = await userModel.getAllUsers({ role, q, search, page, limit });
      if (result && !Array.isArray(result) && Array.isArray(result.rows)) {
        return res.status(200).json({
          success: true,
          data: result.rows,
          pagination: result.pagination
        });
      }
      return res.status(200).json({
        success: true,
        data: result
      });
    } catch (error) {
      return mapError(error, res, 'Error on getAllUsers');
    }
  },

  async getUserById(req, res) {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0 || id > MAX_PG_INT) {
        return res.status(400).json({ success: false, message: 'ID user tidak valid.' });
      }
      const user = await userModel.findUserById(id);

      if (!user) {
        return res.status(404).json({
          success: false,
          message: `User dengan ID ${id} tidak ditemukan.`
        });
      }

      return res.status(200).json({
        success: true,
        data: toPublicUser(user)
      });
    } catch (error) {
      return mapError(error, res, 'Error on getUserById');
    }
  },

  /**
   * PUT /api/users/:id
   *
   * Aturan otorisasi:
   *  - Customer : hanya boleh mengubah AKUN SENDIRI, dan tidak boleh mengubah role.
   *  - Admin    : boleh mengubah akun sendiri (tanpa mengubah role) dan akun Customer/Scanner.
   *               Boleh memindahkan role hanya di antara Customer <-> Scanner.
   *               Tidak boleh menyentuh akun Admin/SuperAdmin lain.
   *  - SuperAdmin: boleh mengubah semua akun dan role, kecuali mengubah role dirinya sendiri
   *               (mencegah SuperAdmin terkunci keluar secara tidak sengaja).
   */
  async updateUser(req, res) {
    try {
      const targetId = req.validated && req.validated.id !== undefined ? req.validated.id : Number(req.params.id);
      if (!Number.isInteger(targetId) || targetId <= 0 || targetId > MAX_PG_INT) {
        return res.status(400).json({ success: false, message: 'ID user tidak valid.' });
      }

      const actor = req.user;
      const isSelf = Number(actor.id) === targetId;
      const { username, email, password, role } = req.validated;

      // Cek paling murah dulu: non-admin tidak boleh menyentuh akun orang lain.
      // Dilakukan SEBELUM query DB agar tidak membocorkan apakah ID tersebut ada.
      if (actor.role !== 'SuperAdmin' && actor.role !== 'Admin' && !isSelf) {
        return forbidden(res, 'Anda hanya boleh mengubah akun Anda sendiri.');
      }

      // Ganti password akun sendiri WAJIB lewat PUT /api/auth/change-password (butuh old_password + authLimiter).
      // Mencegah pemegang JWT curian mengambil alih akun tanpa mengetahui password lama.
      if (isSelf && password) {
        return forbidden(
          res,
          'Untuk mengubah password akun Anda sendiri, gunakan PUT /api/auth/change-password dengan menyertakan password lama.'
        );
      }

      const existingUser = await userModel.findUserById(targetId);
      if (!existingUser) {
        return res.status(404).json({
          success: false,
          message: `User dengan ID ${targetId} tidak ditemukan.`
        });
      }

      const wantsRoleChange = role !== undefined && role !== existingUser.role;

      if (actor.role === 'SuperAdmin') {
        if (isSelf && wantsRoleChange) {
          return forbidden(res, 'SuperAdmin tidak dapat mengubah role akunnya sendiri.');
        }
      } else if (actor.role === 'Admin') {
        if (isSelf) {
          if (wantsRoleChange) {
            return forbidden(res, 'Anda tidak dapat mengubah role akun Anda sendiri.');
          }
        } else {
          if (!ADMIN_MANAGEABLE_ROLES.includes(existingUser.role)) {
            return forbidden(res, 'Admin tidak boleh mengubah akun Admin/SuperAdmin.');
          }
          if (wantsRoleChange && !ADMIN_MANAGEABLE_ROLES.includes(role)) {
            return forbidden(res, 'Admin hanya boleh mengatur role Customer atau Scanner.');
          }
        }
      } else {
        // Customer (atau role lain) yang mengubah akun sendiri: role tidak boleh berubah.
        if (wantsRoleChange) {
          return forbidden(res, 'Anda tidak diizinkan mengubah role.');
        }
      }

      // Tidak ada perubahan nyata (mis. hanya mengirim role yang sama): jangan kirim UPDATE kosong.
      if (username === undefined && email === undefined && !password && !wantsRoleChange) {
        return res.status(200).json({
          success: true,
          message: 'Tidak ada perubahan.',
          data: toPublicUser(existingUser)
        });
      }

      // Defensive guard: pastikan minimal tersisa 1 akun SuperAdmin di sistem bila role SuperAdmin diturunkan.
      if (existingUser.role === 'SuperAdmin' && wantsRoleChange) {
        const superAdminCount = await userModel.countByRole('SuperAdmin');
        if (!Number.isInteger(superAdminCount) || superAdminCount <= 1) {
          return res.status(409).json({
            success: false,
            message: 'Tidak dapat mengubah role SuperAdmin terakhir. Minimal harus tersisa 1 akun SuperAdmin di sistem.'
          });
        }
      }

      let hashedPassword = null;
      if (password) {
        hashedPassword = await hashPassword(password);
      }

      const updatePayload = {
        username,
        email,
        password: hashedPassword,
        role: wantsRoleChange ? role : undefined
      };
      // Password diubah -> naikkan token_version agar seluruh JWT lama user langsung tidak berlaku.
      if (hashedPassword) {
        updatePayload.token_version = Number(existingUser.token_version ?? 0) + 1;
      }

      const updatedUser = await userModel.updateUser(targetId, updatePayload);

      // Role/akun berubah -> buang cache auth supaya efeknya langsung berlaku.
      await invalidateUser(targetId);

      if (!updatedUser) {
        return res.status(404).json({
          success: false,
          message: `User dengan ID ${targetId} tidak ditemukan.`
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Data user berhasil diperbarui.',
        data: toPublicUser(updatedUser)
      });
    } catch (error) {
      if (error && error.code === '23505') {
        const hint = `${error.constraint || ''} ${error.details || ''} ${error.message || ''}`.toLowerCase();
        const isNonEmailConstraint = Boolean(error.constraint || error.details) && !hint.includes('email');
        return res.status(409).json({
          success: false,
          message: isNonEmailConstraint
            ? 'Data sudah terdaftar dan bentrok dengan akun lain.'
            : 'Email sudah dipakai akun lain.'
        });
      }
      return mapError(error, res, 'Error on updateUser');
    }
  },

  async deleteUser(req, res) {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0 || id > MAX_PG_INT) {
        return res.status(400).json({ success: false, message: 'ID user tidak valid.' });
      }
      // Mencegah SuperAdmin menghapus akunnya sendiri (sistem bisa tanpa SuperAdmin).
      if (Number(req.user.id) === id) {
        return res.status(403).json({ success: false, message: 'Anda tidak dapat menghapus akun Anda sendiri.' });
      }

      const existingUser = await userModel.findUserById(id);
      if (!existingUser) {
        return res.status(404).json({
          success: false,
          message: `User dengan ID ${id} tidak ditemukan.`
        });
      }

      if (existingUser.role === 'SuperAdmin') {
        const superAdminCount = await userModel.countByRole('SuperAdmin');
        if (!Number.isInteger(superAdminCount) || superAdminCount <= 1) {
          return res.status(409).json({
            success: false,
            message: 'Tidak dapat menghapus SuperAdmin terakhir. Minimal harus tersisa 1 akun SuperAdmin di sistem.'
          });
        }
      }

      const deletedUser = await userModel.deleteUser(id);
      await invalidateUser(id);

      if (!deletedUser) {
        return res.status(404).json({
          success: false,
          message: `User dengan ID ${id} tidak ditemukan.`
        });
      }

      return res.status(200).json({
        success: true,
        message: `User '${deletedUser.username}' (ID: ${id}) berhasil dihapus.`,
        data: toPublicUser(deletedUser)
      });
    } catch (error) {
      if (error && error.code === '23503') {
        return res.status(409).json({
          success: false,
          message: 'Akun tidak dapat dihapus karena masih memiliki riwayat pesanan atau pengajuan refund.'
        });
      }
      return mapError(error, res, 'Error on deleteUser');
    }
  }
};

module.exports = userController;
