-- =====================================================================
-- Migration 013: Kolom updated_at & Trigger BEFORE UPDATE untuk Master Data
-- Tujuan:
--   1. Menambah kolom updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW() pada
--      tabel genres dan venue_types (dengan backfill dari created_at).
--   2. Memasang trigger BEFORE UPDATE agar updated_at otomatis diperbarui
--      setiap kali baris genres atau venue_types diubah.
--
-- Aman dijalankan berulang (idempotent) dan atomik dalam satu transaksi.
-- =====================================================================

BEGIN;

-- 1. Tabel genres (tambah tanpa DEFAULT dulu agar backfill dari created_at benar-benar berjalan)
ALTER TABLE genres
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

UPDATE genres
   SET updated_at = COALESCE(created_at, NOW())
 WHERE updated_at IS NULL;

ALTER TABLE genres
  ALTER COLUMN updated_at SET DEFAULT NOW(),
  ALTER COLUMN updated_at SET NOT NULL;

-- 2. Tabel venue_types (tambah tanpa DEFAULT dulu agar backfill dari created_at benar-benar berjalan)
ALTER TABLE venue_types
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

UPDATE venue_types
   SET updated_at = COALESCE(created_at, NOW())
 WHERE updated_at IS NULL;

ALTER TABLE venue_types
  ALTER COLUMN updated_at SET DEFAULT NOW(),
  ALTER COLUMN updated_at SET NOT NULL;

-- 3. Trigger otomatis perbarui updated_at saat UPDATE (search_path dikunci demi keamanan)
CREATE OR REPLACE FUNCTION set_master_data_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_genres_set_updated_at ON genres;
CREATE TRIGGER trg_genres_set_updated_at
BEFORE UPDATE ON genres
FOR EACH ROW
EXECUTE FUNCTION set_master_data_updated_at();

DROP TRIGGER IF EXISTS trg_venue_types_set_updated_at ON venue_types;
CREATE TRIGGER trg_venue_types_set_updated_at
BEFORE UPDATE ON venue_types
FOR EACH ROW
EXECUTE FUNCTION set_master_data_updated_at();

-- Beri sinyal PostgREST (Supabase) agar segera memuat ulang schema cache setelah COMMIT
NOTIFY pgrst, 'reload schema';

COMMIT;
