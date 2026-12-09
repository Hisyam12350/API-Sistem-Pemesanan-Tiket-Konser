const VenueType = require('../models/venueTypes.js');
const { ICON_SLUG_REGEX } = require('../validators/venueTypeValidator');
const { mapError } = require('../utils/httpError.js');

const venueTypeController = {
  getAllTypes: async (req, res) => {
    try {
      const result = await VenueType.getAllTypes();
      res.status(200).json({ success: true, message: 'Daftar tipe tempat', data: result });
    } catch (error) {
      mapError(error, res, 'Error on venue types');
    }
  },

  getTypeById: async (req, res) => {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : req.params.id;
      const result = await VenueType.getTypeById(id);
      if (!result) {
        return res.status(404).json({ success: false, message: 'Tipe tempat dengan ID ' + id + ' tidak ditemukan.' });
      }
      res.status(200).json({ success: true, message: 'Detail tipe tempat', data: result });
    } catch (error) {
      mapError(error, res, 'Error on venue types');
    }
  },

  createType: async (req, res) => {
    try {
      const body = req.validated || req.body || {};
      const { nama_tipe, deskripsi, ikon } = body;
      if (!nama_tipe || !String(nama_tipe).trim()) {
        return res.status(400).json({ success: false, message: 'nama_tipe wajib diisi.' });
      }
      if (typeof ikon === 'string' && ikon.trim() !== '' && !ICON_SLUG_REGEX.test(ikon.trim())) {
        return res.status(400).json({ success: false, message: 'Ikon hanya boleh berisi huruf kecil, angka, dan tanda hubung (-).' });
      }
      const trimmedName = String(nama_tipe).trim();
      const duplicate = await VenueType.findByNormalizedName(trimmedName);
      if (duplicate) {
        return res.status(409).json({ success: false, message: 'Tipe tempat dengan nama tersebut sudah ada.' });
      }
      const result = await VenueType.createType({
        nama_tipe: trimmedName,
        deskripsi,
        ikon
      });
      res.status(201).json({
        success: true,
        message: 'Tipe tempat berhasil dibuat',
        data: { ...result, venue_count: result && result.venue_count !== undefined ? result.venue_count : 0 }
      });
    } catch (error) {
      if (error && error.code === '23505') {
        return res.status(409).json({ success: false, message: 'Tipe tempat dengan nama tersebut sudah ada.' });
      }
      mapError(error, res, 'Error on venue types');
    }
  },

  updateType: async (req, res) => {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : req.params.id;
      const body = req.validated || req.body || {};
      const { nama_tipe, deskripsi, ikon } = body;

      if (nama_tipe !== undefined && (typeof nama_tipe !== 'string' || !nama_tipe.trim())) {
        return res.status(400).json({ success: false, message: 'nama_tipe tidak boleh kosong.' });
      }
      if (typeof ikon === 'string' && ikon.trim() !== '' && !ICON_SLUG_REGEX.test(ikon.trim())) {
        return res.status(400).json({ success: false, message: 'Ikon hanya boleh berisi huruf kecil, angka, dan tanda hubung (-).' });
      }

      const existing = await VenueType.getTypeById(id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Tipe tempat dengan ID ' + id + ' tidak ditemukan.' });
      }
      if (nama_tipe !== undefined) {
        const duplicate = await VenueType.findByNormalizedName(nama_tipe.trim(), id);
        if (duplicate) {
          return res.status(409).json({ success: false, message: 'Tipe tempat dengan nama tersebut sudah ada.' });
        }
      }

      const result = await VenueType.updateType(id, { nama_tipe, deskripsi, ikon });
      if (!result) {
        return res.status(404).json({ success: false, message: 'Tipe tempat dengan ID ' + id + ' tidak ditemukan.' });
      }

      res.status(200).json({
        success: true,
        message: 'Tipe tempat berhasil diperbarui',
        data: {
          ...result,
          venue_count: result.venue_count !== undefined ? result.venue_count : Number(existing.venue_count || 0)
        }
      });
    } catch (error) {
      if (error && error.code === '23505') {
        return res.status(409).json({ success: false, message: 'Tipe tempat dengan nama tersebut sudah ada.' });
      }
      mapError(error, res, 'Error on venue types');
    }
  },

  deleteType: async (req, res) => {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : req.params.id;
      const existing = await VenueType.getTypeById(id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Tipe tempat dengan ID ' + id + ' tidak ditemukan.' });
      }
      if (Number(existing.venue_count || 0) > 0) {
        return res.status(409).json({ success: false, message: 'Tipe ini masih dipakai oleh venue dan tidak dapat dihapus.' });
      }
      const result = await VenueType.deleteType(id);
      if (!result) {
        return res.status(404).json({ success: false, message: 'Tipe tempat dengan ID ' + id + ' tidak ditemukan.' });
      }
      res.status(200).json({ success: true, message: 'Tipe tempat berhasil dihapus', data: result });
    } catch (error) {
      if (error && error.code === '23503') {
        return res.status(409).json({ success: false, message: 'Tipe ini masih dipakai oleh venue dan tidak dapat dihapus.' });
      }
      mapError(error, res, 'Error on venue types');
    }
  },
};

module.exports = venueTypeController;
