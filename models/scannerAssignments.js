const pool = require('../config/db');

const httpError = (status, message) => Object.assign(new Error(message), { status });

function isMissingGateColumnError(err) {
  return Boolean(err && (err.code === '42703' || /gate_label/i.test(String(err.message || ''))));
}

function isMissingCategoryMetaColumnError(err) {
  return Boolean(err && (err.code === '42703' || /tipe_kursi|deskripsi_gate/i.test(String(err.message || ''))));
}

function formatGateCategoryRow(row) {
  const kuotaTotal = Math.max(0, Number(row.kuota_total || 0));
  const kuotaTersedia = Math.max(0, Number(row.kuota_tersedia || 0));
  const soldTickets =
    row.sold_tickets !== undefined && row.sold_tickets !== null
      ? Math.max(0, Number(row.sold_tickets || 0))
      : Math.max(0, kuotaTotal - kuotaTersedia);
  const seatType =
    typeof row.tipe_kursi === 'string' && row.tipe_kursi.trim().toLowerCase() === 'standing'
      ? 'standing'
      : 'numbered';

  return {
    id: Number(row.id),
    event_id: Number(row.event_id),
    nama_kategori: row.nama_kategori,
    harga: Number(row.harga || 0),
    kuota_total: kuotaTotal,
    kuota_tersedia: kuotaTersedia,
    sold_tickets: soldTickets,
    active_tickets: Math.max(0, Number(row.active_tickets || 0)),
    scanned_count: Math.max(0, Number(row.scanned_count || 0)),
    tipe_kursi: seatType,
    deskripsi_gate:
      typeof row.deskripsi_gate === 'string' && row.deskripsi_gate.trim()
        ? row.deskripsi_gate.trim()
        : null
  };
}

function buildGateEventSelect({ includeGateJoin }) {
  const gateExpr = includeGateJoin ? 'sea.gate_label' : 'NULL::varchar';
  const gateJoin = includeGateJoin
    ? 'LEFT JOIN scanner_event_assignments sea ON sea.event_id = e.id AND sea.scanner_id = $2'
    : '';
  return `
    SELECT
      e.id,
      e.nama_event,
      e.waktu_event,
      e.status,
      e.banner_url,
      e.lokasi,
      e.detail_lokasi,
      e.venue_id,
      e.genre_id,
      ${gateExpr} AS gate_label,
      v.nama_venue AS venue_nama,
      v.alamat AS venue_alamat,
      v.kota AS venue_kota,
      g.nama_genre AS genre_nama
    FROM events e
    ${gateJoin}
    LEFT JOIN venues v ON v.id = e.venue_id
    LEFT JOIN genres g ON g.id = e.genre_id
    WHERE e.id = $1
  `;
}

function buildGateCategoriesSelect({ includeMeta }) {
  const metaExpr = includeMeta
    ? 'tc.tipe_kursi, tc.deskripsi_gate'
    : "'numbered'::varchar AS tipe_kursi, NULL::text AS deskripsi_gate";
  return `
    SELECT
      tc.id,
      tc.event_id,
      tc.nama_kategori,
      tc.harga,
      tc.kuota_total,
      tc.kuota_tersedia,
      ${metaExpr},
      GREATEST(tc.kuota_total - tc.kuota_tersedia, 0)::int AS sold_tickets,
      COALESCE(t_stats.active_tickets, 0)::int AS active_tickets,
      COALESCE(t_stats.scanned_count, 0)::int AS scanned_count
    FROM ticket_categories tc
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*) FILTER (WHERE t.status_tiket = 'active')::int AS active_tickets,
        COUNT(*) FILTER (WHERE t.status_tiket = 'scanned')::int AS scanned_count
      FROM tickets t
      WHERE t.kategori_id = tc.id
    ) t_stats ON TRUE
    WHERE tc.event_id = $1
    ORDER BY tc.harga ASC, tc.id ASC
  `;
}

