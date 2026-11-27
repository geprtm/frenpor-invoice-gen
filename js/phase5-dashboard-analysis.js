/* ============================================================================
   FREN PRO — PHASE 5: DASHBOARD BERANDA v2 & ANALISIS KEUANGAN LENGKAP
   (js/phase5-dashboard-analysis.js)
   - Beranda v2: Filter periode (Semua/Hari/Minggu/Bulan/Tahun/Custom),
     switcher Semua/Bisnis/Personal, 4 KPI clickable ke layar detail,
     ringkasan rekening aktif, & Grafik Analisis Beranda tersinkron scope/periode
   - Analisis Keuangan (#view-analysis): 7 metrik terpisah & akurat,
     rasio pengeluaran, tren 6/12 bulan + tabel, donut & ranking kategori,
     serta perbandingan Bisnis vs Personal
   ============================================================================ */
(function (global) {
    'use strict';

    let appBridge = null; // { getHideNominal, getHomePeriod, setHomePeriod, getInvoices, getIncomes, switchScreen, renderHomeDashboard }

    let homeState = {
        scope: 'all',       // 'all' | 'business' | 'personal'
        period: 'ALL',      // 'ALL' | 'TODAY' | 'WEEK' | 'MONTH' | 'YEAR' | 'CUSTOM'
        startDate: '',
        endDate: '',
        chartMode: 'trend'  // 'trend' | 'category'
    };

    let analysisState = {
        scope: 'all',       // 'all' | 'business' | 'personal'
        period: 'MONTH',    // 'MONTH' | 'TODAY' | 'WEEK' | 'YEAR' | 'ALL' | 'CUSTOM'
        startDate: '',
        endDate: '',
        trendMonths: 6,     // 6 | 12
        catType: 'expense'  // 'expense' | 'income'
    };

    function esc(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function fmtIDR(v) {
        const n = Math.round(Number(v) || 0);
        const sign = n < 0 ? '-' : '';
        return sign + 'Rp ' + Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    }

    function p2() {
        return global.FrenProPhase2 || null;
    }

    function getFinanceInputs() {
        const mod = p2();
        return {
            accounts: mod ? mod.getAccounts() : [],
            transactions: mod ? mod.getTransactions() : [],
            invoicePayments: mod ? mod.getInvoicePayments() : [],
            legacyIncomes: appBridge && appBridge.getIncomes ? appBridge.getIncomes() : [],
            invoices: appBridge && appBridge.getInvoices ? appBridge.getInvoices() : []
        };
    }

    function getScopeLabel(scope) {
        if (scope === 'business') return 'Bisnis';
        if (scope === 'personal') return 'Personal';
        return 'Semua';
    }

    function getPeriodLabel(period, startDate, endDate) {
        switch (period) {
            case 'TODAY': return 'Hari Ini';
            case 'WEEK': return 'Minggu Ini';
            case 'MONTH': return 'Bulan Ini';
            case 'YEAR': return 'Tahun Ini';
            case 'CUSTOM':
                if (startDate && endDate) return `${startDate} s/d ${endDate}`;
                return 'Rentang Custom';
            default: return 'Semua Periode';
        }
    }

    /* =======================================================================
       BERANDA v2: 4 KPI CLICKABLE, RINGKASAN REKENING & GRAFIK ANALISIS
       ======================================================================= */
    function renderHomeV2Widgets() {
        if (!global.FrenProFinance || !global.FrenProCharts) return;

        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const data = getFinanceInputs();
        const customRange = homeState.period === 'CUSTOM'
            ? { startDate: homeState.startDate, endDate: homeState.endDate }
            : null;

        const summary = global.FrenProFinance.computeFinanceSummary(Object.assign({}, data, {
            period: homeState.period,
            customRange,
            scope: homeState.scope
        }));

        const v = (n) => (hideNom ? 'Rp •••••' : fmtIDR(n));

        // Sync active pills di Beranda v2
        document.querySelectorAll('[data-home-scope]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-home-scope') === homeState.scope);
        });
        document.querySelectorAll('[data-home-period-v2]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-home-period-v2') === homeState.period);
        });
        const customRow = document.getElementById('home-custom-range-row');
        if (customRow) customRow.classList.toggle('hidden', homeState.period !== 'CUSTOM');

        // 4 KPI Cards clickable
        const balEl = document.getElementById('home-kpi-balance');
        const inEl = document.getElementById('home-kpi-cashin');
        const expEl = document.getElementById('home-kpi-expense');
        const recEl = document.getElementById('home-kpi-receivables');
        if (balEl) balEl.textContent = v(summary.totalBalance);
        if (inEl) inEl.textContent = v(summary.totalCashIn);
        if (expEl) expEl.textContent = v(summary.totalExpense);
        if (recEl) recEl.textContent = v(summary.totalReceivables);

        const scopeBadge = document.getElementById('home-v2-scope-caption');
        if (scopeBadge) {
            scopeBadge.textContent = `${getScopeLabel(homeState.scope)} · ${getPeriodLabel(homeState.period, homeState.startDate, homeState.endDate)}`;
        }

        // Ringkasan Rekening Aktif di Beranda
        const accStrip = document.getElementById('home-accounts-strip');
        if (accStrip) {
            const activeAccs = summary.accountBalances.filter((a) => a.isActive);
            if (activeAccs.length === 0) {
                accStrip.innerHTML = `
                    <div class="rounded-[16px] bg-soft px-3.5 py-3 flex items-center justify-between gap-2">
                        <span class="text-[11px] t-muted">Belum ada rekening aktif (${esc(getScopeLabel(homeState.scope))}).</span>
                        <button type="button" data-go-screen="accounts" class="fp-chip-btn text-[10px] shrink-0">+ Tambah</button>
                    </div>
                `;
            } else {
                accStrip.innerHTML = `
                    <div class="flex gap-2 overflow-x-auto no-scrollbar pb-0.5">
                        ${activeAccs.slice(0, 8).map((a) => `
                            <div data-go-screen="accounts" class="rounded-[16px] bg-soft px-3 py-2.5 min-w-[140px] shrink-0 cursor-pointer space-y-1">
                                <div class="flex items-center justify-between gap-1.5">
                                    <span class="text-[11px] font-bold t-primary truncate">${esc(a.name)}</span>
                                    <span class="text-[8.5px] font-bold uppercase px-1.5 py-0.5 rounded-full bg-subtle t-muted shrink-0">${a.workspaceScope === 'personal' ? 'PERS' : 'BISNIS'}</span>
                                </div>
                                <div class="text-[12.5px] font-extrabold ${a.currentBalance < 0 ? 't-red' : 't-primary'} truncate">${v(a.currentBalance)}</div>
                            </div>
                        `).join('')}
                    </div>
                `;
            }
        }

        // Grafik Analisis di Beranda (#home-analysis-card) tersinkron penuh dengan Scope & Periode Beranda!
        const anIn = document.getElementById('home-an-in');
        const anOut = document.getElementById('home-an-out');
        const anNet = document.getElementById('home-an-net');
        if (anIn) anIn.textContent = v(summary.totalCashIn);
        if (anOut) anOut.textContent = v(summary.totalExpense);
        if (anNet) {
            anNet.textContent = hideNom ? 'Rp •••••' : (summary.netCashFlow > 0 ? '+' : '') + fmtIDR(summary.netCashFlow);
            anNet.className = 'text-[11.5px] font-extrabold mt-0.5 truncate ' + (summary.netCashFlow < 0 ? 't-red' : summary.netCashFlow > 0 ? 't-green' : 't-primary');
        }

        document.querySelectorAll('[data-home-chart-mode]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-home-chart-mode') === homeState.chartMode);
        });

        const chartBody = document.getElementById('home-analysis-chart-body');
        if (chartBody) {
            if (homeState.chartMode === 'category') {
                const topCats = summary.topExpenseCategories.length > 0
                    ? summary.topExpenseCategories
                    : summary.topIncomeCategories;
                const sub = summary.topExpenseCategories.length > 0
                    ? `Top Pengeluaran (${getScopeLabel(homeState.scope)})`
                    : `Top Pemasukan (${getScopeLabel(homeState.scope)})`;
                chartBody.innerHTML = `
                    <div class="text-[10.5px] font-semibold t-muted mb-2">${esc(sub)}</div>
                    ${global.FrenProCharts.renderCategoryDonutSVG(topCats, { hideNominal: hideNom })}
                `;
            } else {
                const trends = global.FrenProFinance.computeMonthlyTrends(data.transactions, data.legacyIncomes, {
                    months: 6,
                    scope: homeState.scope
                });
                chartBody.innerHTML = `
                    <div class="flex items-center justify-between gap-2 mb-1">
                        <span class="text-[10.5px] font-semibold t-muted">Tren 6 Bulan · ${esc(getScopeLabel(homeState.scope))}</span>
                        <div class="flex items-center gap-2.5 text-[9.5px] font-semibold t-muted">
                            <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full" style="background: var(--fp-green);"></span>Masuk</span>
                            <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full" style="background: var(--fp-text-primary); opacity: 0.72;"></span>Keluar</span>
                        </div>
                    </div>
                    ${global.FrenProCharts.renderIncomeExpenseBarSVG(trends)}
                `;
            }
        }
    }

    /* =======================================================================
       LAYAR ANALISIS KEUANGAN LENGKAP (#view-analysis)
       ======================================================================= */
    function renderAnalysisScreen() {
        const container = document.getElementById('analysis-preview-body');
        if (!container || !global.FrenProFinance || !global.FrenProCharts) return;

        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const data = getFinanceInputs();
        const customRange = analysisState.period === 'CUSTOM'
            ? { startDate: analysisState.startDate, endDate: analysisState.endDate }
            : null;

        const summary = global.FrenProFinance.computeFinanceSummary(Object.assign({}, data, {
            period: analysisState.period,
            customRange,
            scope: analysisState.scope
        }));

        const trends = global.FrenProFinance.computeMonthlyTrends(data.transactions, data.legacyIncomes, {
            months: analysisState.trendMonths,
            scope: analysisState.scope
        });

        const v = (n) => (hideNom ? 'Rp •••••' : fmtIDR(n));

        // Sync control UI
        document.querySelectorAll('[data-an-scope]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-an-scope') === analysisState.scope);
        });
        const customRow = document.getElementById('an-custom-date-row');
        if (customRow) customRow.classList.toggle('hidden', analysisState.period !== 'CUSTOM');

        // Health badge untuk Rasio Pengeluaran vs Kas Masuk
        const ratio = Number(summary.expenseRatio) || 0;
        const ratioClamped = Math.min(100, Math.max(0, ratio));
        let ratioBadge = ['fp-badge-green', 'SEHAT'];
        let ratioBarColor = 'var(--fp-green)';
        if (ratio > 85) { ratioBadge = ['fp-badge-amber', 'TINGGI']; ratioBarColor = 'var(--fp-red)'; }
        else if (ratio > 60) { ratioBadge = ['fp-badge-amber', 'WASPADA']; ratioBarColor = 'var(--fp-amber-text, #d97706)'; }
        else if (summary.totalCashIn === 0 && summary.totalExpense > 0) { ratioBadge = ['fp-badge-amber', 'DEFISIT']; ratioBarColor = 'var(--fp-red)'; }

        const catList = analysisState.catType === 'income' ? summary.topIncomeCategories : summary.topExpenseCategories;

        // Perbandingan Bisnis vs Personal jika scope = 'all'
        let comparisonHtml = '';
        if (analysisState.scope === 'all') {
            const biz = global.FrenProFinance.computeFinanceSummary(Object.assign({}, data, {
                period: analysisState.period, customRange, scope: 'business'
            }));
            const pers = global.FrenProFinance.computeFinanceSummary(Object.assign({}, data, {
                period: analysisState.period, customRange, scope: 'personal'
            }));
            comparisonHtml = `
                <div class="fp-glass-card p-4 space-y-2.5">
                    <div class="flex items-center justify-between">
                        <span class="fp-font-pixel text-[9.5px] t-muted">PERBANDINGAN BISNIS VS PERSONAL</span>
                        <span class="fp-badge fp-badge-mono">TERPISAH</span>
                    </div>
                    <div class="grid grid-cols-2 gap-2.5">
                        <div class="rounded-[16px] bg-soft p-3 space-y-1.5">
                            <span class="fp-badge fp-badge-mono">BISNIS</span>
                            <div class="text-[10px] t-muted">Saldo Rekening</div>
                            <div class="text-[13px] font-extrabold t-primary truncate">${v(biz.totalBalance)}</div>
                            <div class="text-[10px] t-green">Masuk: ${v(biz.totalCashIn)}</div>
                            <div class="text-[10px] t-red">Keluar: ${v(biz.totalExpense)}</div>
                        </div>
                        <div class="rounded-[16px] bg-soft p-3 space-y-1.5">
                            <span class="fp-badge fp-badge-green">PERSONAL</span>
                            <div class="text-[10px] t-muted">Saldo Rekening</div>
                            <div class="text-[13px] font-extrabold t-primary truncate">${v(pers.totalBalance)}</div>
                            <div class="text-[10px] t-green">Masuk: ${v(pers.totalCashIn)}</div>
                            <div class="text-[10px] t-red">Keluar: ${v(pers.totalExpense)}</div>
                        </div>
                    </div>
                </div>
            `;
        }

        container.innerHTML = `
            <!-- 7 METRIK KEUANGAN TERPISAH -->
            <div class="fp-glass-hero p-4 space-y-3">
                <div class="relative z-10 flex items-center justify-between gap-2">
                    <div>
                        <div class="text-[10px] font-semibold uppercase tracking-wider t-muted">Total Saldo Rekening (${esc(getScopeLabel(analysisState.scope))})</div>
                        <div id="an-m-balance" class="fp-font-display fp-text-gradient text-[24px] leading-tight mt-0.5">${v(summary.totalBalance)}</div>
                    </div>
                    <span class="fp-badge fp-badge-mono shrink-0">${esc(getPeriodLabel(analysisState.period, analysisState.startDate, analysisState.endDate))}</span>
                </div>

                <div class="relative z-10 grid grid-cols-2 gap-2">
                    <div class="rounded-[15px] bg-soft p-2.5">
                        <div class="text-[9.5px] font-semibold t-muted">Omzet Invoice (Tagihan)</div>
                        <div id="an-m-omzet" class="text-[13px] font-extrabold t-primary mt-0.5 truncate">${v(summary.invoiceOmzet)}</div>
                    </div>
                    <div class="rounded-[15px] bg-soft p-2.5">
                        <div class="text-[9.5px] font-semibold t-muted">Invoice Masuk (Kas)</div>
                        <div id="an-m-inv-paid" class="text-[13px] font-extrabold t-green mt-0.5 truncate">${v(summary.invoicePaidCash)}</div>
                    </div>
                    <div class="rounded-[15px] bg-soft p-2.5">
                        <div class="text-[9.5px] font-semibold t-muted">Total Piutang</div>
                        <div id="an-m-receivables" class="text-[13px] font-extrabold t-amber mt-0.5 truncate">${v(summary.totalReceivables)}</div>
                    </div>
                    <div class="rounded-[15px] bg-soft p-2.5">
                        <div class="text-[9.5px] font-semibold t-muted">Pemasukan Non-Invoice</div>
                        <div id="an-m-noninv" class="text-[13px] font-extrabold t-green mt-0.5 truncate">${v(summary.nonInvoiceIncome)}</div>
                    </div>
                    <div class="rounded-[15px] bg-soft p-2.5">
                        <div class="text-[9.5px] font-semibold t-muted">Total Pengeluaran</div>
                        <div id="an-m-expense" class="text-[13px] font-extrabold t-red mt-0.5 truncate">${v(summary.totalExpense)}</div>
                    </div>
                    <div class="rounded-[15px] bg-soft p-2.5">
                        <div class="text-[9.5px] font-semibold t-muted">Arus Kas / Laba Bersih</div>
                        <div id="an-m-net" class="text-[13px] font-extrabold ${summary.netCashFlow < 0 ? 't-red' : summary.netCashFlow > 0 ? 't-green' : 't-primary'} mt-0.5 truncate">${hideNom ? 'Rp •••••' : (summary.netCashFlow > 0 ? '+' : '') + fmtIDR(summary.netCashFlow)}</div>
                    </div>
                </div>

                ${summary.ownerDrawTotal > 0 ? `
                    <div class="relative z-10 rounded-[12px] bg-soft px-3 py-2 text-[10.5px] t-secondary flex items-center justify-between gap-2">
                        <span>Penarikan Pemilik (Prive — bukan beban)</span>
                        <strong class="t-primary">${v(summary.ownerDrawTotal)}</strong>
                    </div>
                ` : ''}
            </div>

            <!-- RASIO PENGELUARAN VS KAS MASUK -->
            <div class="fp-glass-card p-4 space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <span class="fp-font-pixel text-[9.5px] t-muted">RASIO PENGELUARAN / KAS MASUK</span>
                    <div class="flex items-center gap-1.5">
                        <span id="an-m-ratio" class="text-[12px] font-extrabold t-primary">${ratio.toFixed(1)}%</span>
                        <span class="fp-badge ${ratioBadge[0]}">${ratioBadge[1]}</span>
                    </div>
                </div>
                <div class="w-full h-2.5 rounded-full overflow-hidden" style="background: var(--fp-surface-subtle);">
                    <div class="h-full rounded-full transition-all duration-300" style="width: ${ratioClamped.toFixed(1)}%; background: ${ratioBarColor};"></div>
                </div>
                <div class="flex items-center justify-between text-[10px] t-muted">
                    <span>Total Kas Masuk: ${v(summary.totalCashIn)}</span>
                    <span>Total Keluar: ${v(summary.totalExpense)}</span>
                </div>
            </div>

            <!-- GRAFIK TREN BULANAN (6 / 12 BULAN) -->
            <div class="fp-glass-card p-4 space-y-3">
                <div class="flex items-center justify-between gap-2">
                    <span class="fp-font-pixel text-[9.5px] t-muted">TREN ARUS KAS BULANAN</span>
                    <div class="flex items-center p-0.5 rounded-full bg-subtle">
                        <button type="button" class="fp-period-pill ${analysisState.trendMonths === 6 ? 'active' : ''}" data-an-months="6">6 Bln</button>
                        <button type="button" class="fp-period-pill ${analysisState.trendMonths === 12 ? 'active' : ''}" data-an-months="12">12 Bln</button>
                    </div>
                </div>
                ${global.FrenProCharts.renderIncomeExpenseBarSVG(trends)}
                <div class="space-y-1 pt-1 border-t border-soft max-h-[168px] overflow-y-auto no-scrollbar">
                    ${trends.slice().reverse().map((row) => `
                        <div class="flex items-center justify-between text-[10.5px] py-1 px-2 rounded-[10px] bg-soft">
                            <span class="font-bold t-primary w-14">${esc(row.monthKey)}</span>
                            <span class="t-green truncate">+${hideNom ? '••••' : global.FrenProCharts.shortRp(row.income)}</span>
                            <span class="t-red truncate">-${hideNom ? '••••' : global.FrenProCharts.shortRp(row.expense)}</span>
                            <span class="font-bold ${row.net < 0 ? 't-red' : 't-primary'} text-right w-16 truncate">${hideNom ? '••••' : (row.net >= 0 ? '+' : '') + global.FrenProCharts.shortRp(row.net)}</span>
                        </div>
                    `).join('')}
                </div>
            </div>

            <!-- DISTRIBUSI & RANKING KATEGORI -->
            <div class="fp-glass-card p-4 space-y-3">
                <div class="flex items-center justify-between gap-2">
                    <span class="fp-font-pixel text-[9.5px] t-muted">DISTRIBUSI KATEGORI</span>
                    <div class="flex items-center p-0.5 rounded-full bg-subtle">
                        <button type="button" class="fp-period-pill ${analysisState.catType === 'expense' ? 'active' : ''}" data-an-cat-type="expense">Pengeluaran</button>
                        <button type="button" class="fp-period-pill ${analysisState.catType === 'income' ? 'active' : ''}" data-an-cat-type="income">Pemasukan</button>
                    </div>
                </div>
                ${global.FrenProCharts.renderCategoryDonutSVG(catList, { hideNominal: hideNom })}
                ${catList.length > 0 ? `
                    <div class="space-y-1.5 pt-2 border-t border-soft">
                        ${catList.slice(0, 6).map((c) => `
                            <div class="space-y-1">
                                <div class="flex items-center justify-between text-[11px]">
                                    <span class="font-semibold t-primary truncate">${esc(c.name)}</span>
                                    <span class="font-bold t-secondary shrink-0">${v(c.total)} (${Math.round(c.sharePct)}%)</span>
                                </div>
                                <div class="w-full h-1.5 rounded-full overflow-hidden" style="background: var(--fp-surface-subtle);">
                                    <div class="h-full rounded-full" style="width: ${Math.min(100, c.sharePct).toFixed(1)}%; background: var(--fp-text-primary); opacity: 0.78;"></div>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                ` : ''}
            </div>

            ${comparisonHtml}
        `;
    }

    /* =======================================================================
       INIT & EVENT BINDING
       ======================================================================= */
    function init(bridge) {
        appBridge = bridge;

        // Scope switcher di Beranda v2
        document.querySelectorAll('[data-home-scope]').forEach((btn) => {
            btn.addEventListener('click', () => {
                homeState.scope = btn.getAttribute('data-home-scope');
                renderHomeV2Widgets();
            });
        });

        // Extended Period switcher di Beranda v2
        document.querySelectorAll('[data-home-period-v2]').forEach((btn) => {
            btn.addEventListener('click', () => {
                homeState.period = btn.getAttribute('data-home-period-v2');
                if (appBridge && appBridge.setHomePeriod && (homeState.period === 'ALL' || homeState.period === 'MONTH')) {
                    appBridge.setHomePeriod(homeState.period);
                }
                renderHomeV2Widgets();
            });
        });

        const bindInput = (id, ev, fn) => {
            const el = document.getElementById(id);
            if (el) el.addEventListener(ev, fn);
        };
        bindInput('home-custom-start', 'change', (e) => { homeState.startDate = e.target.value; renderHomeV2Widgets(); });
        bindInput('home-custom-end', 'change', (e) => { homeState.endDate = e.target.value; renderHomeV2Widgets(); });

        // Sinkron dengan tombol chart mode Beranda
        document.querySelectorAll('[data-home-chart-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                homeState.chartMode = btn.getAttribute('data-home-chart-mode');
                renderHomeV2Widgets();
            });
        });

        // Delegasi klik [data-go-screen] pada #home-accounts-strip & KPI cards
        const homeEl = document.getElementById('view-home');
        if (homeEl) {
            homeEl.addEventListener('click', (e) => {
                const target = e.target.closest('[data-home-nav]');
                if (!target || !appBridge || !appBridge.switchScreen) return;
                const dest = target.getAttribute('data-home-nav');
                const sub = target.getAttribute('data-home-sub') || '';
                appBridge.switchScreen(dest, sub || undefined);
            });
        }
        const stripEl = document.getElementById('home-accounts-strip');
        if (stripEl) {
            stripEl.addEventListener('click', (e) => {
                const go = e.target.closest('[data-go-screen]');
                if (go && appBridge && appBridge.switchScreen) {
                    appBridge.switchScreen(go.getAttribute('data-go-screen'));
                }
            });
        }

        // Kontrol Filter di #view-analysis
        document.querySelectorAll('[data-an-scope]').forEach((btn) => {
            btn.addEventListener('click', () => {
                analysisState.scope = btn.getAttribute('data-an-scope');
                renderAnalysisScreen();
            });
        });
        bindInput('an-filter-period', 'change', (e) => {
            analysisState.period = e.target.value;
            renderAnalysisScreen();
        });
        bindInput('an-custom-start', 'change', (e) => { analysisState.startDate = e.target.value; renderAnalysisScreen(); });
        bindInput('an-custom-end', 'change', (e) => { analysisState.endDate = e.target.value; renderAnalysisScreen(); });

        // Delegasi tombol dinamis di dalam #analysis-preview-body (6/12 bln, Pengeluaran/Pemasukan)
        const anBody = document.getElementById('analysis-preview-body');
        if (anBody) {
            anBody.addEventListener('click', (e) => {
                const mBtn = e.target.closest('[data-an-months]');
                if (mBtn) {
                    analysisState.trendMonths = Number(mBtn.getAttribute('data-an-months')) || 6;
                    renderAnalysisScreen();
                    return;
                }
                const cBtn = e.target.closest('[data-an-cat-type]');
                if (cBtn) {
                    analysisState.catType = cBtn.getAttribute('data-an-cat-type') === 'income' ? 'income' : 'expense';
                    renderAnalysisScreen();
                }
            });
        }

        renderHomeV2Widgets();
        renderAnalysisScreen();
    }

    global.FrenProPhase5 = {
        init,
        renderHomeV2Widgets,
        renderAnalysisScreen,
        setHomePeriodExternal: (p) => {
            homeState.period = p || 'ALL';
            renderHomeV2Widgets();
        },
        getHomeState: () => Object.assign({}, homeState),
        getAnalysisState: () => Object.assign({}, analysisState)
    };
})(typeof window !== 'undefined' ? window : globalThis);
