const express = require('express');
const router = express.Router();
const genresController = require('../controllers/genresController');
const { verifyToken, authorizeRoles } = require('../middleware/authMiddleware');
const { validate } = require('../middleware/validationMiddleware');
const {
  genreIdParamSchema,
  createGenreSchema,
  updateGenreSchema
} = require('../validators/genreValidator');

// Daftar genre musik (Publik - termasuk event_count)
router.get('/', genresController.getAllGenres);

// Detail genre (Publik - termasuk event_count)
router.get('/:id', validate(genreIdParamSchema, 'params'), genresController.getGenreById);

// Admin & SuperAdmin kelola genre
router.post('/', verifyToken, authorizeRoles('Admin', 'SuperAdmin'), validate(createGenreSchema), genresController.createGenre);
router.put('/:id', verifyToken, authorizeRoles('Admin', 'SuperAdmin'), validate(genreIdParamSchema, 'params'), validate(updateGenreSchema), genresController.updateGenre);
router.delete('/:id', verifyToken, authorizeRoles('Admin', 'SuperAdmin'), validate(genreIdParamSchema, 'params'), genresController.deleteGenre);

module.exports = router;