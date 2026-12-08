const express = require('express');
const router = express.Router();
const seatsController = require('../controllers/seatsController');
const { verifyToken, authorizeRoles } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validationMiddleware');
const {
  generateSeatsSchema,
  lockSeatsSchema,
  unlockSeatsSchema,
  adminUnlockSeatsSchema,
  deleteSeatsBulkSchema,
  seatIdParamSchema
} = require('../validators/seatValidator');

// Admin/SuperAdmin boleh unlock hingga 100 kursi sekaligus; Customer tetap dibatasi MAX_SEATS_PER_ORDER.
const validateUnlockByRole = (req, res, next) => {
  const isAdmin = req.user && (req.user.role === 'Admin' || req.user.role === 'SuperAdmin');
  return validate(isAdmin ? adminUnlockSeatsSchema : unlockSeatsSchema)(req, res, next);
};

// Lihat kursi per kategori (Publik / Customer bisa akses)
// GET /api/seats?kategori_id=
router.get('/', seatsController.getSeats);

// Admin & SuperAdmin dapat generate kursi massal untuk satu kategori
router.post(
  '/generate',
  verifyToken,
  authorizeRoles('Admin', 'SuperAdmin'),
  validate(generateSeatsSchema),
  seatsController.generateSeats
);

// Customer (dan Admin) dapat mengunci kursi sementara saat akan checkout
router.post(
  '/lock',
  verifyToken,
  authorizeRoles('Customer', 'Admin', 'SuperAdmin'),
  validate(lockSeatsSchema),
  seatsController.lockSeats
);

// Customer (dan Admin) dapat membuka lock kursi
router.post(
  '/unlock',
  verifyToken,
  authorizeRoles('Customer', 'Admin', 'SuperAdmin'),
  validateUnlockByRole,
  seatsController.unlockSeats
);

// Admin & SuperAdmin dapat menghapus kursi available secara massal atau per ID
router.delete(
  '/',
  verifyToken,
  authorizeRoles('Admin', 'SuperAdmin'),
  validate(deleteSeatsBulkSchema),
  seatsController.deleteSeatsBulk
);

router.delete(
  '/:id',
  verifyToken,
  authorizeRoles('Admin', 'SuperAdmin'),
  validate(seatIdParamSchema, 'params'),
  seatsController.deleteSeat
);

module.exports = router;