function buildEnrichedEventsQuery({ assignedOnly, includeGate }) {
  const gateExpr = assignedOnly && includeGate ? 'sea.gate_label' : 'NULL::varchar';
  const fromClause = assignedOnly
    ? 'scanner_event_assignments sea JOIN events e ON e.id = sea.event_id'
    : 'events e';
  const whereClause = assignedOnly ? 'WHERE sea.scanner_id = $1' : '';

  return `
    SELECT
      e.id,
      e.nama_event,
      e.waktu_event,
      e.status,
      e.banner_url,
      e.lokasi,
      e.detail_lokasi,
      e.venue_id,
      e.genre_id,
      ${gateExpr} AS gate_label,
      v.nama_venue AS venue_nama,
      v.alamat AS venue_alamat,
      v.kota AS venue_kota,
      g.nama_genre AS genre_nama,
      COALESCE(cat_stats.total_quota, 0)::int AS total_quota,
      COALESCE(cat_stats.sold_tickets, 0)::int AS sold_tickets,
      COALESCE(cat_stats.categories_count, 0)::int AS categories_count,
      COALESCE(scan_stats.scanned_count, 0)::int AS scanned_count
    FROM ${fromClause}
    LEFT JOIN venues v ON v.id = e.venue_id
    LEFT JOIN genres g ON g.id = e.genre_id
    LEFT JOIN LATERAL (
      SELECT
        COALESCE(SUM(GREATEST(tc.kuota_total, 0)), 0)::int AS total_quota,
        COALESCE(SUM(GREATEST(tc.kuota_total - tc.kuota_tersedia, 0)), 0)::int AS sold_tickets,
        COUNT(tc.id)::int AS categories_count
      FROM ticket_categories tc
      WHERE tc.event_id = e.id
    ) cat_stats ON TRUE
    LEFT JOIN LATERAL (
      SELECT COUNT(t.id)::int AS scanned_count
      FROM tickets t
      JOIN ticket_categories tc ON tc.id = t.kategori_id
      WHERE tc.event_id = e.id AND t.status_tiket = 'scanned'
    ) scan_stats ON TRUE
    ${whereClause}
    ORDER BY e.waktu_event ASC, e.id ASC
  `;
}

function formatScannerEventRow(row) {
  return {
    id: Number(row.id),
    nama_event: row.nama_event,
    waktu_event: row.waktu_event,
    status: row.status,
    gate_label: row.gate_label || null,
    banner_url: row.banner_url || null,
    lokasi: row.lokasi || null,
    detail_lokasi: row.detail_lokasi || null,
    venue_id: row.venue_id != null ? Number(row.venue_id) : null,
    genre_id: row.genre_id != null ? Number(row.genre_id) : null,
    venues: row.venue_id != null
      ? {
          id: Number(row.venue_id),
          nama_venue: row.venue_nama || null,
          alamat: row.venue_alamat || null,
          kota: row.venue_kota || null
        }
      : null,
    genres: row.genre_id != null
      ? {
          id: Number(row.genre_id),
          nama_genre: row.genre_nama || null
        }
      : null,
    total_quota: Number(row.total_quota || 0),
    sold_tickets: Number(row.sold_tickets || 0),
    categories_count: Number(row.categories_count || 0),
    scanned_count: Number(row.scanned_count || 0)
  };
}

