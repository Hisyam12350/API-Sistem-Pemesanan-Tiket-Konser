-- =====================================================================
-- PERINGATAN: file ini untuk instalasi BARU pada database KOSONG.
-- Baris DROP di bawah menghapus SEMUA data dan sengaja dinonaktifkan (di-comment).
-- Aktifkan HANYA di database development yang boleh dikosongkan.
-- =====================================================================
-- DROP TABLE IF EXISTS tickets, payments, order_item_seats, order_items, orders, seats, ticket_categories, events, venue_types, venues, genres, users CASCADE;
-- DROP TYPE IF EXISTS Role, event_status, order_status, payment_status, ticket_status, seat_status CASCADE;

-- 2. Buat Tipe Enum
CREATE TYPE Role AS ENUM ('SuperAdmin', 'Admin', 'Customer', 'Scanner');
CREATE TYPE event_status AS ENUM ('upcoming', 'ongoing', 'completed');
CREATE TYPE order_status AS ENUM ('pending', 'paid', 'expired', 'cancelled');
CREATE TYPE payment_status AS ENUM ('pending', 'success', 'expired', 'failed');
CREATE TYPE ticket_status AS ENUM ('active', 'scanned', 'cancelled');
CREATE TYPE seat_status AS ENUM ('available', 'locked', 'booked');

