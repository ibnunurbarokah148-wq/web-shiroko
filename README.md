# Web Shiroko Project — Portal Promosi & Control Center

Portal web resmi berbasis **Node.js**, **Express**, dan **EJS** untuk mempromosikan seluruh ekosistem **Shiroko Project** (WhatsApp Bot Shiroko, **Web Supervisi Akademik**, **PixAI Web Auth**, **Discord Bot**, dan **Minecraft Server**) sekaligus memantau telemetri bot secara live.

---

## ✨ Fitur Utama Portal

- **Halaman Promosi SaaS Modern (`/` - `views/home.ejs`)**:
  - Desain responsif bernuansa bersih dengan dukungan **Light & Dark Mode** (`color-scheme` + `light-dark()` + tombol toggle tema instan di navbar tanpa FOUC).
  - **Interactive Command Center Showcase**: Simulasi percakapan WhatsApp interaktif (`Simulasi Chat`, `AI Image Hub`, `Web Supervisi`) dengan skenario perintah (`,img --anime`, `,toghibli`, `,supervisi`, `,balogo`, `,nightcore`) dan tombol salin cepat.
  - **Katalog Perintah Live (`/#katalog-fitur`)**: Mengambil daftar kategori dan perintah langsung dari endpoint terproteksi bot (`GET /api/catalog`) dengan fallback lokal otomatis.
  - **Showcase Ekosistem & Web Supervisi Akademik (`/#proyek` & `/projects`)**: Menampilkan detail lengkap WhatsApp Bot Shiroko, Web Supervisi Akademik, PixAI Web Auth, Discord Bot, serta Minecraft Server (beserta IP copyable Java & Bedrock).
  - **Paket Akses & FAQ Searchable**: Rincian paket harian gratis, VIP Premium, Top-Up QRIS, Jadibot, serta FAQ dengan filter pencarian real-time.
- **PixAI Web Auth (`/pixai-api`)**:
  - Menukar kode OTP sekali pakai dari perintah WhatsApp `,api-pixai` (`SRO-XXXX`) menjadi bookmarklet atau koneksi token JWT manual yang dikirim langsung ke pool bot.
- **System Status & Telemetry Live (`/status`)**:
  - Menampilkan skor kesehatan layanan inti (`WhatsApp Bot`, `Discord Bot`, `Minecraft Bot`, `Minecraft Server`), grafik trafik (`Chart.js`), status provider AI, dan activity feed melalui API bot (`/api/dashboard` dengan autentikasi `x-api-key`).
- **Halaman Dokumentasi, Galeri & Admin**:
  - `/docs`, `/gallery`, `/download`, `/changelog`, `/about`, `/contact`, dan panel `/admin` (deploy `git pull` + `pm2 restart shiroko-wa` / `web-shiroko`, log PM2, upload galeri, & kontrol Pterodactyl).
- **Siap Akses LAN & VPS**:
  - Secara default bind ke `HOST=0.0.0.0` dan menampilkan seluruh IP LAN non-internal pada log startup agar mudah diakses dari HP atau perangkat lain di jaringan Wi-Fi yang sama.

---

## 🚀 Cara Menjalankan

### 1. Instal Dependensi
```bash
git clone https://github.com/ibnunurbarokah148-wq/web-shiroko.git
cd "Web Shiroko Project"
npm install
```

### 2. Konfigurasi `.env`
Buat file `.env` di root folder **Web Shiroko Project** (jangan pernah unggah `.env` ke Git):

```env
PORT=8080
HOST=0.0.0.0
VPS_API_URL=http://localhost:4000
WEB_SECRET_KEY=isi_sama_dengan_WEB_SECRET_KEY_di_bot
SUPERVISI_WEB_URL=
ADMIN_PASSWORD=ganti_password_admin_kuat
SESSION_SECRET=ganti_session_secret_acak_panjang
PIXAI_ALLOWED_ORIGINS=https://pixai.art,https://www.pixai.art

# Opsional: Monitoring & kontrol server Pterodactyl di /admin
PTERODACTYL_URL=
PTERODACTYL_SERVER_ID=
PTERODACTYL_API_KEY=
```

> **Catatan:** Pastikan `WEB_SECRET_KEY` di web dan di [bot-shiroko](https://github.com/ibnunurbarokah148-wq/bot-shiroko) bernilai **sama**, karena `/api/dashboard` dan `/api/catalog` milik bot mensyaratkan header `x-api-key`. Jika port `8080` dipakai layanan lain di perangkat lokal, ubah `PORT=8081`.

### 3. Jalankan Server
```bash
npm start
```
Atau jalankan di background dengan **PM2**:
```bash
pm2 start server.js --name web-shiroko
pm2 save
```

Saat server menyala, terminal/log akan menampilkan alamat lokal & LAN, misalnya:
```text
Web Portal Shiroko Project berjalan di http://localhost:8081 (bind: 0.0.0.0)
  [LAN] Wi-Fi: http://192.168.x.x:8081
```

> **Tip Windows Firewall (akses dari HP via LAN):** Jika perangkat lain di Wi-Fi yang sama tidak bisa membuka IP LAN port web, buka port tersebut di PowerShell (**Run as Administrator**), contoh untuk port `8081`:
> ```powershell
> New-NetFirewallRule -DisplayName "Web Shiroko LAN 8081" -Direction Inbound -Protocol TCP -LocalPort 8081 -Action Allow -Profile Private,Domain
> ```

---

## 📁 Struktur Direktori Utama

```text
Web Shiroko Project/
├── data/
│   ├── database.js     # Penyimpanan SQLite galeri (sql.js)
│   └── projects.js     # Data portofolio proyek & katalog fallback
├── public/
│   └── assets/         # CSS sistem desain Light/Dark, JS interaktif, gambar & ikon
├── views/
│   ├── partials/       # Header single-tree popover nav & 4-column footer
│   ├── home.ejs        # Landing page promosi utama
│   ├── projects.ejs    # Showcase detail 6 proyek ekosistem
│   ├── status.ejs      # Dashboard monitoring & telemetry live
│   ├── pixai-api.ejs   # Portal OTP & Bookmarklet PixAI Web Auth
│   ├── docs.ejs        # Dokumentasi ekosistem & perintah
│   ├── admin.ejs       # Panel admin deploy & manajemen galeri
│   └── ...             # gallery, download, changelog, about, contact
└── server.js           # Entry point Express, proxy API bot, & session auth
```
