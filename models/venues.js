const pool = require('../config/db.js');
const supabase = require('../config/supabase.js');

const BASE_SELECT_COLUMNS = 'id, venue_type_id, nama_venue, alamat, kota, kapasitas, gambar_url, created_at';
const FULL_SELECT_COLUMNS = `${BASE_SELECT_COLUMNS}, jumlah_gerbang, denah_url, layout_zones`;

// Escape karakter LIKE/ILIKE (%, _, backslash) agar input search tidak bocor jadi pola
function escapeLike(s) {
  return String(s).replace(/([\\%_])/g, '\\$1');
}

function normalizeNullableString(val) {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  return trimmed === '' ? null : trimmed;
}

function isMissingFacilityColumnsError(err) {
  if (!err) return false;
  if (err.code === '42703' || err.code === 'PGRST204') return true;
  const msg = typeof err.message === 'string' ? err.message : '';
  return /jumlah_gerbang|denah_url|layout_zones/i.test(msg) && /does not exist|schema cache/i.test(msg);
}

function formatVenueRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    venue_type_id: Number(row.venue_type_id),
    nama_venue: row.nama_venue,
    alamat: row.alamat,
    kota: row.kota ?? null,
    kapasitas: row.kapasitas !== null && row.kapasitas !== undefined ? Number(row.kapasitas) : null,
    gambar_url: row.gambar_url ?? null,
    jumlah_gerbang:
      row.jumlah_gerbang !== null && row.jumlah_gerbang !== undefined
        ? Number(row.jumlah_gerbang)
        : null,
    denah_url: row.denah_url ?? null,
    layout_zones: row.layout_zones ?? null,
    created_at: row.created_at,
    venue_types: row.vt_id
      ? {
          id: Number(row.vt_id),
          nama_tipe: row.vt_nama_tipe,
          ikon: row.vt_ikon ?? null,
        }
      : null,
    linked_event_count: Number(row.linked_event_count || 0),
    active_event: row.active_event_id
      ? {
          id: Number(row.active_event_id),
          nama_event: row.active_event_nama,
          status: row.active_event_status,
          waktu_event: row.active_event_waktu,
        }
      : null,
  };
}

function buildEnrichedVenueSelect(includeFacilityCols) {
  const facilityCols = includeFacilityCols
    ? 'v.jumlah_gerbang, v.denah_url, v.layout_zones,'
    : '';
  return `
    SELECT v.id, v.venue_type_id, v.nama_venue, v.alamat, v.kota, v.kapasitas, v.gambar_url,
           ${facilityCols}
           v.created_at,
           vt.id AS vt_id, vt.nama_tipe AS vt_nama_tipe, vt.ikon AS vt_ikon,
           COALESCE(ev_cnt.linked_event_count, 0)::int AS linked_event_count,
           ae.active_event_id, ae.active_event_nama, ae.active_event_status, ae.active_event_waktu
      FROM venues v
      LEFT JOIN venue_types vt ON vt.id = v.venue_type_id
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS linked_event_count
          FROM events e
         WHERE e.venue_id = v.id
      ) ev_cnt ON TRUE
      LEFT JOIN LATERAL (
        SELECT e.id AS active_event_id,
               e.nama_event AS active_event_nama,
               e.status AS active_event_status,
               e.waktu_event AS active_event_waktu
          FROM events e
         WHERE e.venue_id = v.id
           AND e.status IN ('ongoing', 'upcoming')
         ORDER BY CASE WHEN e.status = 'ongoing' THEN 0 ELSE 1 END,
                  e.waktu_event ASC,
                  e.id ASC
         LIMIT 1
      ) ae ON TRUE
  `;
}