-- 3. Buat Tabel
CREATE TABLE users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  email VARCHAR UNIQUE NOT NULL,
  password VARCHAR NOT NULL,
  role Role DEFAULT 'Customer',
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Master tipe tempat (Stadion, Indoor, Outdoor, Lapangan, ...)
CREATE TABLE venue_types (
  id BIGSERIAL PRIMARY KEY,
  nama_tipe TEXT UNIQUE NOT NULL,
  deskripsi TEXT,
  ikon TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Master genre musik konser
CREATE TABLE genres (
  id BIGSERIAL PRIMARY KEY,
  nama_genre TEXT UNIQUE NOT NULL,
  deskripsi TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed genre dasar
INSERT INTO genres (nama_genre, deskripsi) VALUES
  ('Rock', 'Musik rock dan varian'),
  ('Pop', 'Musik pop kontemporer'),
  ('Jazz', 'Musik jazz dan fusinya'),
  ('Klasik', 'Musik klasik dan orkestra'),
  ('Dangdut', 'Musik dangdut Indonesia'),
  ('Hip Hop', 'Musik hip hop dan rap'),
  ('EDM', 'Musik elektronik dan EDM'),
  ('R&B', 'Musik rhythm and blues')
ON CONFLICT (nama_genre) DO NOTHING;

-- Daftar tempat konser (alamat diisi manual)
CREATE TABLE venues (
  id BIGSERIAL PRIMARY KEY,
  venue_type_id INT8 NOT NULL REFERENCES venue_types(id) ON DELETE RESTRICT,
  nama_venue TEXT NOT NULL,
  alamat TEXT NOT NULL,
  kota TEXT,
  kapasitas INT,
  gambar_url TEXT,
  jumlah_gerbang INT4,
  denah_url TEXT,
  layout_zones JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE events (
  id BIGSERIAL PRIMARY KEY,
  nama_event TEXT NOT NULL,
  lokasi TEXT,
  waktu_event TIMESTAMPTZ NOT NULL,
  banner_url TEXT,
  status event_status DEFAULT 'upcoming',
  venue_id INT8 REFERENCES venues(id) ON DELETE RESTRICT,
  genre_id INT8 REFERENCES genres(id) ON DELETE RESTRICT,
  deskripsi TEXT,
  detail_lokasi TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE ticket_categories (
  id BIGSERIAL PRIMARY KEY,
  event_id INT8 REFERENCES events(id) ON DELETE CASCADE,
  nama_kategori TEXT NOT NULL,
  harga NUMERIC NOT NULL,
  kuota_total INT4 NOT NULL,
  kuota_tersedia INT4 NOT NULL,
  tipe_kursi VARCHAR(20) NOT NULL DEFAULT 'numbered' CHECK (tipe_kursi IN ('numbered', 'standing')),
  deskripsi_gate TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE seats (
  id BIGSERIAL PRIMARY KEY,
  kategori_id INT8 REFERENCES ticket_categories(id) ON DELETE CASCADE,
  nomor_kursi VARCHAR(50) NOT NULL,
  status_kursi seat_status DEFAULT 'available',
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE orders (
  id BIGSERIAL PRIMARY KEY,
  cutsomer_id INT8 REFERENCES users(id) ON DELETE RESTRICT, -- Sesuai nama kolom di Supabase (cutsomer_id)
  total_pembayaran NUMERIC DEFAULT 0,
  status_order order_status DEFAULT 'pending',
  batas_waktu_bayar TIMESTAMPTZ NOT NULL, -- Diisi dari Backend (NOW() + 15 menit)
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE order_items (
  id BIGSERIAL PRIMARY KEY,
  order_id INT8 REFERENCES orders(id) ON DELETE CASCADE,
  kategori_id INT8 REFERENCES ticket_categories(id) ON DELETE RESTRICT,
  jumlah INT4 NOT NULL,
  harga_satuan NUMERIC NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Junction: mencatat kursi spesifik yang dipilih untuk setiap order_item.
-- UNIQUE(seat_id) menjamin satu kursi tidak bisa masuk 2 order aktif.
CREATE TABLE order_item_seats (
  id BIGSERIAL PRIMARY KEY,
  order_item_id INT8 NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  seat_id INT8 NOT NULL REFERENCES seats(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT uq_order_item_seat UNIQUE (seat_id)
);

CREATE TABLE payments (
  id BIGSERIAL PRIMARY KEY,
  order_id INT8 REFERENCES orders(id) ON DELETE CASCADE,
  transaction_id TEXT UNIQUE,
  payment_method TEXT,
  amount NUMERIC NOT NULL,
  status payment_status DEFAULT 'pending',
  refunded_at TIMESTAMPTZ,
  refunded_by INT8 REFERENCES users(id) ON DELETE SET NULL,
  refund_reference TEXT,
  refund_note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE refund_requests (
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

CREATE TABLE tickets (
  id BIGSERIAL PRIMARY KEY,
  order_id INT8 REFERENCES orders(id) ON DELETE CASCADE,
  kategori_id INT8 REFERENCES ticket_categories(id) ON DELETE RESTRICT,
  seat_id INT8 REFERENCES seats(id) ON DELETE SET NULL,
  kode_unik TEXT UNIQUE NOT NULL,
  status_tiket ticket_status DEFAULT 'active',
  scanned_at TIMESTAMPTZ,
  scanned_by INT8 REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);


-- ========================================================================================

CREATE OR REPLACE FUNCTION kurangi_kuota_tiket() 
RETURNS TRIGGER AS $$
DECLARE
  v_kuota INT;
BEGIN
  -- FOR UPDATE akan mengunci baris data ini selama sepersekian milidetik.
  -- Ini MENCEGAH 2 orang checkout tiket terakhir di milidetik yang sama.
  SELECT kuota_tersedia INTO v_kuota 
  FROM ticket_categories 
  WHERE id = NEW.kategori_id 
  FOR UPDATE;

  -- Cek apakah kuota masih cukup
  IF v_kuota < NEW.jumlah THEN
    RAISE EXCEPTION 'Maaf, kuota tiket tidak mencukupi atau sudah habis!';
  END IF;

  -- Jika aman, kurangi kuota
  UPDATE ticket_categories 
  SET kuota_tersedia = kuota_tersedia - NEW.jumlah 
  WHERE id = NEW.kategori_id;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_kurangi_kuota
BEFORE INSERT ON order_items
FOR EACH ROW
EXECUTE FUNCTION kurangi_kuota_tiket();

-- =========================================================================


CREATE OR REPLACE FUNCTION hitung_total_pembayaran_tiket() 
RETURNS TRIGGER AS $$
DECLARE
  v_order_id INT8;
BEGIN
  IF TG_OP = 'DELETE' THEN 
    v_order_id := OLD.order_id;
  ELSE 
    v_order_id := NEW.order_id; 
  END IF;

  UPDATE orders
  SET total_pembayaran = COALESCE((SELECT SUM(jumlah * harga_satuan) FROM order_items WHERE order_id = v_order_id), 0)
  WHERE id = v_order_id;
  
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_kalkulasi_total_tiket
AFTER INSERT OR UPDATE OR DELETE ON order_items
FOR EACH ROW
EXECUTE FUNCTION hitung_total_pembayaran_tiket();


-- ====================================================================


CREATE OR REPLACE FUNCTION kembalikan_kuota_batal()
RETURNS TRIGGER AS $$
BEGIN
  -- Mengecek apakah status order BARU SAJA diubah menjadi 'expired' atau 'cancelled'
  IF (NEW.status_order = 'expired' OR NEW.status_order = 'cancelled') AND
     (OLD.status_order IS NULL OR (OLD.status_order != 'expired' AND OLD.status_order != 'cancelled')) THEN

    -- 1. Kembalikan kuota ke tabel ticket_categories
    UPDATE ticket_categories
    SET kuota_tersedia = kuota_tersedia + oi.jumlah
    FROM order_items oi
    WHERE oi.kategori_id = ticket_categories.id
      AND oi.order_id = NEW.id;

    -- 2. Bebaskan kursi yang dipegang order ini (unlock dari junction order_item_seats)
    UPDATE seats
    SET status_kursi = 'available', locked_until = NULL
    FROM order_item_seats ois
    JOIN order_items oi ON oi.id = ois.order_item_id
    WHERE ois.seat_id = seats.id
      AND oi.order_id = NEW.id;

    -- 3. Hapus penjataan kursi agar bisa dipesan user lain (menjaga UNIQUE seat_id)
    DELETE FROM order_item_seats
    USING order_items oi
    WHERE order_item_seats.order_item_id = oi.id
      AND oi.order_id = NEW.id;

  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_kembalikan_kuota
AFTER UPDATE ON orders
FOR EACH ROW
EXECUTE FUNCTION kembalikan_kuota_batal();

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

CREATE TRIGGER trg_genres_set_updated_at
BEFORE UPDATE ON genres
FOR EACH ROW
EXECUTE FUNCTION set_master_data_updated_at();

CREATE TRIGGER trg_venue_types_set_updated_at
BEFORE UPDATE ON venue_types
FOR EACH ROW
EXECUTE FUNCTION set_master_data_updated_at();

-- ====================================================================

-- Index untuk performa query
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON orders(cutsomer_id);
CREATE INDEX IF NOT EXISTS idx_seats_kategori_id ON seats(kategori_id);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_ois_order_item_id ON order_item_seats(order_item_id);

-- ====================================================================
-- Seed tipe tempat dasar
-- ====================================================================
INSERT INTO venue_types (nama_tipe, deskripsi, ikon) VALUES
  ('Stadion', 'Stadion terbuka berkapasitas besar dengan tribun penonton', 'trophy'),
  ('Indoor', 'Gedung atau aula tertutup (convention hall, istora, dsb.)', 'building-2'),
  ('Outdoor', 'Area terbuka tanpa atap permanen (pantai, parkir, taman)', 'tent'),
  ('Lapangan', 'Lapangan olahraga atau area terbuka dengan panggung sementara', 'flag')
ON CONFLICT (nama_tipe) DO NOTHING;

-- Index unique case-insensitive master data
CREATE UNIQUE INDEX IF NOT EXISTS uq_genres_nama_lower ON genres (LOWER(TRIM(nama_genre)));
CREATE UNIQUE INDEX IF NOT EXISTS uq_venue_types_nama_lower ON venue_types (LOWER(TRIM(nama_tipe)));

-- Index venue: filter kategori + search + join
CREATE INDEX IF NOT EXISTS idx_venues_type_id ON venues(venue_type_id);
CREATE INDEX IF NOT EXISTS idx_venues_kota ON venues(kota);
CREATE INDEX IF NOT EXISTS idx_events_venue_id ON events(venue_id);
CREATE INDEX IF NOT EXISTS idx_events_genre_id ON events(genre_id);
CREATE INDEX IF NOT EXISTS idx_events_venue_status_waktu ON events(venue_id, status, waktu_event ASC) WHERE venue_id IS NOT NULL;

-- Index trigram agar search ILIKE tetap cepat saat data banyak
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_venues_search_trgm ON venues USING gin (nama_venue gin_trgm_ops, alamat gin_trgm_ops, kota gin_trgm_ops);