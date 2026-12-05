require('dotenv').config();
const express = require('express');
const path = require('path');
const axios = require('axios');
const fs = require('fs');
const multer = require('multer');
const { exec, spawn } = require('child_process');
const crypto = require('crypto');
const os = require('os');
const AdmZip = require('adm-zip');

const app = express();
const PORT = process.env.PORT || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const ASSET_VERSION = process.env.ASSET_VERSION || (IS_PRODUCTION ? '1.0.0' : Date.now().toString());
const VPS_API_URL = process.env.VPS_API_URL || 'http://localhost:3000'; // Default fallback

let rateLimit;
try {
    rateLimit = require('express-rate-limit');
} catch (e) {
    console.warn('[SERVER] express-rate-limit belum terinstall di VPS node_modules. Menggunakan in-memory limiter.');
    rateLimit = options => {
        const hits = new Map();
        return (req, res, next) => {
            const key = req.ip || req.socket?.remoteAddress || 'unknown';
            const now = Date.now();
            const current = hits.get(key);
            if (!current || now >= current.resetAt) {
                hits.set(key, { count: 1, resetAt: now + (options.windowMs || 60000) });
                return next();
            }
            current.count += 1;
            if (current.count <= (options.max || 5)) return next();
            if (options.handler) return options.handler(req, res, next);
            return res.status(429).json(options.message || { status: 'error', message: 'Too many requests.' });
        };
    };
}

// Middleware
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

const session = require('express-session');
app.set('trust proxy', 1);
app.use(session({
    name: 'shiroko.sid',
    secret: process.env.SESSION_SECRET || 'rahasia-shiroko-super-aman',
    resave: false,
    saveUninitialized: false,
    cookie: {
        maxAge: 24 * 60 * 60 * 1000, // 1 day
        httpOnly: true, // Anti-XSS Cookie Theft
        secure: IS_PRODUCTION, // Wajib HTTPS di produksi
        sameSite: 'lax'  // Anti-CSRF
    }
}));

// Rate limiter khusus login admin (Max 5x salah per 15 menit per IP)
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
        res.status(429).render('admin', {
            title: 'Admin - Shiroko Control Center',
            authenticated: false,
            error: 'Terlalu banyak percobaan login gagal. Harap tunggu 15 menit lagi.'
        });
    }
});

// Rate limiter untuk endpoint PixAI Web Auth (anti brute-force OTP/nonce)
const pixaiLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 12,
    standardHeaders: true,
    legacyHeaders: false,
    message: { status: 'error', message: 'Terlalu banyak permintaan. Coba lagi beberapa menit lagi.' }
});

// Setup EJS
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.locals.vpsUrl = VPS_API_URL;
app.locals.assetVersion = ASSET_VERSION;

// Long-lived caching is safe in production because asset URLs are versioned.
// Development disables caching so UI changes are visible immediately.
app.use(express.static(path.join(__dirname, 'public'), {
    maxAge: IS_PRODUCTION ? '30d' : 0,
    etag: true,
    setHeaders: (res) => {
        if (!IS_PRODUCTION) res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
}));

const { initDatabase, getAllGallery, addGallery, deleteGallery } = require('./data/database');
const { getProjects, FALLBACK_CATALOG } = require('./data/projects');

// Inisialisasi Database SQLite
initDatabase().then(() => {
    console.log('[SERVER] Database siap digunakan.');
}).catch(console.error);

const uploadsDir = path.join(__dirname, 'public', 'assets', 'images', 'gallery');
if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadsDir);
    },
    filename: function (req, file, cb) {
        cb(null, Date.now() + path.extname(file.originalname));
    }
});
const upload = multer({ storage: storage });

// Fallback ketika API bot tidak dapat dijangkau (tidak ada data palsu)
const emptyStats = {
    totalChat: 0,
    imageGenerated: 0,
    discordUsers: 0,
    whatsappUsers: 0,
    aiRequests: 0,
    commands: 0
};

function getBotApiHeaders() {
    const key = String(process.env.WEB_SECRET_KEY || '').trim();
    return key ? { 'x-api-key': key } : {};
}

// Helper to fetch data from VPS
async function getVPSData() {
    try {
        const response = await axios.get(`${VPS_API_URL}/api/dashboard`, {
            headers: getBotApiHeaders(),
            timeout: 5000
        });
        return response.data;
    } catch (error) {
        console.error('Failed to fetch from VPS, telemetry marked as unknown:', error.message);
        return { stats: emptyStats, services: [], activity: [], isFallback: true };
    }
}

const SENSITIVE_PROVIDER_PATTERNS = [
    { re: /\(\s*(?:unorouter|tokenmurah(?:\.net)?|openrouter|gemini|ollama|comfyui|vast\.ai)[^)]*\)/gi, rep: '' },
    { re: /\btokenmurah(?:\.net)?\b/gi, rep: 'Shiroko Image Engine' },
    { re: /\bunorouter(?:\s+ai)?\b/gi, rep: 'AI Gateway' },
    { re: /\bopenrouter(?:\s+ai)?\b/gi, rep: 'Multi-Model Router' },
    { re: /\bvast\.ai\b/gi, rep: 'Cloud GPU' },
    { re: /\bcloudflare\s+workers\s+ai\b/gi, rep: 'Cloud AI' },
    { re: /\bcomfyui(?:\s+cloud)?(?:\s+gpu)?\b/gi, rep: 'Cloud GPU Engine' },
    { re: /\bgoogle\s+gemini(?:\s+api)?\b/gi, rep: 'Cloud AI' },
    { re: /\bgemini(?:\s+api)?\b/gi, rep: 'Cloud AI' },
    { re: /\bollama\b/gi, rep: 'Local AI' },
    { re: /\s*--tm\b/gi, rep: '' },
    { re: /\s*--comfy\b/gi, rep: '' }
];

function sanitizePublicText(input) {
    let text = String(input || '');
    if (/pilih\s+model\s*(?:&|dan)?\s*provider\s+ai/i.test(text) && /(unorouter|openrouter|gemini|tokenmurah)/i.test(text)) {
        return 'Pilih mode & model AI sesuai kebutuhanmu';
    }
    for (const rule of SENSITIVE_PROVIDER_PATTERNS) {
        text = text.replace(rule.re, rule.rep);
    }
    return text.replace(/\s{2,}/g, ' ').replace(/\s+([.,;!?])/g, '$1').trim();
}

function sanitizePublicCatalog(rawCatalog) {
    if (!rawCatalog || !Array.isArray(rawCatalog.categories)) return FALLBACK_CATALOG;
    return {
        ...rawCatalog,
        categories: rawCatalog.categories.map(cat => ({
            ...cat,
            label: sanitizePublicText(cat.label),
            description: sanitizePublicText(cat.description),
            commands: Array.isArray(cat.commands)
                ? cat.commands.map(cmd => ({
                    ...cmd,
                    desc: sanitizePublicText(cmd.desc)
                }))
                : []
        }))
    };
}

function sanitizePublicEngineServices(sourceServices = [], coreDefinitions = []) {
    const coreIds = new Set(coreDefinitions.map(d => d.id));
    const coreKeywords = coreDefinitions.flatMap(d => d.keywords || []);
    const publicEngines = [];

    for (const svc of sourceServices) {
        const rawId = String(svc?.id || '').toLowerCase();
        const rawName = String(svc?.name || '').trim();
        const lowerName = rawName.toLowerCase();
        if (coreIds.has(rawId) || coreKeywords.some(k => lowerName.includes(k))) {
            continue;
        }

        let mapped = null;
        if (lowerName.includes('unorouter')) {
            mapped = {
                name: 'Primary AI Gateway',
                icon: 'fas fa-route',
                detail: 'Gateway utama pemrosesan chat & multimodal AI.'
            };
        } else if (lowerName.includes('tokenmurah')) {
            mapped = {
                name: 'Pro Image Engine',
                icon: 'fas fa-gem',
                detail: 'Mesin pemrosesan gambar AI resolusi tinggi.'
            };
        } else if (lowerName.includes('pixai')) {
            mapped = {
                name: 'PixAI Engine',
                icon: 'fas fa-palette',
                detail: 'Mesin ilustrasi anime terintegrasi dengan PixAI Web Auth.'
            };
        } else if (lowerName.includes('comfyui') || lowerName.includes('vast')) {
            mapped = {
                name: 'Cloud GPU Render',
                icon: 'fas fa-microchip',
                detail: 'Pipeline Cloud GPU khusus untuk generasi gambar VIP.'
            };
        } else if (lowerName.includes('gemini')) {
            mapped = {
                name: 'Cloud AI Core',
                icon: 'fas fa-brain',
                detail: 'Mesin penalaran AI & pemrosesan konteks cepat.'
            };
        } else if (lowerName.includes('openrouter')) {
            mapped = {
                name: 'Multi-Model Router',
                icon: 'fas fa-network-wired',
                detail: 'Router cadangan multi-model untuk stabilitas layanan.'
            };
        } else if (lowerName.includes('ollama') || lowerName.includes('local ai')) {
            mapped = {
                name: 'Local AI Engine',
                icon: 'fas fa-server',
                detail: 'Mesin inferensi lokal untuk respons ringan.'
            };
        } else {
            mapped = {
                name: sanitizePublicText(rawName) || 'AI Engine Node',
                icon: svc?.icon || 'fas fa-server',
                detail: 'Mesin AI & layanan backend yang dipantau langsung oleh sistem Shiroko.'
            };
        }

        const latencyValue = Number(svc?.latency ?? svc?.latencyMs);
        publicEngines.push({
            name: mapped.name,
            status: normalizeServiceStatus(svc?.status),
            icon: mapped.icon,
            detail: mapped.detail,
            latency: Number.isFinite(latencyValue) && latencyValue >= 0 ? latencyValue : null
        });
    }

    return publicEngines;
}

function sanitizeActivityItem(item = {}) {
    const rawMsg = String(item.message || item.title || '');
    const cleanedMsg = sanitizePublicText(
        rawMsg
            .replace(/\b\d+@newsletter\b/gi, 'kanal WhatsApp')
            .replace(/\b[\d-]+@g\.us\b/gi, 'grup WhatsApp')
            .replace(/\b\d+@(?:s\.whatsapp\.net|lid)\b/gi, 'pengguna WhatsApp')
    );
    return {
        id: item.id,
        platform: item.platform,
        type: item.type,
        message: cleanedMsg || 'Aktivitas sistem tercatat.',
        time: item.time || '--:--',
        timestamp: item.timestamp
    };
}

let catalogCache = null;
let catalogCacheTime = 0;
async function getVPSCatalog() {
    const now = Date.now();
    if (catalogCache && now - catalogCacheTime < 60000) return catalogCache;
    try {
        const response = await axios.get(`${VPS_API_URL}/api/catalog`, {
            headers: getBotApiHeaders(),
            timeout: 5000
        });
        if (response.data && Array.isArray(response.data.categories)) {
            catalogCache = sanitizePublicCatalog(response.data);
            catalogCacheTime = now;
            return catalogCache;
        }
    } catch {}
    return FALLBACK_CATALOG;
}

function normalizeServiceStatus(status) {
    const normalized = String(status || 'UNKNOWN').toUpperCase();
    if (['ONLINE', 'OPERATIONAL', 'RUNNING'].includes(normalized)) return 'ONLINE';
    if (['STANDBY', 'STARTING', 'CONNECTING'].includes(normalized)) return 'STANDBY';
    if (['OFFLINE', 'DOWN', 'STOPPED', 'DEGRADED'].includes(normalized)) return 'OFFLINE';
    return 'UNKNOWN';
}

function findService(services, id, keywords) {
    const byId = services.find(item => String(item.id || '') === id);
    if (byId) return byId;
    return services.find(item => {
        const name = String(item.name || '').toLowerCase();
        return keywords.some(keyword => name.includes(keyword));
    }) || null;
}

function buildDashboardData(rawData = {}) {
    const stats = { ...emptyStats, ...(rawData.stats || {}) };
    const sourceServices = Array.isArray(rawData.services) ? rawData.services : [];
    const isFallback = rawData.isFallback === true;
    const definitions = [
        {
            id: 'whatsapp',
            name: 'WhatsApp Bot',
            description: 'Asisten AI, roleplay, akademik, dan otomasi chat.',
            icon: 'fab fa-whatsapp',
            accent: 'green',
            keywords: ['whatsapp', 'wa bot']
        },
        {
            id: 'discord',
            name: 'Discord Bot',
            description: 'Community assistant dengan shared memory dan voice.',
            icon: 'fab fa-discord',
            accent: 'purple',
            keywords: ['discord']
        },
        {
            id: 'minecraft-bot',
            name: 'Minecraft Bot',
            description: 'Otomasi command dan aktivitas di dalam game.',
            icon: 'fas fa-robot',
            accent: 'cyan',
            keywords: ['minecraft bot', 'mc bot']
        },
        {
            id: 'minecraft-server',
            name: 'Minecraft Server',
            description: 'Survival cross-play Java dan Bedrock untuk komunitas.',
            icon: 'fas fa-cube',
            accent: 'lime',
            keywords: ['server minecraft', 'minecraft server']
        }
    ];

    const services = definitions.map(definition => {
        const matched = isFallback ? null : findService(sourceServices, definition.id, definition.keywords);
        const latencyValue = matched ? Number(matched.latency ?? matched.latencyMs) : NaN;
        return {
            ...definition,
            status: matched ? normalizeServiceStatus(matched.status) : 'UNKNOWN',
            latency: Number.isFinite(latencyValue) ? latencyValue : null,
            heartbeatAt: matched && matched.heartbeatAt ? matched.heartbeatAt : null,
            detail: matched && matched.detail ? matched.detail : null,
            version: matched && matched.version ? matched.version : null,
            players: matched && Number.isFinite(Number(matched.players)) ? Number(matched.players) : null,
            maxPlayers: matched && Number.isFinite(Number(matched.maxPlayers)) ? Number(matched.maxPlayers) : null
        };
    });

    const onlineCount = services.filter(service => service.status === 'ONLINE').length;
    const globalStatus = isFallback
        ? 'UNKNOWN'
        : onlineCount === services.length
            ? 'OPERATIONAL'
            : onlineCount > 0 ? 'DEGRADED' : 'OFFLINE';

    return {
        summary: {
            totalChat: Number(stats.totalChat) || 0,
            imageGenerated: Number(stats.imageGenerated) || 0,
            activeUsers: (Number(stats.discordUsers) || 0) + (Number(stats.whatsappUsers) || 0),
            discordUsers: Number(stats.discordUsers) || 0,
            whatsappUsers: Number(stats.whatsappUsers) || 0,
            aiRequests: Number(stats.aiRequests) || 0,
            commands: Number(stats.commands) || 0,
            totalCommands: Number(stats.totalCommands) || 0,
            totalAliases: Number(stats.totalAliases) || 0,
            onlineServices: onlineCount,
            totalServices: services.length,
            globalStatus
        },
        services,
        allServices: isFallback ? [] : sanitizePublicEngineServices(sourceServices, definitions),
        activity: Array.isArray(rawData.activity) ? rawData.activity.slice(0, 6).map(sanitizeActivityItem) : [],
        activitySeries: rawData.activitySeries && typeof rawData.activitySeries === 'object' ? rawData.activitySeries : null,
        dataSource: isFallback ? 'fallback' : 'live',
        generatedAt: rawData.generatedAt || rawData.updatedAt || null,
        updatedAt: rawData.updatedAt || rawData.generatedAt || new Date().toISOString()
    };
}

// ==========================================
// ADMIN ROUTES & PROXY CONTROL
// ==========================================
app.get('/admin', async (req, res) => {
    if (!req.session.isAdmin) {
        return res.render('admin', { title: 'Admin - Shiroko Control Center', authenticated: false, error: null });
    }
    const data = await getVPSData();
    res.render('admin', { title: 'Admin Console - Shiroko Control Center', authenticated: true, data, fmBaseDir: getFmBaseDir() });
});

