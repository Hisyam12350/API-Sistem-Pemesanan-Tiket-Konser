-- =====================================================================
-- Migration 011: Sistem Pengajuan & Audit Refund (End-to-End)
-- Tujuan:
--   1. Membuat tabel refund_requests untuk pengajuan refund oleh Customer
--      dan persetujuan/penolakan oleh Admin/SuperAdmin.
--   2. Partial unique index uq_refund_requests_one_pending_per_order agar
--      satu order tidak pernah punya dua pengajuan pending bersamaan.
--   3. Menambah kolom audit refund pada tabel payments (refunded_at,
--      refunded_by, refund_reference, refund_note) untuk pelacakan manual
--      maupun otomatis (Midtrans Refund API).
--   4. Mengaktifkan Row Level Security (RLS) pada refund_requests.
--
-- Aman dijalankan berulang (idempotent).
-- =====================================================================

-- 1. Tabel refund_requests
CREATE TABLE IF NOT EXISTS refund_requests (
  id BIGSERIAL PRIMARY KEY,
  order_id INT8 NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  payment_id INT8 REFERENCES payments(id) ON DELETE SET NULL,
  customer_id INT8 NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount NUMERIC NOT NULL CHECK (amount >= 0),
  reason TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  refund_method VARCHAR(20)
    CHECK (refund_method IS NULL OR refund_method IN ('midtrans_api', 'manual')),
  refund_reference TEXT,
  admin_note TEXT,
  processed_by INT8 REFERENCES users(id) ON DELETE SET NULL,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Maksimal 1 pengajuan pending per order (mencegah race condition double-submit)
CREATE UNIQUE INDEX IF NOT EXISTS uq_refund_requests_one_pending_per_order
  ON refund_requests (order_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_refund_requests_customer_created
  ON refund_requests (customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_refund_requests_status_created
  ON refund_requests (status, created_at DESC);

ALTER TABLE refund_requests ENABLE ROW LEVEL SECURITY;

-- 2. Kolom audit refund pada tabel payments
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refunded_by INT8 REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS refund_reference TEXT,
  ADD COLUMN IF NOT EXISTS refund_note TEXT;
