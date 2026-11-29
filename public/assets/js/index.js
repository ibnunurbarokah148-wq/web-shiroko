(function () {
    // ==========================================
    // 0. DARK/LIGHT TWO-STATE THEME TOGGLE (dark-mode-toggle guide)
    // ==========================================
    const themeToggle = document.getElementById('theme-toggle');
    const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
    const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

    function applyColorScheme(stored) {
        if (stored === 'light' || stored === 'dark') {
            if (colorSchemeMeta) colorSchemeMeta.content = stored;
            document.documentElement.dataset.theme = stored;
        } else {
            if (colorSchemeMeta) colorSchemeMeta.content = 'light dark';
            delete document.documentElement.dataset.theme;
        }
    }

    function getSystemScheme() {
        return darkMedia.matches ? 'dark' : 'light';
    }

    function getRenderedScheme() {
        try {
            const stored = localStorage.getItem('color-scheme');
            if (stored === 'light' || stored === 'dark') return stored;
        } catch {}
        return getSystemScheme();
    }

    if (themeToggle) {
        themeToggle.addEventListener('click', function () {
            const target = getRenderedScheme() === 'dark' ? 'light' : 'dark';
            const system = getSystemScheme();
            try {
                if (target !== system) {
                    localStorage.setItem('color-scheme', target);
                    applyColorScheme(target);
                } else {
                    localStorage.removeItem('color-scheme');
                    applyColorScheme(null);
                }
            } catch {
                applyColorScheme(target !== system ? target : null);
            }
        });
    }

    window.addEventListener('storage', function (ev) {
        if (ev.key !== 'color-scheme') return;
        const next = ev.newValue === 'light' || ev.newValue === 'dark' ? ev.newValue : null;
        applyColorScheme(next);
    });

    // ==========================================
    // 1. STICKY HEADER SCROLL SHADOW, BACK-TO-TOP & SINGLE-TREE NAV
    // ==========================================
    const siteHeader = document.getElementById('site-header');
    const backToTopBtn = document.getElementById('back-to-top');

    function handleScrollUi() {
        const y = window.scrollY || window.pageYOffset || 0;
        if (siteHeader) siteHeader.classList.toggle('is-scrolled', y > 16);
        if (backToTopBtn) backToTopBtn.hidden = y < 380;
    }
    window.addEventListener('scroll', handleScrollUi, { passive: true });
    handleScrollUi();

    if (backToTopBtn) {
        backToTopBtn.addEventListener('click', function () {
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
        });
    }

    const headerInner = siteHeader ? siteHeader.querySelector('.header-inner') : null;
    const siteMenu = document.getElementById('site-menu');
    const menuButton = siteHeader ? siteHeader.querySelector('.menu-button') : null;
    const dropdownItem = siteHeader ? siteHeader.querySelector('.nav-dropdown') : null;
    const dropdownTrigger = dropdownItem ? dropdownItem.querySelector('.dropdown-trigger') : null;
    const submenu = document.getElementById('more-submenu');

    const supportsPopover = Object.hasOwn(HTMLElement.prototype, 'popover');
    if (!supportsPopover && siteMenu && menuButton) {
        menuButton.addEventListener('click', function () {
            siteMenu.classList.toggle(':popover-open');
        });
    }

    let lastHeaderWidth = 0;
    function syncNavLayout() {
        if (!siteHeader || !headerInner || !siteMenu || !submenu || !dropdownTrigger) return;
        const wasOpen = supportsPopover && siteMenu.matches(':popover-open');

        siteHeader.classList.add('is-measuring');
        siteHeader.classList.add('is-wide');
        siteMenu.removeAttribute('popover');

        const wide = headerInner.scrollWidth <= headerInner.clientWidth;

        siteHeader.classList.toggle('is-wide', wide);
        if (wide) {
            siteMenu.removeAttribute('popover');
            submenu.setAttribute('popover', 'auto');
            submenu.hidden = false;
        } else {
            siteMenu.setAttribute('popover', 'auto');
            submenu.removeAttribute('popover');
            submenu.hidden = true;
            dropdownTrigger.setAttribute('aria-expanded', 'false');
            if (wasOpen && supportsPopover) {
                try { siteMenu.showPopover(); } catch {}
            }
        }

        window.requestAnimationFrame(function () {
            siteHeader.classList.remove('is-measuring');
        });
    }

    if (siteHeader && headerInner && submenu && dropdownTrigger) {
        if (!('ResizeObserver' in window)) {
            syncNavLayout();
            window.addEventListener('resize', syncNavLayout);
        } else {
            const ro = new ResizeObserver(function () {
                const w = siteHeader.clientWidth;
                if (siteHeader.classList.contains('is-wide') || w > lastHeaderWidth || lastHeaderWidth === 0) {
                    lastHeaderWidth = w;
                    syncNavLayout();
                } else {
                    lastHeaderWidth = w;
                }
            });
            ro.observe(siteHeader);
            ro.observe(siteMenu);
            syncNavLayout();
        }

        // Tutup menu mobile ketika link di dalamnya diklik
        siteMenu.querySelectorAll('a').forEach(function (link) {
            link.addEventListener('click', function () {
                if (!siteHeader.classList.contains('is-wide') && supportsPopover && siteMenu.matches(':popover-open')) {
                    try { siteMenu.hidePopover(); } catch {}
                }
            });
        });

        dropdownTrigger.addEventListener('click', function (e) {
            if (!siteHeader.classList.contains('is-wide')) {
                e.preventDefault();
                const isHidden = submenu.hidden;
                submenu.hidden = !isHidden;
                dropdownTrigger.setAttribute('aria-expanded', String(isHidden));
            }
        });

        let hoverPreview = false;
        submenu.addEventListener('toggle', function (event) {
            const isOpen = event.newState === 'open';
            dropdownTrigger.setAttribute('aria-expanded', String(isOpen));
            if (!isOpen) hoverPreview = false;

            if (isOpen && siteHeader.classList.contains('is-wide') && !(window.CSS && CSS.supports('position-area', 'block-end'))) {
                const tr = dropdownTrigger.getBoundingClientRect();
                const sr = submenu.getBoundingClientRect();
                let top = tr.bottom + 8;
                if (top + sr.height > window.innerHeight) top = Math.max(8, tr.top - sr.height - 8);
                const left = Math.max(0, Math.min(tr.left, window.innerWidth - sr.width - 8));
                submenu.style.top = top + 'px';
                submenu.style.left = left + 'px';
            }
        });

        if (dropdownItem && window.matchMedia('(hover: hover)').matches) {
            dropdownItem.addEventListener('pointerenter', function (ev) {
                if (!siteHeader.classList.contains('is-wide') || ev.pointerType === 'touch' || !supportsPopover) return;
                if (!submenu.matches(':popover-open')) {
                    hoverPreview = true;
                    try { submenu.showPopover({ source: dropdownTrigger }); } catch {}
                }
            });
            dropdownItem.addEventListener('pointerleave', function () {
                if (hoverPreview && supportsPopover && submenu.matches(':popover-open')) {
                    hoverPreview = false;
                    try { submenu.hidePopover(); } catch {}
                }
            });
            dropdownTrigger.addEventListener('click', function (ev) {
                if (siteHeader.classList.contains('is-wide') && hoverPreview) {
                    hoverPreview = false;
                    ev.preventDefault();
                }
            });
            dropdownItem.addEventListener('focusout', function (ev) {
                if (siteHeader.classList.contains('is-wide') && ev.relatedTarget && !dropdownItem.contains(ev.relatedTarget)) {
                    if (supportsPopover && submenu.matches(':popover-open')) {
                        try { submenu.hidePopover(); } catch {}
                    }
                }
            });
        }
    }

    // ==========================================
    // 2. FEATURE CATALOG TABS (hidden="until-found" + keyboard arrows)
    // ==========================================
    const tabRoot = document.getElementById('feature-tabs');
    if (tabRoot) {
        const tabs = Array.from(tabRoot.querySelectorAll('[role="tab"]'));
        const panels = Array.from(tabRoot.querySelectorAll('[role="tabpanel"]'));

        function selectTab(nextTab, focusTab = false) {
            tabs.forEach(function (t) {
                const selected = t === nextTab;
                t.setAttribute('aria-selected', String(selected));
                t.tabIndex = selected ? 0 : -1;
            });
            const targetId = nextTab.dataset.tabTarget;
            panels.forEach(function (p) {
                const active = p.id === targetId;
                if (active) {
                    p.removeAttribute('hidden');
                    p.tabIndex = 0;
                } else {
                    p.setAttribute('hidden', 'until-found');
                    p.removeAttribute('tabindex');
                }
            });
            nextTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            if (focusTab) nextTab.focus();
        }

        tabs.forEach(function (tab, idx) {
            tab.addEventListener('click', function () { selectTab(tab, false); });
            tab.addEventListener('keydown', function (ev) {
                if (ev.key === 'ArrowRight') { ev.preventDefault(); selectTab(tabs[(idx + 1) % tabs.length], true); }
                else if (ev.key === 'ArrowLeft') { ev.preventDefault(); selectTab(tabs[(idx - 1 + tabs.length) % tabs.length], true); }
                else if (ev.key === 'Home') { ev.preventDefault(); selectTab(tabs[0], true); }
                else if (ev.key === 'End') { ev.preventDefault(); selectTab(tabs[tabs.length - 1], true); }
            });
        });

        panels.forEach(function (panel) {
            panel.addEventListener('beforematch', function () {
                const ownerTab = tabs.find(t => t.dataset.tabTarget === panel.id);
                if (ownerTab) selectTab(ownerTab, false);
            });
        });
    }

    // ==========================================
    // 3. INTERACTIVE COMMAND CENTER & CHAT DEMO PREVIEW
    // ==========================================
    const chatThread = document.getElementById('chat-demo-thread');
    const chatToggle = document.getElementById('chat-demo-toggle');
    const paneTitle = document.getElementById('console-pane-title');
    const scenarioPills = Array.from(document.querySelectorAll('.scenario-pill'));
    const consoleTabs = Array.from(document.querySelectorAll('.console-tab-btn'));

    if (chatThread && scenarioPills.length) {
        const SCENARIOS = {
            image: {
                tab: 'engines',
                title: 'AI Image Hub (PixAI • UnoRouter • TokenMurah • ComfyUI)',
                user: ',img --anime sunaookami shiroko di atap sekolah senja',
                bot: '🎨 <strong>AI Image Hub</strong> — Merender via <em>PixAI / UnoRouter (nova-anime-xl:free)</em>... Selesai dalam 4 detik, Sensei! ✨',
                badge: 'Generated 1024×1024 Anime Illustration',
                time: '19:40'
            },
            style: {
                tab: 'engines',
                title: 'AI Image Hub (PixAI • UnoRouter • TokenMurah • ComfyUI)',
                user: '[Kirim Foto] ,toghibli',
                bot: '🌿 <strong>Studio Ghibli Style</strong> — Foto berhasil ditransformasi via <em>UnoRouter (gemini-3.1-flash-image)</em>! Token aman. ✨',
                badge: 'Img2Img Studio Ghibli Transformation',
                time: '19:42'
            },
            supervisi: {
                tab: 'supervisi',
                title: 'Integrasi Dua Arah Web Supervisi Akademik',
                user: ',supervisi',
                bot: '🌸 <strong>Supervisi Akademik (Sensei-AI)</strong> — Skor Akhir: <strong>94/100 (Sangat Baik)</strong>. Ketik <code>,podcast</code> untuk dengar ulasan suara!',
                badge: 'Terhubung Live dengan Web Supervisi',
                time: '19:44'
            },
            canvas: {
                tab: 'chat',
                title: 'Simulasi Percakapan Bot WhatsApp',
                user: ',balogo Blue | Archive',
                bot: '✨ <strong>Blue Archive Logo</strong> — Render PNG 300dpi selesai! Coba juga <code>,qr</code>, <code>,img2pdf</code>, dan <code>,profile</code>.',
                badge: 'Rendered via @napi-rs/canvas',
                time: '19:45'
            },
            audio: {
                tab: 'chat',
                title: 'Simulasi Percakapan Bot WhatsApp',
                user: '[Reply Audio] ,nightcore',
                bot: '🎧 <strong>Audio FX Studio</strong> — Pitch & tempo Nightcore selesai diproses lokal via <em>FFmpeg</em> tanpa delay eksternal!',
                badge: 'Processed Locally via FFmpeg Audio Engine',
                time: '19:46'
            }
        };

        const keys = Object.keys(SCENARIOS);
        let activeIdx = 0;
        let isPaused = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        let demoTimer = null;

        function renderScenario(key) {
            const s = SCENARIOS[key];
            if (!s) return;
            activeIdx = Math.max(0, keys.indexOf(key));
            scenarioPills.forEach(btn => btn.classList.toggle('is-active', btn.dataset.scenario === key));
            consoleTabs.forEach(tabBtn => tabBtn.classList.toggle('is-active', tabBtn.dataset.consoleTab === s.tab));
            if (paneTitle && s.title) paneTitle.textContent = s.title;

            chatThread.innerHTML =
                '<div class="chat-bubble user"><code>' + s.user + '</code><time>' + s.time + '</time></div>' +
                '<div class="chat-bubble bot"><p>' + s.bot + '</p><div class="chat-media-mock"><span><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> ' + s.badge + '</span></div><time>' + s.time + '</time></div>';
        }

        function updatePauseUi() {
            if (!chatToggle) return;
            chatToggle.innerHTML = isPaused
                ? '<i class="fas fa-play" aria-hidden="true"></i> <span>Putar</span>'
                : '<i class="fas fa-pause" aria-hidden="true"></i> <span>Jeda</span>';
            chatToggle.setAttribute('aria-label', isPaused ? 'Putar pergantian skenario chat' : 'Jeda pergantian skenario chat');
        }

        function startCycle() {
            window.clearInterval(demoTimer);
            if (isPaused) return;
            demoTimer = window.setInterval(function () {
                activeIdx = (activeIdx + 1) % keys.length;
                renderScenario(keys[activeIdx]);
            }, 5200);
        }

        scenarioPills.forEach(function (pill) {
            pill.addEventListener('click', function () {
                renderScenario(pill.dataset.scenario);
                startCycle();
            });
        });

        consoleTabs.forEach(function (tabBtn) {
            tabBtn.addEventListener('click', function () {
                const mode = tabBtn.dataset.consoleTab;
                if (mode === 'engines') renderScenario('image');
                else if (mode === 'supervisi') renderScenario('supervisi');
                else renderScenario('canvas');
                startCycle();
            });
        });

        if (chatToggle) {
            updatePauseUi();
            chatToggle.addEventListener('click', function () {
                isPaused = !isPaused;
                updatePauseUi();
                if (isPaused) window.clearInterval(demoTimer);
                else startCycle();
            });
        }
        startCycle();
    }

    // ==========================================
    // 4. FAQ LIVE SEARCH FILTER
    // ==========================================
    const faqSearch = document.getElementById('faq-search');
    const faqList = document.getElementById('faq-list');
    if (faqSearch && faqList) {
        const items = Array.from(faqList.querySelectorAll('.faq-item'));
        faqSearch.addEventListener('input', function () {
            const q = faqSearch.value.trim().toLowerCase();
            items.forEach(function (item) {
                const text = item.textContent.toLowerCase();
                const match = !q || text.includes(q);
                item.hidden = !match;
                if (q && match) item.open = true;
            });
        });
    }

    // ==========================================
    // 5. COPY-TO-CLIPBOARD UNIVERSAL ([data-copy])
    // ==========================================
    document.querySelectorAll('[data-copy]').forEach(function (btn) {
        if (btn.dataset.copyBound) return;
        btn.dataset.copyBound = '1';
        btn.addEventListener('click', async function () {
            const value = btn.dataset.copy;
            if (!value) return;
            try {
                if (navigator.clipboard && window.isSecureContext) {
                    await navigator.clipboard.writeText(value);
                } else {
                    const ta = document.createElement('textarea');
                    ta.value = value;
                    ta.setAttribute('readonly', '');
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    document.execCommand('copy');
                    ta.remove();
                }
                const label = btn.querySelector('span');
                if (label) {
                    if (!btn.dataset.orig) btn.dataset.orig = label.textContent;
                    label.textContent = 'Tersalin!';
                    btn.classList.add('is-copied');
                    window.setTimeout(function () {
                        label.textContent = btn.dataset.orig;
                        btn.classList.remove('is-copied');
                    }, 1500);
                }
            } catch {}
        });
    });

    // ==========================================
    // 6. LIVE OPERATIONS DASHBOARD (/status)
    // ==========================================
    const dashboard = document.getElementById('ecosystem-dashboard');
    if (!dashboard) return;

    const formatter = new Intl.NumberFormat('id-ID');
    const chartWrap = document.querySelector('.chart-wrap');
    let serverSeries = null;
    try {
        serverSeries = chartWrap ? JSON.parse(chartWrap.dataset.series || 'null') : null;
    } catch {
        serverSeries = null;
    }
    const emptySeries = { labels: [], whatsapp: [], discord: [], minecraft: [] };
    const platformHistory = serverSeries && Array.isArray(serverSeries.labels) ? serverSeries : emptySeries;
    let activityChart = null;
    let refreshTimer = null;
    let requestInFlight = false;

    function createChart() {
        const canvas = document.getElementById('activity-chart');
        if (!canvas || typeof window.Chart === 'undefined') return;
        const context = canvas.getContext('2d');
        const cyanGradient = context.createLinearGradient(0, 0, 0, 300);
        cyanGradient.addColorStop(0, 'rgba(2, 132, 199, 0.22)');
        cyanGradient.addColorStop(1, 'rgba(2, 132, 199, 0)');

        const cs = getComputedStyle(document.documentElement);
        const tickColor = cs.getPropertyValue('--text-muted').trim() || '#64748b';
        const gridColor = cs.getPropertyValue('--border-subtle').trim() || 'rgba(148,163,184,0.3)';
        const surfaceColor = cs.getPropertyValue('--surface-color').trim() || '#ffffff';
        const textPrimary = cs.getPropertyValue('--text-primary').trim() || '#0f172a';
        const textSecondary = cs.getPropertyValue('--text-secondary').trim() || '#334155';

        activityChart = new window.Chart(context, {
            type: 'line',
            data: {
                labels: Array.isArray(platformHistory.labels) ? platformHistory.labels : [],
                datasets: [
                    { label: 'WhatsApp', data: platformHistory.whatsapp || [], borderColor: '#0284c7', backgroundColor: cyanGradient, fill: true, tension: .42, pointRadius: 0, borderWidth: 2 },
                    { label: 'Discord', data: platformHistory.discord || [], borderColor: '#7c3aed', backgroundColor: 'transparent', fill: false, tension: .42, pointRadius: 0, borderWidth: 1.5 },
                    { label: 'Minecraft', data: platformHistory.minecraft || [], borderColor: '#10b981', backgroundColor: 'transparent', fill: false, tension: .42, pointRadius: 0, borderWidth: 1.5 }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { intersect: false, mode: 'index' },
                animation: { duration: 400 },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: surfaceColor,
                        borderColor: gridColor,
                        borderWidth: 1,
                        titleColor: textPrimary,
                        bodyColor: textSecondary,
                        displayColors: true,
                        padding: 12
                    }
                },
                scales: {
                    x: { grid: { display: false }, border: { display: false }, ticks: { color: tickColor, font: { family: 'JetBrains Mono', size: 9 } } },
                    y: { beginAtZero: true, grid: { color: gridColor }, border: { display: false }, ticks: { color: tickColor, font: { family: 'JetBrains Mono', size: 9 }, maxTicksLimit: 5 } }
                }
            }
        });
    }

    function setText(id, value) {
        const element = document.getElementById(id);
        if (element) element.textContent = value;
    }

    function statusLabel(status) {
        if (status === 'OPERATIONAL') return 'All systems operational';
        if (status === 'DEGRADED') return 'Some services degraded';
        if (status === 'UNKNOWN') return 'Telemetry unavailable';
        return 'Core services offline';
    }

    function renderServices(services) {
        document.querySelectorAll('[data-service-id]').forEach(function (element) {
            const service = services.find(function (item) { return item.id === element.dataset.serviceId; });
            if (!service) return;
            const state = element.querySelector('.service-state');
            if (state) {
                state.className = 'service-state ' + service.status.toLowerCase();
                state.innerHTML = '<i></i>' + service.status;
            }
        });
    }

    function updateDashboard(data) {
        const summary = data.summary || {};
        setText('stat-totalChat', formatter.format(summary.totalChat || 0));
        setText('stat-activeUsers', formatter.format(summary.activeUsers || 0));
        setText('stat-whatsappUsers', formatter.format(summary.whatsappUsers || 0));
        setText('stat-discordUsers', formatter.format(summary.discordUsers || 0));
        setText('stat-aiRequests', formatter.format(summary.aiRequests || 0));
        setText('stat-commands', formatter.format(summary.commands || 0));
        setText('online-count', (summary.onlineServices || 0) + '/' + (summary.totalServices || 0));
        const healthPercentage = summary.totalServices ? Math.round(((summary.onlineServices || 0) / summary.totalServices) * 100) : 0;
        setText('health-percentage', healthPercentage);
        setText('global-status-label', statusLabel(summary.globalStatus));
        const healthRing = document.getElementById('health-ring');
        if (healthRing) healthRing.style.setProperty('--score', (healthPercentage * 3.6) + 'deg');

        const globalStatus = document.getElementById('global-status');
        if (globalStatus) globalStatus.className = 'live-indicator ' + String(summary.globalStatus || 'OFFLINE').toLowerCase();
        const updated = document.getElementById('last-updated');
        if (updated) {
            const date = new Date(data.updatedAt);
            updated.textContent = date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            updated.dateTime = data.updatedAt;
        }
        if (Array.isArray(data.services)) renderServices(data.services);
        if (data.activitySeries && activityChart) {
            activityChart.data.labels = Array.isArray(data.activitySeries.labels) ? data.activitySeries.labels : activityChart.data.labels;
            activityChart.data.datasets[0].data = data.activitySeries.whatsapp || [];
            activityChart.data.datasets[1].data = data.activitySeries.discord || [];
            activityChart.data.datasets[2].data = data.activitySeries.minecraft || [];
            activityChart.update();
        }
    }

    async function fetchDashboard(manual) {
        if (requestInFlight || (!manual && document.hidden)) return;
        requestInFlight = true;
        const button = document.getElementById('refresh-dashboard');
        if (button) button.classList.add('loading');
        try {
            const response = await fetch('/api/dashboard', { headers: { Accept: 'application/json' } });
            if (!response.ok) throw new Error('Dashboard request failed');
            updateDashboard(await response.json());
        } catch {
            const message = document.getElementById('shiroko-message');
            if (message) message.textContent = 'Koneksi monitoring sedang terganggu. Mencoba menghubungkan ulang.';
        } finally {
            requestInFlight = false;
            if (button) button.classList.remove('loading');
        }
    }

    function scheduleRefresh() {
        window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(async function () {
            await fetchDashboard(false);
            scheduleRefresh();
        }, 15000);
    }

    const refreshButton = document.getElementById('refresh-dashboard');
    if (refreshButton) refreshButton.addEventListener('click', function () { fetchDashboard(true); });
    document.addEventListener('visibilitychange', function () {
        if (!document.hidden) fetchDashboard(false);
    });

    function startSocket() {
        if (typeof window.io !== 'function' || !window.VPS_API_URL) return;
        try {
            const targetOrigin = new URL(window.VPS_API_URL, window.location.origin).origin;
            if (targetOrigin !== window.location.origin) return;
        } catch {
            return;
        }
        const socket = window.io(window.VPS_API_URL, { timeout: 5000, reconnectionAttempts: 5 });
        socket.on('bot_status', function (payload) {
            const message = document.getElementById('shiroko-message');
            if (!message || !payload) return;
            message.textContent = payload.isTyping
                ? 'Sedang merespons ' + (payload.user || 'pengguna') + ' melalui bot...'
                : 'Respons selesai. Semua kanal kembali dalam mode monitoring.';
        });
        socket.on('service_status', function () { fetchDashboard(false); });
    }

    window.addEventListener('load', function () {
        createChart();
        startSocket();
        scheduleRefresh();
    }, { once: true });
}());
