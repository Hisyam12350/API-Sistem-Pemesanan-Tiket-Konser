const express = require('express');
const router = express.Router();
const venuesController = require('../controllers/venuesController');
const { verifyToken, authorizeRoles } = require('../middleware/authMiddleware');
const upload = require('../middleware/uploadMiddleware');
const { validate } = require('../middleware/validationMiddleware');
const { venueIdParamSchema, createVenueSchema, updateVenueSchema } = require('../validators/venueValidator');
const { uploadLimiter } = require('../middleware/rateLimiter');

// Daftar tempat dengan filter kategori + search (termasuk ID) + pagination (Publik)
router.get('/', venuesController.getVenues);

// Ringkasan agregat KPI tipe venue, kapasitas maks, dan daftar kota unik (harus di atas '/:id')
router.get('/summary', venuesController.getVenueSummary);

// Cek detail sebelum memilih (Publik - termasuk venue_types, linked_event_count, active_event)
router.get('/:id', validate(venueIdParamSchema, 'params'), venuesController.getVenueById);

// Admin kelola venue manual (+ upload gambar via field 'gambar')
router.post('/', verifyToken, authorizeRoles('Admin', 'SuperAdmin'), uploadLimiter, upload.single('gambar'), validate(createVenueSchema), venuesController.createVenue);
router.put('/:id', verifyToken, authorizeRoles('Admin', 'SuperAdmin'), validate(venueIdParamSchema, 'params'), uploadLimiter, upload.single('gambar'), validate(updateVenueSchema), venuesController.updateVenue);
router.delete('/:id', verifyToken, authorizeRoles('Admin', 'SuperAdmin'), validate(venueIdParamSchema, 'params'), venuesController.deleteVenue);

module.exports = router;