app.post('/admin/login', loginLimiter, (req, res) => {
    const { password } = req.body;
    const adminPassword = process.env.ADMIN_PASSWORD;
    if (adminPassword && password && password === adminPassword) {
        // Regenerasi session untuk mencegah session fixation
        return req.session.regenerate(error => {
            if (error) {
                return res.render('admin', { title: 'Admin - Shiroko Control Center', authenticated: false, error: 'Gagal membuat sesi. Coba lagi.' });
            }
            req.session.isAdmin = true;
            res.redirect('/admin');
        });
    }
    res.render('admin', { title: 'Admin - Shiroko Control Center', authenticated: false, error: 'Password salah!' });
});

app.post('/admin/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/admin');
});

// Proxy to send commands to VPS
app.post('/admin/api/control', async (req, res) => {
    if (!req.session.isAdmin) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }
    
    const { action } = req.body;
    try {
        const response = await axios.post(`${VPS_API_URL}/api/control`, { action }, {
            headers: {
                'x-api-key': process.env.WEB_SECRET_KEY,
                'Content-Type': 'application/json'
            },
            timeout: 5000
        });
        res.json(response.data);
    } catch (error) {
        console.error('Failed to send control command to VPS:', error.message);
        res.status(500).json({ status: 'error', message: 'Koneksi ke VPS gagal.' });
    }
});

// 1. Pterodactyl Minecraft API
app.get('/admin/api/pterodactyl', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const url = `${process.env.PTERODACTYL_URL}/api/client/servers/${process.env.PTERODACTYL_SERVER_ID}/resources`;
        const pteroRes = await axios.get(url, {
            headers: {
                'Authorization': `Bearer ${process.env.PTERODACTYL_API_KEY}`,
                'Accept': 'application/json'
            }
        });
        res.json(pteroRes.data);
    } catch (error) {
        console.error('Pterodactyl API Error:', error.message);
        res.status(500).json({ error: 'Gagal mengambil data Minecraft.' });
    }
});

// 2. Upload Gallery
app.get('/admin/api/gallery', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    res.json(getAllGallery());
});

app.post('/admin/api/gallery', upload.single('image'), (req, res) => {
    if (!req.session.isAdmin) return res.session.isAdmin ? res.json({ status: 'ok' }) : res.status(401).json({ error: 'Unauthorized' });
    if (!req.file) return res.status(400).json({ error: 'No image uploaded.' });
    
    const { title, tag } = req.body;
    
    addGallery({
        id: Date.now().toString(),
        filename: req.file.filename,
        url: '/assets/images/gallery/' + req.file.filename,
        title: title || 'Untitled',
        tag: tag || 'Artwork'
    });
    
    res.json({ status: 'ok', message: 'Gambar berhasil diunggah!' });
});

app.delete('/admin/api/gallery/:id', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    
    const id = req.params.id;
    const item = getAllGallery().find(g => g.id === id);
    if(item) {
        try { fs.unlinkSync(path.join(uploadsDir, item.filename)); } catch(e){}
        deleteGallery(id);
    }
    res.json({ status: 'ok' });
});

// 3. Auto Deploy (Dynamic Git Pull & PM2 per process)
app.get('/admin/api/deploy/targets', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const targets = await getDeployTargets();
        res.json({ targets });
    } catch (e) {
        res.status(500).json({ error: e.message || 'Gagal memuat daftar target deploy.' });
    }
});

