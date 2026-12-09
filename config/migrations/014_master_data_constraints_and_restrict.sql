-- =====================================================================
-- Migration 014: Penyelarasan FK events.genre_id (ON DELETE RESTRICT)
--                & Unique Index Case-Insensitive pada genres & venue_types
-- Tujuan:
--   1. Mengubah Foreign Key events.genre_id dari ON DELETE SET NULL
--      menjadi ON DELETE RESTRICT agar genre yang masih dipakai event
--      selalu ditolak dengan 23503 (409 Conflict).
--   2. Memvalidasi tidak ada duplikat beda kapitalisasi/spasi sebelum
--      memasang unique index LOWER(TRIM(...)) pada genres & venue_types.
--   3. Menambahkan unique index case-insensitive uq_genres_nama_lower
--      dan uq_venue_types_nama_lower (tanpa menghapus UNIQUE bawaan agar
--      ON CONFLICT seed tetap valid).
--
-- Aman dijalankan berulang (idempotent) dan atomik dalam satu transaksi.
-- =====================================================================

BEGIN;

-- 1. Gagal cepat (fail-loudly) sebelum mengambil lock DDL bila ada duplikat eksisting beda kapitalisasi/spasi
DO $$
DECLARE
  dup_genres TEXT;
  dup_types TEXT;
BEGIN
  SELECT string_agg(norm_name || ' (' || cnt || ' baris)', ', ' ORDER BY norm_name)
    INTO dup_genres
    FROM (
      SELECT LOWER(TRIM(nama_genre)) AS norm_name, COUNT(*) AS cnt
        FROM genres
       GROUP BY LOWER(TRIM(nama_genre))
      HAVING COUNT(*) > 1
    ) g;

  IF dup_genres IS NOT NULL THEN
    RAISE EXCEPTION 'Migrasi 014 dibatalkan: ditemukan duplikat nama_genre beda kapitalisasi/spasi: %. Rapikan data duplikat terlebih dahulu.', dup_genres;
  END IF;

  SELECT string_agg(norm_name || ' (' || cnt || ' baris)', ', ' ORDER BY norm_name)
    INTO dup_types
    FROM (
      SELECT LOWER(TRIM(nama_tipe)) AS norm_name, COUNT(*) AS cnt
        FROM venue_types
       GROUP BY LOWER(TRIM(nama_tipe))
      HAVING COUNT(*) > 1
    ) vt;

  IF dup_types IS NOT NULL THEN
    RAISE EXCEPTION 'Migrasi 014 dibatalkan: ditemukan duplikat nama_tipe beda kapitalisasi/spasi: %. Rapikan data duplikat terlebih dahulu.', dup_types;
  END IF;
END $$;

-- 2. Ubah FK events.genre_id -> ON DELETE RESTRICT (aman terhadap nama constraint apa pun)
DO $$
DECLARE
  fk_rec RECORD;
BEGIN
  FOR fk_rec IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_attribute a
        ON a.attrelid = c.conrelid
       AND a.attnum = ANY(c.conkey)
     WHERE c.contype = 'f'
       AND c.conrelid = 'events'::regclass
       AND c.confrelid = 'genres'::regclass
       AND array_length(c.conkey, 1) = 1
       AND a.attname = 'genre_id'
  LOOP
    EXECUTE format('ALTER TABLE events DROP CONSTRAINT %I', fk_rec.conname);
  END LOOP;
END $$;

ALTER TABLE events
  ADD CONSTRAINT events_genre_id_fkey
  FOREIGN KEY (genre_id)
  REFERENCES genres(id)
  ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_events_genre_id ON events(genre_id);

-- 3. Unique index case-insensitive + trim (tetap berdampingan dengan UNIQUE bawaan)
CREATE UNIQUE INDEX IF NOT EXISTS uq_genres_nama_lower
  ON genres (LOWER(TRIM(nama_genre)));

CREATE UNIQUE INDEX IF NOT EXISTS uq_venue_types_nama_lower
  ON venue_types (LOWER(TRIM(nama_tipe)));

-- Beri sinyal PostgREST (Supabase) agar segera memuat ulang schema cache setelah COMMIT
NOTIFY pgrst, 'reload schema';

COMMIT;
