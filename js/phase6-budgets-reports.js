/* ============================================================================
   FREN PRO — PHASE 6: ANGGARAN (BUDGET) BULANAN, 9 LAPORAN KEUANGAN & BACKUP v2
   (js/phase6-budgets-reports.js)
   - Anggaran bulanan per kategori / keseluruhan + alert 50% / 80% / 100% / >100%
   - 9 Jenis Laporan Lengkap: Ringkasan, Arus Kas, Laba Rugi, Pemasukan,
     Pengeluaran, Saldo & Mutasi Rekening, Invoice & Piutang, Realisasi Anggaran,
     Rekap per Kategori
   - Export PDF A4 (putih-hitam bersih), Export CSV UTF-8 BOM, & Backup/Restore JSON v1 + v2
   ============================================================================ */
(function (global) {
    'use strict';

    let appBridge = null; // { getSupabase, getUser, getActorName, getHideNominal, getInvoices, getIncomes, importLegacyBundle, shareOrDownload, triggerNativePrint, showToast, renderAll }

    let budgetState = {
        monthKey: '',
        scope: 'all' // 'all' | 'business' | 'personal'
    };
    let editingBudgetId = '';

    let reportState = {
        type: 'summary',   // summary | cashflow | pnl | income | expense | accounts | invoices | budgets | category
        scope: 'all',      // all | business | personal
        period: 'MONTH',   // MONTH | TODAY | WEEK | YEAR | ALL | CUSTOM
        startDate: '',
        endDate: ''
    };

    const REPORT_TYPES = [
        { key: 'summary', title: '1. Ringkasan Keuangan Eksekutif' },
        { key: 'cashflow', title: '2. Laporan Arus Kas (Cash Flow)' },
        { key: 'pnl', title: '3. Laporan Laba Rugi (Profit & Loss)' },
        { key: 'income', title: '4. Laporan Pemasukan' },
        { key: 'expense', title: '5. Laporan Pengeluaran' },
        { key: 'accounts', title: '6. Laporan Saldo & Mutasi Rekening' },
        { key: 'invoices', title: '7. Laporan Invoice & Piutang' },
        { key: 'budgets', title: '8. Laporan Realisasi Anggaran' },
        { key: 'category', title: '9. Laporan Rekap per Kategori' }
    ];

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

    function currentMonthKey() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    }

    function genId(prefix) {
        return (prefix || 'bdg_') + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    function p2() {
        return global.FrenProPhase2 || null;
    }

    function getSyncManager() {
        const mod = p2();
        return mod && typeof mod.getSyncManager === 'function' ? mod.getSyncManager() : null;
    }

    function canManageBudgets() {
        const sm = getSyncManager();
        if (!sm || !sm.getWorkspace()) return true;
        return sm.canManage();
    }

    function getScopeLabel(scope) {
        if (scope === 'business') return 'Bisnis';
        if (scope === 'personal') return 'Personal';
        return 'Semua';
    }

    function getAlertBadge(level) {
        switch (level) {
            case 'over': return { label: 'MELEBIHI >100%', cls: 'fp-badge-amber', isRed: true };
            case 'reached': return { label: 'TERCAPAI 100%', cls: 'fp-badge-amber', isRed: false };
            case 'warning': return { label: 'WASPADA 80%+', cls: 'fp-badge-amber', isRed: false };
            case 'progress': return { label: '50%+ TERPAKAI', cls: 'fp-badge-green', isRed: false };
            default: return { label: 'AMAN', cls: 'fp-badge-mono', isRed: false };
        }
    }

    /* =======================================================================
       1. ANGGARAN (BUDGET) BULANAN (#view-budgets)
       ======================================================================= */
    function renderBudgetsScreen() {
        const mod = p2();
        if (!mod || !global.FrenProFinance || !global.FrenProCharts) return;

        if (!budgetState.monthKey) budgetState.monthKey = currentMonthKey();
        const monthInput = document.getElementById('budget-month-input');
        if (monthInput && monthInput.value !== budgetState.monthKey) {
            monthInput.value = budgetState.monthKey;
        }

        document.querySelectorAll('[data-bdg-scope]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-bdg-scope') === budgetState.scope);
        });

        const addBtn = document.getElementById('btn-open-add-budget');
        if (addBtn) addBtn.classList.toggle('hidden', !canManageBudgets());

        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const v = (n) => (hideNom ? 'Rp •••••' : fmtIDR(n));

        const allUsage = global.FrenProFinance.computeBudgetUsage(
            mod.getBudgets(),
            mod.getTransactions(),
            budgetState.monthKey
        );
        const filtered = budgetState.scope === 'all'
            ? allUsage
            : allUsage.filter((u) => u.workspaceScope === 'all' || u.workspaceScope === budgetState.scope);

        const totalLimit = filtered.reduce((s, u) => s + u.limitAmount, 0);
        const totalSpent = filtered.reduce((s, u) => s + u.spentAmount, 0);
        const totalRem = totalLimit - totalSpent;
        const alertItems = filtered.filter((u) => u.alertLevel === 'warning' || u.alertLevel === 'reached' || u.alertLevel === 'over');

        const limEl = document.getElementById('bdg-total-limit');
        const spEl = document.getElementById('bdg-total-spent');
        const remEl = document.getElementById('bdg-total-remaining');
        const cntEl = document.getElementById('bdg-count-badge');
        if (limEl) limEl.textContent = v(totalLimit);
        if (spEl) spEl.textContent = v(totalSpent);
        if (remEl) {
            remEl.textContent = v(totalRem);
            remEl.className = 'text-[12.5px] font-extrabold mt-0.5 truncate ' + (totalRem < 0 ? 't-red' : 't-green');
        }
        if (cntEl) cntEl.textContent = `${filtered.length} ANGGARAN`;

        const alertBanner = document.getElementById('budget-alerts-banner');
        if (alertBanner) {
            if (alertItems.length > 0) {
                const overCount = alertItems.filter((u) => u.alertLevel === 'over').length;
                alertBanner.textContent = overCount > 0
                    ? `Peringatan: ${overCount} anggaran melebihi batas (>100%) dan ${alertItems.length - overCount} mendekati batas bulan ini.`
                    : `Perhatian: ${alertItems.length} anggaran telah mencapai ≥ 80% batas bulan ini.`;
                alertBanner.classList.remove('hidden');
            } else {
                alertBanner.classList.add('hidden');
            }
        }

        const listEl = document.getElementById('budgets-list');
        if (!listEl) return;

        if (filtered.length === 0) {
            listEl.innerHTML = `
                <div class="fp-glass-card text-center py-8 px-5 space-y-2">
                    <div class="text-[13px] font-bold t-primary">Belum Ada Anggaran Bulan Ini</div>
                    <p class="text-[11.5px] t-muted leading-relaxed">
                        Tetapkan batas pengeluaran bulanan per kategori untuk memantau peringatan otomatis di 50%, 80%, 100%, dan &gt;100%.
                    </p>
                </div>
            `;
            return;
        }

        const canEdit = canManageBudgets();
        listEl.innerHTML = filtered.map((u) => {
            const badge = getAlertBadge(u.alertLevel);
            return `
                <div class="fp-glass-card p-3.5 space-y-2.5">
                    <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-1.5 flex-wrap">
                                <span class="text-[13px] font-bold t-primary truncate">${esc(u.categoryName)}</span>
                                <span class="fp-badge ${badge.cls}">${esc(badge.label)}</span>
                                <span class="fp-badge fp-badge-mono">${esc(getScopeLabel(u.workspaceScope).toUpperCase())}</span>
                            </div>
                            <div class="text-[11px] t-muted mt-1">
                                Terpakai <strong class="${badge.isRed ? 't-red' : 't-primary'}">${v(u.spentAmount)}</strong> dari ${v(u.limitAmount)}
                                (${u.pct.toFixed(1)}%)
                            </div>
                        </div>
                        <div class="text-right shrink-0">
                            <div class="text-[11.5px] font-extrabold ${u.overAmount > 0 ? 't-red' : 't-green'}">
                                ${u.overAmount > 0 ? 'Lebih ' + v(u.overAmount) : 'Sisa ' + v(u.remainingAmount)}
                            </div>
                        </div>
                    </div>
                    ${global.FrenProCharts.renderBudgetBarHTML(u)}
                    ${canEdit ? `
                        <div class="flex items-center justify-end gap-1.5 pt-1 border-t border-soft">
                            <button type="button" data-bdg-edit="${esc(u.id)}" class="fp-chip-btn">Edit</button>
                            <button type="button" data-bdg-del="${esc(u.id)}" class="fp-chip-danger">Hapus</button>
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');
    }

    function openBudgetFormModal(budgetId) {
        if (!canManageBudgets()) {
            appBridge.showToast('Hanya Owner dan Admin yang dapat mengelola anggaran');
            return;
        }
        const mod = p2();
        if (!mod) return;
        editingBudgetId = budgetId || '';
        const existing = editingBudgetId ? mod.getBudgets().find((b) => b.id === editingBudgetId) : null;

        document.getElementById('budget-modal-title').textContent = existing ? 'Edit Anggaran Bulanan' : 'Tambah Anggaran Bulanan';
        document.getElementById('bdg-input-month').value = existing ? existing.monthKey : (budgetState.monthKey || currentMonthKey());
        document.getElementById('bdg-input-scope').value = existing ? (existing.workspaceScope || 'all') : 'all';
        document.getElementById('bdg-input-limit').value = existing ? String(existing.limitAmount) : '';
        document.getElementById('bdg-input-note').value = existing ? (existing.note || '') : '';

        const expCats = mod.getCategories().filter((c) => c.type === 'expense' && c.isActive !== false);
        const catSel = document.getElementById('bdg-input-category');
        catSel.innerHTML = '<option value="" data-cat-id="">Semua Kategori Pengeluaran (Total)</option>' +
            expCats.map((c) => `<option value="${esc(c.name)}" data-cat-id="${esc(c.id)}">${esc(c.name)}</option>`).join('');
        if (existing && existing.categoryName) {
            if (!expCats.some((c) => c.name === existing.categoryName)) {
                catSel.innerHTML += `<option value="${esc(existing.categoryName)}" data-cat-id="${esc(existing.categoryId || '')}">${esc(existing.categoryName)}</option>`;
            }
            catSel.value = existing.categoryName;
        } else {
            catSel.value = '';
        }

        document.getElementById('budget-form-modal').classList.remove('hidden');
    }

    async function submitBudgetForm(e) {
        e.preventDefault();
        const mod = p2();
        const sm = getSyncManager();
        if (!mod) return;

        const monthKey = document.getElementById('bdg-input-month').value || currentMonthKey();
        const workspaceScope = document.getElementById('bdg-input-scope').value || 'all';
        const limitAmount = Number(document.getElementById('bdg-input-limit').value) || 0;
        const note = document.getElementById('bdg-input-note').value.trim();
        const catSel = document.getElementById('bdg-input-category');
        const categoryName = catSel ? (catSel.value || '') : '';
        const opt = catSel && catSel.selectedIndex >= 0 ? catSel.options[catSel.selectedIndex] : null;
        const categoryId = opt ? (opt.getAttribute('data-cat-id') || null) : null;

        if (limitAmount <= 0) { appBridge.showToast('Nominal batas anggaran harus lebih dari 0'); return; }

        const ws = sm ? sm.getWorkspace() : null;
        const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
        const actor = appBridge && appBridge.getActorName ? appBridge.getActorName() : '';

        if (editingBudgetId) {
            const prev = mod.getBudgets().find((b) => b.id === editingBudgetId);
            if (!prev) return;
            const baseVersion = Number(prev.version) || 1;
            const updated = Object.assign({}, prev, {
                monthKey, categoryId: categoryId || null, categoryName, workspaceScope,
                limitAmount, note, version: baseVersion + 1
            });
            mod.upsertLocalBudget(updated);
            if (sm && ws && user) {
                sm.enqueue({
                    table: 'budgets', recordId: prev.id, op: 'update', baseVersion,
                    payload: {
                        month_key: monthKey, category_id: updated.categoryId, category_name: categoryName,
                        workspace_scope: workspaceScope, limit_amount: limitAmount, note,
                        updated_by_name: actor, version: baseVersion
                    }
                });
                await sm.flushQueue(appBridge.getSupabase());
            }
            appBridge.showToast('Anggaran diperbarui');
        } else {
            const rec = {
                id: genId('bdg_'),
                workspaceId: ws ? ws.id : 'local',
                monthKey,
                categoryId: categoryId || null,
                categoryName,
                workspaceScope,
                limitAmount,
                note,
                isActive: true,
                version: 1
            };
            mod.upsertLocalBudget(rec);
            if (sm && ws && user) {
                sm.enqueue({
                    table: 'budgets', recordId: rec.id, op: 'insert',
                    payload: {
                        id: rec.id, workspace_id: ws.id, month_key: monthKey,
                        category_id: rec.categoryId, category_name: categoryName,
                        workspace_scope: workspaceScope, limit_amount: limitAmount,
                        note, is_active: true, created_by_name: actor, updated_by_name: actor
                    }
                });
                await sm.flushQueue(appBridge.getSupabase());
            }
            appBridge.showToast('Anggaran bulanan ditambahkan');
        }

        editingBudgetId = '';
        budgetState.monthKey = monthKey;
        document.getElementById('budget-form-modal').classList.add('hidden');
        renderBudgetsScreen();
    }

    async function deleteBudgetById(budgetId) {
        const mod = p2();
        const sm = getSyncManager();
        if (!mod || !canManageBudgets()) return;
        const b = mod.getBudgets().find((x) => x.id === budgetId);
        if (!b) return;
        if (!confirm(`Hapus anggaran "${b.categoryName || 'Semua Kategori'}" (${b.monthKey})?`)) return;

        mod.deleteLocalBudget(budgetId);
        const ws = sm ? sm.getWorkspace() : null;
        const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
        if (sm && ws && user) {
            sm.enqueue({ table: 'budgets', recordId: budgetId, op: 'delete', payload: {} });
            await sm.flushQueue(appBridge.getSupabase());
        }
        appBridge.showToast('Anggaran dihapus');
    }

    /* =======================================================================
       2. ENGINE 9 JENIS LAPORAN KEUANGAN (#view-reports)
       ======================================================================= */
    function buildReportData() {
        const mod = p2();
        const accounts = mod ? mod.getAccounts() : [];
        const transactions = mod ? mod.getTransactions() : [];
        const invoicePayments = mod ? mod.getInvoicePayments() : [];
        const budgets = mod ? mod.getBudgets() : [];
        const legacyIncomes = appBridge && appBridge.getIncomes ? appBridge.getIncomes() : [];
        const invoices = appBridge && appBridge.getInvoices ? appBridge.getInvoices() : [];

        const customRange = reportState.period === 'CUSTOM'
            ? { startDate: reportState.startDate, endDate: reportState.endDate }
            : null;

        const summary = global.FrenProFinance.computeFinanceSummary({
            accounts, transactions, legacyIncomes, invoices, invoicePayments,
            period: reportState.period, customRange, scope: reportState.scope
        });

        const range = summary.range;
        const effTx = global.FrenProFinance.buildEffectiveTransactions(transactions, legacyIncomes)
            .filter((t) =>
                (t.status || 'completed') === 'completed' &&
                global.FrenProFinance.inDateRange(t.txDate, range) &&
                global.FrenProFinance.matchScope(t.workspaceScope || 'business', reportState.scope)
            )
            .sort((a, b) => (b.txDate || '').localeCompare(a.txDate || ''));

        const accMap = new Map(accounts.map((a) => [a.id, a.name]));
        const typeMeta = REPORT_TYPES.find((r) => r.key === reportState.type) || REPORT_TYPES[0];

        let columns = [];
        let rows = [];
        let footerTotal = 0;
        let summaryCards = [];

        if (reportState.type === 'summary') {
            columns = ['Indikator Keuangan', 'Keterangan', 'Nominal'];
            rows = [
                ['Total Saldo Rekening Aktif', `${summary.accountBalances.filter((a) => a.isActive).length} rekening`, fmtIDR(summary.totalBalance)],
                ['Omzet Invoice (Tagihan)', `${summary.invoiceCount} invoice`, fmtIDR(summary.invoiceOmzet)],
                ['Pembayaran Invoice Masuk (Kas)', 'Dari invoice_payments', fmtIDR(summary.invoicePaidCash)],
                ['Total Piutang Belum Dibayar', 'Sisa tagihan aktif', fmtIDR(summary.totalReceivables)],
                ['Pemasukan Non-Invoice', 'Kas masuk di luar invoice', fmtIDR(summary.nonInvoiceIncome)],
                ['Total Kas Masuk', 'Invoice Masuk + Non-Invoice', fmtIDR(summary.totalCashIn)],
                ['Total Pengeluaran', `${effTx.filter((t) => t.type === 'expense').length} transaksi`, fmtIDR(summary.totalExpense)],
                ['Arus Kas / Laba Bersih Kas', `Rasio beban ${summary.expenseRatio.toFixed(1)}%`, fmtIDR(summary.netCashFlow)],
                ['Penarikan Pemilik (Prive)', 'Transfer Bisnis → Personal', fmtIDR(summary.ownerDrawTotal)]
            ];
            footerTotal = summary.netCashFlow;
            summaryCards = [
                { label: 'Total Saldo', value: summary.totalBalance, cls: 't-primary' },
                { label: 'Kas Masuk', value: summary.totalCashIn, cls: 't-green' },
                { label: 'Pengeluaran', value: summary.totalExpense, cls: 't-red' },
                { label: 'Arus Kas Bersih', value: summary.netCashFlow, cls: summary.netCashFlow < 0 ? 't-red' : 't-green' }
            ];
        } else if (reportState.type === 'cashflow') {
            columns = ['Tanggal', 'Keterangan', 'Jenis', 'Rekening', 'Nominal'];
            rows = effTx.map((t) => [
                t.txDate,
                t.title,
                t.type.toUpperCase(),
                t.type === 'transfer' ? `${accMap.get(t.accountId) || '-'} → ${accMap.get(t.toAccountId) || '-'}` : (accMap.get(t.accountId) || '-'),
                (t.type === 'income' ? '+' : t.type === 'expense' ? '-' : '') + fmtIDR(t.amount)
            ]);
            footerTotal = summary.netCashFlow;
            summaryCards = [
                { label: 'Kas Masuk', value: summary.totalCashIn, cls: 't-green' },
                { label: 'Kas Keluar', value: summary.totalExpense, cls: 't-red' },
                { label: 'Transfer', value: summary.totalTransferVolume, cls: 't-primary' },
                { label: 'Net Cashflow', value: summary.netCashFlow, cls: summary.netCashFlow < 0 ? 't-red' : 't-green' }
            ];
        } else if (reportState.type === 'pnl') {
            columns = ['Pos Laba Rugi', 'Kategori', 'Nominal'];
            rows = [
                ['PENDAPATAN', 'Pembayaran Invoice Masuk', fmtIDR(summary.invoicePaidCash)],
                ['PENDAPATAN', 'Pemasukan Non-Invoice', fmtIDR(summary.nonInvoiceIncome)],
                ['TOTAL PENDAPATAN KAS', '—', fmtIDR(summary.totalCashIn)]
            ].concat(
                summary.topExpenseCategories.map((c) => ['BEBAN', c.name, '-' + fmtIDR(c.total)])
            ).concat([
                ['TOTAL BEBAN', '—', '-' + fmtIDR(summary.totalExpense)],
                ['LABA / RUGI BERSIH KAS', 'Pendapatan − Beban', fmtIDR(summary.netProfit)]
            ]);
            footerTotal = summary.netProfit;
            summaryCards = [
                { label: 'Pendapatan Kas', value: summary.totalCashIn, cls: 't-green' },
                { label: 'Total Beban', value: summary.totalExpense, cls: 't-red' },
                { label: 'Laba Bersih', value: summary.netProfit, cls: summary.netProfit < 0 ? 't-red' : 't-green' },
                { label: 'Prive (Non-Beban)', value: summary.ownerDrawTotal, cls: 't-primary' }
            ];
        } else if (reportState.type === 'income') {
            const incList = effTx.filter((t) => t.type === 'income');
            columns = ['Tanggal', 'Keterangan', 'Kategori', 'Rekening', 'Nominal'];
            rows = incList.map((t) => [t.txDate, t.title, t.categoryName || 'Lainnya', accMap.get(t.accountId) || '-', fmtIDR(t.amount)]);
            footerTotal = summary.totalCashIn;
            summaryCards = [
                { label: 'Jumlah Trx', value: incList.length, isCount: true, cls: 't-primary' },
                { label: 'Total Masuk', value: summary.totalCashIn, cls: 't-green' }
            ];
        } else if (reportState.type === 'expense') {
            const expList = effTx.filter((t) => t.type === 'expense');
            columns = ['Tanggal', 'Keterangan', 'Kategori', 'Rekening', 'Nominal'];
            rows = expList.map((t) => [t.txDate, t.title, t.categoryName || 'Lainnya', accMap.get(t.accountId) || '-', fmtIDR(t.amount)]);
            footerTotal = summary.totalExpense;
            summaryCards = [
                { label: 'Jumlah Trx', value: expList.length, isCount: true, cls: 't-primary' },
                { label: 'Total Keluar', value: summary.totalExpense, cls: 't-red' }
            ];
        } else if (reportState.type === 'accounts') {
            columns = ['Rekening', 'Scope', 'Saldo Awal', 'Masuk', 'Keluar', 'Saldo Akhir'];
            rows = summary.accountBalances.map((a) => [
                a.name + (a.isActive ? '' : ' (Nonaktif)'),
                getScopeLabel(a.workspaceScope),
                fmtIDR(a.initialBalance),
                fmtIDR(a.totalIn + a.transferIn),
                fmtIDR(a.totalOut + a.transferOut),
                fmtIDR(a.currentBalance)
            ]);
            footerTotal = summary.totalBalance;
            summaryCards = [
                { label: 'Rekening Aktif', value: summary.accountBalances.filter((a) => a.isActive).length, isCount: true, cls: 't-primary' },
                { label: 'Total Saldo', value: summary.totalBalance, cls: 't-primary' }
            ];
        } else if (reportState.type === 'invoices') {
            const invList = summary.invoices.filter((i) => global.FrenProFinance.matchScope(i.workspaceScope, reportState.scope));
            columns = ['No. Invoice', 'Periode', 'Status', 'Tagihan', 'Dibayar', 'Sisa Piutang'];
            rows = invList.map((i) => [
                i.invNo,
                i.reportMonth || '-',
                (i.status || 'unpaid').toUpperCase(),
                fmtIDR(i.grandTotal),
                fmtIDR(i.paidTotal),
                fmtIDR(i.remaining)
            ]);
            footerTotal = summary.totalReceivables;
            summaryCards = [
                { label: 'Omzet Invoice', value: summary.invoiceOmzet, cls: 't-primary' },
                { label: 'Sudah Dibayar', value: summary.invoicePaidCash, cls: 't-green' },
                { label: 'Total Piutang', value: summary.totalReceivables, cls: 't-amber' }
            ];
        } else if (reportState.type === 'budgets') {
            const targetM = (range.startDate && range.startDate.slice(0, 7)) || currentMonthKey();
            const usage = global.FrenProFinance.computeBudgetUsage(budgets, transactions, targetM)
                .filter((u) => reportState.scope === 'all' || u.workspaceScope === 'all' || u.workspaceScope === reportState.scope);
            columns = ['Kategori', 'Scope', 'Batas', 'Terpakai', 'Status'];
            rows = usage.map((u) => [
                u.categoryName,
                getScopeLabel(u.workspaceScope),
                fmtIDR(u.limitAmount),
                fmtIDR(u.spentAmount),
                `${u.pct.toFixed(1)}% (${getAlertBadge(u.alertLevel).label})`
            ]);
            footerTotal = usage.reduce((s, u) => s + u.spentAmount, 0);
            summaryCards = [
                { label: 'Total Limit', value: usage.reduce((s, u) => s + u.limitAmount, 0), cls: 't-primary' },
                { label: 'Terpakai', value: footerTotal, cls: 't-red' }
            ];
        } else {
            // category
            columns = ['Jenis', 'Kategori', 'Porsi', 'Total'];
            rows = summary.topExpenseCategories.map((c) => ['PENGELUARAN', c.name, c.sharePct.toFixed(1) + '%', fmtIDR(c.total)])
                .concat(summary.topIncomeCategories.map((c) => ['PEMASUKAN', c.name, c.sharePct.toFixed(1) + '%', fmtIDR(c.total)]));
            footerTotal = summary.netCashFlow;
            summaryCards = [
                { label: 'Kategori Masuk', value: summary.topIncomeCategories.length, isCount: true, cls: 't-green' },
                { label: 'Kategori Keluar', value: summary.topExpenseCategories.length, isCount: true, cls: 't-red' }
            ];
        }

        return {
            title: typeMeta.title,
            key: reportState.type,
            scopeLabel: getScopeLabel(reportState.scope),
            periodLabel: reportState.period === 'CUSTOM'
                ? `${reportState.startDate || '-'} s/d ${reportState.endDate || '-'}`
                : reportState.period,
            columns,
            rows,
            footerTotal,
            summaryCards
        };
    }

    function renderReportsScreen() {
        const body = document.getElementById('finrep-preview-body');
        if (!body || !global.FrenProFinance) return;

        document.querySelectorAll('[data-finrep-scope]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-finrep-scope') === reportState.scope);
        });
        const customRow = document.getElementById('finrep-custom-date-row');
        if (customRow) customRow.classList.toggle('hidden', reportState.period !== 'CUSTOM');

        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const rep = buildReportData();
        const vCard = (c) => (c.isCount ? String(c.value) : (hideNom ? 'Rp •••••' : fmtIDR(c.value)));

        body.innerHTML = `
            <div class="fp-glass-card p-3.5 space-y-3">
                <div class="flex items-center justify-between gap-2">
                    <div class="min-w-0">
                        <div class="text-[13px] font-extrabold t-primary truncate">${esc(rep.title)}</div>
                        <div class="text-[10.5px] t-muted">${esc(rep.scopeLabel)} · Periode: ${esc(rep.periodLabel)} · ${rep.rows.length} baris</div>
                    </div>
                    <span class="fp-badge fp-badge-mono shrink-0">SIAP CETAK</span>
                </div>

                <div class="grid grid-cols-2 gap-2">
                    ${rep.summaryCards.map((c) => `
                        <div class="rounded-[14px] bg-soft p-2.5">
                            <div class="text-[9.5px] font-semibold t-muted">${esc(c.label)}</div>
                            <div class="text-[13px] font-extrabold ${c.cls} mt-0.5 truncate">${esc(vCard(c))}</div>
                        </div>
                    `).join('')}
                </div>

                ${rep.rows.length === 0
                    ? '<div class="text-center py-6 text-[11.5px] t-muted">Tidak ada data untuk laporan &amp; periode ini.</div>'
                    : `
                        <div class="overflow-x-auto no-scrollbar rounded-[14px] border border-soft">
                            <table class="w-full text-left border-collapse text-[10.5px]">
                                <thead>
                                    <tr style="background: var(--fp-surface-subtle);">
                                        ${rep.columns.map((col) => `<th class="px-2.5 py-2 font-bold t-secondary whitespace-nowrap">${esc(col)}</th>`).join('')}
                                    </tr>
                                </thead>
                                <tbody>
                                    ${rep.rows.slice(0, 60).map((row) => `
                                        <tr class="border-t border-soft">
                                            ${row.map((cell, ci) => `<td class="px-2.5 py-2 ${ci === row.length - 1 ? 'font-bold t-primary whitespace-nowrap text-right' : 't-secondary'}">${esc(hideNom && String(cell).includes('Rp ') ? 'Rp •••••' : cell)}</td>`).join('')}
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                    `
                }
            </div>
        `;
    }

    function exportCurrentReportCSV() {
        if (!appBridge || !appBridge.shareOrDownload) return;
        const rep = buildReportData();
        const csvEsc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
        const lines = [rep.columns.map(csvEsc).join(',')].concat(
            rep.rows.map((r) => r.map(csvEsc).join(','))
        );
        const csv = '\uFEFF' + lines.join('\n');
        const fname = `FREN-PRO-Laporan-${rep.key}-${reportState.scope}.csv`;
        appBridge.shareOrDownload(fname, csv, 'text/csv;charset=utf-8;');
        appBridge.showToast('CSV Laporan siap disimpan');
    }

    function printCurrentReportPDF() {
        const rep = buildReportData();
        const periodEl = document.getElementById('print-report-period');
        const countEl = document.getElementById('print-report-count');
        const totalEl = document.getElementById('print-report-total');
        const grandEl = document.getElementById('print-report-grand-total');
        const genEl = document.getElementById('print-report-generated-at');
        const tbodyEl = document.getElementById('print-report-tbody');

        if (periodEl) periodEl.textContent = `${rep.title} (${rep.scopeLabel})`;
        if (countEl) countEl.textContent = `${rep.rows.length} Baris Data`;
        if (totalEl) totalEl.textContent = fmtIDR(rep.footerTotal);
        if (grandEl) grandEl.textContent = fmtIDR(rep.footerTotal);
        if (genEl) genEl.textContent = 'Dicetak dari FREN PRO Finance pada ' + new Date().toLocaleString('id-ID');

        if (tbodyEl) {
            tbodyEl.innerHTML = rep.rows.map((r, idx) => `
                <tr>
                    <td style="border: 1px solid #000; padding: 6px; text-align: center;">${idx + 1}</td>
                    <td style="border: 1px solid #000; padding: 6px; font-weight: 700;">${esc(r[0] || '')}</td>
                    <td style="border: 1px solid #000; padding: 6px;">${esc(r[1] || '')}</td>
                    <td style="border: 1px solid #000; padding: 6px;">${esc(r.slice(2, -1).join(' · ') || '-')}</td>
                    <td style="border: 1px solid #000; padding: 6px; text-align: right; font-weight: 700;">${esc(r[r.length - 1] || '')}</td>
                </tr>
            `).join('');
        }

        const fname = `FREN-PRO-Laporan-${rep.key}-${reportState.scope}.pdf`;
        if (appBridge && appBridge.triggerNativePrint) {
            appBridge.triggerNativePrint(fname);
        }
    }

    /* =======================================================================
       3. BACKUP & RESTORE JSON v2 (KOMPATIBEL PENUH v1 + v2)
       ======================================================================= */
    function exportBackupJSONv2() {
        const mod = p2();
        if (!mod || !appBridge || !appBridge.shareOrDownload) return;
        const snap = mod.getStateSnapshot();
        const payload = JSON.stringify({
            app: 'FREN PRO Finance',
            schemaVersion: 2,
            exportedAt: new Date().toISOString(),
            invoices: appBridge.getInvoices ? appBridge.getInvoices() : [],
            incomes: appBridge.getIncomes ? appBridge.getIncomes() : [],
            accounts: snap.accounts,
            categories: snap.categories,
            transactions: snap.transactions,
            invoicePayments: snap.invoicePayments,
            budgets: snap.budgets
        }, null, 2);
        const tag = new Date().toISOString().slice(0, 10);
        appBridge.shareOrDownload(`fren-pro-backup-v2-${tag}.json`, payload, 'application/json');
        appBridge.showToast('Backup JSON v2 lengkap siap disimpan');
    }

    function restoreBackupJSON(rawText) {
        const mod = p2();
        const parsed = JSON.parse(String(rawText || '{}'));
        const legacyRes = appBridge && appBridge.importLegacyBundle ? appBridge.importLegacyBundle(parsed) : { invoices: 0, incomes: 0 };
        const v2Res = mod && mod.importFinanceBundle ? mod.importFinanceBundle(parsed) : { accounts: 0, categories: 0, transactions: 0, invoicePayments: 0, budgets: 0 };
        if (appBridge && appBridge.renderAll) appBridge.renderAll();
        return Object.assign({}, legacyRes, v2Res);
    }

    function renderPhase6Views() {
        renderBudgetsScreen();
        renderReportsScreen();
    }

    /* =======================================================================
       INIT & EVENT BINDING
       ======================================================================= */
    function init(bridge) {
        appBridge = bridge;
        budgetState.monthKey = currentMonthKey();

        const bindClick = (id, fn) => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('click', fn);
        };
        const bindInput = (id, ev, fn) => {
            const el = document.getElementById(id);
            if (el) el.addEventListener(ev, fn);
        };

        // Budgets controls
        bindInput('budget-month-input', 'change', (e) => { budgetState.monthKey = e.target.value || currentMonthKey(); renderBudgetsScreen(); });
        document.querySelectorAll('[data-bdg-scope]').forEach((btn) => {
            btn.addEventListener('click', () => { budgetState.scope = btn.getAttribute('data-bdg-scope'); renderBudgetsScreen(); });
        });
        bindClick('btn-open-add-budget', () => openBudgetFormModal(''));
        bindClick('btn-close-budget-modal', () => { editingBudgetId = ''; document.getElementById('budget-form-modal').classList.add('hidden'); });
        const bdgForm = document.getElementById('budget-form');
        if (bdgForm) bdgForm.addEventListener('submit', submitBudgetForm);

        const bdgList = document.getElementById('budgets-list');
        if (bdgList) {
            bdgList.addEventListener('click', (e) => {
                const editBtn = e.target.closest('[data-bdg-edit]');
                const delBtn = e.target.closest('[data-bdg-del]');
                if (editBtn) openBudgetFormModal(editBtn.getAttribute('data-bdg-edit'));
                else if (delBtn) deleteBudgetById(delBtn.getAttribute('data-bdg-del'));
            });
        }
        const bdgModal = document.getElementById('budget-form-modal');
        if (bdgModal) {
            bdgModal.addEventListener('click', (e) => {
                if (e.target && e.target.id === 'budget-form-modal') {
                    editingBudgetId = '';
                    bdgModal.classList.add('hidden');
                }
            });
        }

        // Reports controls
        bindInput('finrep-type-select', 'change', (e) => { reportState.type = e.target.value; renderReportsScreen(); });
        document.querySelectorAll('[data-finrep-scope]').forEach((btn) => {
            btn.addEventListener('click', () => { reportState.scope = btn.getAttribute('data-finrep-scope'); renderReportsScreen(); });
        });
        bindInput('finrep-period-select', 'change', (e) => { reportState.period = e.target.value; renderReportsScreen(); });
        bindInput('finrep-custom-start', 'change', (e) => { reportState.startDate = e.target.value; renderReportsScreen(); });
        bindInput('finrep-custom-end', 'change', (e) => { reportState.endDate = e.target.value; renderReportsScreen(); });

        bindClick('btn-finrep-pdf', printCurrentReportPDF);
        bindClick('btn-finrep-csv', exportCurrentReportCSV);
        bindClick('btn-finrep-backup-v2', exportBackupJSONv2);

        const restoreInput = document.getElementById('input-finrep-restore-v2');
        if (restoreInput) {
            restoreInput.addEventListener('change', (e) => {
                const file = e.target.files && e.target.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                    try {
                        const res = restoreBackupJSON(reader.result);
                        appBridge.showToast(`Restore OK: ${res.invoices} inv, ${res.accounts} rek, ${res.transactions} trx, ${res.budgets} bdg`);
                    } catch (err) {
                        appBridge.showToast('Format file backup JSON tidak valid');
                    }
                    e.target.value = '';
                };
                reader.readAsText(file);
            });
        }

        renderPhase6Views();
    }

    global.FrenProPhase6 = {
        init,
        renderPhase6Views,
        renderBudgetsScreen,
        renderReportsScreen,
        buildReportData,
        exportBackupJSONv2,
        restoreBackupJSON,
        openBudgetFormModal,
        REPORT_TYPES
    };
})(typeof window !== 'undefined' ? window : globalThis);