app.post('/admin/api/deploy', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });

    const { target } = req.body || {};
    const resolved = await resolvePm2Target(target);
    if (!resolved) {
        return res.status(400).json({ status: 'error', message: 'Target server PM2 tidak ditemukan atau tidak valid.' });
    }
    if (!resolved.hasGit) {
        return res.status(400).json({ status: 'error', message: `Server ${resolved.name} tidak memiliki repositori Git di ${resolved.dir}.` });
    }

    const steps = ['git pull'];
    if (resolved.hasPackageJson) {
        steps.push('npm install --legacy-peer-deps --omit=dev');
    }
    const prepCmd = steps.join(' && ');

    // Jika deploy menargetkan panel web ini sendiri, jalankan git pull (+ npm install) dulu
    // lalu balas respons sebelum restart PM2 agar error/output tetap tampil di UI.
    if (resolved.isSelf) {
        const prepRes = await execAdmin(prepCmd, { cwd: resolved.dir, timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
        if (!prepRes.ok) {
            const detail = stripAnsi(prepRes.stderr || prepRes.stdout || prepRes.error || 'Unknown error').trim();
            console.error(`Deploy Error (${resolved.name}):`, detail);
            return res.status(500).json({ status: 'error', message: `Deployment ${resolved.name} gagal: ${detail}` });
        }
        res.json({
            status: 'ok',
            message: `Deployment ${resolved.name} sukses (${steps.join(' + ')}). Server sedang restart, koneksi akan pulih sebentar lagi.`,
            output: stripAnsi(prepRes.stdout)
        });
        setTimeout(() => {
            execAdmin(`pm2 restart ${resolved.name} --update-env`, { timeout: 20000 }).catch(() => {});
        }, 400);
        return;
    }

    const fullCmd = `${prepCmd} && pm2 restart ${resolved.name} --update-env`;
    const result = await execAdmin(fullCmd, { cwd: resolved.dir, timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
    if (!result.ok) {
        const detail = stripAnsi(result.stderr || result.stdout || result.error || 'Unknown error').trim();
        console.error(`Deploy Error (${resolved.name}):`, detail);
        return res.status(500).json({ status: 'error', message: `Deployment ${resolved.name} gagal: ${detail}` });
    }

    res.json({
        status: 'ok',
        message: `Deployment ${resolved.name} sukses (${steps.join(' + ')} + pm2 restart).`,
        output: stripAnsi(result.stdout)
    });
});

// 4. Advanced File Manager API
const fileManagerUpload = multer({ dest: os.tmpdir() }); // Temp dir for uploads

function getFmBaseDir() {
    const candidate = process.env.FM_BASE_DIR
        ? path.resolve(process.env.FM_BASE_DIR)
        : path.resolve(__dirname, '..');
    return candidate.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
}

function getFmTargetDir(req) {
    // 🛡️ Keamanan: Path Traversal Protection (Jail ke baseDir)
    const baseResolved = path.resolve(getFmBaseDir());
    const baseNormalized = baseResolved.replace(/\\/g, '/').replace(/\/+$/, '');
    let rawTarget = String((req.query && req.query.dir) || (req.body && req.body.dir) || baseNormalized).trim();
    rawTarget = rawTarget.replace(/\\/g, '/');

    let subPath = '';
    if (
        !rawTarget ||
        rawTarget === '/' ||
        rawTarget === baseNormalized ||
        rawTarget === baseNormalized + '/' ||
        rawTarget === '/root' ||
        rawTarget === '/root/'
    ) {
        subPath = '';
    } else if (rawTarget.startsWith(baseNormalized + '/')) {
        subPath = rawTarget.slice(baseNormalized.length + 1);
    } else if (rawTarget.startsWith('/root/')) {
        subPath = rawTarget.slice('/root/'.length);
    } else {
        subPath = rawTarget.replace(/^\/+/, '');
    }

    const safePath = path.resolve(baseResolved, subPath);

    // Pastikan path hasil resolve tetap berada di dalam baseResolved (Anti-Path Traversal)
    const relative = path.relative(baseResolved, safePath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error('Akses ditolak: Mencoba keluar dari zona aman (Path Traversal Detected).');
    }

    return safePath.replace(/\\/g, '/');
}

app.get('/admin/api/files', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const targetDir = getFmTargetDir(req);
        if (!fs.existsSync(targetDir)) return res.status(404).json({ error: 'Direktori tidak ditemukan.' });
        const files = fs.readdirSync(targetDir, { withFileTypes: true });
        const cleanDir = targetDir.replace(/\/+$/, '');
        const fileList = files.map(file => {
            let stat = { size: 0, mtime: new Date() };
            try { stat = fs.statSync(path.join(targetDir, file.name)); } catch(e){}
            return {
                name: file.name,
                isDirectory: file.isDirectory(),
                size: stat.size,
                mtime: stat.mtime,
                path: cleanDir + '/' + file.name
            };
        }).sort((a, b) => {
            if(a.isDirectory && !b.isDirectory) return -1;
            if(!a.isDirectory && b.isDirectory) return 1;
            return a.name.localeCompare(b.name);
        });
        res.json({ currentDir: cleanDir, files: fileList });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/api/files/action', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const { action, source, dest, newName, type } = req.body;
    try {
        let srcPath = getFmTargetDir({ body: { dir: source } });
        let destPath = dest ? getFmTargetDir({ body: { dir: dest } }) : '';
        
        if (action === 'delete') {
            fs.rmSync(srcPath, { recursive: true, force: true });
        } else if (action === 'rename') {
            fs.renameSync(srcPath, path.join(path.dirname(srcPath), newName));
        } else if (action === 'create') {
            if (type === 'folder') fs.mkdirSync(srcPath, { recursive: true });
            else fs.writeFileSync(srcPath, '');
        } else if (action === 'copy') {
            fs.cpSync(srcPath, destPath, { recursive: true });
        } else if (action === 'move') {
            fs.renameSync(srcPath, destPath);
        }
        res.json({ status: 'ok' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/admin/api/files/bulk-action', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const { action, files, dest } = req.body;
    try {
        if (!files || !Array.isArray(files)) return res.status(400).json({ error: 'Invalid files' });
        
        if (action === 'delete') {
            for (const file of files) {
                const target = getFmTargetDir({ body: { dir: file } });
                fs.rmSync(target, { recursive: true, force: true });
            }
            res.json({ status: 'ok' });
        } else if (action === 'archive' && dest) {
            const destPath = getFmTargetDir({ body: { dir: dest } });
            const zip = new AdmZip();
            for (const file of files) {
                const target = getFmTargetDir({ body: { dir: file } });
                const stats = fs.statSync(target);
                if (stats.isDirectory()) {
                    zip.addLocalFolder(target, path.basename(target));
                } else {
                    zip.addLocalFile(target);
                }
            }
            zip.writeZip(destPath);
            res.json({ status: 'ok' });
        } else {
            res.status(400).json({ error: 'Invalid bulk action' });
        }
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/admin/api/files/download-url', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const { url, dir } = req.body;
    try {
        let filename = 'downloaded_file';
        try { filename = new URL(url).pathname.split('/').pop() || 'downloaded_file'; } catch(e) {}
        
        const destPath = getFmTargetDir({ body: { dir: dir + '/' + filename } });
        
        const response = await axios({
            url,
            method: 'GET',
            responseType: 'stream'
        });
        
        const writer = fs.createWriteStream(destPath);
        response.data.pipe(writer);
        
        writer.on('finish', () => res.json({ status: 'ok' }));
        writer.on('error', (err) => res.status(500).json({ error: err.message }));
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/admin/api/files/read', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const filePath = getFmTargetDir(req);
        const content = fs.readFileSync(filePath, 'utf8');
        res.json({ content });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/admin/api/files/download', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const filePath = getFmTargetDir(req);
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'File tidak ditemukan.' });
        }
        const stat = fs.statSync(filePath);
        if (stat.isDirectory()) {
            return res.status(400).json({ error: 'Tidak dapat mengunduh direktori secara langsung.' });
        }

        const sendOpts = { dotfiles: 'allow' };
        const onComplete = (err) => {
            if (err && !res.headersSent) {
                console.error('[FM Download Error]', err.message);
                res.status(err.statusCode || 500).json({ error: err.message });
            }
        };

        if (req.query.inline === '1') {
            return res.sendFile(filePath, sendOpts, onComplete);
        }
        return res.download(filePath, path.basename(filePath), sendOpts, onComplete);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/api/files/save', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const filePath = getFmTargetDir(req);
        fs.writeFileSync(filePath, req.body.content, 'utf8');
        res.json({ status: 'ok' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/api/files/upload', fileManagerUpload.single('file'), (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
    try {
        const targetDir = getFmTargetDir({ body: { dir: req.body.dir } });
        const destPath = path.join(targetDir, req.file.originalname);
        fs.copyFileSync(req.file.path, destPath);
        fs.unlinkSync(req.file.path);
        res.json({ status: 'ok' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/admin/api/files/extract', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const archivePath = getFmTargetDir({ body: { dir: req.body.source } });
        if (!archivePath.toLowerCase().endsWith('.zip')) {
            return res.status(400).json({ error: 'Hanya arsip .zip yang didukung.' });
        }
        const destDir = path.dirname(archivePath);
        const zip = new AdmZip(archivePath);
        const entries = zip.getEntries();
        for (const entry of entries) {
            const target = path.resolve(destDir, entry.entryName);
            const rel = path.relative(destDir, target);
            if (rel.startsWith('..') || path.isAbsolute(rel)) {
                return res.status(400).json({ error: 'Arsip mengandung path tidak aman (Zip Slip detected).' });
            }
        }
        zip.extractAllTo(destDir, true);
        res.json({ status: 'ok' });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Helper: Exec dengan PATH lengkap & env bersih (tanpa membocorkan PORT/env web-shiroko ke proses PM2 lain)
const ADMIN_EXEC_ENV = {
    HOME: process.env.HOME || os.homedir(),
    USER: process.env.USER || os.userInfo().username,
    LOGNAME: process.env.LOGNAME || os.userInfo().username,
    SHELL: process.env.SHELL || '/bin/bash',
    LANG: process.env.LANG || 'C.UTF-8',
    TERM: process.env.TERM || 'xterm-256color',
    TZ: 'Asia/Jakarta',
    ...(process.env.PM2_HOME ? { PM2_HOME: process.env.PM2_HOME } : {}),
    PATH: `/home/user/.local/bin:/home/user/.opencode/bin:/home/user/pm2tools/node_modules/.bin:/home/user/pm2tools/bin:${process.env.PATH || '/usr/local/bin:/usr/bin:/bin'}`
};

function execAdmin(cmd, options = {}) {
    return new Promise((resolve) => {
        exec(cmd, {
            env: ADMIN_EXEC_ENV,
            timeout: options.timeout || 15000,
            maxBuffer: options.maxBuffer || 1024 * 1024,
            cwd: options.cwd || getFmBaseDir()
        }, (error, stdout, stderr) => {
            resolve({
                ok: !error,
                exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
                stdout: stdout || '',
                stderr: stderr || '',
                error: error ? error.message : null
            });
        });
    });
}

function stripAnsi(str = '') {
    return String(str).replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

function readTailLines(filePath, maxLines = 120) {
    try {
        if (!filePath || !fs.existsSync(filePath)) return [];
        const stat = fs.statSync(filePath);
        const maxBytes = 128 * 1024;
        const start = Math.max(0, stat.size - maxBytes);
        const length = stat.size - start;
        if (length <= 0) return [];
        const fd = fs.openSync(filePath, 'r');
        const buf = Buffer.alloc(length);
        fs.readSync(fd, buf, 0, length, start);
        fs.closeSync(fd);
        return stripAnsi(buf.toString('utf8')).split(/\r?\n/).filter(Boolean).slice(-maxLines);
    } catch {
        return [];
    }
}

function isSafeAdminDir(targetPath) {
    if (!targetPath) return false;
    const resolved = path.resolve(targetPath);
    const baseResolved = path.resolve(getFmBaseDir());
    const rel = path.relative(baseResolved, resolved);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return true;
    const allowedExplicit = [
        path.resolve(__dirname),
        process.env.WEB_DIR ? path.resolve(process.env.WEB_DIR) : null,
        process.env.BOT_DIR ? path.resolve(process.env.BOT_DIR) : null
    ].filter(Boolean);
    return allowedExplicit.some(dir => {
        const r = path.relative(dir, resolved);
        return !r.startsWith('..') && !path.isAbsolute(r);
    });
}

function detectProcessProjectDir(proc) {
    const baseResolved = path.resolve(getFmBaseDir());
    const cwdResolved = proc?.cwd ? path.resolve(proc.cwd) : '';
    const scriptDir = proc?.script ? path.resolve(path.dirname(proc.script)) : '';

    if (
        cwdResolved === baseResolved &&
        scriptDir &&
        scriptDir !== baseResolved &&
        isSafeAdminDir(scriptDir) &&
        fs.existsSync(scriptDir)
    ) {
        const looksLikeProject =
            fs.existsSync(path.join(scriptDir, '.git')) ||
            fs.existsSync(path.join(scriptDir, 'package.json')) ||
            fs.existsSync(path.join(scriptDir, '.env'));
        if (looksLikeProject) return scriptDir;
    }

    if (cwdResolved && isSafeAdminDir(cwdResolved) && fs.existsSync(cwdResolved)) {
        try {
            if (fs.statSync(cwdResolved).isDirectory()) return cwdResolved;
        } catch {}
    }

    if (scriptDir && isSafeAdminDir(scriptDir) && fs.existsSync(scriptDir)) {
        try {
            if (fs.statSync(scriptDir).isDirectory()) return scriptDir;
        } catch {}
    }

    return null;
}

async function getPm2Processes() {
    const result = await execAdmin('pm2 jlist', { timeout: 8000 });
    if (!result.ok) return [];
    try {
        const list = JSON.parse(result.stdout || '[]');
        const baseResolved = path.resolve(getFmBaseDir());
        return Array.isArray(list) ? list.map(proc => {
            const env = proc.pm2_env || {};
            const monit = proc.monit || {};
            const status = env.status || 'stopped';
            const startedAt = env.pm_uptime || 0;
            const uptimeMs = status === 'online' && startedAt ? Math.max(0, Date.now() - startedAt) : 0;
            const cwd = env.pm_cwd || getFmBaseDir();
            const script = env.pm_exec_path || '';
            const projectDir = detectProcessProjectDir({ cwd, script });
            const hasEnv = Boolean(projectDir && fs.existsSync(path.join(projectDir, '.env')));
            const hasGit = Boolean(projectDir && fs.existsSync(path.join(projectDir, '.git')));
            const hasPackageJson = Boolean(projectDir && fs.existsSync(path.join(projectDir, 'package.json')));
            const isBaseDir = Boolean(projectDir && path.resolve(projectDir) === baseResolved);
            return {
                pm_id: proc.pm_id,
                name: proc.name,
                status,
                cpu: Number(monit.cpu || 0),
                memory: Number(monit.memory || 0),
                memoryMb: Number(((monit.memory || 0) / 1024 / 1024).toFixed(1)),
                uptimeMs,
                restarts: Number(env.restart_time || 0),
                unstableRestarts: Number(env.unstable_restarts || 0),
                pid: proc.pid || 0,
                cwd,
                projectDir: projectDir ? projectDir.replace(/\\/g, '/') : null,
                hasEnv,
                hasGit,
                hasPackageJson,
                isBaseDir,
                script,
                args: Array.isArray(env.args) ? env.args.join(' ') : (env.args || ''),
                exec_mode: env.exec_mode || 'fork',
                nodeVersion: env.node_version || process.version,
                outLog: env.pm_out_log_path || '',
                errLog: env.pm_err_log_path || ''
            };
        }) : [];
    } catch {
        return [];
    }
}

async function resolvePm2Target(rawTarget, cachedProcesses = null) {
    const input = String(rawTarget || '').trim();
    if (!input) return null;

    const aliasMap = {
        web: 'web-shiroko',
        bot: 'shiroko-wa'
    };
    const canonicalName = aliasMap[input] || input;
    if (!/^[a-zA-Z0-9_-]{1,50}$/.test(canonicalName)) return null;

    const processes = Array.isArray(cachedProcesses) ? cachedProcesses : await getPm2Processes();
    const proc = processes.find(p => p.name === canonicalName) || null;
    const baseResolved = path.resolve(getFmBaseDir());

    let dir = proc ? (proc.projectDir || detectProcessProjectDir(proc)) : null;
    if (!dir) {
        if (canonicalName === 'web-shiroko') {
            dir = path.resolve(process.env.WEB_DIR || __dirname);
        } else if (canonicalName === 'shiroko-wa') {
            dir = path.resolve(process.env.BOT_DIR || path.join(baseResolved, 'bot-shiroko'));
        }
    }

    if (!dir || !isSafeAdminDir(dir)) return null;
    let existsDir = false;
    try { existsDir = fs.existsSync(dir) && fs.statSync(dir).isDirectory(); } catch {}
    if (!existsDir) return null;

    const envPath = path.join(dir, '.env');
    const hasGit = fs.existsSync(path.join(dir, '.git'));
    const hasPackageJson = fs.existsSync(path.join(dir, 'package.json'));
    const hasEnv = fs.existsSync(envPath);
    const isBaseDir = path.resolve(dir) === baseResolved;
    const isSelf = canonicalName === 'web-shiroko' || path.resolve(dir) === path.resolve(__dirname);

    return {
        name: proc ? proc.name : canonicalName,
        status: proc ? proc.status : 'stopped',
        proc,
        dir: dir.replace(/\\/g, '/'),
        envPath: envPath.replace(/\\/g, '/'),
        hasGit,
        hasPackageJson,
        hasEnv,
        isBaseDir,
        isSelf
    };
}

async function getDeployTargets() {
    const processes = await getPm2Processes();
    return Promise.all(processes.map(async (proc) => {
        const resolved = await resolvePm2Target(proc.name, processes);
        if (!resolved) {
            return {
                name: proc.name,
                status: proc.status,
                cwd: proc.cwd || '-',
                hasGit: false,
                hasPackageJson: false,
                hasEnv: false,
                isBaseDir: false,
                isSelf: proc.name === 'web-shiroko',
                canDeploy: false,
                git: null
            };
        }

        let git = null;
        if (resolved.hasGit) {
            const [metaRes, statusRes] = await Promise.all([
                execAdmin('git rev-parse --abbrev-ref HEAD && git log -1 --format="%h|%s|%cr"', { cwd: resolved.dir, timeout: 5000 }),
                execAdmin('git status --porcelain', { cwd: resolved.dir, timeout: 5000 })
            ]);
            if (metaRes.ok) {
                const [branch = '-', meta = ''] = metaRes.stdout.trim().split('\n');
                const [hash = '-', message = '-', time = '-'] = meta.split('|');
                const dirtyCount = statusRes.ok
                    ? statusRes.stdout.split(/\r?\n/).filter(l => l.trim().length > 0).length
                    : 0;
                git = { branch, hash, message, time, dirtyCount };
            }
        }

        return {
            name: resolved.name,
            status: resolved.status,
            cwd: resolved.dir,
            hasGit: resolved.hasGit,
            hasPackageJson: resolved.hasPackageJson,
            hasEnv: resolved.hasEnv,
            isBaseDir: resolved.isBaseDir,
            isSelf: resolved.isSelf,
            canDeploy: resolved.hasGit,
            git
        };
    }));
}

// Real-time Delta CPU Tracker
let prevCpuSnapshot = null;
function sampleCpuPercent() {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const core of cpus) {
        for (const key of Object.keys(core.times)) total += core.times[key];
        idle += core.times.idle;
    }
    const snap = { idle, total };
    if (!prevCpuSnapshot) {
        prevCpuSnapshot = snap;
        return Number((100 - (100 * idle / (total || 1))).toFixed(1));
    }
    const idleDiff = snap.idle - prevCpuSnapshot.idle;
    const totalDiff = snap.total - prevCpuSnapshot.total;
    prevCpuSnapshot = snap;
    if (totalDiff <= 0) return 0;
    return Number(Math.max(0, Math.min(100, (1 - idleDiff / totalDiff) * 100)).toFixed(1));
}

// 5. VPS System Monitor (Pterodactyl Telemetry)
app.get('/admin/api/vps-stats', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;
    const memoryUsage = Number(((usedMem / totalMem) * 100).toFixed(1));
    const cpuUsage = sampleCpuPercent();
    const uptimeSec = os.uptime();

    exec('df -Pk /', (err, stdout) => {
        let diskStr = '0 GB / 0 GB';
        let diskUsedGb = 0;
        let diskTotalGb = 0;
        let diskPercent = 0;
        if (!err && stdout) {
            const lines = stdout.trim().split('\n');
            if (lines.length > 1) {
                const parts = lines[1].trim().split(/\s+/);
                if (parts.length >= 5) {
                    const totalKB = parseInt(parts[1], 10) || 1;
                    const usedKB = parseInt(parts[2], 10) || 0;
                    diskUsedGb = Number((usedKB / 1024 / 1024).toFixed(1));
                    diskTotalGb = Number((totalKB / 1024 / 1024).toFixed(1));
                    diskPercent = Number(((usedKB / totalKB) * 100).toFixed(1));
                    diskStr = `${diskUsedGb} GB / ${diskTotalGb} GB`;
                }
            }
        }
        res.json({
            cpu: cpuUsage,
            ram: memoryUsage,
            usedRamMb: Math.round(usedMem / 1024 / 1024),
            totalRamMb: Math.round(totalMem / 1024 / 1024),
            totalRam: (totalMem / 1024 / 1024 / 1024).toFixed(2) + ' GB',
            usedRam: (usedMem / 1024 / 1024 / 1024).toFixed(2) + ' GB',
            uptime: (uptimeSec / 3600).toFixed(1) + ' Jam',
            uptimeSeconds: Math.floor(uptimeSec),
            disk: diskStr,
            diskUsedGb,
            diskTotalGb,
            diskPercent,
            cores: os.cpus().length,
            loadAvg: os.loadavg().map(n => Number(n.toFixed(2))),
            hostname: os.hostname(),
            platform: `${os.type()} ${os.release()} (${os.arch()})`
        });
    });
});

// 5B. Pterodactyl-Style PM2 Server Manager APIs
app.get('/admin/api/pm2/list', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const processes = await getPm2Processes();
    res.json({ servers: processes });
});

app.post('/admin/api/pm2/power', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const { name, signal } = req.body || {};
    const allowedSignals = ['start', 'restart', 'stop', 'reload', 'save'];
    if (!allowedSignals.includes(signal)) {
        return res.status(400).json({ error: 'Signal power tidak valid.' });
    }
    if (signal === 'save') {
        const saved = await execAdmin('pm2 save');
        return res.status(saved.ok ? 200 : 500).json({
            status: saved.ok ? 'ok' : 'error',
            message: saved.ok ? 'Daftar proses PM2 berhasil disimpan (pm2 save).' : (saved.stderr || saved.error)
        });
    }
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,50}$/.test(name)) {
        return res.status(400).json({ error: 'Nama server tidak valid.' });
    }

    // Jika me-restart web-shiroko sendiri, balas sukses dulu agar UI menerima notifikasi
    if (name === 'web-shiroko' && (signal === 'restart' || signal === 'reload')) {
        res.json({ status: 'ok', message: `Perintah ${signal.toUpperCase()} untuk ${name} dikirim. Panel akan tersambung kembali dalam beberapa detik.` });
        setTimeout(() => {
            execAdmin(`pm2 ${signal} ${name} --update-env`).catch(() => {});
        }, 350);
        return;
    }

    const extraFlag = (signal === 'restart' || signal === 'reload' || signal === 'start') ? ' --update-env' : '';
    const result = await execAdmin(`pm2 ${signal} ${name}${extraFlag}`, { timeout: 15000 });
    if (!result.ok) {
        return res.status(500).json({ status: 'error', message: result.stderr || result.error || `Gagal ${signal} ${name}.` });
    }
    res.json({ status: 'ok', message: `Server ${name} berhasil di-${signal}.`, output: stripAnsi(result.stdout) });
});

app.get('/admin/api/pm2/logs', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const name = String(req.query.name || 'web-shiroko').trim();
    const lines = Math.max(10, Math.min(300, parseInt(req.query.lines, 10) || 120));
    if (!/^[a-zA-Z0-9_-]{1,50}$/.test(name)) {
        return res.status(400).json({ error: 'Nama server tidak valid.' });
    }
    const processes = await getPm2Processes();
    const proc = processes.find(p => p.name === name);
    const outPath = proc?.outLog || path.join(os.homedir(), '.pm2', 'logs', `${name}-out.log`);
    const errPath = proc?.errLog || path.join(os.homedir(), '.pm2', 'logs', `${name}-error.log`);
    const outLines = readTailLines(outPath, lines);
    const errLines = readTailLines(errPath, Math.min(80, lines));
    res.json({
        name,
        status: proc?.status || 'unknown',
        out: outLines,
        err: errLines
    });
});

app.post('/admin/api/pm2/flush', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const name = String(req.body?.name || '').trim();
    if (name && !/^[a-zA-Z0-9_-]{1,50}$/.test(name)) {
        return res.status(400).json({ error: 'Nama server tidak valid.' });
    }
    const result = await execAdmin(name ? `pm2 flush ${name}` : 'pm2 flush');
    res.status(result.ok ? 200 : 500).json({
        status: result.ok ? 'ok' : 'error',
        message: result.ok ? `Log ${name || 'semua server'} berhasil dibersihkan.` : (result.stderr || result.error)
    });
});

app.post('/admin/api/pm2/console', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const command = String(req.body?.command || '').trim();
    const serverName = String(req.body?.server || '').trim();
    if (!command || command.length > 500) {
        return res.status(400).json({ error: 'Perintah kosong atau terlalu panjang.' });
    }
    let cwd = getFmBaseDir();
    if (serverName && /^[a-zA-Z0-9_-]{1,50}$/.test(serverName)) {
        const processes = await getPm2Processes();
        const found = processes.find(p => p.name === serverName);
        if (found?.cwd && fs.existsSync(found.cwd)) cwd = found.cwd;
    }
    const result = await execAdmin(command, { cwd, timeout: 15000 });
    res.json({
        ok: result.ok,
        exitCode: result.exitCode,
        cwd,
        stdout: stripAnsi(result.stdout),
        stderr: stripAnsi(result.stderr || (!result.ok && result.error ? result.error : ''))
    });
});

// 5C. Startup & Environment (.env) Manager (Dynamic per PM2 process)
async function resolveEnvTarget(target) {
    return resolvePm2Target(target);
}

function parseEnvContent(raw = '') {
    const variables = [];
    for (const line of String(raw).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx === -1) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
        const value = trimmed.slice(eqIdx + 1);
        const sensitive = /SECRET|PASS|TOKEN|KEY|AUTH/i.test(key);
        variables.push({ key, value, sensitive });
    }
    return variables;
}

function applyVpsEnvGuards(target, vars) {
    const map = new Map(vars.map(v => [v.key, v.value]));
    map.set('TZ', 'Asia/Jakarta');
    if (target === 'web-shiroko' || target === 'web') {
        map.set('PORT', '8080');
        map.set('HOST', '0.0.0.0');
        map.set('NODE_ENV', 'production');
        if (!map.get('VPS_API_URL')) map.set('VPS_API_URL', 'http://127.0.0.1:4000');
    } else if (target === 'shiroko-wa' || target === 'bot') {
        map.set('PORT', '4000');
        map.set('WEB_SHIROKO_URL', 'https://shiroko-project.com');
    }
    return Array.from(map.entries()).map(([key, value]) => ({
        key,
        value,
        sensitive: /SECRET|PASS|TOKEN|KEY|AUTH/i.test(key)
    }));
}

app.get('/admin/api/env', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const target = String(req.query.target || 'web-shiroko');
    const resolved = await resolveEnvTarget(target);
    if (!resolved) return res.status(400).json({ error: 'Target server PM2 tidak ditemukan atau direktori tidak valid.' });
    try {
        const exists = fs.existsSync(resolved.envPath);
        const raw = exists ? fs.readFileSync(resolved.envPath, 'utf8') : '';
        const variables = parseEnvContent(raw);
        res.json({
            target: resolved.name,
            dir: resolved.dir,
            envPath: resolved.envPath,
            exists,
            isBaseDir: resolved.isBaseDir,
            variables
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/admin/api/env/download', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const target = String(req.query.target || 'web-shiroko');
    const resolved = await resolveEnvTarget(target);
    if (!resolved || !fs.existsSync(resolved.envPath)) return res.status(404).json({ error: 'File .env tidak ditemukan.' });
    res.setHeader('Content-Disposition', `attachment; filename="${resolved.name}.env"`);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(fs.readFileSync(resolved.envPath, 'utf8'));
});

app.post('/admin/api/env', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const target = String(req.body?.target || 'web-shiroko');
    const variables = req.body?.variables;
    const resolved = await resolveEnvTarget(target);
    if (!resolved) return res.status(400).json({ error: 'Target server PM2 tidak ditemukan atau direktori tidak valid.' });
    if (!Array.isArray(variables)) return res.status(400).json({ error: 'Format variables tidak valid.' });
    try {
        const lines = [];
        for (const item of variables) {
            const key = String(item?.key || '').trim();
            if (!key || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
            const value = String(item?.value ?? '').replace(/[\r\n]/g, '');
            lines.push(`${key}=${value}`);
        }
        fs.writeFileSync(resolved.envPath, lines.join('\n') + '\n', 'utf8');
        res.json({
            status: 'ok',
            target: resolved.name,
            envPath: resolved.envPath,
            message: `File .env (${resolved.name}) berhasil disimpan. Restart server agar perubahan aktif.`
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/admin/api/env/upload', fileManagerUpload.single('file'), async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    if (!req.file) return res.status(400).json({ error: 'Tidak ada file .env yang diunggah.' });
    const target = String(req.body?.target || 'web-shiroko');
    const mode = String(req.body?.mode || 'replace') === 'merge' ? 'merge' : 'replace';
    const keepVpsSettings = String(req.body?.keepVpsSettings ?? 'true') !== 'false';
    const resolved = await resolveEnvTarget(target);

    try {
        if (!resolved) return res.status(400).json({ error: 'Target server PM2 tidak ditemukan atau direktori tidak valid.' });
        if (req.file.size > 512 * 1024) return res.status(400).json({ error: 'Ukuran file .env terlalu besar (maks 512 KB).' });

        const uploadedRaw = fs.readFileSync(req.file.path, 'utf8');
        const uploadedVars = parseEnvContent(uploadedRaw);
        if (!uploadedVars.length) {
            return res.status(400).json({ error: 'File tidak berisi pasangan KEY=VALUE yang valid.' });
        }

        let finalVars = uploadedVars;
        if (mode === 'merge') {
            const existingRaw = fs.existsSync(resolved.envPath) ? fs.readFileSync(resolved.envPath, 'utf8') : '';
            const map = new Map(parseEnvContent(existingRaw).map(v => [v.key, v.value]));
            for (const v of uploadedVars) map.set(v.key, v.value);
            finalVars = Array.from(map.entries()).map(([key, value]) => ({
                key,
                value,
                sensitive: /SECRET|PASS|TOKEN|KEY|AUTH/i.test(key)
            }));
        }

        if (keepVpsSettings) {
            finalVars = applyVpsEnvGuards(resolved.name, finalVars);
        }

        const content = finalVars.map(v => `${v.key}=${String(v.value ?? '').replace(/[\r\n]/g, '')}`).join('\n') + '\n';
        fs.writeFileSync(resolved.envPath, content, 'utf8');
        res.json({
            status: 'ok',
            target: resolved.name,
            envPath: resolved.envPath,
            count: finalVars.length,
            variables: finalVars,
            message: `File .env (${resolved.name}) berhasil diunggah (${mode}, ${finalVars.length} variabel). Klik Restart agar perubahan aktif.`
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    } finally {
        try { fs.unlinkSync(req.file.path); } catch {}
    }
});

// 5D. Network, Ports, Tunnel & Git Info
app.get('/admin/api/network', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const base = getFmBaseDir();
    const botDir = process.env.BOT_DIR || path.join(base, 'bot-shiroko');
    const [ssRes, webGit, botGit] = await Promise.all([
        execAdmin('ss -tlnp 2>/dev/null || true', { timeout: 5000 }),
        execAdmin('git rev-parse --abbrev-ref HEAD && git log -1 --format="%h|%s|%cr"', { cwd: __dirname, timeout: 5000 }),
        execAdmin('git rev-parse --abbrev-ref HEAD && git log -1 --format="%h|%s|%cr"', { cwd: botDir, timeout: 5000 })
    ]);

    const ports = [];
    for (const line of ssRes.stdout.split('\n').slice(1)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 5) continue;
        const local = parts[3] || '';
        const procInfo = parts.slice(5).join(' ');
        const procMatch = procInfo.match(/\("([^"]+)",pid=(\d+)/);
        const lastColon = local.lastIndexOf(':');
        const host = lastColon > -1 ? local.slice(0, lastColon) : local;
        const port = lastColon > -1 ? local.slice(lastColon + 1) : '';
        ports.push({
            address: host,
            port,
            process: procMatch ? procMatch[1] : 'system',
            pid: procMatch ? procMatch[2] : '-',
            scope: host === '0.0.0.0' || host === '*' || host === '[::]' ? 'Public/All' : 'Localhost'
        });
    }

    let publicUrl = 'https://shiroko-project.com';
    const webUrlFile = path.join(base, 'WEB_URL.txt');
    if (fs.existsSync(webUrlFile)) {
        const content = fs.readFileSync(webUrlFile, 'utf8').trim();
        if (content) publicUrl = content;
    }

    const hostnames = [];
    const cfConfig = path.join(os.homedir(), '.cloudflared', 'config.yml');
    if (fs.existsSync(cfConfig)) {
        const cfg = fs.readFileSync(cfConfig, 'utf8');
        for (const match of cfg.matchAll(/hostname:\s*([^\s]+)/g)) {
            hostnames.push(match[1]);
        }
    }

    const parseGit = (resObj) => {
        if (!resObj.ok) return { branch: '-', hash: '-', message: '-', time: '-' };
        const [branch = '-', meta = ''] = resObj.stdout.trim().split('\n');
        const [hash = '-', message = '-', time = '-'] = meta.split('|');
        return { branch, hash, message, time };
    };

    const nets = os.networkInterfaces();
    const ips = [];
    for (const [iface, list] of Object.entries(nets)) {
        for (const item of list || []) {
            if (item.family === 'IPv4' && !item.internal) ips.push({ iface, address: item.address });
        }
    }

    res.json({
        publicUrl,
        hostnames,
        ips,
        ports,
        git: {
            web: parseGit(webGit),
            bot: parseGit(botGit)
        }
    });
});

// 5E. Schedules (User Crontab Manager)
app.get('/admin/api/schedules', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const resCron = await execAdmin('crontab -l 2>/dev/null || true', { timeout: 5000 });
    const jobs = [];
    resCron.stdout.split(/\r?\n/).forEach((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed)) return;
        let schedule = '';
        let command = '';
        if (trimmed.startsWith('@')) {
            const firstSpace = trimmed.indexOf(' ');
            schedule = firstSpace > -1 ? trimmed.slice(0, firstSpace) : trimmed;
            command = firstSpace > -1 ? trimmed.slice(firstSpace + 1).trim() : '';
        } else {
            const parts = trimmed.split(/\s+/);
            schedule = parts.slice(0, 5).join(' ');
            command = parts.slice(5).join(' ');
        }
        jobs.push({ id: idx, raw: trimmed, schedule, command });
    });
    res.json({ jobs });
});

app.post('/admin/api/schedules', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const schedule = String(req.body?.schedule || '').trim();
    const command = String(req.body?.command || '').trim();
    if (!schedule || !command || /[\r\n]/.test(schedule) || /[\r\n]/.test(command)) {
        return res.status(400).json({ error: 'Jadwal dan perintah wajib diisi (satu baris).' });
    }
    const validCron = /^@(reboot|yearly|annually|monthly|weekly|daily|midnight|hourly)$/.test(schedule)
        || /^([\d*,/-]+\s+){4}[\d*,/-]+$/.test(schedule);
    if (!validCron) {
        return res.status(400).json({ error: 'Format cron tidak valid (contoh: */30 * * * * atau @reboot).' });
    }
    const existing = await execAdmin('crontab -l 2>/dev/null || true', { timeout: 5000 });
    const lines = existing.stdout.split(/\r?\n/).filter(l => l.trim().length > 0);
    lines.push(`${schedule} ${command}`);
    const tmpFile = path.join(os.tmpdir(), `shiroko-cron-${Date.now()}.txt`);
    fs.writeFileSync(tmpFile, lines.join('\n') + '\n', 'utf8');
    const apply = await execAdmin(`crontab "${tmpFile}"`, { timeout: 5000 });
    try { fs.unlinkSync(tmpFile); } catch {}
    if (!apply.ok) return res.status(500).json({ error: apply.stderr || 'Gagal menyimpan crontab.' });
    res.json({ status: 'ok', message: 'Schedule berhasil ditambahkan.' });
});

app.delete('/admin/api/schedules', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const raw = String(req.body?.raw || '').trim();
    if (!raw) return res.status(400).json({ error: 'Entry tidak ditemukan.' });
    const existing = await execAdmin('crontab -l 2>/dev/null || true', { timeout: 5000 });
    const lines = existing.stdout.split(/\r?\n/).filter(l => l.trim().length > 0 && l.trim() !== raw);
    const tmpFile = path.join(os.tmpdir(), `shiroko-cron-${Date.now()}.txt`);
    fs.writeFileSync(tmpFile, lines.length ? lines.join('\n') + '\n' : '', 'utf8');
    const apply = await execAdmin(`crontab "${tmpFile}"`, { timeout: 5000 });
    try { fs.unlinkSync(tmpFile); } catch {}
    if (!apply.ok) return res.status(500).json({ error: apply.stderr || 'Gagal menghapus schedule.' });
    res.json({ status: 'ok', message: 'Schedule dihapus.' });
});

// 6. PM2 Logs Viewer (Legacy compatible)
app.get('/admin/api/logs', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const { target } = req.query; // 'bot', 'web', or 'tunnel'
    const appName = target === 'bot' ? 'shiroko-wa' : (target === 'tunnel' ? 'web-tunnel' : 'web-shiroko');
    
    exec(`pm2 logs ${appName} --lines 50 --nostream`, { env: ADMIN_EXEC_ENV }, (error, stdout, stderr) => {
        if (error) {
            return res.status(500).json({ error: 'Failed to fetch logs.' });
        }
        res.json({ logs: stripAnsi(stdout) });
    });
});

