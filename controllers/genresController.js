const Genre = require('../models/genres.js');
const { mapError } = require('../utils/httpError.js');

const genresController = {
  getAllGenres: async (req, res) => {
    try {
      const result = await Genre.getAllGenres();
      res.status(200).json({ success: true, message: 'Daftar genre musik', data: result });
    } catch (error) {
      mapError(error, res, 'Error on genres');
    }
  },

  getGenreById: async (req, res) => {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : req.params.id;
      const result = await Genre.getGenreById(id);
      if (!result) {
        return res.status(404).json({ success: false, message: 'Genre dengan ID ' + id + ' tidak ditemukan.' });
      }
      res.status(200).json({ success: true, message: 'Detail genre', data: result });
    } catch (error) {
      mapError(error, res, 'Error on genres');
    }
  },

  createGenre: async (req, res) => {
    try {
      const body = req.validated || req.body || {};
      const { nama_genre, deskripsi } = body;
      if (!nama_genre || !String(nama_genre).trim()) {
        return res.status(400).json({ success: false, message: 'nama_genre wajib diisi.' });
      }
      const trimmedName = String(nama_genre).trim();
      const duplicate = await Genre.findByNormalizedName(trimmedName);
      if (duplicate) {
        return res.status(409).json({ success: false, message: 'Genre dengan nama tersebut sudah ada.' });
      }
      const result = await Genre.createGenre({
        nama_genre: trimmedName,
        deskripsi
      });
      res.status(201).json({
        success: true,
        message: 'Genre berhasil dibuat',
        data: { ...result, event_count: result && result.event_count !== undefined ? result.event_count : 0 }
      });
    } catch (error) {
      if (error && error.code === '23505') {
        return res.status(409).json({ success: false, message: 'Genre dengan nama tersebut sudah ada.' });
      }
      mapError(error, res, 'Error on genres');
    }
  },

  updateGenre: async (req, res) => {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : req.params.id;
      const body = req.validated || req.body || {};
      const { nama_genre, deskripsi } = body;

      if (nama_genre !== undefined && (typeof nama_genre !== 'string' || !nama_genre.trim())) {
        return res.status(400).json({ success: false, message: 'nama_genre tidak boleh kosong.' });
      }

      const existing = await Genre.getGenreById(id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Genre dengan ID ' + id + ' tidak ditemukan.' });
      }
      if (nama_genre !== undefined) {
        const duplicate = await Genre.findByNormalizedName(nama_genre.trim(), id);
        if (duplicate) {
          return res.status(409).json({ success: false, message: 'Genre dengan nama tersebut sudah ada.' });
        }
      }
      const result = await Genre.updateGenre(id, { nama_genre, deskripsi });
      if (!result) {
        return res.status(404).json({ success: false, message: 'Genre dengan ID ' + id + ' tidak ditemukan.' });
      }
      res.status(200).json({
        success: true,
        message: 'Genre berhasil diperbarui',
        data: {
          ...result,
          event_count: result.event_count !== undefined ? result.event_count : Number(existing.event_count || 0)
        }
      });
    } catch (error) {
      if (error && error.code === '23505') {
        return res.status(409).json({ success: false, message: 'Genre dengan nama tersebut sudah ada.' });
      }
      mapError(error, res, 'Error on genres');
    }
  },

  deleteGenre: async (req, res) => {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : req.params.id;
      const existing = await Genre.getGenreById(id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Genre dengan ID ' + id + ' tidak ditemukan.' });
      }
      if (Number(existing.event_count || 0) > 0) {
        return res.status(409).json({ success: false, message: 'Genre ini masih dipakai oleh event dan tidak dapat dihapus.' });
      }
      const result = await Genre.deleteGenre(id);
      if (!result) {
        return res.status(404).json({ success: false, message: 'Genre dengan ID ' + id + ' tidak ditemukan.' });
      }
      res.status(200).json({ success: true, message: 'Genre berhasil dihapus', data: result });
    } catch (error) {
      if (error && error.code === '23503') {
        return res.status(409).json({ success: false, message: 'Genre ini masih dipakai oleh event dan tidak dapat dihapus.' });
      }
      mapError(error, res, 'Error on genres');
    }
  },
};

module.exports = genresController;