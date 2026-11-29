// ==========================================
// DATA SHOWCASE PROYEK & KATALOG FALLBACK WEB SHIROKO
// ==========================================
function getProjects(supervisiUrl = '') {
    const cleanSupervisi = String(supervisiUrl || '').trim();
    return [
        {
            id: 'whatsapp',
            number: '01',
            type: 'FLAGSHIP WHATSAPP BOT',
            name: 'WhatsApp Bot Shiroko',
            accent: 'green',
            icon: 'fab fa-whatsapp',
            serviceId: 'whatsapp',
            summary: 'Asisten WhatsApp serba bisa dengan AI bermemori, Voice Call AI real-time, AI Image Hub multi-engine, Audio FX lokal, manajemen grup, dan tools akademik.',
            highlights: [
                'AI Chat & Voice Call AI langsung via telepon WhatsApp',
                'AI Image Hub: PixAI, UnoRouter (30+ model), TokenMurah & ComfyUI',
                'Audio FX lokal FFmpeg, Canvas Blue Archive (,balogo), QR & PDF'
            ],
            primaryAction: {
                label: 'Coba di WhatsApp',
                href: 'https://wa.me/6285134342695?text=nak%20coba',
                external: true,
                icon: 'fab fa-whatsapp'
            },
            secondaryAction: {
                label: 'Panduan Perintah',
                href: '/docs#whatsapp',
                external: false,
                icon: 'fas fa-book-open'
            }
        },
        {
            id: 'supervisi',
            number: '02',
            type: 'EDTECH & AI EVALUATION',
            name: 'Web Supervisi Akademik',
            accent: 'cyan',
            icon: 'fas fa-graduation-cap',
            serviceId: null,
            badgeText: 'INTEGRASI WA',
            summary: 'Platform penilaian dan supervisi akademik guru berbasis AI (Sensei-AI / GO Supervisi) yang terhubung dua arah dengan WhatsApp Bot Shiroko.',
            highlights: [
                'Evaluasi instrumen otomatis dengan skor, predikat & catatan AI',
                'Notifikasi penugasan & hasil supervisi real-time ke WA guru',
                'Akses rapor (,supervisi) & podcast suara ulasan (,podcast) di WhatsApp'
            ],
            primaryAction: cleanSupervisi
                ? { label: 'Buka Web Supervisi', href: cleanSupervisi, external: true, icon: 'fas fa-arrow-up-right-from-square' }
                : { label: 'Pelajari Integrasi', href: '/docs#supervisi', external: false, icon: 'fas fa-diagram-project' },
            secondaryAction: {
                label: 'Cek Nilai via WA',
                href: 'https://wa.me/6285134342695?text=,supervisi',
                external: true,
                icon: 'fab fa-whatsapp'
            }
        },
        {
            id: 'pixai-auth',
            number: '03',
            type: 'API KEY TOOLING',
            name: 'PixAI Web Auth & API Key',
            accent: 'amber',
            icon: 'fas fa-key',
            serviceId: null,
            badgeText: '1-CLICK OTP',
            summary: 'Portal resmi untuk menghubungkan akun PixAI ke generator gambar Bot Shiroko secara aman memakai OTP sekali pakai (,api-pixai) dan validasi JWT.',
            highlights: [
                'OTP sekali pakai langsung dari perintah ,api-pixai di WhatsApp',
                'Bookmarklet otomatis mengambil token atau tempel manual',
                'Tervalidasi nonce kriptografis & langsung masuk ke token pool bot'
            ],
            primaryAction: {
                label: 'Buka PixAI Web Auth',
                href: '/pixai-api',
                external: false,
                icon: 'fas fa-key'
            },
            secondaryAction: {
                label: 'Minta OTP di WA',
                href: 'https://wa.me/6285134342695?text=,api-pixai',
                external: true,
                icon: 'fab fa-whatsapp'
            }
        },
        {
            id: 'discord',
            number: '04',
            type: 'COMMUNITY PLATFORM',
            name: 'Discord Bot Shiroko',
            accent: 'purple',
            icon: 'fab fa-discord',
            serviceId: 'discord',
            summary: 'Persona Shiroko untuk server komunitas Discord dengan shared memory lintas platform, model selector, waifu room, dan fitur voice.',
            highlights: [
                'Memori AI sinkron dengan ekosistem Shiroko',
                'Command gacha & generator gambar anime PixAI',
                'Terhubung dengan komunitas & channel status server'
            ],
            primaryAction: {
                label: 'Gabung Discord',
                href: 'https://discord.gg/k33xPSwWyx',
                external: true,
                icon: 'fab fa-discord'
            },
            secondaryAction: {
                label: 'Panduan Discord',
                href: '/docs#discord',
                external: false,
                icon: 'fas fa-book-open'
            }
        },
        {
            id: 'minecraft',
            number: '05',
            type: 'GAME INFRASTRUCTURE',
            name: 'Minecraft Server & Bot',
            accent: 'lime',
            icon: 'fas fa-cube',
            serviceId: 'minecraft-server',
            summary: 'Server survival komunitas cross-play Java & Bedrock dilengkapi Minecraft Bot otomatis yang terhubung ke grup WhatsApp owner.',
            highlights: [
                'Cross-play Java Edition (25675) & Bedrock Edition (25713)',
                'Monitoring player count, versi server & ping real-time',
                'Kontrol bot in-game langsung lewat perintah ,mc'
            ],
            copyAddresses: [
                { label: 'JAVA', value: 'id-1.zknesia.app:25675' },
                { label: 'BEDROCK', value: 'id-1.zknesia.app:25713' }
            ],
            primaryAction: {
                label: 'Join Server',
                href: 'minecraft://?addExternalServer=Shiroko%20Project|id-1.zknesia.app:25675',
                external: false,
                icon: 'fas fa-gamepad'
            },
            secondaryAction: {
                label: 'Pantau Status',
                href: '/status',
                external: false,
                icon: 'fas fa-wave-square'
            }
        }
    ];
}