// 7. Reboot VPS Server
app.post('/admin/api/reboot', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    
    exec('shutdown -r now', (error, stdout, stderr) => {
        if (error) {
            return res.status(500).json({ status: 'error', message: 'Reboot gagal: ' + error.message });
        }
        res.json({ status: 'ok', message: 'Server VPS sedang direstart. Koneksi akan terputus.' });
    });
});

// ==========================================
// 8. AI AGENT CLI RUNNER (Antigravity / OpenCode / Command Code)
// ==========================================
const AGENT_PROVIDER_DEFS = [
    {
        id: 'antigravity',
        name: 'Antigravity',
        cli: 'agy',
        description: 'Google Antigravity CLI (agy) — agent coding penuh dengan tool execution & streaming.',
        candidates: ['/home/user/.local/bin/agy', 'agy'],
        supportsModel: true,
        supportsEffort: true,
        supportsSession: true,
        supportsThinking: false,
        installHint: 'Install Antigravity CLI dan pastikan binary `agy` ada di ~/.local/bin/agy atau PATH.'
    },
    {
        id: 'opencode',
        name: 'OpenCode',
        cli: 'opencode',
        description: 'OpenCode CLI — multi-model AI coding agent dengan session persistence.',
        candidates: ['/home/user/.opencode/bin/opencode', '/home/user/.local/bin/opencode', 'opencode'],
        supportsModel: true,
        supportsEffort: false,
        supportsSession: true,
        supportsThinking: true,
        installHint: 'Install via `curl -fsSL https://opencode.ai/install | bash`.'
    },
    {
        id: 'command-code',
        name: 'Command Code',
        cli: 'cmd',
        description: 'Command Code CLI (cmd / command-code) — terminal coding agent headless (-p / --yolo).',
        candidates: ['/home/user/.local/bin/cmd', '/home/user/.local/bin/command-code', '/usr/local/bin/cmd', '/usr/local/bin/command-code', 'cmd', 'command-code'],
        supportsModel: true,
        supportsEffort: false,
        supportsSession: false,
        supportsThinking: false,
        installHint: 'Belum terpasang di VPS ini. Install Command Code CLI (https://commandcode.ai) lalu pastikan binary `cmd` atau `command-code` ada di PATH.'
    }
];

function resolveCliBinary(candidates) {
    const pathDirs = String(ADMIN_EXEC_ENV.PATH || '').split(':').filter(Boolean);
    for (const candidate of candidates) {
        if (candidate.includes('/')) {
            try {
                fs.accessSync(candidate, fs.constants.X_OK);
                return candidate;
            } catch {}
        } else {
            for (const dir of pathDirs) {
                const full = path.join(dir, candidate);
                try {
                    fs.accessSync(full, fs.constants.X_OK);
                    return full;
                } catch {}
            }
        }
    }
    return null;
}

function getAgentProviders() {
    return AGENT_PROVIDER_DEFS.map(def => {
        const binPath = resolveCliBinary(def.candidates);
        return {
            id: def.id,
            name: def.name,
            cli: def.cli,
            description: def.description,
            installed: Boolean(binPath),
            binPath: binPath || null,
            supportsModel: def.supportsModel,
            supportsEffort: def.supportsEffort,
            supportsSession: def.supportsSession,
            supportsThinking: def.supportsThinking,
            installHint: def.installHint
        };
    });
}

function getAgentWorkspaces() {
    const base = getFmBaseDir();
    const list = [
        { label: 'web-shiroko', path: path.join(base, 'web-shiroko') },
        { label: 'bot-shiroko', path: path.join(base, 'bot-shiroko') },
        { label: `Home (${base})`, path: base }
    ];
    return list.filter(item => {
        try { return fs.statSync(item.path).isDirectory(); } catch { return false; }
    });
}

const agentModelsCache = new Map();
const AGENT_MODELS_CACHE_MS = 5 * 60 * 1000;
const activeAgentRuns = new Map();
const agentRunHistory = [];
const MAX_AGENT_HISTORY = 25;

function pushAgentHistory(entry) {
    agentRunHistory.unshift(entry);
    if (agentRunHistory.length > MAX_AGENT_HISTORY) {
        agentRunHistory.length = MAX_AGENT_HISTORY;
    }
}

function killAgentProcess(run) {
    if (!run || !run.proc || run.proc.killed) return false;
    run.stoppedByUser = true;
    try {
        process.kill(-run.proc.pid, 'SIGTERM');
    } catch {
        try { run.proc.kill('SIGTERM'); } catch {}
    }
    setTimeout(() => {
        if (run.status === 'running') {
            try { process.kill(-run.proc.pid, 'SIGKILL'); } catch {
                try { run.proc.kill('SIGKILL'); } catch {}
            }
        }
    }, 3000);
    return true;
}

app.get('/admin/api/agent/providers', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const providers = getAgentProviders();
    const running = Array.from(activeAgentRuns.values()).map(r => ({
        runId: r.runId,
        provider: r.provider,
        cwd: r.cwd,
        startedAt: r.startedAt,
        sessionId: r.sessionId
    }));
    res.json({
        providers,
        workspaces: getAgentWorkspaces(),
        running,
        history: agentRunHistory.slice(0, 15)
    });
});

function clearAgentModelsCache(providerId = null) {
    if (!providerId) {
        agentModelsCache.clear();
        return;
    }
    for (const key of Array.from(agentModelsCache.keys())) {
        if (key === providerId || key.startsWith(`${providerId}:`)) {
            agentModelsCache.delete(key);
        }
    }
}

