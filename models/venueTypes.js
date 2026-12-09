const pool = require('../config/db.js');
const supabase = require('../config/supabase.js');

const BASE_SELECT_COLUMNS = 'id, nama_tipe, deskripsi, ikon, created_at';
const FULL_SELECT_COLUMNS = `${BASE_SELECT_COLUMNS}, updated_at`;

function normalizeNullableString(val) {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  return trimmed === '' ? null : trimmed;
}

function isMissingUpdatedAtError(err) {
  if (!err) return false;
  if (err.code === '42703' || err.code === 'PGRST204') return true;
  const msg = typeof err.message === 'string' ? err.message : '';
  return /updated_at/i.test(msg) && /does not exist|schema cache/i.test(msg);
}

function formatVenueTypeRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    nama_tipe: row.nama_tipe,
    deskripsi: row.deskripsi ?? null,
    ikon: row.ikon ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at ?? row.created_at ?? null,
    venue_count: Number(row.venue_count || 0),
  };
}

function buildVenueTypeSelect(includeUpdatedAt) {
  const updatedCol = includeUpdatedAt ? ', vt.updated_at' : '';
  return `
    SELECT vt.id, vt.nama_tipe, vt.deskripsi, vt.ikon, vt.created_at${updatedCol},
           COUNT(v.id)::int AS venue_count
      FROM venue_types vt
      LEFT JOIN venues v ON v.venue_type_id = vt.id
  `;
}

function buildVenueTypeGroupBy(includeUpdatedAt) {
  const updatedCol = includeUpdatedAt ? ', vt.updated_at' : '';
  return `GROUP BY vt.id, vt.nama_tipe, vt.deskripsi, vt.ikon, vt.created_at${updatedCol}`;
}

const VenueType = {
  async getAllTypes() {
    let res;
    try {
      res = await pool.query(
        `${buildVenueTypeSelect(true)} ${buildVenueTypeGroupBy(true)} ORDER BY vt.id ASC`
      );
    } catch (err) {
      if (!isMissingUpdatedAtError(err)) throw err;
      res = await pool.query(
        `${buildVenueTypeSelect(false)} ${buildVenueTypeGroupBy(false)} ORDER BY vt.id ASC`
      );
    }
    return res.rows.map(formatVenueTypeRow);
  },

  async getTypeById(id) {
    let res;
    try {
      res = await pool.query(
        `${buildVenueTypeSelect(true)} WHERE vt.id = $1 ${buildVenueTypeGroupBy(true)} LIMIT 1`,
        [id]
      );
    } catch (err) {
      if (!isMissingUpdatedAtError(err)) throw err;
      res = await pool.query(
        `${buildVenueTypeSelect(false)} WHERE vt.id = $1 ${buildVenueTypeGroupBy(false)} LIMIT 1`,
        [id]
      );
    }
    return res.rows[0] ? formatVenueTypeRow(res.rows[0]) : null;
  },

  async findByNormalizedName(namaTipe, excludeId = null) {
    const normalized = typeof namaTipe === 'string' ? namaTipe.trim() : '';
    if (!normalized) return null;
    const params = [normalized];
    let sql = 'SELECT id, nama_tipe FROM venue_types WHERE LOWER(TRIM(nama_tipe)) = LOWER($1)';
    if (excludeId !== null && excludeId !== undefined) {
      params.push(excludeId);
      sql += ' AND id <> $2';
    }
    sql += ' LIMIT 1';
    const res = await pool.query(sql, params);
    return res.rows[0]
      ? { id: Number(res.rows[0].id), nama_tipe: res.rows[0].nama_tipe }
      : null;
  },

  async createType({ nama_tipe, deskripsi, ikon }) {
    const row = {
      nama_tipe: typeof nama_tipe === 'string' ? nama_tipe.trim() : nama_tipe,
      deskripsi: normalizeNullableString(deskripsi) ?? null,
      ikon: normalizeNullableString(ikon) ?? null,
    };
    const { data, error } = await supabase
      .from('venue_types')
      .insert([row])
      .select(FULL_SELECT_COLUMNS)
      .single();

    if (error && isMissingUpdatedAtError(error)) {
      const fallback = await supabase
        .from('venue_types')
        .insert([row])
        .select(BASE_SELECT_COLUMNS)
        .single();
      if (fallback.error) throw fallback.error;
      return {
        ...fallback.data,
        updated_at: fallback.data.created_at ?? null,
      };
    }

    if (error) throw error;
    return {
      ...data,
      updated_at: data.updated_at ?? data.created_at ?? null,
    };
  },

  async updateType(id, { nama_tipe, deskripsi, ikon }) {
    const baseUpdates = {};
    if (nama_tipe !== undefined) {
      baseUpdates.nama_tipe = typeof nama_tipe === 'string' ? nama_tipe.trim() : nama_tipe;
    }
    if (deskripsi !== undefined) {
      baseUpdates.deskripsi = normalizeNullableString(deskripsi);
    }
    if (ikon !== undefined) {
      baseUpdates.ikon = normalizeNullableString(ikon);
    }

    if (Object.keys(baseUpdates).length === 0) {
      return VenueType.getTypeById(id);
    }

    const updates = { ...baseUpdates, updated_at: new Date().toISOString() };
    const { data, error } = await supabase
      .from('venue_types')
      .update(updates)
      .eq('id', id)
      .select(FULL_SELECT_COLUMNS)
      .maybeSingle();

    if (error && isMissingUpdatedAtError(error)) {
      const fallback = await supabase
        .from('venue_types')
        .update(baseUpdates)
        .eq('id', id)
        .select(BASE_SELECT_COLUMNS)
        .maybeSingle();
      if (fallback.error) throw fallback.error;
      return fallback.data
        ? { ...fallback.data, updated_at: fallback.data.created_at ?? null }
        : null;
    }

    if (error) throw error;
    return data
      ? { ...data, updated_at: data.updated_at ?? data.created_at ?? null }
      : null;
  },

  async deleteType(id) {
    const { data, error } = await supabase
      .from('venue_types')
      .delete()
      .eq('id', id)
      .select('id, nama_tipe')
      .maybeSingle();
    if (error) throw error;
    return data;
  },
};

module.exports = VenueType;
