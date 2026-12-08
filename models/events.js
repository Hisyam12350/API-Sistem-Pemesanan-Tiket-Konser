const supabase = require('../config/supabase.js');

const Event = {
  async createEvents({ nama_event, lokasi, waktu_event, banner_url, status = 'upcoming', venue_id, genre_id, deskripsi, detail_lokasi }) {
    const { data, error } = await supabase
      .from('events')
      .insert([{
        nama_event,
        lokasi,
        waktu_event,
        banner_url,
        status,
        venue_id: venue_id !== undefined ? venue_id : null,
        genre_id: genre_id !== undefined ? genre_id : null,
        deskripsi: deskripsi !== undefined ? deskripsi : null,
        detail_lokasi: detail_lokasi !== undefined ? detail_lokasi : null,
      }])
      .select()
      .single();

    if (error) throw error;
    return data;
  },

  async getAllEvents(filters = {}) {
    const { status, genre_id, venue_id, search, q, page, limit } = filters;
    const hasPagination =
      (page !== undefined && page !== '') || (limit !== undefined && limit !== '');

    const cols = '*, venues(id, nama_venue, alamat, kota, kapasitas, venue_type_id), genres(id, nama_genre)';
    let query = (
      hasPagination
        ? supabase.from('events').select(cols, { count: 'exact' })
        : supabase.from('events').select(cols)
    ).order('id', { ascending: true });

    const allowedStatuses = ['upcoming', 'ongoing', 'completed'];
    if (status && allowedStatuses.includes(String(status).toLowerCase())) {
      query = query.eq('status', String(status).toLowerCase());
    }
    if (genre_id && /^\d+$/.test(String(genre_id))) {
      query = query.eq('genre_id', Number(genre_id));
    }
    if (venue_id && /^\d+$/.test(String(venue_id))) {
      query = query.eq('venue_id', Number(venue_id));
    }

    const rawSearch = typeof search === 'string' && search.trim() ? search : q;
    if (typeof rawSearch === 'string' && rawSearch.trim()) {
      // Hapus karakter khusus sintaks filter PostgREST & wildcard LIKE agar pencarian aman
      const clean = rawSearch.trim().replace(/[,().*"'\\_%]/g, '');
      if (clean) {
        query = query.or(`nama_event.ilike.%${clean}%,lokasi.ilike.%${clean}%`);
      }
    }

    if (hasPagination) {
      const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
      const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
      const from = (safePage - 1) * safeLimit;
      const to = from + safeLimit - 1;
      query = query.range(from, to);

      const { data, error, count } = await query;
      if (error) throw error;
      const total = typeof count === 'number' ? count : data.length;
      const totalPages = Math.ceil(total / safeLimit);
      return {
        rows: data,
        pagination: {
          page: safePage,
          limit: safeLimit,
          total,
          totalPages,
          total_pages: totalPages
        }
      };
    }

    const { data, error } = await query;
    if (error) throw error;
    return data;
  },

  async getEventById(id) {
    const { data, error } = await supabase
      .from('events')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;
    return data;
  },

  // Detail event + info venue (untuk Step 1: tampilkan nama & alamat venue terpilih)
  async getEventWithVenue(id) {
    const { data, error } = await supabase
      .from('events')
      .select('*, venues(id, nama_venue, alamat, kota, kapasitas, venue_type_id), genres(id, nama_genre)')
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;
    return data;
  },

  async updateEvents(id, { nama_event, lokasi, waktu_event, banner_url, status, venue_id, genre_id, deskripsi, detail_lokasi }) {
    const updates = {};
    if (nama_event !== undefined) updates.nama_event = nama_event;
    if (lokasi !== undefined) updates.lokasi = lokasi;
    if (waktu_event !== undefined) updates.waktu_event = waktu_event;
    if (banner_url !== undefined) updates.banner_url = banner_url;
    if (status !== undefined) updates.status = status;
    if (venue_id !== undefined) updates.venue_id = venue_id;
    if (genre_id !== undefined) updates.genre_id = genre_id;
    if (deskripsi !== undefined) updates.deskripsi = deskripsi;
    if (detail_lokasi !== undefined) updates.detail_lokasi = detail_lokasi;

    const { data, error } = await supabase
      .from('events')
      .update(updates)
      .eq('id', id)
      .select()
      .maybeSingle();

    if (error) throw error;
    return data;
  },

  async deleteEvents(id) {
    const { data, error } = await supabase
      .from('events')
      .delete()
      .eq('id', id)
      .select()
      .maybeSingle();

    if (error) throw error;
    return data;
  },
};

module.exports = Event;
