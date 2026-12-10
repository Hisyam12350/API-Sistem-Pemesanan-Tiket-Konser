const supabase = require('../config/supabase');
const pool = require('../config/db');
const { MAX_PG_INT } = require('../validators/venueValidator');

function escapeLike(str) {
  return String(str).replace(/[\\%_]/g, '\\$&');
}

function formatUserRow(row) {
  return {
    id: Number(row.id),
    username: row.username,
    email: row.email,
    role: row.role,
    created_at: row.created_at
  };
}

const ALLOWED_ROLES = ['SuperAdmin', 'Admin', 'Customer', 'Scanner'];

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

  async getSummary() {
    const { rows } = await pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE role = 'SuperAdmin')::int AS super_admin,
        COUNT(*) FILTER (WHERE role = 'Admin')::int AS admin,
        COUNT(*) FILTER (WHERE role = 'Customer')::int AS customer,
        COUNT(*) FILTER (WHERE role = 'Scanner')::int AS scanner,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS joined_last_7_days
      FROM users
    `);
    const row = rows[0] || {};
    const superAdmin = Number(row.super_admin || 0);
    const admin = Number(row.admin || 0);
    const customer = Number(row.customer || 0);
    const scanner = Number(row.scanner || 0);
    return {
      total: Number(row.total || 0),
      by_role: {
        SuperAdmin: superAdmin,
        Admin: admin,
        Customer: customer,
        Scanner: scanner
      },
      admin_group: superAdmin + admin,
      joined_last_7_days: Number(row.joined_last_7_days || 0)
    };
  },

  async getAllUsers(filters = {}) {
    const { role, q, search, page, limit } = filters;
    const hasPagination =
      (page !== undefined && page !== '') || (limit !== undefined && limit !== '');

    const whereParts = [];
    const params = [];

    if (role === 'admin_group') {
      whereParts.push("role IN ('Admin', 'SuperAdmin')");
    } else if (role && ALLOWED_ROLES.includes(String(role))) {
      params.push(String(role));
      whereParts.push(`role = $${params.length}`);
    }

    const rawSearch = typeof q === 'string' && q.trim() ? q : search;
    if (typeof rawSearch === 'string' && rawSearch.trim()) {
      const trimmed = rawSearch.trim();
      params.push(`%${escapeLike(trimmed)}%`);
      const likeIdx = params.length;
      const searchClauses = [
        `username ILIKE $${likeIdx} ESCAPE '\\'`,
        `email ILIKE $${likeIdx} ESCAPE '\\'`,
        `id::text ILIKE $${likeIdx} ESCAPE '\\'`
      ];

      const idCandidate = trimmed.startsWith('#') ? trimmed.slice(1).trim() : trimmed;
      if (/^\d+$/.test(idCandidate)) {
        if (trimmed.startsWith('#')) {
          params.push(`%${escapeLike(idCandidate)}%`);
          searchClauses.push(`id::text ILIKE $${params.length} ESCAPE '\\'`);
        }
        const numericId = Number(idCandidate);
        if (Number.isSafeInteger(numericId) && numericId > 0 && numericId <= MAX_PG_INT) {
          params.push(numericId);
          searchClauses.unshift(`id = $${params.length}`);
        }
      }

      whereParts.push(`(${searchClauses.join(' OR ')})`);
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
    const selectCols = 'id, username, email, role, created_at';

    if (hasPagination) {
      const safePage = Math.min(100000, Math.max(1, Number.parseInt(page, 10) || 1));
      const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 20));
      const offset = (safePage - 1) * safeLimit;

      const countRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM users ${whereSql}`,
        params
      );
      const total = countRes.rows[0] ? Number(countRes.rows[0].total) : 0;

      const dataParams = [...params, safeLimit, offset];
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;
      const { rows } = await pool.query(
        `SELECT ${selectCols} FROM users ${whereSql} ORDER BY id ASC LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        dataParams
      );

      const totalPages = Math.ceil(total / safeLimit);
      return {
        rows: rows.map(formatUserRow),
        pagination: {
          page: safePage,
          limit: safeLimit,
          total,
          totalPages,
          total_pages: totalPages
        }
      };
    }

    const { rows } = await pool.query(
      `SELECT ${selectCols} FROM users ${whereSql} ORDER BY id ASC`,
      params
    );
    return rows.map(formatUserRow);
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
  },

  async countByRole(role) {
    const { count, error } = await supabase
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('role', role);

    if (error) throw error;
    return Number.isInteger(count) && count >= 0 ? count : 0;
  }
};

module.exports = userModel;