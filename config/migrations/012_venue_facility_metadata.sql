-- =====================================================================
-- Migration 012: Metadata Fasilitas Gerbang/Denah Venue & Index Event
-- Tujuan:
--   1. Menambah kolom opsional jumlah_gerbang (INT4), denah_url (TEXT),
--      dan layout_zones (JSONB array) pada tabel venues sesuai desain Stitch.
--   2. Menambah constraint validasi data (NOT VALID agar aman untuk data lama).
--   3. Menambah index komposit pada events(venue_id, status, waktu_event)
--      untuk mempercepat query LATERAL linked_event_count & active_event
--      pada GET /api/venues dan GET /api/venues/:id.
--
-- Aman dijalankan berulang (idempotent).
-- =====================================================================

-- 1. Kolom opsional metadata gerbang & denah pada tabel venues
ALTER TABLE venues
  ADD COLUMN IF NOT EXISTS jumlah_gerbang INT4,
  ADD COLUMN IF NOT EXISTS denah_url TEXT,
  ADD COLUMN IF NOT EXISTS layout_zones JSONB;

-- 2. Constraint validasi nilai
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_venues_jumlah_gerbang'
  ) THEN
    ALTER TABLE venues
      ADD CONSTRAINT chk_venues_jumlah_gerbang
      CHECK (jumlah_gerbang IS NULL OR jumlah_gerbang > 0) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_venues_layout_zones_array'
  ) THEN
    ALTER TABLE venues
      ADD CONSTRAINT chk_venues_layout_zones_array
      CHECK (layout_zones IS NULL OR jsonb_typeof(layout_zones) = 'array') NOT VALID;
  END IF;
END $$;

-- 3. Index pendukung agregasi status event aktif per venue
CREATE INDEX IF NOT EXISTS idx_events_venue_status_waktu
  ON events (venue_id, status, waktu_event ASC)
  WHERE venue_id IS NOT NULL;
