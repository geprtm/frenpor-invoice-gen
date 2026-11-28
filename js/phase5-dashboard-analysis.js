/* ============================================================================
   FREN PRO — ANALISIS OMSET & PEMASUKAN (js/phase5-dashboard-analysis.js)
   - Fokus 100% pada pelacakan Omset Invoice, Pembayaran Invoice, & Pemasukan
   - Tanpa pengeluaran, rekening/saldo, atau anggaran
   ============================================================================ */
(function (global) {
    'use strict';

    let appBridge = null;

    let homeState = {
        period: 'ALL',      // 'ALL' | 'MONTH'
        chartMode: 'trend'  // 'trend' | 'category'
    };

    let analysisState = {
        period: 'MONTH',    // 'MONTH' | 'TODAY' | 'WEEK' | 'YEAR' | 'ALL' | 'CUSTOM'
        startDate: '',
        endDate: '',
        trendMonths: 6      // 6 | 12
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

    function haptic(style) {
        if (typeof global.__fpHaptic === 'function') global.__fpHaptic(style || 'selection');
    }

    function p2() {
        return global.FrenProPhase2 || null;
    }

    function getInputs() {
        const mod = p2();
        return {
            invoices: appBridge && appBridge.getInvoices ? appBridge.getInvoices() : [],
            incomes: appBridge && appBridge.getIncomes ? appBridge.getIncomes() : [],
            invoicePayments: mod ? mod.getInvoicePayments() : []
        };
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

    /**
     * Hitung ringkasan khusus Omset & Pemasukan berdasarkan periode.
     */
    function computeRevenueSummary(period, customRange) {
        const fin = global.FrenProFinance;
        const { invoices, incomes, invoicePayments } = getInputs();
        const now = new Date();
        const todayISO = fin.formatDateISO(now);
        const range = fin.resolveDateRange(period, customRange, now);

        // 1. Invoice non-void terfilter periode
        const allEnriched = fin.computeInvoiceMetrics(invoices, invoicePayments, todayISO);
        const activeInvoices = allEnriched.filter((inv) => !inv.isVoid);
        const periodInvoices = activeInvoices.filter((inv) => fin.inMonthRange(inv.reportMonth, range));

        const invoiceOmzet = fin.roundMoney(periodInvoices.reduce((s, inv) => s + inv.grandTotal, 0));
        const invoicePaid = fin.roundMoney(periodInvoices.reduce((s, inv) => s + inv.paidTotal, 0));
        const invoiceReceivables = fin.roundMoney(periodInvoices.reduce((s, inv) => s + inv.remaining, 0));
        const totalAllReceivables = fin.roundMoney(activeInvoices.reduce((s, inv) => s + inv.remaining, 0));
        const paidCount = periodInvoices.filter((inv) => inv.status === 'paid').length;
        const partialCount = periodInvoices.filter((inv) => inv.status === 'partial').length;
        const unpaidCount = periodInvoices.filter((inv) => inv.status === 'unpaid' || inv.status === 'overdue').length;

        // 2. Pemasukan manual (Input Pemasukan) terfilter periode
        const periodIncomes = (incomes || []).filter((inc) => {
            if (!inc) return false;
            const d = fin.isValidISODate(inc.date)
                ? inc.date
                : fin.formatDateISO(inc.createdAt ? new Date(inc.createdAt) : now);
            return fin.inDateRange(d, range);
        });
        const manualIncome = fin.roundMoney(periodIncomes.reduce((s, inc) => s + fin.toNum(inc.amount), 0));

        // 3. Gabungan Total Omset & Kas Sudah Masuk
        const totalOmset = fin.roundMoney(invoiceOmzet + manualIncome);
        const totalReceived = fin.roundMoney(invoicePaid + manualIncome);
        const collectionPct = invoiceOmzet > 0 ? fin.roundMoney((invoicePaid / invoiceOmzet) * 100) : 0;

        // 4. Distribusi sumber omset (Omset Invoice + Kategori Pemasukan)
        const sourceMap = new Map();
        if (invoiceOmzet > 0) {
            sourceMap.set('Omset Invoice', invoiceOmzet);
        }
        periodIncomes.forEach((inc) => {
            const cat = (inc.category || 'Lainnya').trim() || 'Lainnya';
            sourceMap.set(cat, fin.roundMoney((sourceMap.get(cat) || 0) + fin.toNum(inc.amount)));
        });

        const sources = Array.from(sourceMap.entries())
            .map(([name, total]) => ({
                name,
                total,
                sharePct: totalOmset > 0 ? fin.roundMoney((total / totalOmset) * 100) : 0
            }))
            .sort((a, b) => b.total - a.total);

        return {
            period,
            range,
            invoiceOmzet,
            invoicePaid,
            invoiceReceivables,
            totalAllReceivables,
            manualIncome,
            totalOmset,
            totalReceived,
            collectionPct,
            invoiceCount: periodInvoices.length,
            incomeCount: periodIncomes.length,
            paidCount,
            partialCount,
            unpaidCount,
            sources
        };
    }

    /**
     * Hitung tren Omset bulanan N bulan terakhir (Omset Invoice + Pemasukan Lain).
     */
    function computeRevenueMonthlyTrends(monthsCount) {
        const fin = global.FrenProFinance;
        const { invoices, incomes, invoicePayments } = getInputs();
        const count = Math.max(1, Math.min(24, Number(monthsCount) || 6));
        const now = new Date();
        const todayISO = fin.formatDateISO(now);

        const buckets = [];
        const bucketMap = new Map();
        for (let i = count - 1; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            const row = { monthKey: key, invoiceOmzet: 0, manualIncome: 0, totalOmset: 0 };
            buckets.push(row);
            bucketMap.set(key, row);
        }

        const enriched = fin.computeInvoiceMetrics(invoices, invoicePayments, todayISO);
        enriched.forEach((inv) => {
            if (inv.isVoid) return;
            const mk = inv.reportMonth || '';
            if (!bucketMap.has(mk)) return;
            const b = bucketMap.get(mk);
            b.invoiceOmzet = fin.roundMoney(b.invoiceOmzet + inv.grandTotal);
            b.totalOmset = fin.roundMoney(b.invoiceOmzet + b.manualIncome);
        });

        (incomes || []).forEach((inc) => {
            if (!inc) return;
            const mk = inc.monthKey || String(inc.date || '').slice(0, 7);
            if (!bucketMap.has(mk)) return;
            const b = bucketMap.get(mk);
            b.manualIncome = fin.roundMoney(b.manualIncome + fin.toNum(inc.amount));
            b.totalOmset = fin.roundMoney(b.invoiceOmzet + b.manualIncome);
        });

        return buckets;
    }

    /* =======================================================================
       KARTU GRAFIK ANALISIS OMSET DI BERANDA (#home-analysis-card)
       ======================================================================= */
    function renderHomeV2Widgets() {
        if (!global.FrenProFinance || !global.FrenProCharts) return;

        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const summary = computeRevenueSummary(homeState.period, null);
        const v = (n) => (hideNom ? 'Rp •••••' : fmtIDR(n));

        const anTotal = document.getElementById('home-an-in');
        const anPaid = document.getElementById('home-an-paid');
        const anRec = document.getElementById('home-an-rec');
        if (anTotal) anTotal.textContent = v(summary.totalOmset);
        if (anPaid) anPaid.textContent = v(summary.totalReceived);
        if (anRec) anRec.textContent = v(summary.invoiceReceivables);

        document.querySelectorAll('[data-home-chart-mode]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-home-chart-mode') === homeState.chartMode);
        });

        const chartBody = document.getElementById('home-analysis-chart-body');
        if (chartBody) {
            if (homeState.chartMode === 'category') {
                chartBody.innerHTML = `
                    <div class="text-[10.5px] font-semibold t-muted mb-2">Sumber Omset (${esc(getPeriodLabel(homeState.period))})</div>
                    ${global.FrenProCharts.renderCategoryDonutSVG(summary.sources, { hideNominal: hideNom })}
                `;
            } else {
                const trends = computeRevenueMonthlyTrends(6);
                chartBody.innerHTML = `
                    <div class="flex items-center justify-between gap-2 mb-1">
                        <span class="text-[10.5px] font-semibold t-muted">Tren Omset 6 Bulan</span>
                        <div class="flex items-center gap-2.5 text-[9.5px] font-semibold t-muted">
                            <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full" style="background: var(--fp-text-primary); opacity: 0.85;"></span>Invoice</span>
                            <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full" style="background: var(--fp-green);"></span>Pemasukan</span>
                        </div>
                    </div>
                    ${global.FrenProCharts.renderRevenueBarSVG(trends, { hideNominal: hideNom })}
                `;
            }
        }
    }

    /* =======================================================================
       LAYAR ANALISIS OMSET LENGKAP (#view-analysis)
       ======================================================================= */
    function renderAnalysisScreen() {
        const container = document.getElementById('analysis-preview-body');
        if (!container || !global.FrenProFinance || !global.FrenProCharts) return;

        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const customRange = analysisState.period === 'CUSTOM'
            ? { startDate: analysisState.startDate, endDate: analysisState.endDate }
            : null;

        const summary = computeRevenueSummary(analysisState.period, customRange);
        const trends = computeRevenueMonthlyTrends(analysisState.trendMonths);
        const v = (n) => (hideNom ? 'Rp •••••' : fmtIDR(n));

        const customRow = document.getElementById('an-custom-date-row');
        if (customRow) customRow.classList.toggle('hidden', analysisState.period !== 'CUSTOM');

        const collPct = Math.min(100, Math.max(0, Number(summary.collectionPct) || 0));
        let collBadge = ['fp-badge-mono', 'BELUM ADA'];
        if (summary.invoiceOmzet > 0) {
            if (collPct >= 100) collBadge = ['fp-badge-green', 'LUNAS 100%'];
            else if (collPct >= 60) collBadge = ['fp-badge-green', 'LANCAR'];
            else collBadge = ['fp-badge-amber', 'MENUNGGU'];
        }

        const totalMonthsWithRev = trends.filter((r) => r.totalOmset > 0).length;
        const avgMonthlyOmset = totalMonthsWithRev > 0
            ? Math.round(trends.reduce((s, r) => s + r.totalOmset, 0) / totalMonthsWithRev)
            : 0;

        container.innerHTML = `
            <!-- HERO TOTAL OMSET PERIODE -->
            <div class="fp-glass-hero p-4 space-y-3.5">
                <div class="relative z-10 flex items-start justify-between gap-2">
                    <div class="min-w-0">
                        <div class="text-[10px] font-semibold uppercase tracking-wider t-muted">Total Omset</div>
                        <div id="an-m-total-omset" class="fp-font-display fp-text-gradient text-[25px] leading-tight mt-0.5 break-words">${v(summary.totalOmset)}</div>
                        <div class="text-[10.5px] t-muted mt-1">${summary.invoiceCount} Invoice · ${summary.incomeCount} Pemasukan Lain</div>
                    </div>
                    <span class="fp-badge fp-badge-green shrink-0">${esc(getPeriodLabel(analysisState.period, analysisState.startDate, analysisState.endDate))}</span>
                </div>

                <div class="relative z-10 grid grid-cols-2 gap-2">
                    <div class="rounded-[15px] bg-soft p-2.5">
                        <div class="text-[9.5px] font-semibold t-muted">Omset Invoice</div>
                        <div id="an-m-omzet" class="text-[13px] font-extrabold t-primary mt-0.5 truncate">${v(summary.invoiceOmzet)}</div>
                    </div>
                    <div class="rounded-[15px] bg-soft p-2.5">
                        <div class="text-[9.5px] font-semibold t-muted">Pemasukan Lain</div>
                        <div id="an-m-noninv" class="text-[13px] font-extrabold t-green mt-0.5 truncate">${v(summary.manualIncome)}</div>
                    </div>
                    <div class="rounded-[15px] bg-soft p-2.5">
                        <div class="text-[9.5px] font-semibold t-muted">Invoice Terbayar</div>
                        <div id="an-m-inv-paid" class="text-[13px] font-extrabold t-green mt-0.5 truncate">${v(summary.invoicePaid)}</div>
                    </div>
                    <div class="rounded-[15px] bg-soft p-2.5">
                        <div class="text-[9.5px] font-semibold t-muted">Sisa Piutang</div>
                        <div id="an-m-receivables" class="text-[13px] font-extrabold t-amber mt-0.5 truncate">${v(summary.invoiceReceivables)}</div>
                    </div>
                </div>
            </div>

            <!-- RASIO PELUNASAN INVOICE -->
            <div class="fp-glass-card p-4 space-y-2.5">
                <div class="flex items-center justify-between gap-2">
                    <span class="fp-font-pixel text-[9.5px] t-muted">PROGRES PELUNASAN INVOICE</span>
                    <div class="flex items-center gap-1.5">
                        <span class="text-[12px] font-extrabold t-primary">${collPct.toFixed(0)}%</span>
                        <span class="fp-badge ${collBadge[0]}">${collBadge[1]}</span>
                    </div>
                </div>
                <div class="w-full h-2.5 rounded-full overflow-hidden" style="background: var(--fp-surface-subtle);">
                    <div class="h-full rounded-full transition-all duration-300" style="width: ${collPct.toFixed(1)}%; background: var(--fp-green);"></div>
                </div>
                <div class="flex items-center justify-between text-[10px] t-muted">
                    <span>Lunas: <strong class="t-green">${summary.paidCount}</strong> · Sebagian: <strong class="t-amber">${summary.partialCount}</strong></span>
                    <span>Belum Bayar: <strong class="t-primary">${summary.unpaidCount}</strong></span>
                </div>
            </div>

            <!-- GRAFIK TREN OMSET BULANAN (6 / 12 BULAN) -->
            <div class="fp-glass-card p-4 space-y-3">
                <div class="flex items-center justify-between gap-2">
                    <div>
                        <span class="fp-font-pixel text-[9.5px] t-muted">TREN OMSET BULANAN</span>
                        <div class="text-[10.5px] t-muted mt-0.5">Rata-rata: <strong class="t-primary">${v(avgMonthlyOmset)}</strong>/bln</div>
                    </div>
                    <div class="flex items-center p-0.5 rounded-full bg-subtle shrink-0">
                        <button type="button" class="fp-period-pill ${analysisState.trendMonths === 6 ? 'active' : ''}" data-an-months="6">6 Bln</button>
                        <button type="button" class="fp-period-pill ${analysisState.trendMonths === 12 ? 'active' : ''}" data-an-months="12">12 Bln</button>
                    </div>
                </div>

                <div class="flex items-center gap-3 text-[9.5px] font-semibold t-muted">
                    <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full" style="background: var(--fp-text-primary); opacity: 0.85;"></span>Omset Invoice</span>
                    <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full" style="background: var(--fp-green);"></span>Pemasukan Lain</span>
                </div>

                ${global.FrenProCharts.renderRevenueBarSVG(trends, { hideNominal: hideNom })}

                <div class="space-y-1 pt-1.5 border-t border-soft max-h-[176px] overflow-y-auto no-scrollbar">
                    ${trends.slice().reverse().map((row) => `
                        <div class="flex items-center justify-between text-[10.5px] py-1.5 px-2.5 rounded-[10px] bg-soft gap-2">
                            <span class="font-bold t-primary w-14 shrink-0">${esc(row.monthKey)}</span>
                            <span class="t-secondary truncate">Inv: ${hideNom ? '••••' : global.FrenProCharts.shortRp(row.invoiceOmzet)}</span>
                            <span class="t-green truncate">Lain: ${hideNom ? '••••' : global.FrenProCharts.shortRp(row.manualIncome)}</span>
                            <span class="font-extrabold t-primary text-right shrink-0">${hideNom ? '••••' : global.FrenProCharts.shortRp(row.totalOmset)}</span>
                        </div>
                    `).join('')}
                </div>
            </div>

            <!-- DISTRIBUSI SUMBER OMSET & KATEGORI PEMASUKAN -->
            <div class="fp-glass-card p-4 space-y-3">
                <div class="flex items-center justify-between gap-2">
                    <span class="fp-font-pixel text-[9.5px] t-muted">SUMBER OMSET &amp; PEMASUKAN</span>
                    <span class="fp-badge fp-badge-green">OMSET</span>
                </div>
                ${global.FrenProCharts.renderCategoryDonutSVG(summary.sources, { hideNominal: hideNom })}
                ${summary.sources.length > 0 ? `
                    <div class="space-y-2 pt-2 border-t border-soft">
                        ${summary.sources.slice(0, 6).map((c) => `
                            <div class="space-y-1">
                                <div class="flex items-center justify-between text-[11px]">
                                    <span class="font-semibold t-primary truncate">${esc(c.name)}</span>
                                    <span class="font-bold t-secondary shrink-0">${v(c.total)} (${Math.round(c.sharePct)}%)</span>
                                </div>
                                <div class="w-full h-1.5 rounded-full overflow-hidden" style="background: var(--fp-surface-subtle);">
                                    <div class="h-full rounded-full" style="width: ${Math.min(100, c.sharePct).toFixed(1)}%; background: ${c.name === 'Omset Invoice' ? 'var(--fp-text-primary)' : 'var(--fp-green)'}; opacity: 0.85;"></div>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                ` : ''}
            </div>
        `;
    }

    /* =======================================================================
       INIT & EVENT BINDING
       ======================================================================= */
    function init(bridge) {
        appBridge = bridge;

        const bindInput = (id, ev, fn) => {
            const el = document.getElementById(id);
            if (el) el.addEventListener(ev, fn);
        };

        document.querySelectorAll('[data-home-chart-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                homeState.chartMode = btn.getAttribute('data-home-chart-mode');
                haptic('selection');
                renderHomeV2Widgets();
            });
        });

        const openAnBtn = document.getElementById('btn-home-open-analysis');
        if (openAnBtn) {
            openAnBtn.addEventListener('click', () => {
                if (appBridge && appBridge.switchScreen) appBridge.switchScreen('analysis');
            });
        }

        bindInput('an-filter-period', 'change', (e) => {
            analysisState.period = e.target.value;
            haptic('selection');
            renderAnalysisScreen();
        });
        bindInput('an-custom-start', 'change', (e) => { analysisState.startDate = e.target.value; renderAnalysisScreen(); });
        bindInput('an-custom-end', 'change', (e) => { analysisState.endDate = e.target.value; renderAnalysisScreen(); });

        const anBody = document.getElementById('analysis-preview-body');
        if (anBody) {
            anBody.addEventListener('click', (e) => {
                const mBtn = e.target.closest('[data-an-months]');
                if (mBtn) {
                    analysisState.trendMonths = Number(mBtn.getAttribute('data-an-months')) || 6;
                    haptic('selection');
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