app.get('/admin/api/agent/models', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const providerId = String(req.query.provider || 'antigravity').trim();
    const forceRefresh = req.query.refresh === '1';
    const rawCwd = String(req.query.cwd || '').trim();
    const provider = getAgentProviders().find(p => p.id === providerId);
    if (!provider) return res.status(400).json({ error: 'Provider AI tidak dikenal.' });
    if (!provider.installed) return res.json({ provider: providerId, models: [], installed: false });

    let execCwd = getFmBaseDir();
    if (rawCwd) {
        try {
            const candidate = getFmTargetDir({ query: { dir: rawCwd } });
            if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
                execCwd = candidate;
            }
        } catch {}
    }

    const cacheKey = providerId === 'opencode' ? `${providerId}:${execCwd}` : providerId;
    const cached = agentModelsCache.get(cacheKey);
    if (!forceRefresh && cached && (Date.now() - cached.at) < AGENT_MODELS_CACHE_MS) {
        return res.json({ provider: providerId, models: cached.models, installed: true, cached: true });
    }

    try {
        let models = [];
        if (providerId === 'antigravity') {
            const result = await execAdmin(`"${provider.binPath}" models`, { timeout: 25000 });
            const cleaned = stripAnsi(result.stdout || '').replace(/[^\n]*\r/g, '');
            for (const rawLine of cleaned.split('\n')) {
                const line = rawLine.trim();
                if (!line || /fetching available models/i.test(line)) continue;
                const match = line.match(/^([a-zA-Z0-9._:/-]+)\s+(.+)$/);
                if (match) {
                    models.push({ id: match[1].trim(), label: match[2].trim() });
                } else if (/^[a-zA-Z0-9._:/-]+$/.test(line)) {
                    models.push({ id: line, label: line });
                }
            }
        } else if (providerId === 'opencode') {
            const result = await execAdmin(`"${provider.binPath}" models`, { cwd: execCwd, timeout: 25000 });
            const cleaned = stripAnsi(result.stdout || '').replace(/\r/g, '');
            for (const rawLine of cleaned.split('\n')) {
                const line = rawLine.trim();
                if (!line || line.includes(' ') || !line.includes('/')) continue;
                models.push({ id: line, label: line });
            }
        } else if (providerId === 'command-code') {
            const result = await execAdmin(`"${provider.binPath}" models 2>/dev/null || true`, { timeout: 15000 });
            const cleaned = stripAnsi(result.stdout || '').replace(/\r/g, '');
            for (const rawLine of cleaned.split('\n')) {
                const line = rawLine.trim();
                if (!line || line.length > 100) continue;
                const m = line.match(/^([a-zA-Z0-9._:/-]+)(?:\s+(.+))?$/);
                if (m) models.push({ id: m[1], label: m[2] ? `${m[1]} — ${m[2]}` : m[1] });
            }
        }
        agentModelsCache.set(cacheKey, { at: Date.now(), models });
        res.json({ provider: providerId, models, installed: true, cached: false });
    } catch (e) {
        res.status(500).json({ error: e.message, models: [] });
    }
});

// 8B. AI Agent Sessions Picker (Antigravity & OpenCode)
function readAntigravityConversationMetaMap() {
    const map = new Map();
    const metaPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'cache', 'conversation_metadata.json');
    try {
        if (!fs.existsSync(metaPath)) return map;
        const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const convs = parsed?.conversations || {};
        for (const [id, entry] of Object.entries(convs)) {
            const s = entry?.summary || {};
            const wsUri = Array.isArray(s.WorkspaceURIs) && s.WorkspaceURIs[0] ? String(s.WorkspaceURIs[0]) : '';
            const cwd = wsUri.startsWith('file://') ? decodeURIComponent(wsUri.slice(7)) : wsUri;
            map.set(id, {
                title: String(s.Title || '').trim(),
                preview: String(s.Preview || '').trim(),
                updatedAt: s.UpdatedAt || entry?.last_modified_time || null,
                numSteps: Number(s.NumSteps || 0) || null,
                cwd,
                isInternal: Boolean(entry?.is_internal || s.Internal)
            });
        }
    } catch {}
    return map;
}

app.get('/admin/api/agent/sessions', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const providerId = String(req.query.provider || 'antigravity').trim();
    const provider = getAgentProviders().find(p => p.id === providerId);
    if (!provider) return res.status(400).json({ error: 'Provider AI tidak dikenal.' });

    if (providerId === 'command-code') {
        return res.json({
            provider: providerId,
            supported: false,
            sessions: [],
            note: 'Pemilihan sesi untuk Command Code belum diaktifkan.'
        });
    }

    if (!provider.installed || !provider.binPath) {
        return res.json({ provider: providerId, supported: true, installed: false, sessions: [] });
    }

    try {
        const sessions = [];
        if (providerId === 'antigravity') {
            const metaMap = readAntigravityConversationMetaMap();
            const result = await execAdmin(`"${provider.binPath}" conversations list --limit 50 --sort age`, { timeout: 15000 });
            const cleaned = stripAnsi(result.stdout || '').replace(/\r/g, '');
            for (const rawLine of cleaned.split('\n')) {
                const line = rawLine.trim();
                const m = line.match(/^([0-9a-f-]{8,})\s+([\d.]+\s+[KMG]?B)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(\S+)\s+(.*)$/i);
                if (!m) continue;
                const [, id, size, modifiedStr, status, tableTitleRaw] = m;
                const meta = metaMap.get(id) || {};
                const tableTitle = String(tableTitleRaw || '').trim();
                let title = meta.title || (tableTitle && tableTitle !== '(untitled)' ? tableTitle : '') || meta.preview || '(Tanpa judul)';
                if (title.length > 90) title = title.slice(0, 90) + '…';
                sessions.push({
                    id,
                    title,
                    preview: meta.preview || tableTitle || '',
                    size,
                    status,
                    modifiedLabel: modifiedStr,
                    updatedAt: meta.updatedAt || modifiedStr,
                    cwd: meta.cwd || '',
                    steps: meta.numSteps || null
                });
            }
        } else if (providerId === 'opencode') {
            const apiRes = await execAdmin(`"${provider.binPath}" api GET /api/session`, { timeout: 15000 });
            let parsedData = null;
            try {
                const j = JSON.parse(stripAnsi(apiRes.stdout || '{}'));
                if (Array.isArray(j?.data)) parsedData = j.data;
            } catch {}

            if (Array.isArray(parsedData)) {
                for (const s of parsedData) {
                    if (!s || !s.id) continue;
                    const t = s.tokens || {};
                    const totalTokens = Number(t.input || 0) + Number(t.output || 0) + Number(t.reasoning || 0);
                    sessions.push({
                        id: s.id,
                        title: String(s.title || '(Tanpa judul)').trim(),
                        cwd: s.location?.directory || '',
                        model: s.model?.providerID && s.model?.id ? `${s.model.providerID}/${s.model.id}` : '',
                        updatedAt: s.time?.updated ? new Date(s.time.updated).toISOString() : null,
                        createdAt: s.time?.created ? new Date(s.time.created).toISOString() : null,
                        tokens: totalTokens,
                        cost: Number(s.cost || 0),
                        status: s.outcome || 'idle'
                    });
                }
            } else {
                // Fallback: query per workspace
                const seen = new Set();
                for (const ws of getAgentWorkspaces()) {
                    const listRes = await execAdmin(`"${provider.binPath}" session list --format json --max-count 30`, { cwd: ws.path, timeout: 12000 });
                    try {
                        const arr = JSON.parse(stripAnsi(listRes.stdout || '[]'));
                        if (Array.isArray(arr)) {
                            for (const s of arr) {
                                if (!s?.id || seen.has(s.id)) continue;
                                seen.add(s.id);
                                sessions.push({
                                    id: s.id,
                                    title: String(s.title || '(Tanpa judul)').trim(),
                                    cwd: s.directory || ws.path,
                                    model: '',
                                    updatedAt: s.updated ? new Date(s.updated).toISOString() : null,
                                    createdAt: s.created ? new Date(s.created).toISOString() : null,
                                    tokens: 0,
                                    cost: 0,
                                    status: 'idle'
                                });
                            }
                        }
                    } catch {}
                }
            }
            sessions.sort((a, b) => (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0));
        }

        res.json({ provider: providerId, supported: true, installed: true, sessions });
    } catch (e) {
        res.status(500).json({ error: e.message || 'Gagal memuat daftar sesi.', sessions: [] });
    }
});

// 8C. AI Agent Usage & Quota Limits (Antigravity & OpenCode)
const agentUsageCache = new Map();
const AGENT_USAGE_CACHE_MS = 60 * 1000;

app.get('/admin/api/agent/usage', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const providerId = String(req.query.provider || 'antigravity').trim();
    const forceRefresh = req.query.refresh === '1';
    const provider = getAgentProviders().find(p => p.id === providerId);
    if (!provider) return res.status(400).json({ error: 'Provider AI tidak dikenal.' });

    if (providerId === 'command-code') {
        return res.json({ provider: providerId, supported: false });
    }
    if (!provider.installed || !provider.binPath) {
        return res.json({ provider: providerId, supported: true, installed: false });
    }

    const cached = agentUsageCache.get(providerId);
    if (!forceRefresh && cached && (Date.now() - cached.at) < AGENT_USAGE_CACHE_MS) {
        return res.json({ ...cached.payload, cached: true });
    }

    try {
        let payload = null;
        if (providerId === 'antigravity') {
            const result = await execAdmin(`"${provider.binPath}" --output-format json --print='/usage'`, { timeout: 25000 });
            const rawText = stripAnsi(result.stdout || '').trim();
            let parsed = null;
            try {
                parsed = JSON.parse(rawText);
            } catch {
                const lastBrace = rawText.lastIndexOf('{');
                if (lastBrace >= 0) {
                    try { parsed = JSON.parse(rawText.slice(lastBrace)); } catch {}
                }
            }
            const cmdData = parsed?.command?.data || null;
            if (!cmdData || !Array.isArray(cmdData.groups)) {
                throw new Error(parsed?.error?.message || stripAnsi(result.stderr || '') || 'Gagal membaca data kuota Antigravity.');
            }
            const groups = cmdData.groups.map(g => ({
                name: g.name || 'Model Group',
                description: g.description || '',
                buckets: (Array.isArray(g.buckets) ? g.buckets : []).map(b => {
                    const frac = typeof b.remaining_fraction === 'number' ? Math.max(0, Math.min(1, b.remaining_fraction)) : null;
                    const remainingPercent = frac !== null ? Number((frac * 100).toFixed(1)) : null;
                    const usedPercent = remainingPercent !== null ? Number((100 - remainingPercent).toFixed(1)) : null;
                    const resetValid = b.reset_time && !String(b.reset_time).startsWith('1970-01-01');
                    return {
                        id: b.id || '',
                        name: b.name || '',
                        window: b.window || '',
                        description: b.description || '',
                        remainingPercent,
                        usedPercent,
                        resetTime: resetValid ? b.reset_time : null
                    };
                })
            }));
            payload = {
                provider: 'antigravity',
                supported: true,
                installed: true,
                kind: 'quota',
                description: cmdData.description || '',
                groups,
                updatedAt: new Date().toISOString()
            };
        } else if (providerId === 'opencode') {
            const [allRes, todayRes] = await Promise.all([
                execAdmin(`"${provider.binPath}" stats --all --models --cost --json`, { timeout: 20000 }),
                execAdmin(`"${provider.binPath}" stats --days 0 --cost --json`, { timeout: 20000 })
            ]);
            const parseStats = (raw) => {
                try { return JSON.parse(stripAnsi(raw || '{}')); } catch { return {}; }
            };
            const allStats = parseStats(allRes.stdout);
            const todayStats = parseStats(todayRes.stdout);
            const normTokens = (t = {}) => {
                const input = Number(t.input || 0);
                const output = Number(t.output || 0);
                const reasoning = Number(t.reasoning || 0);
                const cacheRead = Number(t.cache?.read || 0);
                const cacheWrite = Number(t.cache?.write || 0);
                return {
                    input,
                    output,
                    reasoning,
                    cacheRead,
                    cacheWrite,
                    total: input + output + reasoning
                };
            };
            const models = (Array.isArray(allStats.models) ? allStats.models : [])
                .map(m => ({
                    id: m.model?.providerID && m.model?.id ? `${m.model.providerID}/${m.model.id}` : 'unknown',
                    steps: Number(m.steps || 0),
                    cost: Number(m.cost || 0),
                    tokens: normTokens(m.tokens)
                }))
                .sort((a, b) => b.steps - a.steps || b.tokens.total - a.tokens.total)
                .slice(0, 8);

            payload = {
                provider: 'opencode',
                supported: true,
                installed: true,
                kind: 'stats',
                note: 'OpenCode mencatat statistik pemakaian token & biaya lokal. Batas kuota/saldo mengikuti masing-masing provider AI yang dipakai.',
                lifetime: {
                    sessions: Number(allStats.sessions || 0),
                    prompts: Number(allStats.prompts || 0),
                    steps: Number(allStats.steps || 0),
                    cost: Number(allStats.cost || 0),
                    activeDays: Number(allStats.activeDays || 0),
                    streak: Number(allStats.streak || 0),
                    tokens: normTokens(allStats.tokens)
                },
                today: {
                    sessions: Number(todayStats.sessions || 0),
                    prompts: Number(todayStats.prompts || 0),
                    steps: Number(todayStats.steps || 0),
                    cost: Number(todayStats.cost || 0),
                    tokens: normTokens(todayStats.tokens)
                },
                models,
                updatedAt: new Date().toISOString()
            };
        }

        agentUsageCache.set(providerId, { at: Date.now(), payload });
        res.json({ ...payload, cached: false });
    } catch (e) {
        res.status(500).json({ error: e.message || 'Gagal memuat informasi usage.' });
    }
});

// 8D. OpenCode AI Provider Settings (Built-in & Custom with Auto-Fetch Text Models)
const OPENCODE_CONFIG_PATH = path.join(os.homedir(), '.config', 'opencode', 'opencode.json');
const OPENCODE_POPULAR_BUILTINS = [
    'openai', 'anthropic', 'google', 'openrouter', 'deepseek', 'groq',
    'xai', 'mistral', 'togetherai', 'fireworks-ai', 'cerebras', 'alibaba',
    'perplexity', 'moonshotai', 'zhipuai', 'opencode'
];
const OPENCODE_CUSTOM_API_TYPES = [
    {
        id: 'openai-compatible',
        label: 'OpenAI Compatible (Chat Completions)',
        description: 'Standar /v1/chat/completions — UnoRouter, OpenRouter, LiteLLM, vLLM, DeepSeek, Groq, Ollama, dll.',
        package: '@opencode/ai/providers/openai-compatible',
        protocol: 'openai'
    },
    {
        id: 'openai-responses',
        label: 'OpenAI Compatible (Responses API)',
        description: 'Endpoint OpenAI Responses API (/v1/responses).',
        package: '@opencode/ai/providers/openai-compatible/responses',
        protocol: 'openai'
    },
    {
        id: 'openai',
        label: 'OpenAI Official API',
        description: 'Provider OpenAI native SDK dengan custom base URL / proxy.',
        package: '@opencode/ai/providers/openai',
        protocol: 'openai'
    },
    {
        id: 'anthropic-compatible',
        label: 'Anthropic Compatible (Messages API)',
        description: 'Endpoint Claude / Anthropic Messages API (/v1/messages).',
        package: '@opencode/ai/providers/anthropic-compatible',
        protocol: 'anthropic'
    },
    {
        id: 'google',
        label: 'Google Gemini API',
        description: 'Endpoint Google Generative Language / Gemini API.',
        package: '@opencode/ai/providers/google',
        protocol: 'google'
    }
];

let openCodeIntegrationsCache = { at: 0, data: [] };
const OPENCODE_INTEGRATIONS_CACHE_MS = 10 * 60 * 1000;