const Venue = {
  // Filter kategori (venue_type_id) + search (id/nama/alamat/kota, ILIKE aman) + kota + pagination
  // Menyertakan join venue_types, linked_event_count, dan active_event dalam satu query PostgreSQL.
  async getVenues({ venue_type_id, search, kota, page = 1, limit = 20 } = {}) {
    const whereParts = [];
    const params = [];

    if (venue_type_id !== undefined && venue_type_id !== null && String(venue_type_id).trim() !== '') {
      params.push(Number(venue_type_id));
      whereParts.push(`v.venue_type_id = $${params.length}`);
    }

    if (typeof kota === 'string' && kota.trim() !== '') {
      params.push(`%${escapeLike(kota.trim())}%`);
      whereParts.push(`COALESCE(v.kota, '') ILIKE $${params.length} ESCAPE '\\'`);
    }

    if (typeof search === 'string' && search.trim() !== '') {
      const trimmed = search.trim();
      params.push(`%${escapeLike(trimmed)}%`);
      const likeIdx = params.length;
      const searchClauses = [
        `v.nama_venue ILIKE $${likeIdx} ESCAPE '\\'`,
        `v.alamat ILIKE $${likeIdx} ESCAPE '\\'`,
        `COALESCE(v.kota, '') ILIKE $${likeIdx} ESCAPE '\\'`,
        `v.id::text ILIKE $${likeIdx} ESCAPE '\\'`,
      ];
      if (/^\d+$/.test(trimmed)) {
        const numericId = Number(trimmed);
        if (Number.isSafeInteger(numericId) && numericId > 0) {
          params.push(numericId);
          searchClauses.unshift(`v.id = $${params.length}`);
        }
      }
      whereParts.push(`(${searchClauses.join(' OR ')})`);
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
    const safePage = Math.min(100000, Math.max(1, Number.parseInt(page, 10) || 1));
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
    const offset = (safePage - 1) * safeLimit;

    const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM venues v ${whereSql}`, params);
    const total = countRes.rows[0] ? Number(countRes.rows[0].total) : 0;

    const dataParams = [...params, safeLimit, offset];
    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;

    let dataRes;
    try {
      dataRes = await pool.query(
        `${buildEnrichedVenueSelect(true)} ${whereSql} ORDER BY v.nama_venue ASC, v.id ASC LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        dataParams
      );
    } catch (err) {
      if (!isMissingFacilityColumnsError(err)) throw err;
      dataRes = await pool.query(
        `${buildEnrichedVenueSelect(false)} ${whereSql} ORDER BY v.nama_venue ASC, v.id ASC LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        dataParams
      );
    }

    const totalPages = Math.ceil(total / safeLimit);
    return {
      data: dataRes.rows.map(formatVenueRow),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages,
        total_pages: totalPages,
      },
    };
  },

  async getVenueById(id) {
    let res;
    try {
      res = await pool.query(`${buildEnrichedVenueSelect(true)} WHERE v.id = $1 LIMIT 1`, [id]);
    } catch (err) {
      if (!isMissingFacilityColumnsError(err)) throw err;
      res = await pool.query(`${buildEnrichedVenueSelect(false)} WHERE v.id = $1 LIMIT 1`, [id]);
    }
    return res.rows[0] ? formatVenueRow(res.rows[0]) : null;
  },

  // Ringkasan agregat katalog venue untuk KPI tipe venue, max_capacity, dan daftar kota unik
  async getSummary() {
    const [byTypeRes, totalsRes, citiesRes] = await Promise.all([
      pool.query(`
        SELECT vt.id, vt.nama_tipe, vt.deskripsi, vt.ikon,
               COUNT(v.id)::int AS count,
               COALESCE(
                 (ARRAY_AGG(v.nama_venue ORDER BY v.nama_venue ASC) FILTER (WHERE v.id IS NOT NULL))[1:3],
                 ARRAY[]::text[]
               ) AS sample_names
          FROM venue_types vt
          LEFT JOIN venues v ON v.venue_type_id = vt.id
         GROUP BY vt.id, vt.nama_tipe, vt.deskripsi, vt.ikon
         ORDER BY vt.id ASC
      `),
      pool.query(`
        SELECT COUNT(*)::int AS total_venues,
               GREATEST(COALESCE(MAX(kapasitas), 0), 0)::int AS max_capacity
          FROM venues
      `),
      pool.query(`
        SELECT city
          FROM (
            SELECT DISTINCT ON (LOWER(TRIM(kota))) TRIM(kota) AS city
              FROM venues
             WHERE kota IS NOT NULL AND TRIM(kota) <> ''
             ORDER BY LOWER(TRIM(kota)) ASC, TRIM(kota) ASC
          ) c
         ORDER BY LOWER(city) ASC, city ASC
      `),
    ]);

    return {
      total_venues: totalsRes.rows[0] ? Number(totalsRes.rows[0].total_venues) : 0,
      max_capacity: totalsRes.rows[0] ? Number(totalsRes.rows[0].max_capacity) : 0,
      by_type: byTypeRes.rows.map((row) => ({
        id: Number(row.id),
        nama_tipe: row.nama_tipe,
        deskripsi: row.deskripsi ?? null,
        ikon: row.ikon ?? null,
        count: Number(row.count || 0),
        sample_names: Array.isArray(row.sample_names) ? row.sample_names : [],
      })),
      cities: citiesRes.rows.map((row) => row.city),
    };
  },

  async createVenue({
    venue_type_id,
    nama_venue,
    alamat,
    kota,
    kapasitas,
    gambar_url,
    jumlah_gerbang,
    denah_url,
    layout_zones,
  }) {
    const normalizedKapasitas =
      kapasitas === undefined || kapasitas === '' ? null : kapasitas;
    const baseRow = {
      venue_type_id,
      nama_venue: typeof nama_venue === 'string' ? nama_venue.trim() : nama_venue,
      alamat: typeof alamat === 'string' ? alamat.trim() : alamat,
      kota: normalizeNullableString(kota) ?? null,
      kapasitas: normalizedKapasitas,
      gambar_url: normalizeNullableString(gambar_url) ?? null,
    };

    const hasFacilityValues =
      (jumlah_gerbang !== undefined && jumlah_gerbang !== null && jumlah_gerbang !== '') ||
      (denah_url !== undefined && normalizeNullableString(denah_url) !== null) ||
      (layout_zones !== undefined && layout_zones !== null);

    const rowToInsert = { ...baseRow };
    if (jumlah_gerbang !== undefined) {
      rowToInsert.jumlah_gerbang = jumlah_gerbang === '' ? null : jumlah_gerbang;
    }
    if (denah_url !== undefined) {
      rowToInsert.denah_url = normalizeNullableString(denah_url);
    }
    if (layout_zones !== undefined) {
      rowToInsert.layout_zones = layout_zones;
    }

    const { data, error } = await supabase
      .from('venues')
      .insert([rowToInsert])
      .select(FULL_SELECT_COLUMNS)
      .single();

    if (error && isMissingFacilityColumnsError(error)) {
      if (hasFacilityValues) {
        const migErr = new Error(
          'Kolom metadata gerbang/denah belum tersedia di database. Jalankan migrasi 012_venue_facility_metadata.sql terlebih dahulu.'
        );
        migErr.status = 503;
        throw migErr;
      }
      const fallback = await supabase
        .from('venues')
        .insert([baseRow])
        .select(BASE_SELECT_COLUMNS)
        .single();
      if (fallback.error) throw fallback.error;
      return {
        ...fallback.data,
        jumlah_gerbang: null,
        denah_url: null,
        layout_zones: null,
      };
    }

    if (error) throw error;
    return data;
  },

  async updateVenue(
    id,
    {
      venue_type_id,
      nama_venue,
      alamat,
      kota,
      kapasitas,
      gambar_url,
      jumlah_gerbang,
      denah_url,
      layout_zones,
    }
  ) {
    const baseUpdates = {};
    if (venue_type_id !== undefined) baseUpdates.venue_type_id = venue_type_id;
    if (nama_venue !== undefined) baseUpdates.nama_venue = typeof nama_venue === 'string' ? nama_venue.trim() : nama_venue;
    if (alamat !== undefined) baseUpdates.alamat = typeof alamat === 'string' ? alamat.trim() : alamat;
    if (kota !== undefined) baseUpdates.kota = normalizeNullableString(kota);
    if (kapasitas !== undefined) baseUpdates.kapasitas = kapasitas === '' ? null : kapasitas;
    if (gambar_url !== undefined) baseUpdates.gambar_url = normalizeNullableString(gambar_url);

    const updates = { ...baseUpdates };
    const hasFacilityValues =
      (jumlah_gerbang !== undefined && jumlah_gerbang !== null && jumlah_gerbang !== '') ||
      (denah_url !== undefined && normalizeNullableString(denah_url) !== null) ||
      (layout_zones !== undefined && layout_zones !== null);

    if (jumlah_gerbang !== undefined) updates.jumlah_gerbang = jumlah_gerbang === '' ? null : jumlah_gerbang;
    if (denah_url !== undefined) updates.denah_url = normalizeNullableString(denah_url);
    if (layout_zones !== undefined) updates.layout_zones = layout_zones;

    if (Object.keys(updates).length === 0) {
      return Venue.getVenueById(id);
    }

    const { data, error } = await supabase
      .from('venues')
      .update(updates)
      .eq('id', id)
      .select(FULL_SELECT_COLUMNS)
      .maybeSingle();

    if (error && isMissingFacilityColumnsError(error)) {
      if (hasFacilityValues) {
        const migErr = new Error(
          'Kolom metadata gerbang/denah belum tersedia di database. Jalankan migrasi 012_venue_facility_metadata.sql terlebih dahulu.'
        );
        migErr.status = 503;
        throw migErr;
      }
      if (Object.keys(baseUpdates).length === 0) {
        return Venue.getVenueById(id);
      }
      const fallback = await supabase
        .from('venues')
        .update(baseUpdates)
        .eq('id', id)
        .select(BASE_SELECT_COLUMNS)
        .maybeSingle();
      if (fallback.error) throw fallback.error;
      return fallback.data
        ? {
            ...fallback.data,
            jumlah_gerbang: null,
            denah_url: null,
            layout_zones: null,
          }
        : null;
    }

    if (error) throw error;
    return data;
  },

  async deleteVenue(id) {
    const { data, error } = await supabase
      .from('venues')
      .delete()
      .eq('id', id)
      .select('id, nama_venue')
      .maybeSingle();
    if (error) throw error;
    return data;
  },
};

module.exports = Venue;
