-- =====================================================================
-- Migration 010: Revokasi JWT berbasis token_version
-- Tujuan:
--   Menambahkan kolom `token_version` pada tabel `users` agar setiap
--   perubahan password (lewat change-password, PUT /api/users/:id, atau SQL)
--   langsung mencabut seluruh JWT lama yang terbit sebelum perubahan.
--
-- PENTING: jalankan migrasi ini di Supabase SQL Editor SEBELUM deploy kode baru.
-- Aman dijalankan berulang (idempotent).
-- =====================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_token_version_non_negative') THEN
    ALTER TABLE users
      ADD CONSTRAINT chk_users_token_version_non_negative CHECK (token_version >= 0);
  END IF;
END $$;

-- Pengaman atomik di level DB: setiap perubahan kolom `password` menjamin
-- `token_version` naik minimal +1 dari nilai sebelumnya (kebal race condition).
CREATE OR REPLACE FUNCTION bump_user_token_version_on_password_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.password IS DISTINCT FROM OLD.password THEN
    NEW.token_version := GREATEST(
      COALESCE(NEW.token_version, 0),
      COALESCE(OLD.token_version, 0) + 1
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_bump_token_version ON users;
CREATE TRIGGER trg_users_bump_token_version
  BEFORE UPDATE ON users
  FOR EACH ROW
  EXECUTE FUNCTION bump_user_token_version_on_password_change();