function maskSecretValue(secret) {
    const str = String(secret || '').trim();
    if (!str) return '';
    if (str.startsWith('{env:') && str.endsWith('}')) return str;
    if (str.length <= 8) return '••••••••';
    return `${str.slice(0, 4)}••••${str.slice(-4)}`;
}

function readOpenCodeGlobalConfig() {
    const fallback = { $schema: 'https://opencode.ai/config.json', providers: {} };
    try {
        if (!fs.existsSync(OPENCODE_CONFIG_PATH)) return fallback;
        const parsed = JSON.parse(fs.readFileSync(OPENCODE_CONFIG_PATH, 'utf8'));
        if (!parsed || typeof parsed !== 'object') return fallback;
        if (!parsed.providers || typeof parsed.providers !== 'object') {
            parsed.providers = parsed.provider && typeof parsed.provider === 'object' ? { ...parsed.provider } : {};
            delete parsed.provider;
        }
        if (!parsed.$schema) parsed.$schema = 'https://opencode.ai/config.json';
        return parsed;
    } catch {
        return fallback;
    }
}

async function writeOpenCodeGlobalConfigAndReload(configObj) {
    const dir = path.dirname(OPENCODE_CONFIG_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(OPENCODE_CONFIG_PATH, JSON.stringify(configObj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    clearAgentModelsCache('opencode');
    const provider = getAgentProviders().find(p => p.id === 'opencode');
    if (provider?.installed && provider.binPath) {
        await execAdmin(`"${provider.binPath}" reload`, { timeout: 15000 }).catch(() => {});
    }
}

async function getOpenCodeBuiltinCatalog(forceRefresh = false) {
    if (!forceRefresh && openCodeIntegrationsCache.data.length && (Date.now() - openCodeIntegrationsCache.at) < OPENCODE_INTEGRATIONS_CACHE_MS) {
        return openCodeIntegrationsCache.data;
    }
    const provider = getAgentProviders().find(p => p.id === 'opencode');
    if (!provider?.installed || !provider.binPath) return [];
    for (let attempt = 0; attempt < 2; attempt++) {
        const res = await execAdmin(`"${provider.binPath}" api GET /api/integration`, {
            timeout: 25000,
            maxBuffer: 4 * 1024 * 1024
        });
        try {
            const rawOut = stripAnsi(res.stdout || '').trim();
            const jsonStart = rawOut.indexOf('{');
            if (jsonStart < 0) continue;
            const parsed = JSON.parse(rawOut.slice(jsonStart));
            const list = Array.isArray(parsed?.data) ? parsed.data : [];
            if (!list.length) continue;
            const normalized = list
                .filter(item => item && item.id)
                .map(item => {
                    const methods = Array.isArray(item.methods) ? item.methods : [];
                    const keyMethod = methods.find(m => m.type === 'key');
                    const envMethod = methods.find(m => m.type === 'env');
                    return {
                        id: String(item.id),
                        name: String(item.name || item.id),
                        supportsApiKey: Boolean(keyMethod || envMethod),
                        envNames: Array.isArray(envMethod?.names) ? envMethod.names : [],
                        connectedCount: Array.isArray(item.connections) ? item.connections.length : 0,
                        popularRank: OPENCODE_POPULAR_BUILTINS.indexOf(String(item.id))
                    };
                })
                .filter(item => item.supportsApiKey)
                .sort((a, b) => {
                    const aPop = a.popularRank >= 0 ? a.popularRank : 9999;
                    const bPop = b.popularRank >= 0 ? b.popularRank : 9999;
                    if (aPop !== bPop) return aPop - bPop;
                    return a.name.localeCompare(b.name);
                });
            openCodeIntegrationsCache = { at: Date.now(), data: normalized };
            return normalized;
        } catch {}
    }
    return openCodeIntegrationsCache.data || [];
}

function isTextGenerationModel(rawModel) {
    if (!rawModel || typeof rawModel !== 'object') return false;
    const rawId = String(rawModel.id || rawModel.name || '').trim();
    if (!rawId) return false;
    const id = rawId.replace(/^models\//i, '');
    const lowerId = id.toLowerCase();

    // Google Gemini API metadata
    if (Array.isArray(rawModel.supportedGenerationMethods)) {
        if (!rawModel.supportedGenerationMethods.some(m => String(m).toLowerCase() === 'generatecontent')) {
            return false;
        }
    }

    // OpenRouter / UnoRouter / OpenAI-compatible modality metadata
    const outMods = rawModel.architecture?.output_modalities || rawModel.output_modalities || rawModel.modalities?.output;
    if (Array.isArray(outMods) && outMods.length > 0) {
        const lowerMods = outMods.map(m => String(m).toLowerCase());
        if (!lowerMods.includes('text')) return false;
    }
    const modalityStr = String(rawModel.architecture?.modality || rawModel.modality || '').toLowerCase();
    if (modalityStr && modalityStr.includes('->')) {
        const outSide = modalityStr.split('->')[1] || '';
        if (outSide && !outSide.includes('text')) return false;
    }

    const typeField = String(rawModel.type || rawModel.mode || rawModel.task || rawModel.pipeline_tag || '').toLowerCase();
    if (typeField && /(embed|image|audio|tts|stt|transcri|speech|rerank|moderat|video|music|diffusion|inpaint|upscal)/i.test(typeField)) {
        return false;
    }

    // Blocklist pola model non-text (embedding, reranker, audio/TTS/STT, image/video diffusion, moderation)
    const nonTextPattern = /(^|[-_/:.])(embed|embedding|embeddings|bge|e5|gte|nomic-embed|text-embedding|jina-embed|mxbai-embed|snowflake-arctic-embed|rerank|reranker|whisper|tts|stt|transcribe|transcription|speech|audio-gen|audio-preview|bark|kokoro|orpheus|dall-e|dalle|gpt-image|flux|sdxl|sd3|sd-?1\.5|stable-diffusion|midjourney|imagen|ideogram|recraft|kandinsky|playground-v|pony|illustrious|absolutereality|albedobase|anything-v|anything-xl|autismmix|wai|realvis|juggernaut|dreamshaper|epicrealism|controlnet|sora|veo|kling|runway|luma|pika|wan2|hunyuan-video|cogvideo|ltx-video|mochi|svd|upscale|esrgan|rembg|inpaint|omni-moderation|text-moderation|realtime-audio|aura-1|tunix-pony|amponyxl|aqa|lyria|chirp)($|[-_/:.\d])/i;
    if (nonTextPattern.test(lowerId)) return false;
    if (/image-gen|image-preview|image-edit|text-to-image|text-to-video|text-to-speech|speech-to-text|-tts$|-stt$|-embedding|-embeddings|-rerank/i.test(lowerId)) {
        return false;
    }
    return true;
}

function deriveProviderIdentityFromUrl(baseURL, customId = '', customName = '') {
    let hostLabel = 'custom-ai';
    try {
        const u = new URL(baseURL);
        const hostParts = u.hostname.toLowerCase().split('.').filter(Boolean);
        const filtered = hostParts.filter(p => !['api', 'www', 'v1', 'v2', 'ai', 'llm', 'gateway', 'proxy', 'com', 'net', 'org', 'io', 'dev', 'app', 'co', 'id', 'cloud'].includes(p));
        hostLabel = filtered[0] || hostParts[0] || 'custom-ai';
    } catch {}
    const sanitizeId = (s) => String(s || '')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40);
    const id = sanitizeId(customId) || sanitizeId(customName) || sanitizeId(hostLabel) || 'custom-ai';
    const name = String(customName || '').trim() || (id.charAt(0).toUpperCase() + id.slice(1));
    return { id, name };
}

async function probeCustomProviderModels({ apiType, baseURL, apiKey }) {
    const typeDef = OPENCODE_CUSTOM_API_TYPES.find(t => t.id === apiType);
    if (!typeDef) {
        throw new Error('Jenis API provider tidak valid.');
    }
    const cleanKey = String(apiKey || '').trim();
    if (!cleanKey) {
        throw new Error('API Key wajib diisi.');
    }
    let cleanUrl = String(baseURL || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^/\s]+/i.test(cleanUrl)) {
        throw new Error('Link API harus berupa URL HTTP/HTTPS yang valid (contoh: https://api.provider.com/v1).');
    }
    // Jika admin menempelkan endpoint /chat/completions atau /models, normalkan ke base URL
    cleanUrl = cleanUrl.replace(/\/(chat\/completions|responses|messages|models)$/i, '');

    const attemptUrls = [];
    if (typeDef.protocol === 'google') {
        if (/\/v1beta$|\/v1$/i.test(cleanUrl)) {
            attemptUrls.push({ base: cleanUrl, modelsUrl: `${cleanUrl}/models` });
        } else {
            attemptUrls.push({ base: `${cleanUrl}/v1beta`, modelsUrl: `${cleanUrl}/v1beta/models` });
            attemptUrls.push({ base: cleanUrl, modelsUrl: `${cleanUrl}/models` });
        }
    } else {
        attemptUrls.push({ base: cleanUrl, modelsUrl: `${cleanUrl}/models` });
        if (!/\/v\d+(?:alpha|beta)?$/i.test(cleanUrl)) {
            attemptUrls.push({ base: `${cleanUrl}/v1`, modelsUrl: `${cleanUrl}/v1/models` });
        }
    }

    let lastErrMsg = 'Gagal menghubungi endpoint model.';
    let effectiveBaseURL = cleanUrl;
    let rawModels = null;

    for (const attempt of attemptUrls) {
        const headers = { Accept: 'application/json' };
        let reqUrl = attempt.modelsUrl;
        if (typeDef.protocol === 'openai') {
            headers.Authorization = `Bearer ${cleanKey}`;
        } else if (typeDef.protocol === 'anthropic') {
            headers['x-api-key'] = cleanKey;
            headers['anthropic-version'] = '2023-06-01';
        } else if (typeDef.protocol === 'google') {
            headers['x-goog-api-key'] = cleanKey;
            reqUrl = `${attempt.modelsUrl}?key=${encodeURIComponent(cleanKey)}&pageSize=200`;
        }

        try {
            const resp = await axios.get(reqUrl, {
                headers,
                timeout: 20000,
                validateStatus: () => true
            });

            if (resp.status === 401 || resp.status === 403) {
                const detail = resp.data?.error?.message || resp.data?.message || 'Unauthorized / API Key ditolak.';
                throw new Error(`API Key tidak valid (HTTP ${resp.status}): ${detail}`);
            }

            if (resp.status >= 200 && resp.status < 300) {
                const body = resp.data;
                const list = Array.isArray(body)
                    ? body
                    : (Array.isArray(body?.data) ? body.data : (Array.isArray(body?.models) ? body.models : null));
                if (Array.isArray(list)) {
                    rawModels = list;
                    effectiveBaseURL = attempt.base;
                    break;
                }
                lastErrMsg = 'Endpoint tidak mengembalikan daftar model JSON yang valid.';
            } else {
                const detail = resp.data?.error?.message || resp.data?.message || `HTTP ${resp.status}`;
                lastErrMsg = `Endpoint mengembalikan HTTP ${resp.status}: ${detail}`;
                if (resp.status !== 404 && resp.status !== 405) {
                    break;
                }
            }
        } catch (err) {
            if (err.message && /API Key tidak valid/i.test(err.message)) throw err;
            lastErrMsg = err.code === 'ECONNABORTED'
                ? 'Timeout saat menghubungi Link API (lebih dari 20 detik).'
                : (err.message || 'Gagal terhubung ke Link API.');
        }
    }

    if (!Array.isArray(rawModels)) {
        throw new Error(`Verifikasi gagal: ${lastErrMsg}`);
    }

    const seen = new Set();
    const textModels = [];
    for (const item of rawModels) {
        if (!isTextGenerationModel(item)) continue;
        const id = String(item.id || item.name || '').trim().replace(/^models\//i, '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const displayName = String(item.displayName || item.display_name || item.name || id).trim().replace(/^models\//i, '');
        textModels.push({
            id,
            name: displayName || id
        });
    }
    textModels.sort((a, b) => a.id.localeCompare(b.id));

    if (textModels.length === 0) {
        throw new Error(`Koneksi berhasil (${rawModels.length} model ditemukan), tetapi tidak ada model text-generation yang terdeteksi.`);
    }

    return {
        apiType: typeDef.id,
        package: typeDef.package,
        effectiveBaseURL,
        totalModels: rawModels.length,
        textModelCount: textModels.length,
        excludedCount: Math.max(0, rawModels.length - textModels.length),
        models: textModels
    };
}

app.get('/admin/api/agent/opencode/providers', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const forceRefresh = req.query.refresh === '1';
    try {
        const [builtinCatalog, globalCfg] = await Promise.all([
            getOpenCodeBuiltinCatalog(forceRefresh),
            Promise.resolve(readOpenCodeGlobalConfig())
        ]);
        const builtinIds = new Set(builtinCatalog.map(b => b.id));
        const configuredProviders = Object.entries(globalCfg.providers || {}).map(([id, cfg]) => {
            const isBuiltin = builtinIds.has(id) && !cfg?.package;
            const modelsObj = cfg?.models && typeof cfg.models === 'object' ? cfg.models : {};
            const modelKeys = Object.keys(modelsObj);
            const matchedApiType = OPENCODE_CUSTOM_API_TYPES.find(t => t.package === cfg?.package);
            return {
                id,
                name: cfg?.name || builtinCatalog.find(b => b.id === id)?.name || id,
                kind: isBuiltin ? 'builtin' : 'custom',
                apiType: matchedApiType?.id || null,
                package: cfg?.package || null,
                baseURL: cfg?.settings?.baseURL || '',
                hasApiKey: Boolean(cfg?.settings?.apiKey),
                apiKeyMasked: maskSecretValue(cfg?.settings?.apiKey),
                modelCount: modelKeys.length,
                sampleModels: modelKeys.slice(0, 8)
            };
        });

        res.json({
            configPath: OPENCODE_CONFIG_PATH,
            apiTypes: OPENCODE_CUSTOM_API_TYPES,
            configuredProviders,
            builtinCatalog
        });
    } catch (e) {
        res.status(500).json({ error: e.message || 'Gagal memuat konfigurasi provider OpenCode.' });
    }
});

app.post('/admin/api/agent/opencode/providers/builtin', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const providerId = String(req.body?.providerId || '').trim().toLowerCase();
    const apiKey = String(req.body?.apiKey || '').trim();
    const baseURL = String(req.body?.baseURL || '').trim().replace(/\/+$/, '');

    if (!providerId || !/^[a-z0-9._-]{1,64}$/.test(providerId)) {
        return res.status(400).json({ error: 'ID provider bawaan tidak valid.' });
    }
    if (baseURL && !/^https?:\/\/[^/\s]+/i.test(baseURL)) {
        return res.status(400).json({ error: 'Override Base URL harus berupa URL HTTP/HTTPS yang valid.' });
    }

    try {
        const catalog = await getOpenCodeBuiltinCatalog(false);
        const match = catalog.find(item => item.id === providerId);
        if (!match) {
            return res.status(400).json({ error: `Provider bawaan "${providerId}" tidak ditemukan di katalog OpenCode.` });
        }

        const cfg = readOpenCodeGlobalConfig();
        const existing = cfg.providers[providerId] || {};
        const finalApiKey = apiKey || existing?.settings?.apiKey || '';
        if (!finalApiKey) {
            return res.status(400).json({ error: 'API Key wajib diisi.' });
        }

        const settings = { ...(existing.settings || {}), apiKey: finalApiKey };
        if (baseURL) settings.baseURL = baseURL;
        else delete settings.baseURL;

        cfg.providers[providerId] = {
            ...existing,
            settings
        };

        await writeOpenCodeGlobalConfigAndReload(cfg);

        // Hitung model aktif dari provider ini di OpenCode
        let availableModels = [];
        const ocProvider = getAgentProviders().find(p => p.id === 'opencode');
        if (ocProvider?.installed && ocProvider.binPath) {
            const mRes = await execAdmin(`"${ocProvider.binPath}" models`, { timeout: 20000 });
            availableModels = stripAnsi(mRes.stdout || '')
                .split('\n')
                .map(l => l.trim())
                .filter(l => l.startsWith(`${providerId}/`));
        }

        res.json({
            status: 'ok',
            providerId,
            name: match.name,
            modelCount: availableModels.length,
            message: `Provider bawaan ${match.name} berhasil disimpan (${availableModels.length} model tersedia).`
        });
    } catch (e) {
        res.status(500).json({ error: e.message || 'Gagal menyimpan provider bawaan OpenCode.' });
    }
});

app.post('/admin/api/agent/opencode/providers/custom/probe', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const apiType = String(req.body?.apiType || 'openai-compatible').trim();
    const baseURL = String(req.body?.baseURL || '').trim();
    const apiKey = String(req.body?.apiKey || '').trim();
    const customId = String(req.body?.providerId || '').trim();
    const customName = String(req.body?.name || '').trim();

    try {
        const result = await probeCustomProviderModels({ apiType, baseURL, apiKey });
        const identity = deriveProviderIdentityFromUrl(result.effectiveBaseURL, customId, customName);
        res.json({
            status: 'ok',
            ...result,
            suggestedId: identity.id,
            suggestedName: identity.name
        });
    } catch (e) {
        res.status(400).json({ error: e.message || 'Gagal memverifikasi custom provider.' });
    }
});

