# 🧪 Panduan Lengkap Testing API — Konser UKK

Panduan pengujian langkah-demi-langkah untuk seluruh alur backend REST API (Customer, Admin, dan Scanner).  
Base URL: `http://localhost:5000`

---

## 📋 DAFTAR ISI

1. [Persiapan Awal & Automated Testing](#1-persiapan-awal--automated-testing)
2. [Flow 1: Admin (Setup Event & Tiket)](#2-flow-1-admin-setup-event--tiket)
3. [Flow 2: Customer (Pemesanan & Pembayaran)](#3-flow-2-customer-pemesanan--pembayaran)
4. [Flow 3: E-Ticket & QR Code (Customer)](#4-flow-3-e-ticket--qr-code-customer)
5. [Flow 4: Scanner (Check-in Gate)](#5-flow-4-scanner-check-in-gate)
6. [Flow 5: Midtrans Sandbox & Webhook](#6-flow-5-midtrans-sandbox--webhook)
7. [Flow 6: Refund (Customer & Admin — Hybrid Midtrans + Fallback Manual)](#7-flow-6-refund-customer--admin--hybrid-midtrans--fallback-manual)
8. [Testing Validasi Input & Rate Limiter](#8-testing-validasi-input--rate-limiter)
9. [Skenario Error & Keamanan yang Wajib Dicoba](#9-skenario-error--keamanan-yang-wajib-dicoba)
10. [Tabel Ringkasan Endpoint](#10-tabel-ringkasan-endpoint)

---

## 1. Persiapan Awal & Automated Testing

### 1.1 Pastikan Environment & Server Berjalan
```bash
cd API
# Pastikan file .env sudah dikonfigurasi dengan benar
npm run dev
```
Server akan aktif di `http://localhost:5000`.

### 1.2 Menjalankan Automated Test Suite (Jest)
Sebelum melakukan pengujian manual, Anda dapat menjalankan seluruh suite pengujian otomatis untuk memverifikasi fungsionalitas core:
```bash
npm test
```
`npm test` menjalankan seluruh tes, termasuk tes integrasi yang memerlukan database development. Untuk tes keamanan saja tanpa koneksi database:
```bash
npm run test:unit
```

### 1.3 Pastikan Migrasi Database Dijalankan
Di **Supabase SQL Editor**, pastikan file migrasi telah dieksekusi berurutan:
- `config/migrations/001_add_order_item_seats.sql`
- `config/migrations/002_venues_google_places.sql`
- `config/migrations/003_add_locked_by_to_seats.sql`
- `config/migrations/004_payments_midtrans.sql`
- `config/migrations/005_scanner_indexes.sql`
- `config/migrations/006_pg_cron_jobs.sql`
- `config/migrations/007_security_hardening.sql`
- `config/migrations/008_business_rules_and_hardening.sql`
- `config/migrations/009_scanner_event_assignments.sql` (wajib untuk pembatasan event Scanner)
- `config/migrations/010_add_user_token_version.sql` (wajib untuk revokasi JWT saat ganti password/logout/reset password)
- `config/migrations/010_admin_portal_enhancements.sql` (kolom `tipe_kursi`, `deskripsi_gate`, `gate_label`, dan index Portal Admin)
- `config/migrations/011_refund_requests.sql` (wajib untuk tabel `refund_requests` dan kolom audit refund pada `payments`)
- `config/migrations/012_venue_facility_metadata.sql` (opsional: kolom `jumlah_gerbang`, `denah_url`, `layout_zones` pada `venues` dan index event per venue)
- `config/migrations/013_master_data_updated_at.sql` (kolom `updated_at` + trigger `BEFORE UPDATE` pada `genres` & `venue_types`, dilengkapi fallback aman `42703`/`PGRST204`)
- `config/migrations/014_master_data_constraints_and_restrict.sql` (ubah FK `events.genre_id` ke `ON DELETE RESTRICT` + index `idx_events_genre_id` & unique index case-insensitive `uq_genres_nama_lower` / `uq_venue_types_nama_lower`)

Pastikan pula di menu **Supabase Storage** sudah tersedia 2 bucket berstatus **Public**:
- `events` (untuk upload banner konser via `POST`/`PUT /api/events`)
- `venues` (untuk upload foto venue via `POST`/`PUT /api/venues`)

---

## 2. Flow 1: Admin (Setup Event & Tiket)

Admin bertugas: membuat genre, venue tempat konser, event, kategori tiket, dan mengenerate kursi.

### 2.1 Login sebagai Admin
```bash
curl -X POST http://localhost:5000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@mail.com","password":"rahasia123"}'
```
> Simpan nilai `token` dari response sebagai `<TOKEN_ADMIN>`.

---

### 2.2 Kelola Master Data (Tipe Tempat & Genre Musik)
```bash
# Lihat daftar tipe tempat (termasuk venue_count & updated_at)
curl -X GET http://localhost:5000/api/venue-types

# Tambah & ubah tipe tempat (ikon wajib slug huruf kecil/angka/tanda hubung)
curl -X POST http://localhost:5000/api/venue-types \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{"nama_tipe":"Ballroom","deskripsi":"Aula hotel berkapasitas menengah","ikon":"building-2"}'

curl -X PUT http://localhost:5000/api/venue-types/1 \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{"deskripsi":"Stadion terbuka berkapasitas besar","ikon":"stadium"}'

# Lihat daftar genre (termasuk event_count & updated_at) & tambah genre baru
curl -X GET http://localhost:5000/api/genres

curl -X POST http://localhost:5000/api/genres \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{"nama_genre":"Indie Pop","deskripsi":"Musik indie pop lokal"}'
```

---

### 2.3 Buat, Ringkas, & Kelola Tempat Konser (Venue)
```bash
curl -X POST http://localhost:5000/api/venues \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{
    "venue_type_id": 1,
    "nama_venue": "Stadion Utama Senayan",
    "alamat": "Jl. Pintu Satu Senayan, Gelora",
    "kota": "Jakarta Pusat",
    "kapasitas": 50000,
    "gambar_url": "https://cdn.example.com/gbk.webp",
    "jumlah_gerbang": 8,
    "denah_url": "https://cdn.example.com/gbk-denah.webp",
    "layout_zones": [
      {"name":"VIP Centre","code":"VIP","color":"purple","capacity":500,"row":1},
      {"name":"Festival A","code":"FESTA","color":"emerald","capacity":2000,"row":1}
    ]
  }'
```
> Ambil `id` venue dari response (misal: `1`). Kolom `gambar_url`, `jumlah_gerbang`, `denah_url`, dan `layout_zones` bersifat opsional (field kosong `""` pada multipart otomatis dinormalisasi ke `null`).

*(Opsi upload gambar venue via Multipart Form — `req.file` diprioritaskan di atas `gambar_url`)*:
```bash
curl -X POST http://localhost:5000/api/venues \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -F "venue_type_id=1" \
  -F "nama_venue=Stadion Utama" \
  -F "alamat=Jl. Pintu Satu Senayan" \
  -F "kota=Jakarta Pusat" \
  -F "kapasitas=50000" \
  -F "gambar=@/path/to/foto.jpg"
```

*(Opsi hapus foto venue pada mode Edit + bersihkan file lama di bucket `venues`)*:
```bash
curl -X PUT http://localhost:5000/api/venues/1 \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{"gambar_url": null}'
```

*(Cek daftar ter-enrich dengan pencarian ID & ringkasan agregat katalog)*:
```bash
# Join venue_types, linked_event_count, active_event + pencarian ID
curl -X GET "http://localhost:5000/api/venues?search=1&page=1&limit=20"

# Ringkasan KPI tipe venue, max_capacity, dan daftar kota unik (Publik)
curl -X GET http://localhost:5000/api/venues/summary
```

---

### 2.4 Buat Event Konser
```bash
curl -X POST http://localhost:5000/api/events \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{
    "nama_event": "Konser Akbar 2026",
    "waktu_event": "2026-12-15T19:00:00.000Z",
    "venue_id": 1,
    "genre_id": 1,
    "deskripsi": "Konser musik akhir tahun terbesar."
  }'
```
> Ambil `id` event dari response (misal: `1`).

---

### 2.5 Buat Kategori Tiket
```bash
curl -X POST http://localhost:5000/api/ticket-categories \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{
    "event_id": 1,
    "nama_kategori": "VIP",
    "harga": 750000,
    "kuota_total": 50
  }'
```
> Ambil `id` kategori tiket dari response (misal: `1`).

---

### 2.6 Generate Kursi Massal
Generate kursi VIP nomor V1 sampai V20:
```bash
curl -X POST http://localhost:5000/api/seats/generate \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{
    "kategori_id": 1,
    "jumlah": 20,
    "prefix": "V",
    "start_number": 1
  }'
```
**Response sukses (201)**:
```json
{
  "success": true,
  "message": "20 kursi berhasil dibuat",
  "data": [
    { "id": 1, "kategori_id": 1, "nomor_kursi": "V1", "status_kursi": "available" },
    { "id": 2, "kategori_id": 1, "nomor_kursi": "V2", "status_kursi": "available" }
  ]
}
```

---

## 3. Flow 2: Customer (Pemesanan & Pembayaran)

Customer bertugas: register akun baru, melihat event & kursi, mengunci kursi (seat lock), membuat order, dan menyelesaikan pembayaran via Midtrans.

### 3.1 Register Akun Customer
```bash
curl -X POST http://localhost:5000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "username": "budi_santoso",
    "email": "budi@mail.com",
    "password": "password123"
  }'
```
> Akun otomatis dibuat dengan role `Customer`.

### 3.2 Login Customer
```bash
curl -X POST http://localhost:5000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"budi@mail.com","password":"password123"}'
```
> Simpan nilai `token` sebagai `<TOKEN_CUSTOMER>`.

---

### 3.3 Lihat Kursi yang Tersedia
```bash
curl -X GET "http://localhost:5000/api/seats?kategori_id=1" \
  -H "Authorization: Bearer <TOKEN_CUSTOMER>"
```
Pilih ID kursi yang ingin dipesan (contoh: ID `1` dan `2`).

---

### 3.4 Kunci Kursi Sementara (Seat Locking)
Kunci kursi selama 15 menit agar tidak bisa direbut pembeli lain saat mengisi data:
```bash
curl -X POST http://localhost:5000/api/seats/lock \
  -H "Authorization: Bearer <TOKEN_CUSTOMER>" \
  -H "Content-Type: application/json" \
  -d '{
    "seat_ids": [1, 2],
    "minutes": 15
  }'
```
**Response sukses (200)**:
```json
{
  "success": true,
  "message": "2 kursi berhasil dikunci sementara.",
  "data": {
    "locked_until": "2026-11-12T12:30:00.000Z",
    "seats": [...]
  }
}
```

---

### 3.5 Buat Pesanan (Checkout Order)
```bash
curl -X POST http://localhost:5000/api/orders \
  -H "Authorization: Bearer <TOKEN_CUSTOMER>" \
  -H "Content-Type: application/json" \
  -d '{
    "seat_ids": [1, 2]
  }'
```
**Response sukses (201)**:
```json
{
  "success": true,
  "message": "Order berhasil dibuat.",
  "data": {
    "order": {
      "id": "1",
      "cutsomer_id": "2",
      "total_pembayaran": "1500000",
      "status_order": "pending",
      "batas_waktu_bayar": "2026-11-12T12:30:00.000Z"
    },
    "items": [...]
  }
}
```
> Catat `order.id` (misal: `1`).

---

### 3.6 Buat Transaksi Pembayaran (Midtrans Snap)
```bash
curl -X POST http://localhost:5000/api/payments/1/create \
  -H "Authorization: Bearer <TOKEN_CUSTOMER>" \
  -H "Content-Type: application/json" \
  -d '{}'
```
**Response sukses (201)**:
```json
{
  "success": true,
  "message": "Transaksi pembayaran berhasil dibuat.",
  "data": {
    "snap_token": "xxxx-xxxx-xxxx",
    "redirect_url": "https://app.sandbox.midtrans.com/snap/v4/redirection/xxxx",
    "order_id": "1",
    "payment_id": 1,
    "midtrans_order_id": "ORDER-1-1794459999999"
  }
}
```
Buka tautan `redirect_url` di browser untuk melakukan simulasi pembayaran di sandbox Midtrans (pilih Virtual Account / QRIS / GoPay).

---

### 3.7 Cek Status Pembayaran
```bash
curl -X GET http://localhost:5000/api/payments/1 \
  -H "Authorization: Bearer <TOKEN_CUSTOMER>"
```
Endpoint ini otomatis melakukan sinkronisasi dengan status Midtrans. Jika pembayaran berhasil, response akan menunjukkan `status_order: "paid"` dan memuat data `tickets` yang baru saja di-generate.

---

## 4. Flow 3: E-Ticket & QR Code (Customer)

Setelah pembayaran sukses, tiket elektronik langsung dapat diakses oleh pemiliknya.

### 4.1 Lihat Semua Tiket Milik Saya
```bash
curl -X GET http://localhost:5000/api/tickets \
  -H "Authorization: Bearer <TOKEN_CUSTOMER>"
```
**Response**: Daftar tiket resmi milik akun ini lengkap dengan `kode_unik`, nomor kursi, dan nama event.

---

### 4.2 Lihat Detail Tiket & Embed QR Code (SVG)
```bash
curl -X GET http://localhost:5000/api/tickets/1 \
  -H "Authorization: Bearer <TOKEN_CUSTOMER>"
```
**Response sukses (200)**:
```json
{
  "success": true,
  "data": {
    "id": 1,
    "order_id": 1,
    "kode_unik": "TKT-1-1-ABC123",
    "status_tiket": "active",
    "nomor_kursi": "V1",
    "nama_event": "Konser Akbar 2026",
    "qr_code_svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" ...</svg>"
  }
}
```
> Field `qr_code_svg` dapat langsung di-render di frontend Web / Mobile sebagai elemen gambar vektor tajam.

---

### 4.3 Download Gambar QR Code (PNG)
```bash
curl -X GET http://localhost:5000/api/tickets/1/download \
  -H "Authorization: Bearer <TOKEN_CUSTOMER>" \
  --output ticket-qr.png
```
File gambar `ticket-qr.png` akan terunduh dan dapat dibuka langsung di image viewer browser/komputer.

---

## 5. Flow 4: Scanner (Check-in Gate)

Petugas scanner di gate pintu masuk memindai QR code tiket pengunjung.

### 5.1 Login sebagai Petugas Scanner
```bash
curl -X POST http://localhost:5000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"scanner@test.com","password":"scanner123"}'
```
> Simpan token sebagai `<TOKEN_SCANNER>`.

---

### 5.2 Tugaskan Scanner ke Event (Admin)
Scanner harus ditugaskan ke event sebelum dapat check-in atau melihat rekap event. Ambil `scanner_id` melalui `GET /api/users`, lalu tugaskan:
```bash
curl -X POST http://localhost:5000/api/scanner/events/1/assignments \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{"scanner_id":7}'
```
Daftar petugas yang ditugaskan dapat dilihat dengan `GET /api/scanner/events/1/assignments`. Scanner dapat mengambil daftar event miliknya melalui:
```bash
curl -X GET http://localhost:5000/api/scanner/assigned-events \
  -H "Authorization: Bearer <TOKEN_SCANNER>"
```

---

### 5.3 Check-in Tiket (Scan QR)
Kirimkan `kode_unik` hasil pembacaan QR Code (misal: `TKT-1-1-ABC123`):
```bash
curl -X POST http://localhost:5000/api/scanner/check-in \
  -H "Authorization: Bearer <TOKEN_SCANNER>" \
  -H "Content-Type: application/json" \
  -d '{
    "kode_unik": "TKT-1-1-ABC123",
    "event_id": 1
  }'
```
**Response sukses (200)**:
```json
{
  "success": true,
  "message": "Check-in berhasil.",
  "ticket": {
    "id": 1,
    "kode_unik": "TKT-1-1-ABC123",
    "status_tiket": "scanned",
    "scanned_at": "2026-11-12T12:45:00.000Z",
    "seat": { "nomor_kursi": "V1" },
    "category": { "nama_kategori": "VIP" }
  },
  "event": {
    "nama_event": "Konser Akbar 2026"
  }
}
```

---

### 5.4 Coba Scan Tiket yang Sudah Pernah Di-scan (Double Entry Prevention)
Kirim request yang sama sekali lagi:
```bash
curl -X POST http://localhost:5000/api/scanner/check-in \
  -H "Authorization: Bearer <TOKEN_SCANNER>" \
  -H "Content-Type: application/json" \
  -d '{"kode_unik":"TKT-1-1-ABC123","event_id":1}'
```
**Expected Error (409 Conflict)**:
```json
{
  "success": false,
  "message": "Tiket sudah dipindai."
}
```

---

### 5.5 Riwayat Tiket yang Dipindai Petugas Ini
```bash
curl -X GET "http://localhost:5000/api/scanner/scanned-tickets?page=1&limit=20" \
  -H "Authorization: Bearer <TOKEN_SCANNER>"
```

---

## 6. Flow 5: Midtrans Sandbox & Webhook

### 6.1 Simulasi Webhook Notifikasi
Jika Anda ingin menyimulasikan webhook Midtrans secara lokal:
```bash
curl -X POST http://localhost:5000/api/payments/notification \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "<midtrans_order_id>",
    "status_code": "200",
    "gross_amount": "1500000.00",
    "signature_key": "<sha512_signature>",
    "transaction_status": "settlement"
  }'
```
> **Catatan Penting Keamanan Webhook**:
> 1. Nilai `<sha512_signature>` dihitung dengan rumus `SHA512(order_id + status_code + gross_amount + MIDTRANS_SERVER_KEY)`. Anda dapat membuatnya via terminal:
>    ```bash
>    node -e "console.log(require('crypto').createHash('sha512').update('<midtrans_order_id>' + '200' + '1500000.00' + process.env.MIDTRANS_SERVER_KEY).digest('hex'))"
>    ```
> 2. Karena backend memverifikasi ulang status transaksi langsung ke **API Midtrans** (*source of truth*), `<midtrans_order_id>` yang diuji harus benar-benar sudah dibuat melalui `POST /api/payments/:orderId/create` di Midtrans Sandbox.

---

## 7. Flow 6: Refund (Customer & Admin — Hybrid Midtrans + Fallback Manual)

Aturan kelayakan pengajuan refund: full order (`status_order = 'paid'`), event masih `upcoming`, diajukan minimal `REFUND_CUTOFF_HOURS` (default `24` jam / H-1) sebelum `waktu_event`, dan belum ada satu pun tiket yang dipindai (`scanned = 0`).

### 7.1 Customer Mengajukan Refund Penuh
```bash
curl -X POST http://localhost:5000/api/refunds \
  -H "Authorization: Bearer <TOKEN_CUSTOMER>" \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": 1,
    "reason": "Berhalangan hadir karena perubahan jadwal kerja"
  }'
```
**Response sukses (201)**:
```json
{
  "success": true,
  "message": "Pengajuan refund berhasil dikirim dan menunggu peninjauan admin.",
  "data": {
    "id": 1,
    "order_id": 1,
    "status": "pending",
    "amount": "1500000"
  }
}
```
> Cek status refund per order via `GET /api/refunds/order/1` atau daftar pengajuan sendiri via `GET /api/refunds`.

### 7.2 Uji Pemblokiran Check-In Saat Refund `pending`
Saat status pengajuan masih `pending`, coba scan QR tiket pesanan tersebut di gate scanner:
```bash
curl -X POST http://localhost:5000/api/scanner/check-in \
  -H "Authorization: Bearer <TOKEN_SCANNER>" \
  -H "Content-Type: application/json" \
  -d '{"kode_unik":"TKT-1-1-ABC123","event_id":1}'
```
**Expected Error (409 Conflict)**:
```json
{
  "success": false,
  "message": "Tiket tidak dapat dipindai karena sedang dalam proses pengajuan refund."
}
```

### 7.3 Customer Membatalkan Pengajuan (Opsional)
```bash
curl -X POST http://localhost:5000/api/refunds/1/cancel \
  -H "Authorization: Bearer <TOKEN_CUSTOMER>"
```
Status berubah menjadi `cancelled` dan QR Code tiket langsung kembali aktif untuk check-in.

### 7.4 Admin Menyetujui Refund (Mode Hybrid & Fallback Manual)
1. **Coba otomatis via Midtrans Refund API (`mode: "hybrid"`, default)**:
```bash
curl -X POST http://localhost:5000/api/refunds/1/approve \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{"mode":"hybrid","admin_note":"Disetujui sesuai kebijakan H-1"}'
```
- Jika metode pembayaran mendukung Midtrans Refund API → **`200 OK`** (`refund_method: "midtrans_api"`), tiket dibatalkan, `orders.status_order = 'cancelled'`, `payments.status = 'refunded'`, dan kuota + kursi otomatis kembali `available`.
- Jika metode pembayaran / sandbox Midtrans tidak mendukung refund API (`412`/`414`) → **`422 Unprocessable Entity`** dengan `requires_manual_fallback: true`.

2. **Lanjutkan dengan penyelesaian manual setelah proses di Dashboard Midtrans**:
```bash
curl -X POST http://localhost:5000/api/refunds/1/approve \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{
    "mode": "manual",
    "refund_reference": "RF-MANUAL-2026-001",
    "admin_note": "Dana sudah dikembalikan lewat Dashboard Midtrans"
  }'
```

### 7.5 Admin Menolak Pengajuan Refund
```bash
curl -X POST http://localhost:5000/api/refunds/1/reject \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{"admin_note":"Tidak memenuhi kebijakan refund event ini"}'
```
Status menjadi `rejected` (catatan admin tampil di mobile) dan QR Code tiket kembali aktif.

### 7.6 Admin Menyelesaikan Kasus `needs_refund` (Late Payment)
```bash
# Lihat daftar pembayaran terlambat
curl -X GET http://localhost:5000/api/payments/needs-refund \
  -H "Authorization: Bearer <TOKEN_ADMIN>"

# Selesaikan via hybrid (coba Midtrans API dulu) atau manual
curl -X PATCH http://localhost:5000/api/payments/1/mark-refunded \
  -H "Authorization: Bearer <TOKEN_ADMIN>" \
  -H "Content-Type: application/json" \
  -d '{"mode":"hybrid","refund_note":"Refund pembayaran terlambat"}'
```

---

## 8. Testing Validasi Input & Rate Limiter

### 8.1 Validasi Input (Zod)
Coba kirimkan format data yang salah:
```bash
# Password kurang dari 8 karakter
curl -X POST http://localhost:5000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username":"test","email":"test@mail.com","password":"123"}'
```
**Expected 400 Bad Request**:
```json
{
  "success": false,
  "message": "Validasi gagal",
  "errors": {
    "password": ["Password minimal 8 karakter"]
  }
}
```

### 8.2 Uji Rate Limiter Auth (Max 10 Req / 15 Menit)
Jalankan request `POST /api/auth/login`, `POST /api/auth/register`, atau `PUT /api/auth/change-password` berulang-ulang lebih dari 10 kali dalam 15 menit. Request ke-11 akan menerima **429 Too Many Requests**:
```json
{
  "success": false,
  "message": "Terlalu banyak percobaan login/registrasi"
}
```

---

## 9. Skenario Error & Keamanan yang Wajib Dicoba

| Skenario | Endpoint & Body | Hasil yang Diharapkan |
|---|---|---|
| **Eskalasi Role via Register** | `POST /api/auth/register` dengan `role: "SuperAdmin"` (atau `"Admin"` / `"Scanner"`) | `201`, tetapi akun yang terbentuk **selalu `Customer`** (field `role` diabaikan) |
| **Eskalasi Role via Update User** | Login sebagai Customer, `PUT /api/users/<id-sendiri>` dengan `{"role":"SuperAdmin"}` | `403 Forbidden` (*Anda tidak diizinkan mengubah role.*) |
| **Ambil Alih Akun Orang Lain** | Login sebagai Customer, `PUT /api/users/<id-lain>` dengan `{"password":"x"}` | `403 Forbidden` (*Anda hanya boleh mengubah akun Anda sendiri.*) |
| **Webhook Palsu** | `POST /api/payments/notification` dengan `signature_key` asal-asalan | `403 Forbidden` (*Signature tidak valid.*), order tetap `pending` |
| **Scan Ganda** | Dua scanner memindai QR yang sama bersamaan | Satu `200`, sisanya `409` (*Tiket sudah dipindai.*) |
| **Akses Tiket Orang Lain** | `GET /api/tickets/:id` milik user lain | `403 Forbidden` (*Akses ditolak. Anda bukan pemilik tiket ini.*) |
| **Rebutan Kursi (Seat Conflict)** | Dua user melakukan lock pada kursi ID yang sama | User ke-2 mendapat `409 Conflict` (*Sebagian kursi tidak tersedia*) |
| **Checkout Kursi Kadaluwarsa** | Buat order setelah masa lock 15 menit habis | `409 Conflict` (*Lock kursi telah kadaluwarsa*) |
| **Scan di event salah / belum waktunya / order tidak lunas** | `POST /api/scanner/check-in` dengan `event_id` berbeda, jauh sebelum acara, atau order refund | `409 Conflict` |
| **Scanner tanpa assignment** | Scanner check-in atau melihat rekap event yang belum ditugaskan Admin | `403 Forbidden` |
| **Pengelolaan assignment Scanner** | Admin melihat, menugaskan, atau mencabut Scanner di event | `GET` / `POST` / `DELETE /api/scanner/events/:eventId/assignments` sesuai aksi |
| **Menimbun Kursi (hoarding)** | Lock lebih dari `MAX_SEATS_PER_ORDER` (default 6) kursi untuk satu event | `400`/`409` (*Maksimal 6 kursi ...*) |
| **Beli Setelah Event Lewat/Ditutup** | `POST /api/seats/lock` pada event berstatus `completed` atau waktunya sudah lewat | `409` (*Penjualan tiket untuk event ini sudah ditutup.*) |
| **Bayar Setelah Order Expired** | Bayar di Snap setelah batas waktu order | Transaksi Midtrans ikut kedaluwarsa (`expiry`). Bila uang tetap masuk, tampil di `GET /api/payments/needs-refund` |
| **Token Lama Setelah User Dihapus / Role Diturunkan** | Pakai token lama user tsb | `401` / `403` (role dibaca dari database, bukan dari token) |
| **Token Lama Setelah Ganti Password / Logout / Reset Admin** | Panggil `PUT /api/auth/change-password` atau `POST /api/auth/logout`, lalu pakai token lama ke `GET /api/auth/me` | `401 Unauthorized` (*Sesi tidak valid atau telah berakhir.*); token baru dari respons `change-password` tetap `200` |
| **Bypass `old_password` lewat `PUT /api/users/:id`** | Login (Customer/Admin/SuperAdmin), `PUT /api/users/<id-sendiri>` dengan `{"password":"passwordbaru"}` | `403 Forbidden` (wajib lewat `PUT /api/auth/change-password` dengan `old_password`) |
| **Password Unicode/Emoji > 72 Byte UTF-8** | `POST /api/auth/register` atau `PUT /api/auth/change-password` dengan 20 emoji (80 byte UTF-8) | `400 Bad Request` (*Password maksimal 72 byte*) |
| **Token Tanpa / Salah `iss` atau `aud`** | Kirim JWT bertanda tangan secret benar tetapi `iss`/`aud` tidak cocok | `401 Unauthorized` |
| **Upload SVG / file palsu sebagai banner** | `POST /api/events` dengan file `.svg` atau HTML bernama `.png` | `400` (hanya JPG/PNG/WEBP dengan isi file valid) |
| **Hapus Event/Kategori yang Sudah Ada Order** | `DELETE /api/events/:id` | `409 Conflict` |
| **Tiket Palsu** | `POST /api/scanner/check-in` dengan `kode_unik: "INVALID"` | `404 Not Found` (*Tiket tidak ditemukan*) |
| **Customer Mengakses Scanner** | `POST /api/scanner/check-in` pakai token Customer | `403 Forbidden` (*Akses dilarang. Anda tidak memiliki hak akses untuk tindakan ini.* — tidak membocorkan nama role internal) |
| **Refund Lewat Batas H-1 (< 24 jam)** | `POST /api/refunds` untuk event yang mulai < `REFUND_CUTOFF_HOURS` | `409 Conflict` (*Pengajuan refund maksimal dilakukan 24 jam sebelum konser dimulai.*) |
| **Refund Tiket Sudah Di-Scan** | `POST /api/refunds` untuk order dengan minimal 1 tiket `scanned` | `409 Conflict` (*Tiket pada pesanan ini sudah dipindai...*) |
| **Double-Submit Pengajuan Refund** | Dua request `POST /api/refunds` untuk `order_id` yang sama saat masih `pending` | Request kedua ditolak `409 Conflict` (ditegakkan partial unique index DB) |
| **Customer Mencoba Approve/Reject Refund** | `POST /api/refunds/:id/approve` atau `/reject` pakai token Customer | `403 Forbidden` |
| **Check-In Saat Refund Pending** | `POST /api/scanner/check-in` pada tiket milik order yang sedang `pending` refund | `409 Conflict` (*Tiket tidak dapat dipindai karena sedang dalam proses pengajuan refund.*) |
| **Reject Refund Tanpa Alasan Admin** | `POST /api/refunds/:id/reject` dengan `admin_note: ""` | `400 Bad Request` (*Alasan penolakan minimal 3 karakter*) |
| **Approve Refund pada Order Non-Paid / Sudah Refunded** | `POST /api/refunds/:id/approve` saat order bukan `paid` atau payment sudah `refunded` | `409 Conflict` (tanpa memanggil Midtrans Refund API) |
| **URL Gambar/Denah Venue Berprotokol Berbahaya** | `POST /api/venues` dengan `gambar_url: "javascript:alert(1)"` atau `denah_url: "ftp://..."` | `400 Bad Request` (hanya `http://` dan `https://` yang diterima) |
| **Kapasitas Boolean / Overflow INT4 / ID Venue Non-Angka** | `POST /api/venues` dengan `kapasitas: true` / `2147483648` atau `GET /api/venues/abc` | `400 Bad Request` |
| **Multipart Kosong (`kapasitas=""`, `kota=""`, `gambar_url=""`)** | `PUT /api/venues/:id` via `multipart/form-data` | `200 OK`, tersimpan `null` (bukan `""`) dan file foto lama di bucket `venues` dibersihkan |
| **Duplikat Beda Kapitalisasi Master Data** | `POST /api/genres` dengan `{"nama_genre":"pop"}` saat `"Pop"` sudah ada (atau `"stadion"` di `/api/venue-types`) | `409 Conflict` (dicegah guard aplikasi & unique index `LOWER(TRIM(...))`) |
| **Hapus Genre Masih Dipakai Event** | `DELETE /api/genres/:id` untuk genre dengan `event_count > 0` | `409 Conflict` (dicegah guard aplikasi & FK `events.genre_id ON DELETE RESTRICT`) |
| **Body Kosong `{}` pada Update Master Data** | `PUT /api/genres/1` atau `PUT /api/venue-types/1` dengan `{}` atau `{ "foo": "bar" }` | `400 Bad Request` (`message` menampilkan pesan `formErrors` *"Minimal satu field ... harus diisi untuk diperbarui."*) |
| **Ikon Slug Invalid / `:id` Overflow INT4 pada Master Data** | `POST /api/venue-types` dengan `ikon: "Trophy!"` atau `GET /api/genres/2147483648` | `400 Bad Request` |
| **Auto-Sync Late Payment & Non-Sukses Midtrans** | `GET /api/payments/:orderId` saat Midtrans `settlement` terlambat atau `expire`/`cancel`/`deny` | Respons pertama langsung memuat `needs_refund: true` + `status_order` terbaru (atau menutup order/payment ke `expired`/`cancelled`/`failed`) |
| **Auto-Sync Refund Manual Dashboard Midtrans (`paid` / `needs_refund`)** | `GET /api/payments/:orderId` pada order `paid` atau `needs_refund: true` setelah refund di Dashboard Midtrans | Status langsung tersinkron ke `refunded` (`needs_refund: false`, `refunded_at` terisi, tiket/order `paid` dibatalkan); `payment_method` terisi kanal aktual (`qris`, `gopay`, `bank_transfer`, dsb.) |
| **Privasi Audit Refund Customer vs Admin** | `GET /api/payments/:orderId` pada order `refunded` oleh `Admin` vs `Customer` | `Admin` menerima `refunded_at`, `refunded_by`, `refunded_by_name`, `refund_reference`, `refund_note`; `Customer` tidak menerima `refunded_by` & `refunded_by_name` |
| **Parameter `:id` / `:orderId` Invalid atau Overflow `INT4`** | `GET /api/orders/abc`, `POST /api/orders/2147483648/cancel`, `GET /api/payments/1e3`, `POST /api/payments/abc/create`, `PATCH /api/payments/2147483648/mark-refunded`, `POST /api/refunds/1e3/approve`, `GET/PUT/DELETE /api/users/2147483648` | `400 Bad Request` tanpa menyentuh database |
| **Pembuatan Akun Atomik `POST /api/users` & Batas RBAC** | `Admin` kirim `POST /api/users` dengan `role: "Admin"`/`"SuperAdmin"` atau email duplikat; `Customer`/`Scanner` akses endpoint ini | `403 Forbidden` (sebelum query email/hash) untuk eskalasi/role tidak berhak; `409 Conflict` untuk email duplikat; `201 Created` (`$scrypt$`, tanpa `token_version`/`password`) untuk `Admin` buat `Customer`/`Scanner` dan `SuperAdmin` semua 4 role (terpisah dari `authLimiter`) |
| **Proteksi SuperAdmin Terakhir & Pesan `23503` Pesanan/Refund** | `DELETE /api/users/:id` pada akun sendiri, pada `SuperAdmin` terakhir (atau `PUT` turunkan role `SuperAdmin` terakhir), atau pada Customer yang masih punya order/refund | Self-delete → `403 Forbidden`; `SuperAdmin` terakhir → `409 Conflict`; akun terikat order/refund (`23503`) → `409 Conflict` (*"Akun tidak dapat dihapus karena masih memiliki riwayat pesanan atau pengajuan refund."*) |
| **Ringkasan KPI & Pencarian ID Pengguna** | `GET /api/users/summary` (Customer vs Admin) dan `GET /api/users?role=admin_group&q=%231&page=1&limit=10` | `/summary` mengembalikan `403` untuk Customer/Scanner dan `200` (`total`, `by_role`, `admin_group`, `joined_last_7_days`) untuk Admin/SuperAdmin; `?role=admin_group` & `?q=#1` mengembalikan `id` bertipe `number` + `pagination` (`?q` > 200 karakter → `400`) |

---

## 10. Tabel Ringkasan Endpoint

| Endpoint | Method | Role Akses | Keterangan |
|---|---|---|---|
| `/api/auth/register` | POST | Publik | Registrasi akun baru (otomatis role `Customer`) |
| `/api/auth/login` | POST | Publik | Login & dapatkan token JWT |
| `/api/auth/me` | GET | Authenticated | Profil user yang sedang login |
| `/api/auth/change-password` | PUT | Authenticated | Ganti password sendiri (`old_password`, `new_password`), mencabut token lama & mengembalikan `token` baru |
| `/api/auth/logout` | POST | Authenticated | Mencabut seluruh JWT aktif user di sisi server (`token_version` +1) |
| `/api/users` | GET, POST | Admin, SuperAdmin | Daftar pengguna (`?role=` termasuk `admin_group`, `?q=`/`?search=` dukung ID & `#<id>`, `?page=&limit=`, berbasis `pg` pool tanpa batas 1.000 baris) & buat akun user/staf baru atomik 1 langkah (RBAC ketat, terpisah dari `authLimiter`) |
| `/api/users/summary` | GET | Admin, SuperAdmin | Ringkasan KPI pengguna dalam 1 query SQL atomik (`total`, `by_role`, `admin_group`, `joined_last_7_days`) |
| `/api/users/:id` | GET | Admin, SuperAdmin | Detail data pengguna (validasi `:id` INT4) |
| `/api/users/:id` | PUT | Customer, Admin, SuperAdmin | Update pengguna (validasi `:id` INT4; tanpa ganti password sendiri; reset password akun lain mencabut JWT lama target; *defensive guard* `409` untuk `SuperAdmin` terakhir) |
| `/api/users/:id` | DELETE | SuperAdmin | Hapus akun pengguna (validasi `:id` INT4; tolak self-delete `403`, tolak `SuperAdmin` terakhir `409`, pesan `409` spesifik bila terikat pesanan/refund) |
| `/api/venue-types` | GET, POST | Publik (GET), Admin/SuperAdmin (POST) | Daftar (termasuk `venue_count` & `updated_at`) & tambah master tipe tempat konser |
| `/api/venue-types/:id` | GET, PUT, DELETE | Publik (GET), Admin/SuperAdmin (PUT/DELETE) | Detail, update (`nama_tipe`, `deskripsi`, `ikon` slug), & hapus tipe tempat konser (`409` bila masih dipakai venue) |
| `/api/venues` | GET, POST | Publik (GET), Admin/SuperAdmin (POST) | Katalog venue ter-enrich (`venue_types`, `linked_event_count`, `active_event`, cari ID) & tambah venue (+ upload `gambar` / `gambar_url` / gerbang & denah) |
| `/api/venues/summary` | GET | Publik | Ringkasan agregat KPI tipe venue (`by_type` + `sample_names`), `total_venues`, `max_capacity`, dan daftar `cities` unik |
| `/api/venues/:id` | GET, PUT, DELETE | Publik (GET), Admin/SuperAdmin (PUT/DELETE) | Detail ter-enrich, update (termasuk hapus foto via `gambar_url: null`/kosong), & hapus tempat konser |
| `/api/genres` | GET, POST | Publik (GET), Admin/SuperAdmin (POST) | Daftar (termasuk `event_count` & `updated_at`) & tambah genre musik |
| `/api/genres/:id` | GET, PUT, DELETE | Publik (GET), Admin/SuperAdmin (PUT/DELETE) | Detail, update, & hapus genre musik (`409` bila masih dipakai event) |
| `/api/events` | GET, POST | Publik (GET), Admin/SuperAdmin (POST) | Katalog & buat event konser (+ upload `banner`) |
| `/api/events/:id` | GET, PUT, DELETE | Publik (GET), Admin/SuperAdmin (PUT/DELETE) | Detail, update, & hapus event konser |
| `/api/ticket-categories` | GET, POST | Publik (GET), Admin/SuperAdmin (POST) | Daftar (`?event_id=`) & buat kategori tiket |
| `/api/ticket-categories/:id` | GET, PUT, DELETE | Publik (GET), Admin/SuperAdmin (PUT/DELETE) | Detail, update, & hapus kategori tiket |
| `/api/seats?kategori_id=` | GET | Publik | Daftar kursi per kategori & status (`available`/`locked`/`booked`) |
| `/api/seats/generate` | POST | Admin, SuperAdmin | Generate nomor kursi massal |
| `/api/seats/lock` | POST | Customer, Admin, SuperAdmin | Kunci kursi sementara secara atomik |
| `/api/seats/unlock` | POST | Customer, Admin, SuperAdmin | Bebaskan kunci kursi (Customer maks 6, Admin/SuperAdmin maks 100) |
| `/api/seats/:id` | DELETE | Admin, SuperAdmin | Hapus 1 kursi berstatus `available` yang belum terikat order/tiket |
| `/api/seats` | DELETE | Admin, SuperAdmin | Hapus massal kursi `available` (`{ seat_ids }`) |
| `/api/orders` | POST, GET | Customer, Admin, SuperAdmin | Buat pesanan (checkout) & daftar pesanan (`?status=&q=&page=&limit=`) |
| `/api/orders/:id` | GET | Customer, Admin, SuperAdmin | Detail pesanan ter-enrich (`buyer_name`, `buyer_email`, `nama_event`, `waktu_event`, `total_tickets`), rincian item & kursi (validasi `:id` INT4) |
| `/api/orders/:id/cancel` | POST | Customer, Admin, SuperAdmin | Batalkan pesanan pending (validasi `:id` INT4) |
| `/api/payments/:orderId/create` | POST | Customer, Admin, SuperAdmin | Buat transaksi Snap Token Midtrans (validasi `:orderId` INT4) |
| `/api/payments/:orderId` | GET | Customer, Admin, SuperAdmin | Detail order + auto-sync Midtrans lengkap (late payment, `expire`/`cancel`/`deny`, deteksi refund `paid`/`needs_refund`, `payment_method` aktual, audit refund dengan privasi role; validasi `:orderId` INT4) |
| `/api/payments/notification` | POST | Publik | Webhook notifikasi pembayaran dari Midtrans (simpan `payment_method` aktual & `refunded_at`) |
| `/api/payments/needs-refund` | GET | Admin, SuperAdmin | Daftar pembayaran terlambat ter-enrich (`payment_method`, `event_id`, `nama_event`, `waktu_event`, `total_tickets`, filter opsional `?q=&page=&limit=`) |
| `/api/payments/:id/mark-refunded` | PATCH | Admin, SuperAdmin | Selesaikan refund pembayaran (`mode: "hybrid" \| "manual"`, validasi `:id` INT4, mengembalikan kolom audit refund) |
| `/api/refunds` | POST | Customer | Ajukan refund penuh untuk pesanan `paid` (H-1, 0 tiket scanned) |
| `/api/refunds` | GET | Customer, Admin, SuperAdmin | Daftar pengajuan refund (`?status=&q=&page=&limit=`) |
| `/api/refunds/order/:orderId` | GET | Customer, Admin, SuperAdmin | Status pengajuan refund terakhir untuk satu order |
| `/api/refunds/:id/cancel` | POST | Customer | Batalkan pengajuan refund `pending` milik sendiri |
| `/api/refunds/:id/approve` | POST | Admin, SuperAdmin | Setujui refund (`mode: "hybrid" \| "manual"` + audit trail) |
| `/api/refunds/:id/reject` | POST | Admin, SuperAdmin | Tolak pengajuan refund dengan catatan admin wajib |
| `/api/tickets` | GET | Customer, Admin, SuperAdmin | Daftar e-ticket resmi milik user |
| `/api/tickets/:id` | GET | Customer, Admin, SuperAdmin | Detail tiket + embed SVG QR Code |
| `/api/tickets/:id/download` | GET | Customer, Admin, SuperAdmin | Download QR Code tiket sebagai file PNG |
| `/api/scanner/check-in` | POST | Scanner, Admin, SuperAdmin | Scan & validasi QR Code tiket (`kode_unik` + `event_id`) |
| `/api/scanner/scanned-tickets` | GET | Scanner, Admin, SuperAdmin | Riwayat tiket yang dipindai oleh petugas ini |
| `/api/scanner/assigned-events` | GET | Scanner | Daftar event yang ditugaskan ke scanner |
| `/api/scanner/events/:eventId/scanned` | GET | Scanner, Admin, SuperAdmin | Rekap seluruh tiket yang telah di-scan per event |
| `/api/scanner/events/:eventId/assignments` | GET, POST | Admin, SuperAdmin | Lihat atau tugaskan petugas scanner ke event |
| `/api/scanner/events/:eventId/assignments/:scannerId` | DELETE | Admin, SuperAdmin | Cabut penugasan petugas scanner dari event |
