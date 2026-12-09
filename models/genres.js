const pool = require('../config/db.js');
const supabase = require('../config/supabase.js');

const BASE_SELECT_COLUMNS = 'id, nama_genre, deskripsi, created_at';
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

function formatGenreRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    nama_genre: row.nama_genre,
    deskripsi: row.deskripsi ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at ?? row.created_at ?? null,
    event_count: Number(row.event_count || 0),
  };
}

function buildGenreSelect(includeUpdatedAt) {
  const updatedCol = includeUpdatedAt ? ', g.updated_at' : '';
  return `
    SELECT g.id, g.nama_genre, g.deskripsi, g.created_at${updatedCol},
           COUNT(e.id)::int AS event_count
      FROM genres g
      LEFT JOIN events e ON e.genre_id = g.id
  `;
}

function buildGenreGroupBy(includeUpdatedAt) {
  const updatedCol = includeUpdatedAt ? ', g.updated_at' : '';
  return `GROUP BY g.id, g.nama_genre, g.deskripsi, g.created_at${updatedCol}`;
}

const Genre = {
  async getAllGenres() {
    let res;
    try {
      res = await pool.query(
        `${buildGenreSelect(true)} ${buildGenreGroupBy(true)} ORDER BY g.id ASC`
      );
    } catch (err) {
      if (!isMissingUpdatedAtError(err)) throw err;
      res = await pool.query(
        `${buildGenreSelect(false)} ${buildGenreGroupBy(false)} ORDER BY g.id ASC`
      );
    }
    return res.rows.map(formatGenreRow);
  },

  async getGenreById(id) {
    let res;
    try {
      res = await pool.query(
        `${buildGenreSelect(true)} WHERE g.id = $1 ${buildGenreGroupBy(true)} LIMIT 1`,
        [id]
      );
    } catch (err) {
      if (!isMissingUpdatedAtError(err)) throw err;
      res = await pool.query(
        `${buildGenreSelect(false)} WHERE g.id = $1 ${buildGenreGroupBy(false)} LIMIT 1`,
        [id]
      );
    }
    return res.rows[0] ? formatGenreRow(res.rows[0]) : null;
  },

  async findByNormalizedName(namaGenre, excludeId = null) {
    const normalized = typeof namaGenre === 'string' ? namaGenre.trim() : '';
    if (!normalized) return null;
    const params = [normalized];
    let sql = 'SELECT id, nama_genre FROM genres WHERE LOWER(TRIM(nama_genre)) = LOWER($1)';
    if (excludeId !== null && excludeId !== undefined) {
      params.push(excludeId);
      sql += ' AND id <> $2';
    }
    sql += ' LIMIT 1';
    const res = await pool.query(sql, params);
    return res.rows[0]
      ? { id: Number(res.rows[0].id), nama_genre: res.rows[0].nama_genre }
      : null;
  },

  async createGenre({ nama_genre, deskripsi }) {
    const row = {
      nama_genre: typeof nama_genre === 'string' ? nama_genre.trim() : nama_genre,
      deskripsi: normalizeNullableString(deskripsi) ?? null,
    };
    const { data, error } = await supabase
      .from('genres')
      .insert([row])
      .select(FULL_SELECT_COLUMNS)
      .single();

    if (error && isMissingUpdatedAtError(error)) {
      const fallback = await supabase
        .from('genres')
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

  async updateGenre(id, { nama_genre, deskripsi }) {
    const baseUpdates = {};
    if (nama_genre !== undefined) {
      baseUpdates.nama_genre = typeof nama_genre === 'string' ? nama_genre.trim() : nama_genre;
    }
    if (deskripsi !== undefined) {
      baseUpdates.deskripsi = normalizeNullableString(deskripsi);
    }

    if (Object.keys(baseUpdates).length === 0) {
      return Genre.getGenreById(id);
    }

    const updates = { ...baseUpdates, updated_at: new Date().toISOString() };
    const { data, error } = await supabase
      .from('genres')
      .update(updates)
      .eq('id', id)
      .select(FULL_SELECT_COLUMNS)
      .maybeSingle();

    if (error && isMissingUpdatedAtError(error)) {
      const fallback = await supabase
        .from('genres')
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

  async deleteGenre(id) {
    const { data, error } = await supabase
      .from('genres')
      .delete()
      .eq('id', id)
      .select('id, nama_genre')
      .maybeSingle();
    if (error) throw error;
    return data;
  },
};

module.exports = Genre;