const ScannerAssignment = {
  async listScannersForEvent(eventId) {
    const queryWithGate = `SELECT e.id AS event_id, u.id AS scanner_id, u.username, u.email,
              sea.assigned_by, sea.gate_label, sea.created_at AS assigned_at,
              COALESCE(
                (
                  SELECT COUNT(*)::int
                    FROM tickets t
                    JOIN ticket_categories tc ON tc.id = t.kategori_id
                   WHERE tc.event_id = e.id
                     AND t.status_tiket = 'scanned'
                     AND t.scanned_by = u.id
                ),
                0
              ) AS scanned_count
         FROM events e
         LEFT JOIN scanner_event_assignments sea ON sea.event_id = e.id
         LEFT JOIN users u ON u.id = sea.scanner_id AND u.role = 'Scanner'
        WHERE e.id = $1
        ORDER BY u.username NULLS LAST, u.id`;

    const queryLegacy = `SELECT e.id AS event_id, u.id AS scanner_id, u.username, u.email,
              sea.assigned_by, NULL::varchar AS gate_label, sea.created_at AS assigned_at,
              COALESCE(
                (
                  SELECT COUNT(*)::int
                    FROM tickets t
                    JOIN ticket_categories tc ON tc.id = t.kategori_id
                   WHERE tc.event_id = e.id
                     AND t.status_tiket = 'scanned'
                     AND t.scanned_by = u.id
                ),
                0
              ) AS scanned_count
         FROM events e
         LEFT JOIN scanner_event_assignments sea ON sea.event_id = e.id
         LEFT JOIN users u ON u.id = sea.scanner_id AND u.role = 'Scanner'
        WHERE e.id = $1
        ORDER BY u.username NULLS LAST, u.id`;

    let result;
    try {
      result = await pool.query(queryWithGate, [eventId]);
    } catch (err) {
      if (!isMissingGateColumnError(err)) throw err;
      result = await pool.query(queryLegacy, [eventId]);
    }
    if (result.rows.length === 0) return null;

    return {
      event_id: result.rows[0].event_id,
      scanners: result.rows
        .filter((row) => row.scanner_id !== null)
        .map(({ scanner_id, username, email, assigned_by, gate_label, assigned_at, scanned_count }) => ({
          scanner_id,
          username,
          email,
          assigned_by,
          gate_label: gate_label || null,
          scanned_count: Number(scanned_count || 0),
          assigned_at
        }))
    };
  },

  async listAssignedEvents(scannerId) {
    try {
      const result = await pool.query(
        buildEnrichedEventsQuery({ assignedOnly: true, includeGate: true }),
        [scannerId]
      );
      return result.rows.map(formatScannerEventRow);
    } catch (err) {
      if (!isMissingGateColumnError(err)) throw err;
      const fallback = await pool.query(
        buildEnrichedEventsQuery({ assignedOnly: true, includeGate: false }),
        [scannerId]
      );
      return fallback.rows.map(formatScannerEventRow);
    }
  },

  async listAllEventsForAdmin() {
    const result = await pool.query(
      buildEnrichedEventsQuery({ assignedOnly: false, includeGate: false })
    );
    return result.rows.map(formatScannerEventRow);
  },

  async getEventGateSummary(eventId, userId, { isAdminOverride = false } = {}) {
    let eventResult;
    if (isAdminOverride) {
      eventResult = await pool.query(buildGateEventSelect({ includeGateJoin: false }), [eventId]);
    } else {
      try {
        eventResult = await pool.query(buildGateEventSelect({ includeGateJoin: true }), [eventId, userId]);
      } catch (err) {
        if (!isMissingGateColumnError(err)) throw err;
        eventResult = await pool.query(buildGateEventSelect({ includeGateJoin: false }), [eventId]);
      }
    }

    if (eventResult.rows.length === 0) return null;
    const rawEvent = eventResult.rows[0];

    const fetchCategories = async () => {
      try {
        const res = await pool.query(buildGateCategoriesSelect({ includeMeta: true }), [eventId]);
        return res.rows.map(formatGateCategoryRow);
      } catch (err) {
        if (!isMissingCategoryMetaColumnError(err)) throw err;
        const fallback = await pool.query(buildGateCategoriesSelect({ includeMeta: false }), [eventId]);
        return fallback.rows.map(formatGateCategoryRow);
      }
    };

    const fetchMyScannedCount = async () => {
      const res = await pool.query(
        `SELECT COUNT(t.id)::int AS my_scanned_count
           FROM tickets t
           JOIN ticket_categories tc ON tc.id = t.kategori_id
          WHERE tc.event_id = $1
            AND t.status_tiket = 'scanned'
            AND t.scanned_by = $2`,
        [eventId, userId]
      );
      return res.rows[0] ? Math.max(0, Number(res.rows[0].my_scanned_count || 0)) : 0;
    };

    const [categories, myScannedCount] = await Promise.all([
      fetchCategories(),
      fetchMyScannedCount()
    ]);

    const totalQuota = categories.reduce((sum, cat) => sum + cat.kuota_total, 0);
    const soldTickets = categories.reduce((sum, cat) => sum + cat.sold_tickets, 0);
    const scannedCount = categories.reduce((sum, cat) => sum + cat.scanned_count, 0);

    return {
      event: formatScannerEventRow({
        ...rawEvent,
        total_quota: totalQuota,
        sold_tickets: soldTickets,
        categories_count: categories.length,
        scanned_count: scannedCount
      }),
      categories,
      my_scanned_count: myScannedCount
    };
  },

  async isAssigned(scannerId, eventId) {
    const result = await pool.query(
      `SELECT EXISTS (
         SELECT 1
           FROM scanner_event_assignments sea
           JOIN users u ON u.id = sea.scanner_id
          WHERE sea.scanner_id = $1 AND sea.event_id = $2 AND u.role = 'Scanner'
       ) AS assigned`,
      [scannerId, eventId]
    );
    return result.rows[0].assigned;
  },

  async assign(scannerId, eventId, assignedBy, gateLabel) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const user = await client.query('SELECT role FROM users WHERE id = $1 FOR UPDATE', [scannerId]);
      if (!user.rows[0]) throw httpError(404, 'Akun scanner tidak ditemukan.');
      if (user.rows[0].role !== 'Scanner') throw httpError(409, 'Akun yang ditugaskan harus memiliki role Scanner.');

      const event = await client.query('SELECT id FROM events WHERE id = $1', [eventId]);
      if (!event.rows[0]) throw httpError(404, 'Event tidak ditemukan.');

      const upsertRes = await client.query(
        `INSERT INTO scanner_event_assignments (scanner_id, event_id, assigned_by, gate_label)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (scanner_id, event_id) DO UPDATE
           SET gate_label = CASE WHEN $5::boolean THEN EXCLUDED.gate_label ELSE scanner_event_assignments.gate_label END
         RETURNING scanner_id, event_id, gate_label`,
        [scannerId, eventId, assignedBy, gateLabel === undefined ? null : gateLabel, gateLabel !== undefined]
      );
      await client.query('COMMIT');
      const row = upsertRes.rows[0];
      return {
        scanner_id: Number(scannerId),
        event_id: Number(eventId),
        gate_label: row ? row.gate_label : null
      };
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch (_) { /* preserve the original error */ }
      throw error;
    } finally {
      client.release();
    }
  },

  async unassign(scannerId, eventId) {
    const result = await pool.query(
      `DELETE FROM scanner_event_assignments
        WHERE scanner_id = $1 AND event_id = $2
      RETURNING scanner_id, event_id`,
      [scannerId, eventId]
    );
    return result.rows[0] || null;
  }
};

module.exports = ScannerAssignment;