app.post('/admin/api/agent/opencode/providers/custom', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const apiType = String(req.body?.apiType || 'openai-compatible').trim();
    const baseURL = String(req.body?.baseURL || '').trim();
    const apiKey = String(req.body?.apiKey || '').trim();
    const customId = String(req.body?.providerId || '').trim();
    const customName = String(req.body?.name || '').trim();

    try {
        const probed = await probeCustomProviderModels({ apiType, baseURL, apiKey });
        const identity = deriveProviderIdentityFromUrl(probed.effectiveBaseURL, customId, customName);
        const providerId = identity.id;
        if (!providerId || !/^[a-z0-9_-]{1,48}$/.test(providerId)) {
            return res.status(400).json({ error: 'ID provider custom tidak valid.' });
        }

        const modelsMap = {};
        for (const m of probed.models) {
            modelsMap[m.id] = { name: m.name || m.id };
        }

        const cfg = readOpenCodeGlobalConfig();
        cfg.providers[providerId] = {
            name: identity.name,
            package: probed.package,
            settings: {
                baseURL: probed.effectiveBaseURL,
                apiKey
            },
            models: modelsMap
        };

        await writeOpenCodeGlobalConfigAndReload(cfg);

        res.json({
            status: 'ok',
            providerId,
            name: identity.name,
            apiType: probed.apiType,
            effectiveBaseURL: probed.effectiveBaseURL,
            totalModels: probed.totalModels,
            textModelCount: probed.textModelCount,
            excludedCount: probed.excludedCount,
            models: probed.models,
            message: `Custom provider "${identity.name}" tersimpan! ${probed.textModelCount} model text-generation otomatis ditarik (${probed.excludedCount} non-text difilter).`
        });
    } catch (e) {
        res.status(400).json({ error: e.message || 'Gagal menambahkan custom provider.' });
    }
});

app.post('/admin/api/agent/opencode/providers/:id/sync', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const providerId = String(req.params.id || '').trim().toLowerCase();
    if (!providerId || !/^[a-z0-9._-]{1,64}$/.test(providerId)) {
        return res.status(400).json({ error: 'ID provider tidak valid.' });
    }
    try {
        const cfg = readOpenCodeGlobalConfig();
        const existing = cfg.providers[providerId];
        if (!existing) {
            return res.status(404).json({ error: 'Provider tidak ditemukan di konfigurasi global OpenCode.' });
        }
        const matchedType = OPENCODE_CUSTOM_API_TYPES.find(t => t.package === existing.package);
        if (!matchedType || !existing?.settings?.baseURL || !existing?.settings?.apiKey) {
            return res.status(400).json({ error: 'Sinkronisasi model otomatis hanya berlaku untuk custom provider dengan Base URL & API Key.' });
        }

        const probed = await probeCustomProviderModels({
            apiType: matchedType.id,
            baseURL: existing.settings.baseURL,
            apiKey: existing.settings.apiKey
        });

        const modelsMap = {};
        for (const m of probed.models) {
            modelsMap[m.id] = { name: m.name || m.id };
        }
        existing.settings.baseURL = probed.effectiveBaseURL;
        existing.models = modelsMap;
        cfg.providers[providerId] = existing;

        await writeOpenCodeGlobalConfigAndReload(cfg);

        res.json({
            status: 'ok',
            providerId,
            textModelCount: probed.textModelCount,
            excludedCount: probed.excludedCount,
            totalModels: probed.totalModels,
            message: `Sinkronisasi selesai: ${probed.textModelCount} model text-generation diperbarui untuk "${existing.name || providerId}".`
        });
    } catch (e) {
        res.status(400).json({ error: e.message || 'Gagal menyinkronkan model provider.' });
    }
});

app.delete('/admin/api/agent/opencode/providers/:id', async (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const providerId = String(req.params.id || '').trim().toLowerCase();
    if (!providerId || !/^[a-z0-9._-]{1,64}$/.test(providerId)) {
        return res.status(400).json({ error: 'ID provider tidak valid.' });
    }
    try {
        const cfg = readOpenCodeGlobalConfig();
        if (!cfg.providers[providerId]) {
            return res.status(404).json({ error: 'Provider tidak ditemukan.' });
        }
        delete cfg.providers[providerId];
        await writeOpenCodeGlobalConfigAndReload(cfg);
        res.json({ status: 'ok', message: `Provider "${providerId}" berhasil dihapus dari OpenCode.` });
    } catch (e) {
        res.status(500).json({ error: e.message || 'Gagal menghapus provider.' });
    }
});

app.get('/admin/api/agent/history', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    res.json({
        running: Array.from(activeAgentRuns.values()).map(r => ({
            runId: r.runId,
            provider: r.provider,
            cwd: r.cwd,
            startedAt: r.startedAt,
            sessionId: r.sessionId
        })),
        history: agentRunHistory
    });
});

app.post('/admin/api/agent/stop', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const runId = String(req.body?.runId || '').trim();
    const run = activeAgentRuns.get(runId);
    if (!run) {
        return res.status(404).json({ error: 'Proses agent tidak ditemukan atau sudah selesai.' });
    }
    killAgentProcess(run);
    res.json({ status: 'ok', message: 'Sinyal henti dikirim ke proses agent.' });
});

// 8D. AI Agent File Attachments (Upload / Preview / Delete)
const AGENT_UPLOAD_MAX_FILES = 10;
const AGENT_UPLOAD_MAX_SIZE = 25 * 1024 * 1024; // 25 MB per file
const AGENT_UPLOAD_RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 hari

function getAgentUploadsDir() {
    const dir = path.join(getFmBaseDir(), '.shiroko-agent-uploads');
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
}

function pruneOldAgentUploads() {
    try {
        const dir = getAgentUploadsDir();
        const now = Date.now();
        for (const name of fs.readdirSync(dir)) {
            const full = path.join(dir, name);
            try {
                const st = fs.statSync(full);
                if (st.isFile() && (now - st.mtimeMs) > AGENT_UPLOAD_RETENTION_MS) {
                    fs.unlinkSync(full);
                }
            } catch {}
        }
    } catch {}
}

function sanitizeAgentUploadFilename(originalName) {
    const base = path.basename(String(originalName || 'file')).trim();
    const cleaned = base
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/_{2,}/g, '_')
        .replace(/^\.+/, '');
    return (cleaned || 'file').slice(0, 90);
}

function formatAgentFileSize(bytes) {
    const num = Number(bytes || 0);
    if (num >= 1024 * 1024) return (num / (1024 * 1024)).toFixed(2) + ' MB';
    if (num >= 1024) return (num / 1024).toFixed(1) + ' KB';
    return num + ' B';
}

function isImageFilenameOrMime(name, mime) {
    if (String(mime || '').toLowerCase().startsWith('image/')) return true;
    return /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(String(name || ''));
}

function resolveSafeAgentUploadPath(idRaw) {
    const id = path.basename(String(idRaw || '').trim());
    if (!id || id === '.' || id === '..' || id !== String(idRaw || '').trim()) {
        return null;
    }
    const baseDir = path.resolve(getAgentUploadsDir());
    const fullPath = path.resolve(baseDir, id);
    const rel = path.relative(baseDir, fullPath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return { id, fullPath };
}

const agentUploadStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        try {
            cb(null, getAgentUploadsDir());
        } catch (err) {
            cb(err);
        }
    },
    filename: (req, file, cb) => {
        const safeName = sanitizeAgentUploadFilename(file.originalname);
        const stamp = Date.now().toString(36);
        const rand = crypto.randomBytes(3).toString('hex');
        cb(null, `${stamp}-${rand}-${safeName}`);
    }
});

const agentFileUpload = multer({
    storage: agentUploadStorage,
    limits: {
        fileSize: AGENT_UPLOAD_MAX_SIZE,
        files: AGENT_UPLOAD_MAX_FILES
    }
});

app.post('/admin/api/agent/upload', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });

    agentFileUpload.array('files', AGENT_UPLOAD_MAX_FILES)(req, res, (err) => {
        if (err) {
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(400).json({ error: 'Ukuran file terlalu besar (maks 25 MB per file).' });
            }
            if (err.code === 'LIMIT_FILE_COUNT') {
                return res.status(400).json({ error: `Maksimal ${AGENT_UPLOAD_MAX_FILES} file sekaligus.` });
            }
            return res.status(400).json({ error: err.message || 'Gagal mengunggah file.' });
        }

        const uploaded = Array.isArray(req.files) ? req.files : [];
        if (!uploaded.length) {
            return res.status(400).json({ error: 'Tidak ada file yang diunggah.' });
        }

        pruneOldAgentUploads();

        const files = uploaded.map(f => ({
            id: f.filename,
            originalName: path.basename(f.originalname || f.filename),
            path: f.path.replace(/\\/g, '/'),
            size: f.size,
            mimeType: f.mimetype || 'application/octet-stream',
            isImage: isImageFilenameOrMime(f.originalname, f.mimetype),
            previewUrl: `/admin/api/agent/uploads/${encodeURIComponent(f.filename)}`
        }));

        res.json({ status: 'ok', files });
    });
});

app.get('/admin/api/agent/uploads/:id', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const resolved = resolveSafeAgentUploadPath(req.params.id);
    if (!resolved || !fs.existsSync(resolved.fullPath)) {
        return res.status(404).json({ error: 'File lampiran tidak ditemukan.' });
    }
    res.sendFile(resolved.fullPath);
});

app.delete('/admin/api/agent/uploads/:id', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });
    const resolved = resolveSafeAgentUploadPath(req.params.id);
    if (!resolved) return res.status(400).json({ error: 'ID file tidak valid.' });
    try {
        if (fs.existsSync(resolved.fullPath)) {
            fs.unlinkSync(resolved.fullPath);
        }
        res.json({ status: 'ok' });
    } catch (e) {
        res.status(500).json({ error: 'Gagal menghapus file: ' + e.message });
    }
});

