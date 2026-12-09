const express = require('express');
const router = express.Router();
const venueTypeController = require('../controllers/venueTypesController');
const { verifyToken, authorizeRoles } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validationMiddleware');
const {
  venueTypeIdParamSchema,
  createVenueTypeSchema,
  updateVenueTypeSchema
} = require('../validators/venueTypeValidator');

// Daftar & detail tipe tempat (Publik - termasuk venue_count)
router.get('/', venueTypeController.getAllTypes);
router.get('/:id', validate(venueTypeIdParamSchema, 'params'), venueTypeController.getTypeById);

// Admin & SuperAdmin kelola master tipe tempat
router.post('/', verifyToken, authorizeRoles('Admin', 'SuperAdmin'), validate(createVenueTypeSchema), venueTypeController.createType);
router.put('/:id', verifyToken, authorizeRoles('Admin', 'SuperAdmin'), validate(venueTypeIdParamSchema, 'params'), validate(updateVenueTypeSchema), venueTypeController.updateType);
router.delete('/:id', verifyToken, authorizeRoles('Admin', 'SuperAdmin'), validate(venueTypeIdParamSchema, 'params'), venueTypeController.deleteType);

module.exports = router;
