const express = require('express');
const router = express.Router();
const userController = require('../controllers/userController');
const { verifyToken, authorizeRoles } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validationMiddleware');
const { userIdParamSchema, createUserSchema, updateUserSchema } = require('../validators/userValidator');

// Semua rute di bawah ini membutuhkan login (verifyToken)
router.use(verifyToken);

// GET /api/users (Ambil semua user - SuperAdmin & Admin)
router.get('/', authorizeRoles('SuperAdmin', 'Admin'), userController.getAllUsers);

// GET /api/users/summary (Ringkasan KPI per role & pendaftar 7 hari terakhir - SuperAdmin & Admin)
// WAJIB didaftarkan SEBELUM /:id agar tidak tertangkap oleh parameter :id.
router.get('/summary', authorizeRoles('SuperAdmin', 'Admin'), userController.getUsersSummary);

// POST /api/users (Buat akun user/staf baru 1 langkah atomik - SuperAdmin & Admin)
router.post('/', authorizeRoles('SuperAdmin', 'Admin'), validate(createUserSchema), userController.createUser);

// GET /api/users/:id (Ambil detail user berdasarkan ID - SuperAdmin & Admin)
router.get('/:id', authorizeRoles('SuperAdmin', 'Admin'), validate(userIdParamSchema, 'params'), userController.getUserById);

// PUT /api/users/:id
// Siapa boleh mengubah akun siapa (dan role apa) diatur di userController.updateUser:
// Customer hanya akun sendiri & tanpa role; Admin hanya Customer/Scanner; SuperAdmin semua.
router.put('/:id', authorizeRoles('SuperAdmin', 'Admin', 'Customer'), validate(userIdParamSchema, 'params'), validate(updateUserSchema), userController.updateUser);

// DELETE /api/users/:id (Hapus user - khusus SuperAdmin)
router.delete('/:id', authorizeRoles('SuperAdmin'), validate(userIdParamSchema, 'params'), userController.deleteUser);

module.exports = router;