app.post('/admin/api/agent/run', (req, res) => {
    if (!req.session.isAdmin) return res.status(401).json({ error: 'Unauthorized' });

    const providerId = String(req.body?.provider || 'antigravity').trim();
    const rawPrompt = String(req.body?.prompt || '').trim();
    const model = String(req.body?.model || '').trim();
    const effort = String(req.body?.effort || '').trim();
    const sessionIdInput = String(req.body?.sessionId || '').trim();
    const autoApprove = req.body?.autoApprove !== false;
    const thinking = Boolean(req.body?.thinking);
    const rawCwd = String(req.body?.cwd || path.join(getFmBaseDir(), 'web-shiroko')).trim();
    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments.slice(0, AGENT_UPLOAD_MAX_FILES) : [];

    // Validasi lampiran file (pastikan semua berada di dalam folder .shiroko-agent-uploads)
    const validatedAttachments = [];
    for (const att of rawAttachments) {
        const idCandidate = String(att?.id || '').trim();
        const resolved = resolveSafeAgentUploadPath(idCandidate);
        if (!resolved) continue;
        try {
            const st = fs.statSync(resolved.fullPath);
            if (!st.isFile()) continue;
            const originalName = path.basename(String(att?.originalName || resolved.id)).slice(0, 120);
            const mimeType = String(att?.mimeType || 'application/octet-stream').slice(0, 100);
            validatedAttachments.push({
                id: resolved.id,
                originalName,
                path: resolved.fullPath.replace(/\\/g, '/'),
                size: st.size,
                mimeType,
                isImage: isImageFilenameOrMime(originalName, mimeType)
            });
        } catch {}
    }

    const userPrompt = rawPrompt || (validatedAttachments.length
        ? 'Tolong periksa dan analisis file lampiran yang saya kirimkan ini.'
        : '');

    if (!userPrompt) return res.status(400).json({ error: 'Prompt atau lampiran file tidak boleh kosong.' });
    if (userPrompt.length > 32000) return res.status(400).json({ error: 'Prompt terlalu panjang (maks 32.000 karakter).' });

    const provider = getAgentProviders().find(p => p.id === providerId);
    if (!provider) return res.status(400).json({ error: 'Provider AI tidak valid.' });
    if (!provider.installed || !provider.binPath) {
        return res.status(400).json({ error: `CLI ${provider.name} (${provider.cli}) belum terpasang di VPS ini. ${provider.installHint}` });
    }

    let resolvedCwd;
    try {
        resolvedCwd = getFmTargetDir({ body: { dir: rawCwd } });
        if (!fs.existsSync(resolvedCwd) || !fs.statSync(resolvedCwd).isDirectory()) {
            return res.status(400).json({ error: 'Working directory tidak ditemukan atau bukan folder.' });
        }
    } catch (e) {
        return res.status(400).json({ error: e.message });
    }

    if (model && !/^[a-zA-Z0-9._:/#@~+\[\]-]{1,160}$/.test(model)) {
        return res.status(400).json({ error: 'Format nama model tidak valid.' });
    }
    if (effort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
        return res.status(400).json({ error: 'Nilai effort tidak valid.' });
    }
    if (sessionIdInput && !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionIdInput)) {
        return res.status(400).json({ error: 'Format Session ID tidak valid.' });
    }

    // Rakit prompt final dengan referensi path file lampiran (aman untuk semua CLI)
    let prompt = userPrompt;
    if (validatedAttachments.length) {
        const attachLines = validatedAttachments.map((a, idx) =>
            `${idx + 1}. ${a.originalName} (${a.mimeType}, ${formatAgentFileSize(a.size)}) -> ${a.path}`
        ).join('\n');
        prompt = [
            '[LAMPIRAN FILE USER — sudah diupload ke VPS]',
            attachLines,
            'Catatan: File di atas tersedia langsung di disk pada path absolutnya. Baca/inspeksi file lampiran tersebut (baik teks, kode, log, gambar, maupun PDF) menggunakan tool baca file atau shell sebelum menjawab.',
            '',
            '[INSTRUKSI USER]',
            userPrompt
        ].join('\n');
    }

    // Susun argumen CLI aman tanpa shell interpolation
    let args = [];
    if (providerId === 'antigravity') {
        args = ['--output-format', 'stream-json'];
        if (autoApprove) args.push('--dangerously-skip-permissions');
        if (validatedAttachments.length) args.push('--add-dir', getAgentUploadsDir());
        if (model) args.push('--model', model);
        if (effort) args.push('--effort', effort);
        if (sessionIdInput) args.push('--conversation', sessionIdInput);
        args.push('--print', prompt);
    } else if (providerId === 'opencode') {
        args = ['run', '--format', 'json'];
        if (autoApprove) args.push('--auto');
        if (thinking) args.push('--thinking');
        if (model) args.push('--model', model);
        if (sessionIdInput) args.push('--session', sessionIdInput);
        for (const att of validatedAttachments) {
            args.push('-f', att.path);
        }
        args.push(prompt);
    } else if (providerId === 'command-code') {
        args = ['-p', prompt];
        if (autoApprove) args.push('--yolo');
        if (model) args.push('--model', model);
    }

    const runId = crypto.randomBytes(6).toString('hex');
    const startedAt = Date.now();
    const attachBadge = validatedAttachments.length ? `[+${validatedAttachments.length} file] ` : '';
    const cmdPreview = `${provider.cli} ${args.slice(0, -1).join(' ')} "${(attachBadge + userPrompt).slice(0, 80).replace(/\s+/g, ' ')}${(attachBadge + userPrompt).length > 80 ? '...' : ''}"`.trim();

    // Setup Server-Sent Events (SSE)
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let streamClosed = false;
    const sendEvent = (event, data) => {
        if (streamClosed || res.writableEnded) return;
        try {
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch {}
    };

    const keepaliveTimer = setInterval(() => {
        if (!streamClosed && !res.writableEnded) {
            try { res.write(': keepalive\n\n'); } catch {}
        }
    }, 12000);

    let proc;
    try {
        proc = spawn(provider.binPath, args, {
            cwd: resolvedCwd,
            env: { ...ADMIN_EXEC_ENV, FORCE_COLOR: '0', NO_COLOR: '1' },
            detached: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });
    } catch (spawnErr) {
        clearInterval(keepaliveTimer);
        sendEvent('error', { message: 'Gagal menjalankan CLI: ' + spawnErr.message });
        return res.end();
    }

    const runState = {
        runId,
        provider: providerId,
        providerName: provider.name,
        model: model || 'default',
        cwd: resolvedCwd,
        promptPreview: (attachBadge + userPrompt).slice(0, 140),
        startedAt,
        status: 'running',
        sessionId: sessionIdInput || null,
        stoppedByUser: false,
        proc
    };
    activeAgentRuns.set(runId, runState);

    // Timeout pengaman 15 menit agar tidak ada proses menggantung selamanya
    const maxRunTimer = setTimeout(() => {
        if (runState.status === 'running') {
            sendEvent('error', { message: 'Batas waktu eksekusi 15 menit tercapai. Menghentikan proses.' });
            killAgentProcess(runState);
        }
    }, 15 * 60 * 1000);

    sendEvent('run_start', {
        runId,
        provider: providerId,
        providerName: provider.name,
        model: model || 'default',
        cwd: resolvedCwd,
        sessionId: runState.sessionId,
        attachmentsCount: validatedAttachments.length,
        commandPreview: cmdPreview
    });

    let stdoutBuffer = '';
    let finalText = '';
    let lastUsage = null;
    let resultStatus = null;

    const updateSession = (sid) => {
        if (sid && sid !== runState.sessionId) {
            runState.sessionId = sid;
            sendEvent('session', { sessionId: sid });
        }
    };

    const handleJsonLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let ev;
        try {
            ev = JSON.parse(trimmed);
        } catch {
            sendEvent('raw', { stream: 'stdout', text: stripAnsi(trimmed) });
            return;
        }

        if (providerId === 'antigravity') {
            if (ev.conversation_id) updateSession(ev.conversation_id);
            if (ev.event === 'init') {
                if (ev.init?.conversation_id) updateSession(ev.init.conversation_id);
                return;
            }
            if (ev.event === 'step_update' && ev.step_update) {
                const u = ev.step_update;
                if (u.conversation_id) updateSession(u.conversation_id);
                if (u.step_type === 'agent_response') {
                    if (u.thinking_delta) {
                        sendEvent('thinking', { delta: u.thinking_delta });
                    }
                    if (u.text_delta) {
                        finalText += u.text_delta;
                        sendEvent('text', { delta: u.text_delta });
                    }
                    if (u.usage) lastUsage = u.usage;
                } else if (u.step_type === 'tool' || u.tool_name) {
                    const toolInfo = u.tool_info || {};
                    sendEvent('tool', {
                        id: `agy-${u.step_index ?? Date.now()}`,
                        name: u.tool_name || toolInfo.name || 'tool',
                        state: u.state || 'ACTIVE',
                        params: toolInfo.parameters || null,
                        output: typeof toolInfo.output === 'string' ? toolInfo.output.slice(0, 6000) : null,
                        duration: typeof u.duration_seconds === 'number' ? Number(u.duration_seconds.toFixed(2)) : null
                    });
                }
                return;
            }
            if (ev.event === 'result' && ev.result) {
                const r = ev.result;
                if (r.conversation_id) updateSession(r.conversation_id);
                if (!finalText && typeof r.response === 'string' && r.response) {
                    finalText = r.response;
                    sendEvent('text', { delta: r.response });
                }
                if (r.usage) lastUsage = r.usage;
                if (r.status) resultStatus = r.status;
                return;
            }
            if (ev.event === 'error' || ev.error) {
                const msg = ev.error?.message || ev.message || JSON.stringify(ev);
                sendEvent('error', { message: msg });
            }
        } else if (providerId === 'opencode') {
            if (ev.sessionID) updateSession(ev.sessionID);
            const part = ev.part || {};
            if (part.sessionID) updateSession(part.sessionID);

            if (ev.type === 'text' && part.text) {
                finalText += part.text;
                sendEvent('text', { delta: part.text });
            } else if ((ev.type === 'reasoning' || part.type === 'reasoning') && part.text) {
                sendEvent('thinking', { delta: part.text });
            } else if (ev.type === 'tool_use' || part.type === 'tool') {
                const st = part.state || {};
                const stateLabel = (st.status === 'completed' || st.status === 'done')
                    ? 'DONE'
                    : (st.status === 'error' ? 'ERROR' : 'ACTIVE');
                const dur = (st.time?.end && st.time?.start)
                    ? Number(((st.time.end - st.time.start) / 1000).toFixed(2))
                    : null;
                sendEvent('tool', {
                    id: part.callID || part.id || `oc-${Date.now()}`,
                    name: part.tool || 'tool',
                    state: stateLabel,
                    params: st.input || null,
                    output: typeof (st.output || st.error) === 'string' ? String(st.output || st.error).slice(0, 6000) : null,
                    duration: dur
                });
            } else if (ev.type === 'step_finish' && part.tokens) {
                const t = part.tokens;
                lastUsage = {
                    input_tokens: Number(t.input || 0),
                    output_tokens: Number(t.output || 0),
                    thinking_tokens: Number(t.reasoning || 0),
                    total_tokens: Number(t.input || 0) + Number(t.output || 0)
                };
            } else if (ev.type === 'error' || ev.error) {
                sendEvent('error', { message: ev.error?.message || ev.message || JSON.stringify(ev) });
            }
        }
    };

    proc.stdout.on('data', (chunk) => {
        const str = chunk.toString('utf8');
        if (providerId === 'command-code') {
            const clean = stripAnsi(str);
            finalText += clean;
            sendEvent('text', { delta: clean });
            return;
        }
        stdoutBuffer += str;
        const lines = stdoutBuffer.split('\n');
        stdoutBuffer = lines.pop() || '';
        for (const line of lines) {
            handleJsonLine(line);
        }
    });

    proc.stderr.on('data', (chunk) => {
        const clean = stripAnsi(chunk.toString('utf8')).trim();
        if (clean) {
            sendEvent('raw', { stream: 'stderr', text: clean });
        }
    });

    const finalize = (exitCode, signal, errMsg = null) => {
        if (runState.status !== 'running') return;
        clearInterval(keepaliveTimer);
        clearTimeout(maxRunTimer);

        if (stdoutBuffer.trim()) {
            if (providerId === 'command-code') {
                const clean = stripAnsi(stdoutBuffer);
                finalText += clean;
                sendEvent('text', { delta: clean });
            } else {
                handleJsonLine(stdoutBuffer);
            }
            stdoutBuffer = '';
        }

        const durationMs = Date.now() - startedAt;
        const status = runState.stoppedByUser
            ? 'stopped'
            : (errMsg || (exitCode !== 0 && exitCode !== null) ? 'error' : 'completed');
        runState.status = status;
        activeAgentRuns.delete(runId);

        pushAgentHistory({
            runId,
            provider: providerId,
            providerName: provider.name,
            model: model || 'default',
            cwd: resolvedCwd,
            promptPreview: runState.promptPreview,
            responsePreview: finalText.slice(0, 220),
            sessionId: runState.sessionId,
            status,
            exitCode,
            durationMs,
            startedAt,
            usage: lastUsage
        });

        if (errMsg) sendEvent('error', { message: errMsg });
        sendEvent('done', {
            runId,
            status: resultStatus || status,
            exitCode,
            signal,
            durationMs,
            sessionId: runState.sessionId,
            usage: lastUsage,
            stoppedByUser: runState.stoppedByUser
        });

        if (!res.writableEnded) res.end();
    };

    proc.on('error', (err) => finalize(1, null, err.message));
    proc.on('close', (code, signal) => finalize(code, signal));

    req.on('close', () => {
        streamClosed = true;
        clearInterval(keepaliveTimer);
    });
});

// ==========================================
// PUBLIC ROUTES
// ==========================================
let publicStatsCache = null;
let publicStatsCacheTime = 0;
let publicStatsRequest = null;
let publicDashboardCache = null;
let publicDashboardCacheTime = 0;
let publicDashboardRequest = null;
const PUBLIC_STATS_CACHE_MS = 10000;

async function getPublicDashboardData() {
    const now = Date.now();
    if (publicDashboardCache && now - publicDashboardCacheTime < PUBLIC_STATS_CACHE_MS) {
        return publicDashboardCache;
    }
    if (!publicDashboardRequest) {
        publicDashboardRequest = getVPSData().then(data => {
            publicDashboardCache = buildDashboardData(data);
            publicDashboardCacheTime = Date.now();
            return publicDashboardCache;
        }).finally(() => {
            publicDashboardRequest = null;
        });
    }
    return publicDashboardRequest;
}

app.get('/api/stats', async (req, res) => {
    const now = Date.now();
    if (publicStatsCache && now - publicStatsCacheTime < PUBLIC_STATS_CACHE_MS) {
        return res.json(publicStatsCache);
    }
    if (!publicStatsRequest) {
        publicStatsRequest = getVPSData().then(data => {
            publicStatsCache = data.stats;
            publicStatsCacheTime = Date.now();
            return publicStatsCache;
        }).finally(() => {
            publicStatsRequest = null;
        });
    }
    const stats = await publicStatsRequest;
    res.json(stats);
});

app.get('/api/dashboard', async (req, res) => {
    res.json(await getPublicDashboardData());
});

app.get('/', async (req, res) => {
    const [data, catalog] = await Promise.all([getPublicDashboardData(), getVPSCatalog()]);
    const projects = getProjects(process.env.SUPERVISI_WEB_URL || '');
    const galleryPreview = (getAllGallery() || []).slice(0, 6);
    res.render('home', {
        title: 'Shiroko Project — Bot WhatsApp AI, Image Hub & Ekosistem Digital',
        data,
        catalog,
        projects,
        galleryPreview,
        supervisiUrl: process.env.SUPERVISI_WEB_URL || '',
        isHome: true,
        currentPath: '/'
    });
});

app.get('/projects', async (req, res) => {
    const data = await getPublicDashboardData();
    const projects = getProjects(process.env.SUPERVISI_WEB_URL || '');
    res.render('projects', {
        title: 'Proyek & Ekosistem - Shiroko Project',
        currentPath: '/projects',
        data,
        projects,
        supervisiUrl: process.env.SUPERVISI_WEB_URL || ''
    });
});
app.get('/docs', (req, res) => res.render('docs', { title: 'Docs - Shiroko Control Center', currentPath: '/docs' }));
app.get('/pixai-api', (req, res) => res.render('pixai-api', { title: 'PixAI Web Auth - Shiroko Control Center', currentPath: '/pixai-api' }));

// Proxy API ke Bot VPS (Menghindari CORS & Mixed Content)
const PIXAI_ALLOWED_ORIGINS = (process.env.PIXAI_ALLOWED_ORIGINS || 'https://pixai.art,https://www.pixai.art')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

function applyPixaiCors(req, res) {
    const origin = req.headers.origin;
    if (origin && PIXAI_ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
    }
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

app.post('/api/get-pixai-payload', pixaiLimiter, async (req, res) => {
    try {
        const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : '';
        if (!otp || otp.length > 40) {
            return res.status(400).json({ status: 'error', message: 'Kode OTP tidak valid.' });
        }
        const response = await axios.post(`${VPS_API_URL}/api/generate-bookmarklet`, { otp }, { timeout: 8000 });
        res.json(response.data);
    } catch (error) {
        if (error.response) {
            res.status(error.response.status).json(error.response.data);
        } else {
            res.status(500).json({ status: 'error', message: 'Gagal terhubung ke Bot VPS. Pastikan bot menyala.' });
        }
    }
});

// Proxy API untuk save token (Dipanggil oleh Bookmarklet di pixai.art)
app.options('/api/save-pixai-token', (req, res) => {
    applyPixaiCors(req, res);
    res.status(204).end();
});

app.post('/api/save-pixai-token', pixaiLimiter, async (req, res) => {
    applyPixaiCors(req, res);
    try {
        const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
        const nonce = typeof req.body?.nonce === 'string' ? req.body.nonce.trim() : '';
        if (!token || !nonce || token.length > 4096 || nonce.length > 128) {
            return res.status(400).json({ status: 'error', message: 'Payload token tidak valid.' });
        }
        const response = await axios.post(`${VPS_API_URL}/api/save-pixai-token`, { token, nonce }, { timeout: 8000 });
        res.json(response.data);
    } catch (error) {
        if (error.response) {
            res.status(error.response.status).json(error.response.data);
        } else {
            res.status(500).json({ status: 'error', message: 'Gagal menghubungi server backend bot.' });
        }
    }
});

app.post('/api/payment/webhook', async (req, res) => {
    const apiKey = req.headers['x-api-key'];
    if (!apiKey) {
        return res.status(401).json({ status: 'error', message: 'Unauthorized.' });
    }
    try {
        const response = await axios.post(`${VPS_API_URL}/api/payment/webhook`, req.body || {}, {
            headers: {
                'x-api-key': String(apiKey),
                'Content-Type': 'application/json'
            },
            timeout: 10000
        });
        return res.status(response.status).json(response.data);
    } catch (error) {
        if (error.response) {
            return res.status(error.response.status).json(error.response.data);
        }
        return res.status(502).json({ status: 'error', message: 'Gagal meneruskan webhook pembayaran ke Bot VPS.' });
    }
});

app.get('/status', async (req, res) => {
    const data = await getPublicDashboardData();
    res.render('status', {
        title: 'System Status - Shiroko Project',
        data,
        isStatusDashboard: true,
        currentPath: '/status'
    });
});
app.get('/gallery', (req, res) => {
    const galleryData = getAllGallery();
    res.render('gallery', { title: 'Gallery - Shiroko Control Center', galleryData, currentPath: '/gallery' });
});
app.get('/download', (req, res) => res.render('download', { title: 'Download - Shiroko Control Center', currentPath: '/download' }));
app.get('/changelog', (req, res) => res.render('changelog', { title: 'Changelog - Shiroko Control Center', currentPath: '/changelog' }));
app.get('/about', (req, res) => res.render('about', { title: 'About - Shiroko Control Center', currentPath: '/about' }));
app.get('/contact', (req, res) => res.render('contact', { title: 'Contact - Shiroko Control Center', currentPath: '/contact' }));

app.listen(PORT, HOST, () => {
    console.log(`Web Portal Shiroko Project berjalan di http://localhost:${PORT} (bind: ${HOST})`);
    const nets = os.networkInterfaces();
    for (const [name, addrs] of Object.entries(nets)) {
        for (const iface of addrs || []) {
            if (iface.family === 'IPv4' && !iface.internal) {
                console.log(`  [LAN] ${name}: http://${iface.address}:${PORT}`);
            }
        }
    }
});



