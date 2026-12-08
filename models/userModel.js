const supabase = require('../config/supabase');

const userModel = {
  async createUser({ username, email, password, role = 'Customer' }) {
    const { data, error } = await supabase
      .from('users')
      .insert([{ username, email: String(email).trim().toLowerCase(), password, role }])
      .select('id, username, email, role, token_version, created_at')
      .single();

    if (error) throw error;
    return data;
  },

  async findUserByEmail(email) {
    const { data, error } = await supabase
      .from('users')
      .select('id, username, email, password, role, token_version, created_at')
      .eq('email', String(email).trim().toLowerCase())
      .maybeSingle();

    if (error) throw error;
    return data;
  },

  async findUserById(id) {
    const { data, error } = await supabase
      .from('users')
      .select('id, username, email, role, token_version, created_at')
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;
    return data;
  },

  async getPasswordHashById(id) {
    const { data, error } = await supabase
      .from('users')
      .select('id, password, token_version')
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;
    return data;
  },

  async getAllUsers(filters = {}) {
    const { role, q, search, page, limit } = filters;
    const hasPagination =
      (page !== undefined && page !== '') || (limit !== undefined && limit !== '');

    const cols = 'id, username, email, role, created_at';
    let query = (
      hasPagination
        ? supabase.from('users').select(cols, { count: 'exact' })
        : supabase.from('users').select(cols)
    ).order('id', { ascending: true });

    const allowedRoles = ['SuperAdmin', 'Admin', 'Customer', 'Scanner'];
    if (role && allowedRoles.includes(String(role))) {
      query = query.eq('role', String(role));
    }

    const rawSearch = typeof q === 'string' && q.trim() ? q : search;
    if (typeof rawSearch === 'string' && rawSearch.trim()) {
      const clean = rawSearch.trim().replace(/[,().*"'\\_%]/g, '');
      if (clean) {
        query = query.or(`username.ilike.%${clean}%,email.ilike.%${clean}%`);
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

  async updateUser(id, { username, email, password, role, token_version }) {
    const updates = {};
    if (username) updates.username = username;
    if (email) updates.email = String(email).trim().toLowerCase();
    if (password) updates.password = password;
    if (role) updates.role = role;
    if (Number.isInteger(token_version) && token_version >= 0) updates.token_version = token_version;

    const { data, error } = await supabase
      .from('users')
      .update(updates)
      .eq('id', id)
      .select('id, username, email, role, token_version, created_at')
      .maybeSingle();

    if (error) throw error;
    return data;
  },

  async deleteUser(id) {
    const { data, error } = await supabase
      .from('users')
      .delete()
      .eq('id', id)
      .select('id, username, email')
      .maybeSingle();

    if (error) throw error;
    return data;
  }
};

module.exports = userModel;