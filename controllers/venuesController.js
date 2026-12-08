const Venue = require('../models/venues.js');
const VenueType = require('../models/venueTypes.js');
const storageService = require('../utils/storageService');
const { isValidHttpUrl, MAX_PG_INT } = require('../validators/venueValidator');
const { mapError } = require('../utils/httpError.js');

const VENUE_BUCKET = 'venues';

const venuesController = {
  getVenues: async (req, res) => {
    try {
      const { venue_type_id, search, q, kota, page, limit } = req.query;
      if (venue_type_id !== undefined && venue_type_id !== '') {
        const trimmedTypeId = String(venue_type_id).trim();
        const parsedTypeId = Number(trimmedTypeId);
        if (!/^\d+$/.test(trimmedTypeId) || !Number.isSafeInteger(parsedTypeId) || parsedTypeId <= 0 || parsedTypeId > MAX_PG_INT) {
          return res.status(400).json({ success: false, message: 'Filter venue_type_id harus berupa angka bulat positif.' });
        }
      }
      const effectiveSearch = typeof search === 'string' && search.trim() !== '' ? search : q;
      if (typeof effectiveSearch === 'string' && effectiveSearch.trim().length > 200) {
        return res.status(400).json({ success: false, message: 'Parameter search maksimal 200 karakter.' });
      }
      if (typeof kota === 'string' && kota.trim().length > 100) {
        return res.status(400).json({ success: false, message: 'Parameter kota maksimal 100 karakter.' });
      }
      const result = await Venue.getVenues({ venue_type_id, search: effectiveSearch, kota, page, limit });
      res.status(200).json({ success: true, message: 'Daftar tempat', data: result.data, pagination: result.pagination });
    } catch (error) {
      mapError(error, res, 'Error on venues');
    }
  },

  getVenueSummary: async (req, res) => {
    try {
      const summary = await Venue.getSummary();
      res.status(200).json({ success: true, message: 'Ringkasan katalog tempat', data: summary });
    } catch (error) {
      mapError(error, res, 'Error on venue summary');
    }
  },

  getVenueById: async (req, res) => {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : req.params.id;
      const result = await Venue.getVenueById(id);
      if (!result) {
        return res.status(404).json({ success: false, message: 'Tempat dengan ID ' + id + ' tidak ditemukan.' });
      }
      res.status(200).json({ success: true, message: 'Detail tempat', data: result });
    } catch (error) {
      mapError(error, res, 'Error on venues');
    }
  },

  createVenue: async (req, res) => {
    try {
      const body = req.validated || req.body || {};
      const {
        venue_type_id,
        nama_venue,
        alamat,
        kota,
        kapasitas,
        gambar_url,
        jumlah_gerbang,
        denah_url,
        layout_zones
      } = body;
      const normalizedKapasitas =
        typeof kapasitas === 'string' && kapasitas.trim() === '' ? null : kapasitas;
      const normalizedGerbang =
        typeof jumlah_gerbang === 'string' && jumlah_gerbang.trim() === '' ? null : jumlah_gerbang;

      if (!venue_type_id || !nama_venue || !alamat) {
        return res.status(400).json({ success: false, message: 'venue_type_id, nama_venue, dan alamat wajib diisi.' });
      }
      if (
        normalizedKapasitas !== undefined &&
        normalizedKapasitas !== null &&
        (!Number.isInteger(Number(normalizedKapasitas)) || Number(normalizedKapasitas) <= 0 || Number(normalizedKapasitas) > MAX_PG_INT)
      ) {
        return res.status(400).json({ success: false, message: 'kapasitas harus berupa angka bulat positif yang valid.' });
      }
      if (
        normalizedGerbang !== undefined &&
        normalizedGerbang !== null &&
        (!Number.isInteger(Number(normalizedGerbang)) || Number(normalizedGerbang) <= 0 || Number(normalizedGerbang) > MAX_PG_INT)
      ) {
        return res.status(400).json({ success: false, message: 'jumlah_gerbang harus berupa angka bulat positif yang valid.' });
      }
      if (!req.file && typeof gambar_url === 'string' && gambar_url.trim() !== '' && !isValidHttpUrl(gambar_url.trim())) {
        return res.status(400).json({ success: false, message: 'URL gambar harus berupa URL http:// atau https:// yang valid.' });
      }
      if (typeof denah_url === 'string' && denah_url.trim() !== '' && !isValidHttpUrl(denah_url.trim())) {
        return res.status(400).json({ success: false, message: 'URL denah harus berupa URL http:// atau https:// yang valid.' });
      }

      const tipe = await VenueType.getTypeById(venue_type_id);
      if (!tipe) {
        return res.status(404).json({ success: false, message: 'Tipe tempat dengan ID ' + venue_type_id + ' tidak ditemukan.' });
      }

      let uploaded = null;
      let finalGambarUrl = null;
      if (req.file) {
        uploaded = await storageService.uploadFile(req.file, VENUE_BUCKET, 'venues');
        finalGambarUrl = uploaded;
      } else if (typeof gambar_url === 'string' && gambar_url.trim() !== '') {
        finalGambarUrl = gambar_url.trim();
      }

      const createPayload = {
        venue_type_id,
        nama_venue,
        alamat,
        kota,
        kapasitas: normalizedKapasitas !== undefined && normalizedKapasitas !== null ? Number(normalizedKapasitas) : normalizedKapasitas,
        gambar_url: finalGambarUrl
      };
      if (normalizedGerbang !== undefined) {
        createPayload.jumlah_gerbang = normalizedGerbang !== null ? Number(normalizedGerbang) : null;
      }
      if (denah_url !== undefined) {
        createPayload.denah_url = typeof denah_url === 'string' ? (denah_url.trim() || null) : denah_url;
      }
      if (layout_zones !== undefined) {
        createPayload.layout_zones = layout_zones;
      }

      let result;
      try {
        result = await Venue.createVenue(createPayload);
      } catch (dbErr) {
        if (uploaded) await storageService.deleteFile(uploaded, VENUE_BUCKET);
        throw dbErr;
      }
      res.status(201).json({ success: true, message: 'Tempat berhasil dibuat', data: result });
    } catch (error) {
      mapError(error, res, 'Error on venues');
    }
  },

  updateVenue: async (req, res) => {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : req.params.id;
      const body = req.validated || req.body || {};
      const {
        venue_type_id,
        nama_venue,
        alamat,
        kota,
        kapasitas,
        gambar_url,
        jumlah_gerbang,
        denah_url,
        layout_zones
      } = body;
      const normalizedKapasitas =
        typeof kapasitas === 'string' && kapasitas.trim() === '' ? null : kapasitas;
      const normalizedGerbang =
        typeof jumlah_gerbang === 'string' && jumlah_gerbang.trim() === '' ? null : jumlah_gerbang;

      const existing = await Venue.getVenueById(id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Tempat dengan ID ' + id + ' tidak ditemukan.' });
      }
      if (venue_type_id !== undefined) {
        const tipe = await VenueType.getTypeById(venue_type_id);
        if (!tipe) {
          return res.status(404).json({ success: false, message: 'Tipe tempat dengan ID ' + venue_type_id + ' tidak ditemukan.' });
        }
      }
      if (
        normalizedKapasitas !== undefined &&
        normalizedKapasitas !== null &&
        (!Number.isInteger(Number(normalizedKapasitas)) || Number(normalizedKapasitas) <= 0 || Number(normalizedKapasitas) > MAX_PG_INT)
      ) {
        return res.status(400).json({ success: false, message: 'kapasitas harus berupa angka bulat positif yang valid.' });
      }
      if (
        normalizedGerbang !== undefined &&
        normalizedGerbang !== null &&
        (!Number.isInteger(Number(normalizedGerbang)) || Number(normalizedGerbang) <= 0 || Number(normalizedGerbang) > MAX_PG_INT)
      ) {
        return res.status(400).json({ success: false, message: 'jumlah_gerbang harus berupa angka bulat positif yang valid.' });
      }
      if (!req.file && typeof gambar_url === 'string' && gambar_url.trim() !== '' && !isValidHttpUrl(gambar_url.trim())) {
        return res.status(400).json({ success: false, message: 'URL gambar harus berupa URL http:// atau https:// yang valid.' });
      }
      if (typeof denah_url === 'string' && denah_url.trim() !== '' && !isValidHttpUrl(denah_url.trim())) {
        return res.status(400).json({ success: false, message: 'URL denah harus berupa URL http:// atau https:// yang valid.' });
      }

      // Prioritaskan req.file bila ada upload; jika tidak ada file:
      // - gambar_url === null / '' -> hapus foto (set null + bersihkan file lama di bucket)
      // - gambar_url === 'http(s)://...' -> ganti ke URL eksternal (+ bersihkan file lama bila berubah)
      // - gambar_url === undefined -> pertahankan existing.gambar_url
      let uploaded = null;
      let nextGambarUrl;
      if (req.file) {
        uploaded = await storageService.uploadFile(req.file, VENUE_BUCKET, 'venues');
        nextGambarUrl = uploaded;
      } else if (gambar_url !== undefined) {
        nextGambarUrl =
          typeof gambar_url === 'string' ? (gambar_url.trim() || null) : gambar_url;
      }

      const nextDenahUrl =
        denah_url !== undefined
          ? (typeof denah_url === 'string' ? (denah_url.trim() || null) : denah_url)
          : undefined;

      const updatePayload = {
        venue_type_id,
        nama_venue,
        alamat,
        kota,
        kapasitas: normalizedKapasitas !== undefined && normalizedKapasitas !== null ? Number(normalizedKapasitas) : normalizedKapasitas,
        gambar_url: nextGambarUrl
      };
      if (normalizedGerbang !== undefined) {
        updatePayload.jumlah_gerbang = normalizedGerbang !== null ? Number(normalizedGerbang) : null;
      }
      if (nextDenahUrl !== undefined) {
        updatePayload.denah_url = nextDenahUrl;
      }
      if (layout_zones !== undefined) {
        updatePayload.layout_zones = layout_zones;
      }

      let result;
      try {
        result = await Venue.updateVenue(id, updatePayload);
      } catch (dbErr) {
        if (uploaded) await storageService.deleteFile(uploaded, VENUE_BUCKET);
        throw dbErr;
      }

      if (!result) {
        if (uploaded) await storageService.deleteFile(uploaded, VENUE_BUCKET);
        return res.status(404).json({ success: false, message: 'Tempat dengan ID ' + id + ' tidak ditemukan.' });
      }

      const finalActiveGambar =
        nextGambarUrl !== undefined ? nextGambarUrl : existing.gambar_url;
      const finalActiveDenah =
        nextDenahUrl !== undefined ? nextDenahUrl : existing.denah_url;

      const photoChanged =
        Boolean(uploaded) ||
        (nextGambarUrl !== undefined && nextGambarUrl !== existing.gambar_url);
      if (
        photoChanged &&
        existing.gambar_url &&
        existing.gambar_url !== finalActiveDenah
      ) {
        await storageService.deleteFile(existing.gambar_url, VENUE_BUCKET);
      }
      if (
        nextDenahUrl !== undefined &&
        nextDenahUrl !== existing.denah_url &&
        existing.denah_url &&
        existing.denah_url !== finalActiveGambar
      ) {
        await storageService.deleteFile(existing.denah_url, VENUE_BUCKET);
      }

      res.status(200).json({ success: true, message: 'Tempat berhasil diperbarui', data: result });
    } catch (error) {
      mapError(error, res, 'Error on venues');
    }
  },

  deleteVenue: async (req, res) => {
    try {
      const id = req.validated && req.validated.id !== undefined ? req.validated.id : req.params.id;
      const existing = await Venue.getVenueById(id);
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Tempat dengan ID ' + id + ' tidak ditemukan.' });
      }
      const result = await Venue.deleteVenue(id);
      if (!result) {
        return res.status(404).json({ success: false, message: 'Tempat dengan ID ' + id + ' tidak ditemukan.' });
      }
      if (existing.gambar_url) {
        await storageService.deleteFile(existing.gambar_url, VENUE_BUCKET);
      }
      if (existing.denah_url && existing.denah_url !== existing.gambar_url) {
        await storageService.deleteFile(existing.denah_url, VENUE_BUCKET);
      }
      res.status(200).json({ success: true, message: 'Tempat berhasil dihapus', data: result });
    } catch (error) {
      if (error.code === '23503') {
        return res.status(409).json({ success: false, message: 'Tempat ini masih dipakai oleh event dan tidak dapat dihapus.' });
      }
      mapError(error, res, 'Error on venues');
    }
  },
};

module.exports = venuesController;
