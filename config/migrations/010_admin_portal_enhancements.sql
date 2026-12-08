-- =====================================================================
-- Migration 010: Admin Portal Operational Enhancements
-- Tujuan:
--   1. Menambah kolom tipe_kursi ('numbered' | 'standing') dan deskripsi_gate
--      pada tabel ticket_categories.
--   2. Menambah kolom gate_label pada tabel scanner_event_assignments untuk
--      penugasan pintu/gate petugas scanner.
--   3. Menambah index pendukung filter & rekap operasional Portal Admin.
--
-- Aman dijalankan berulang (idempotent).
-- =====================================================================

-- 1. Kolom tipe_kursi & deskripsi_gate di ticket_categories
ALTER TABLE ticket_categories
  ADD COLUMN IF NOT EXISTS tipe_kursi VARCHAR(20) NOT NULL DEFAULT 'numbered',
  ADD COLUMN IF NOT EXISTS deskripsi_gate TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_ticket_categories_tipe_kursi'
  ) THEN
    ALTER TABLE ticket_categories
      ADD CONSTRAINT chk_ticket_categories_tipe_kursi
      CHECK (tipe_kursi IN ('numbered', 'standing'));
  END IF;
END $$;

-- 2. Kolom gate_label di scanner_event_assignments
ALTER TABLE scanner_event_assignments
  ADD COLUMN IF NOT EXISTS gate_label VARCHAR(100);

-- 3. Index pendukung operasional & filter Portal Admin
CREATE INDEX IF NOT EXISTS idx_orders_status_created_at
  ON orders (status_order, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tickets_scanned_by_status
  ON tickets (scanned_by, status_tiket)
  WHERE scanned_by IS NOT NULL;
