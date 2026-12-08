const pool = require('../config/db');

const httpError = (status, message) => Object.assign(new Error(message), { status });

function isMissingGateColumnError(err) {
  return Boolean(err && (err.code === '42703' || /gate_label/i.test(String(err.message || ''))));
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
        `SELECT e.id, e.nama_event, e.waktu_event, e.status, sea.gate_label
           FROM scanner_event_assignments sea
           JOIN events e ON e.id = sea.event_id
          WHERE sea.scanner_id = $1
          ORDER BY e.waktu_event`,
        [scannerId]
      );
      return result.rows;
    } catch (err) {
      if (!isMissingGateColumnError(err)) throw err;
      const fallback = await pool.query(
        `SELECT e.id, e.nama_event, e.waktu_event, e.status, NULL::varchar AS gate_label
           FROM scanner_event_assignments sea
           JOIN events e ON e.id = sea.event_id
          WHERE sea.scanner_id = $1
          ORDER BY e.waktu_event`,
        [scannerId]
      );
      return fallback.rows;
    }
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