const FALLBACK_CATALOG = {
    stats: { categories: 6, uniqueCommands: 95, totalWithAliases: 150 },
    categories: [
        {
            key: 'ai',
            label: 'AI & Voice Call',
            emoji: '🤖',
            description: 'Asisten AI bermemori, Voice Call AI langsung ke WhatsApp, dan mode waifu.',
            commands: [
                { cmd: ',shiroko', desc: 'Chat AI Shiroko dengan memori percakapan', tier: 'free' },
                { cmd: ',aimode', desc: 'Pilih model AI (UnoRouter, Gemini, OpenRouter)', tier: 'free' },
                { cmd: ',callai', desc: 'Panggilan suara AI langsung ke WhatsApp', tier: 'vip' },
                { cmd: ',chat', desc: 'Obrolan mode karakter waifu interaktif', tier: 'free' }
            ]
        },
        {
            key: 'ai_image',
            label: 'AI Image Hub',
            emoji: '🎨',
            description: 'Generate gambar 1-langkah & ubah gaya foto memakai PixAI, UnoRouter, TokenMurah & ComfyUI.',
            commands: [
                { cmd: ',img', desc: 'Render gambar 1-langkah (--anime --real --pro --tm --comfy)', tier: 'free' },
                { cmd: ',imgmodels', desc: 'Lihat katalog 30+ model gambar gratis & pro', tier: 'free' },
                { cmd: ',toghibli', desc: 'Ubah foto menjadi ilustrasi Studio Ghibli', tier: 'free' },
                { cmd: ',tofigura', desc: 'Ubah foto menjadi action figure 1/7 scale', tier: 'free' },
                { cmd: ',api-pixai', desc: 'Dapatkan OTP untuk hubungkan API Key PixAI via web', tier: 'free' }
            ]
        },
        {
            key: 'audio',
            label: 'Audio FX & Downloader',
            emoji: '🎧',
            description: 'Efek suara lokal berbasis FFmpeg & auto-downloader sosmed tanpa watermark.',
            commands: [
                { cmd: ',nightcore', desc: 'Efek pitch & tempo cepat ala Nightcore', tier: 'free' },
                { cmd: ',bass', desc: 'Boost bass & efek 8D surround lokal', tier: 'free' },
                { cmd: ',dl', desc: 'Auto-download TikTok, IG Reels, YouTube, FB, CapCut', tier: 'free' },
                { cmd: ',saudio', desc: 'Buat stiker WhatsApp yang bisa bersuara', tier: 'free' }
            ]
        },
        {
            key: 'tools',
            label: 'Group Guard & Tools',
            emoji: '🛡️',
            description: 'Moderasi grup pintar, absen, poll, QR scanner, PDF, translate & OCR.',
            commands: [
                { cmd: ',antijudol', desc: 'Blokir otomatis pesan promosi slot & phishing', tier: 'free' },
                { cmd: ',jadwalgrup', desc: 'Jadwal buka dan tutup grup otomatis setiap hari', tier: 'free' },
                { cmd: ',qr', desc: 'Buat & scan QR Code langsung di chat', tier: 'free' },
                { cmd: ',img2pdf', desc: 'Gabungkan beberapa foto menjadi satu file PDF', tier: 'free' },
                { cmd: ',balogo', desc: 'Generator logo gaya judul Blue Archive', tier: 'free' }
            ]
        },
        {
            key: 'games',
            label: 'Mini Games & Social',
            emoji: '🎮',
            description: 'Kuis tebak-tebakan, TicTacToe, Blackjack, Ular Tangga, Anonymous Chat & Confess.',
            commands: [
                { cmd: ',ttt', desc: 'TicTacToe 3x3 lawan teman atau Shiroko Bot', tier: 'free' },
                { cmd: ',ulartangga', desc: 'Ular Tangga multiplayer dengan papan visual', tier: 'free' },
                { cmd: ',blackjack', desc: 'Permainan kartu 21 interaktif', tier: 'free' },
                { cmd: ',anon', desc: 'Obrolan acak anonim melalui Japri bot', tier: 'free' },
                { cmd: ',confess', desc: 'Kirim pesan rahasia anonim lengkap dengan balasan', tier: 'free' }
            ]
        },
        {
            key: 'akademik',
            label: 'Akademik & Islamic',
            emoji: '🎓',
            description: 'PDDIKTI, Supervisi Guru Sensei-AI, Al-Quran, Tafsir & Jadwal Sholat.',
            commands: [
                { cmd: ',supervisi', desc: 'Cek nilai & status instrumen dari Web Supervisi', tier: 'free' },
                { cmd: ',podcast', desc: 'Putar audio ulasan evaluasi Supervisi Akademik', tier: 'free' },
                { cmd: ',pddikti', desc: 'Cari data mahasiswa, dosen & kampus Indonesia', tier: 'free' },
                { cmd: ',alquran', desc: 'Baca ayat Al-Quran, tafsir & audio murottal', tier: 'free' },
                { cmd: ',jadwal', desc: 'Jadwal sholat presisi mendukung berbagai kota', tier: 'free' }
            ]
        }
    ]
};

module.exports = {
    getProjects,
    FALLBACK_CATALOG
};
