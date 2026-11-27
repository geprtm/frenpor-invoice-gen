# FREN PRO Invoice (Web & iOS App)

Aplikasi Invoice Generator & Laporan Bulanan untuk **FREN PRODUCTION**, tersedia dalam versi Web dan **Native iOS (`.ipa`)** untuk sideload tanpa App Store.

## Fitur Utama
- **Editor Invoice & Live Preview A4** (`index.html`) — tetap kompatibel dengan versi web & GitHub Pages.
- **Cetak / Simpan PDF A4 Native di iOS** — di iPhone langsung membuka *Share Sheet* untuk **Simpan ke Files**, kirim **WhatsApp**, atau **Print**.
- **Laporan Bulanan Otomatis (Tab 3: Laporan)**:
  - Setiap invoice yang disimpan atau dicetak PDF otomatis masuk ke riwayat laporan bulanan.
  - Filter per bulan, total jumlah invoice, dan total omzet.
  - **Cetak Rekap Laporan Bulanan PDF A4**.
  - **Export CSV (Excel / Google Sheets)** & **Backup/Import JSON** (format terstruktur siap integrasi lanjutan).
  - Di iOS, data laporan juga tersimpan otomatis ke `Documents/frenpro_invoices.json` (bisa diakses lewat aplikasi **Files** di iPhone & aman saat refresh sideload 7 hari).

---

## Cara Preview di Mac (Lewat VS Code / Browser)
Karena tampilan aplikasi iOS memuat `index.html` langsung di dalam `WKWebView`, Anda bisa mem-preview tampilan & semua fiturnya langsung di Mac tanpa Xcode:
1. Buka folder `frenpor-invoice-gen` di **VS Code**.
2. Jalankan server lokal dari terminal VS Code:
   ```bash
   python3 -m http.server 8080
   ```
   *(atau pakai ekstensi **Live Server** di VS Code).*
3. Buka `http://localhost:8080` di Chrome/Safari, lalu aktifkan **Inspect → Toggle Device Toolbar (iPhone)** untuk melihat tampilan mobile persis seperti di iPhone.

---

## Cara Build `.ipa` Otomatis & Install ke iPhone (Sideload)
1. Commit dan push perubahan ini ke repo GitHub (`main` atau branch `ios-app`):
   ```bash
   git add .
   git commit -m "Add FREN PRO Invoice iOS app and monthly report"
   git push
   ```
2. Buka repo di GitHub → tab **Actions** → pilih workflow **Build iOS IPA (FREN PRO Invoice)**.
3. Tunggu ~2–3 menit sampai build selesai (centang hijau).
4. Scroll ke bawah ke bagian **Artifacts** → download **`FREN-PRO-Invoice-ipa`** (ekstrak `.zip` untuk mendapatkan `FREN-PRO-Invoice.ipa`).
5. Buka aplikasi sideload di Mac Anda (misal Sideloadly / AltStore), masukkan `FREN-PRO-Invoice.ipa`, lalu install ke iPhone.
