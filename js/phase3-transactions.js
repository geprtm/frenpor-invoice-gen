/* ============================================================================
   FREN PRO — PHASE 3: PUSAT TRANSAKSI LENGKAP & GRAFIK ANALISIS BERANDA
   (js/phase3-transactions.js)
   - CRUD Transaksi Pemasukan & Pengeluaran (Personal vs Bisnis)
   - Filter lengkap: Search, Scope, Jenis, Periode/Rentang Tanggal, Rekening, Kategori, Sort, Void
   - Detail Transaksi + Mekanisme VOID ber-alasan (jejak audit terjaga)
   - Proteksi transaksi linked invoice_payment & mirror legacy_income
   - RBAC Owner/Admin/Member/Viewer + Optimistic Locking + Offline Queue
   - Kartu Grafik Analisis Keuangan langsung di Beranda (#home-analysis-card)
   ============================================================================ */
(function (global) {
    'use strict';

    let appBridge = null; // { getSupabase, getUser, getActorName, getHideNominal, getHomePeriod, getInvoices, getIncomes, showToast, switchScreen, renderHomeDashboard }

    // Filter & UI state untuk #view-transactions
    let filterState = {
        search: '',
        scope: 'all',          // 'all' | 'business' | 'personal'
        type: 'all',           // 'all' | 'income' | 'expense' | 'transfer' | 'adjustment'
        period: 'MONTH',       // 'ALL' | 'TODAY' | 'WEEK' | 'MONTH' | 'YEAR' | 'CUSTOM'
        startDate: '',
        endDate: '',
        accountId: 'ALL',
        categoryName: 'ALL',
        sortBy: 'date_desc',   // 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc'
        showVoid: true
    };

    let formType = 'expense';      // 'income' | 'expense'
    let editingTxId = '';
    let detailTxId = '';
    let homeChartMode = 'trend';   // 'trend' | 'category'

    const PAYMENT_METHODS = [
        'Transfer Bank',
        'Tunai / Cash',
        'QRIS',
        'E-Wallet',
        'Kartu Debit/Kredit',
        'Lainnya'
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

    function genId(prefix) {
        return (prefix || 'trx_') + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    function todayISO() {
        return global.FrenProFinance ? global.FrenProFinance.formatDateISO(new Date()) : new Date().toISOString().slice(0, 10);
    }

    function p2() {
        return global.FrenProPhase2 || null;
    }

    function getSyncManager() {
        const mod = p2();
        return mod && typeof mod.getSyncManager === 'function' ? mod.getSyncManager() : null;
    }

    function canWriteTx() {
        const sm = getSyncManager();
        if (!sm || !sm.getWorkspace()) return true;
        return sm.canWrite();
    }

    function canEditTx(tx) {
        if (!tx) return false;
        if (tx.invoicePaymentId || tx.legacyIncomeId || tx.status === 'void') return false;
        if (tx.type !== 'income' && tx.type !== 'expense') return false;
        const sm = getSyncManager();
        if (!sm || !sm.getWorkspace()) return true;
        const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
        return sm.canEditOwned(tx, user ? user.id : null);
    }

    function canVoidOrDeleteTx(tx) {
        if (!tx) return false;
        if (tx.invoicePaymentId || tx.legacyIncomeId) return false;
        const sm = getSyncManager();
        if (!sm || !sm.getWorkspace()) return true;
        const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
        if (tx.type === 'adjustment') return sm.canManage();
        return sm.canEditOwned(tx, user ? user.id : null);
    }

    function getScopeLabel(scope) {
        if (scope === 'personal') return 'Personal';
        if (scope === 'business') return 'Bisnis';
        return 'Semua';
    }

    /* =======================================================================
       FILTERING & SORTING ENGINE (#view-transactions)
       ======================================================================= */
    function getFilteredTransactions() {
        const mod = p2();
        if (!mod || !global.FrenProFinance) return [];
        const rawTx = mod.getTransactions();
        const legacyIncs = appBridge && appBridge.getIncomes ? appBridge.getIncomes() : [];
        const eff = global.FrenProFinance.buildEffectiveTransactions(rawTx, legacyIncs);
        const accMap = new Map(mod.getAccounts().map((a) => [a.id, a.name]));

        const range = global.FrenProFinance.resolveDateRange(
            filterState.period,
            filterState.period === 'CUSTOM' ? { startDate: filterState.startDate, endDate: filterState.endDate } : null
        );
        const q = (filterState.search || '').trim().toLowerCase();

        const list = eff.filter((tx) => {
            if (!tx) return false;
            if (!filterState.showVoid && tx.status === 'void') return false;

            if (filterState.scope !== 'all') {
                const sc = tx.workspaceScope || 'business';
                if (sc !== filterState.scope) return false;
            }
            if (filterState.type !== 'all' && tx.type !== filterState.type) return false;

            if (filterState.period !== 'ALL') {
                if (!global.FrenProFinance.inDateRange(tx.txDate, range)) return false;
            }

            if (filterState.accountId !== 'ALL') {
                if (tx.accountId !== filterState.accountId && tx.toAccountId !== filterState.accountId) return false;
            }

            if (filterState.categoryName !== 'ALL') {
                if ((tx.categoryName || 'Lainnya') !== filterState.categoryName) return false;
            }

            if (q) {
                const hay = [
                    tx.title,
                    tx.categoryName,
                    tx.note,
                    tx.paymentMethod,
                    tx.createdByName,
                    accMap.get(tx.accountId) || '',
                    accMap.get(tx.toAccountId) || ''
                ].join(' ').toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        list.sort((a, b) => {
            if (filterState.sortBy === 'date_asc') {
                return (a.txDate || '').localeCompare(b.txDate || '') || (a.createdAt || '').localeCompare(b.createdAt || '');
            }
            if (filterState.sortBy === 'amount_desc') {
                return (Number(b.amount) || 0) - (Number(a.amount) || 0);
            }
            if (filterState.sortBy === 'amount_asc') {
                return (Number(a.amount) || 0) - (Number(b.amount) || 0);
            }
            // Default: date_desc
            return (b.txDate || '').localeCompare(a.txDate || '') || (b.createdAt || '').localeCompare(a.createdAt || '');
        });

        return list;
    }

    function syncFilterDropdownOptions() {
        const mod = p2();
        if (!mod) return;

        const accSel = document.getElementById('trx-filter-account');
        if (accSel) {
            const cur = filterState.accountId;
            const accs = mod.getAccounts();
            accSel.innerHTML = '<option value="ALL">Semua Rekening</option>' +
                accs.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}${a.isActive ? '' : ' (Nonaktif)'}</option>`).join('');
            accSel.value = accs.some((a) => a.id === cur) ? cur : 'ALL';
            filterState.accountId = accSel.value;
        }

        const catSel = document.getElementById('trx-filter-category');
        if (catSel) {
            const cur = filterState.categoryName;
            const names = new Set();
            mod.getCategories().forEach((c) => { if (c.name) names.add(c.name); });
            mod.getTransactions().forEach((t) => { if (t.categoryName) names.add(t.categoryName); });
            const sorted = Array.from(names).sort((a, b) => a.localeCompare(b));
            catSel.innerHTML = '<option value="ALL">Semua Kategori</option>' +
                sorted.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
            catSel.value = sorted.includes(cur) ? cur : 'ALL';
            filterState.categoryName = catSel.value;
        }
    }

    /* =======================================================================
       RENDER SCREEN: PUSAT TRANSAKSI (#view-transactions)
       ======================================================================= */
    function renderTransactionsScreen() {
        const mod = p2();
        if (!mod || !global.FrenProFinance) return;

        syncFilterDropdownOptions();

        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const list = getFilteredTransactions();
        const completed = list.filter((t) => (t.status || 'completed') === 'completed');

        let sumIn = 0;
        let sumOut = 0;
        completed.forEach((t) => {
            const amt = Number(t.amount) || 0;
            if (t.type === 'income') sumIn += amt;
            else if (t.type === 'expense') sumOut += amt;
        });
        const net = sumIn - sumOut;

        const v = (n) => (hideNom ? 'Rp •••••' : fmtIDR(n));
        const inEl = document.getElementById('trx-sum-in');
        const outEl = document.getElementById('trx-sum-out');
        const netEl = document.getElementById('trx-sum-net');
        const countEl = document.getElementById('trx-preview-count');

        if (inEl) inEl.textContent = v(sumIn);
        if (outEl) outEl.textContent = v(sumOut);
        if (netEl) {
            netEl.textContent = hideNom ? 'Rp •••••' : (net > 0 ? '+' : '') + fmtIDR(net);
            netEl.className = 'text-[13px] font-extrabold mt-0.5 truncate ' + (net < 0 ? 't-red' : net > 0 ? 't-green' : 't-primary');
        }
        if (countEl) countEl.textContent = `${list.length} TRX`;

        // RBAC tombol aksi cepat
        const writable = canWriteTx();
        const actionsWrap = document.getElementById('trx-quick-actions');
        if (actionsWrap) actionsWrap.classList.toggle('hidden', !writable);

        // Sync active pills
        document.querySelectorAll('[data-trx-scope]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-trx-scope') === filterState.scope);
        });
        document.querySelectorAll('[data-trx-type]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-trx-type') === filterState.type);
        });
        const customRow = document.getElementById('trx-custom-date-row');
        if (customRow) customRow.classList.toggle('hidden', filterState.period !== 'CUSTOM');

        const listEl = document.getElementById('trx-preview-list');
        if (!listEl) return;

        if (list.length === 0) {
            listEl.innerHTML = `
                <div class="fp-glass-card text-center py-8 px-5 space-y-2">
                    <div class="text-[13px] font-bold t-primary">Tidak Ada Transaksi Cocok</div>
                    <p class="text-[11.5px] t-muted leading-relaxed">
                        Belum ada transaksi pada filter ini. Catat pemasukan, pengeluaran, atau transfer antar-rekening menggunakan tombol di atas.
                    </p>
                </div>
            `;
            return;
        }

        const accMap = new Map(mod.getAccounts().map((a) => [a.id, a.name]));

        listEl.innerHTML = list.slice(0, 120).map((tx) => {
            const isVoid = tx.status === 'void';
            const badge = tx.type === 'income' ? ['fp-badge-green', 'MASUK']
                : tx.type === 'expense' ? ['fp-badge-amber', 'KELUAR']
                : tx.type === 'transfer' ? ['fp-badge-mono', tx.transferKind === 'owner_draw' ? 'PRIVE' : 'TRANSFER']
                : ['fp-badge-mono', 'ADJUST'];

            const scopePill = tx.workspaceScope === 'personal' ? 'Personal' : 'Bisnis';
            const prefix = tx.type === 'income' ? '+ ' : tx.type === 'expense' ? '- ' : '';
            const amtClass = isVoid ? 't-muted'
                : tx.type === 'income' ? 't-green'
                : tx.type === 'expense' ? 't-red'
                : 't-primary';

            const accInfo = tx.type === 'transfer'
                ? `${accMap.get(tx.accountId) || 'Rekening'} → ${accMap.get(tx.toAccountId) || 'Rekening'}`
                : `${accMap.get(tx.accountId) || 'Tanpa Rekening'}${tx.categoryName ? ' · ' + tx.categoryName : ''}`;

            return `
                <div data-open-tx="${esc(tx.id)}" class="fp-glass-card fp-glass-card-interactive p-3.5 flex items-center justify-between gap-2.5 cursor-pointer ${isVoid ? 'opacity-55' : ''}">
                    <div class="min-w-0 flex-1 space-y-1">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <span class="fp-badge ${badge[0]}">${badge[1]}</span>
                            ${isVoid ? '<span class="fp-badge fp-badge-amber">VOID</span>' : ''}
                            ${tx.invoicePaymentId ? '<span class="fp-badge fp-badge-mono">INVOICE</span>' : ''}
                            ${tx.legacyIncomeId ? '<span class="fp-badge fp-badge-green">LEGACY</span>' : ''}
                            <span class="text-[12.5px] font-bold t-primary truncate ${isVoid ? 'line-through' : ''}">${esc(tx.title)}</span>
                        </div>
                        <div class="text-[10.5px] t-muted truncate">
                            ${esc(tx.txDate)} · ${esc(scopePill)} · ${esc(accInfo)}${tx.createdByName ? ' · ' + esc(tx.createdByName) : ''}
                        </div>
                    </div>
                    <div class="text-right shrink-0">
                        <div class="text-[12.5px] font-extrabold ${amtClass} ${isVoid ? 'line-through' : ''}">
                            ${hideNom ? 'Rp •••••' : prefix + fmtIDR(tx.amount)}
                        </div>
                        ${tx.paymentMethod ? `<div class="text-[9.5px] t-muted truncate max-w-[92px]">${esc(tx.paymentMethod)}</div>` : ''}
                    </div>
                </div>
            `;
        }).join('');
    }

    /* =======================================================================
       KARTU GRAFIK ANALISIS LANGSUNG DI BERANDA (#home-analysis-card)
       ======================================================================= */
    function renderHomeAnalysisCard() {
        const bodyEl = document.getElementById('home-analysis-chart-body');
        if (!bodyEl || !global.FrenProFinance || !global.FrenProCharts) return;

        const mod = p2();
        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const period = appBridge && appBridge.getHomePeriod ? appBridge.getHomePeriod() : 'ALL';
        const accounts = mod ? mod.getAccounts() : [];
        const transactions = mod ? mod.getTransactions() : [];
        const invoicePayments = mod ? mod.getInvoicePayments() : [];
        const legacyIncomes = appBridge && appBridge.getIncomes ? appBridge.getIncomes() : [];
        const invoices = appBridge && appBridge.getInvoices ? appBridge.getInvoices() : [];

        const summary = global.FrenProFinance.computeFinanceSummary({
            accounts,
            transactions,
            legacyIncomes,
            invoices,
            invoicePayments,
            period: period === 'MONTH' ? 'MONTH' : 'ALL',
            scope: 'all'
        });

        const v = (n) => (hideNom ? 'Rp •••••' : fmtIDR(n));
        const inEl = document.getElementById('home-an-in');
        const outEl = document.getElementById('home-an-out');
        const netEl = document.getElementById('home-an-net');
        if (inEl) inEl.textContent = v(summary.totalCashIn);
        if (outEl) outEl.textContent = v(summary.totalExpense);
        if (netEl) {
            netEl.textContent = hideNom ? 'Rp •••••' : (summary.netCashFlow > 0 ? '+' : '') + fmtIDR(summary.netCashFlow);
            netEl.className = 'text-[11.5px] font-extrabold mt-0.5 truncate ' + (summary.netCashFlow < 0 ? 't-red' : summary.netCashFlow > 0 ? 't-green' : 't-primary');
        }

        document.querySelectorAll('[data-home-chart-mode]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-home-chart-mode') === homeChartMode);
        });

        if (homeChartMode === 'category') {
            const topCats = summary.topExpenseCategories.length > 0
                ? summary.topExpenseCategories
                : summary.topIncomeCategories;
            const subtitle = summary.topExpenseCategories.length > 0
                ? 'Distribusi Pengeluaran per Kategori'
                : 'Distribusi Pemasukan per Kategori';
            bodyEl.innerHTML = `
                <div class="text-[10.5px] font-semibold t-muted mb-2">${esc(subtitle)}</div>
                ${global.FrenProCharts.renderCategoryDonutSVG(topCats, { hideNominal: hideNom })}
            `;
        } else {
            const trends = global.FrenProFinance.computeMonthlyTrends(transactions, legacyIncomes, { months: 6, scope: 'all' });
            bodyEl.innerHTML = `
                <div class="flex items-center justify-between gap-2 mb-1">
                    <span class="text-[10.5px] font-semibold t-muted">Tren 6 Bulan (Kas Masuk vs Pengeluaran)</span>
                    <div class="flex items-center gap-2.5 text-[9.5px] font-semibold t-muted">
                        <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full" style="background: var(--fp-green);"></span>Masuk</span>
                        <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full" style="background: var(--fp-text-primary); opacity: 0.72;"></span>Keluar</span>
                    </div>
                </div>
                ${global.FrenProCharts.renderIncomeExpenseBarSVG(trends)}
            `;
        }
    }

    /* =======================================================================
       MODAL TAMBAH / EDIT TRANSAKSI (#transaction-form-modal)
       ======================================================================= */
    function populateTxFormSelectors(selectedAccountId, selectedCategoryName) {
        const mod = p2();
        if (!mod) return;

        // Rekening selector (aktif + pertahankan rekening lama jika sedang edit)
        const accSel = document.getElementById('tx-input-account');
        if (accSel) {
            const accs = mod.getAccounts().filter((a) => a.isActive || (selectedAccountId && a.id === selectedAccountId));
            if (accs.length === 0) {
                accSel.innerHTML = '<option value="">— Belum ada rekening aktif —</option>';
            } else {
                accSel.innerHTML = accs.map((a) =>
                    `<option value="${esc(a.id)}">${esc(a.name)} (${esc(getScopeLabel(a.workspaceScope))})${a.isActive ? '' : ' [Nonaktif]'}</option>`
                ).join('');
                if (selectedAccountId && accs.some((a) => a.id === selectedAccountId)) {
                    accSel.value = selectedAccountId;
                }
            }
        }

        // Kategori selector sesuai formType & scope
        const scopeVal = document.getElementById('tx-input-scope') ? document.getElementById('tx-input-scope').value : 'business';
        const catSel = document.getElementById('tx-input-category');
        if (catSel) {
            const cats = mod.getCategories().filter((c) =>
                c.isActive !== false &&
                c.type === formType &&
                (c.workspaceScope === 'both' || c.workspaceScope === scopeVal)
            );
            const list = cats.length > 0 ? cats : [{ id: '', name: 'Lainnya' }];
            catSel.innerHTML = list.map((c) => `<option value="${esc(c.name)}" data-cat-id="${esc(c.id || '')}">${esc(c.name)}</option>`).join('');
            if (selectedCategoryName) {
                const exists = list.some((c) => c.name === selectedCategoryName);
                if (!exists) {
                    catSel.innerHTML += `<option value="${esc(selectedCategoryName)}" data-cat-id="">${esc(selectedCategoryName)}</option>`;
                }
                catSel.value = selectedCategoryName;
            }
        }

        const methodSel = document.getElementById('tx-input-method');
        if (methodSel && methodSel.options.length === 0) {
            methodSel.innerHTML = PAYMENT_METHODS.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
        }
    }

    function setTxFormType(nextType) {
        formType = nextType === 'income' ? 'income' : 'expense';
        document.querySelectorAll('[data-tx-form-type]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-tx-form-type') === formType);
        });
        const submitBtn = document.getElementById('btn-tx-submit');
        if (submitBtn) {
            submitBtn.textContent = editingTxId
                ? 'Simpan Perubahan'
                : (formType === 'income' ? '+ Catat Pemasukan' : '+ Catat Pengeluaran');
        }
        const curAcc = document.getElementById('tx-input-account') ? document.getElementById('tx-input-account').value : '';
        populateTxFormSelectors(curAcc, '');
    }

    function openTransactionFormModal(initialType, txId) {
        if (!canWriteTx()) {
            appBridge.showToast('Role Viewer hanya memiliki akses baca');
            return;
        }
        const mod = p2();
        if (!mod) return;

        const activeAccounts = mod.getAccounts().filter((a) => a.isActive);
        if (!txId && activeAccounts.length === 0) {
            appBridge.showToast('Buat minimal 1 rekening aktif dulu di tab Rekening');
            if (appBridge && appBridge.switchScreen) appBridge.switchScreen('accounts');
            return;
        }

        editingTxId = txId || '';
        const existing = editingTxId ? mod.getTransactions().find((t) => t.id === editingTxId) : null;
        if (editingTxId && (!existing || !canEditTx(existing))) {
            appBridge.showToast('Transaksi ini tidak dapat diedit');
            return;
        }

        formType = existing ? existing.type : (initialType === 'income' ? 'income' : 'expense');
        document.getElementById('tx-modal-title').textContent = existing ? 'Edit Transaksi' : 'Catat Transaksi Baru';
        document.getElementById('tx-input-scope').value = existing ? (existing.workspaceScope || 'business') : 'business';
        document.getElementById('tx-input-title').value = existing ? existing.title : '';
        document.getElementById('tx-input-amount').value = existing ? String(existing.amount) : '';
        document.getElementById('tx-input-date').value = existing ? existing.txDate : todayISO();
        document.getElementById('tx-input-note').value = existing ? (existing.note || '') : '';

        setTxFormType(formType);
        populateTxFormSelectors(existing ? existing.accountId : '', existing ? existing.categoryName : '');
        const methodSel = document.getElementById('tx-input-method');
        if (methodSel) {
            methodSel.value = (existing && existing.paymentMethod && PAYMENT_METHODS.includes(existing.paymentMethod))
                ? existing.paymentMethod
                : 'Transfer Bank';
        }

        // Disable ganti tipe jika sedang edit agar histori tetap konsisten
        document.querySelectorAll('[data-tx-form-type]').forEach((btn) => {
            btn.disabled = Boolean(existing);
        });

        document.getElementById('transaction-form-modal').classList.remove('hidden');
    }

    async function submitTransactionForm(e) {
        e.preventDefault();
        const mod = p2();
        const sm = getSyncManager();
        if (!mod) return;

        const title = document.getElementById('tx-input-title').value.trim();
        const amount = Number(document.getElementById('tx-input-amount').value) || 0;
        const txDate = document.getElementById('tx-input-date').value || todayISO();
        const accountId = document.getElementById('tx-input-account').value;
        const workspaceScope = document.getElementById('tx-input-scope').value || 'business';
        const catSel = document.getElementById('tx-input-category');
        const categoryName = catSel ? (catSel.value || 'Lainnya') : 'Lainnya';
        const selectedOpt = catSel && catSel.selectedIndex >= 0 ? catSel.options[catSel.selectedIndex] : null;
        const categoryId = selectedOpt ? (selectedOpt.getAttribute('data-cat-id') || null) : null;
        const paymentMethod = document.getElementById('tx-input-method').value || 'Transfer Bank';
        const note = document.getElementById('tx-input-note').value.trim();

        if (!title) { appBridge.showToast('Judul transaksi wajib diisi'); return; }
        if (amount <= 0) { appBridge.showToast('Nominal harus lebih dari 0'); return; }
        if (!accountId) { appBridge.showToast('Pilih rekening terlebih dahulu'); return; }

        const selectedAcc = mod.getAccounts().find((a) => a.id === accountId);
        const ws = sm ? sm.getWorkspace() : null;
        const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
        const actor = appBridge && appBridge.getActorName ? appBridge.getActorName() : '';
        const nowISO = new Date().toISOString();

        if (editingTxId) {
            const prev = mod.getTransactions().find((t) => t.id === editingTxId);
            if (!prev || !canEditTx(prev)) { appBridge.showToast('Tidak memiliki izin mengedit transaksi ini'); return; }
            if (accountId !== prev.accountId && selectedAcc && !selectedAcc.isActive) {
                appBridge.showToast('Rekening tujuan perubahan harus berstatus aktif');
                return;
            }
            const baseVersion = Number(prev.version) || 1;
            const updated = Object.assign({}, prev, {
                title,
                amount,
                workspaceScope,
                txDate,
                monthKey: txDate.slice(0, 7),
                categoryId: categoryId || null,
                categoryName,
                accountId,
                paymentMethod,
                note,
                updatedBy: user ? user.id : prev.updatedBy,
                updatedByName: actor,
                updatedAt: nowISO,
                version: baseVersion + 1
            });
            mod.upsertLocalTransaction(updated);

            if (sm && ws && user) {
                sm.enqueue({
                    table: 'transactions',
                    recordId: updated.id,
                    op: 'update',
                    baseVersion,
                    payload: {
                        title,
                        amount,
                        workspace_scope: workspaceScope,
                        tx_date: txDate,
                        month_key: updated.monthKey,
                        category_id: updated.categoryId,
                        category_name: categoryName,
                        account_id: accountId,
                        payment_method: paymentMethod,
                        note,
                        updated_by_name: actor,
                        version: baseVersion
                    }
                });
                await sm.flushQueue(appBridge.getSupabase());
            }
            appBridge.showToast('Transaksi diperbarui');
        } else {
            if (selectedAcc && !selectedAcc.isActive) {
                appBridge.showToast('Rekening yang dipilih sedang nonaktif');
                return;
            }
            const rec = {
                id: genId('trx_'),
                workspaceId: ws ? ws.id : 'local',
                title,
                amount,
                type: formType,
                workspaceScope,
                transferKind: null,
                txDate,
                monthKey: txDate.slice(0, 7),
                categoryId: categoryId || null,
                categoryName,
                accountId,
                toAccountId: null,
                paymentMethod,
                note,
                status: 'completed',
                voidReason: '',
                invoicePaymentId: null,
                legacyIncomeId: null,
                createdBy: user ? user.id : null,
                createdByName: actor,
                updatedBy: user ? user.id : null,
                updatedByName: actor,
                createdAt: nowISO,
                updatedAt: nowISO,
                version: 1
            };
            mod.upsertLocalTransaction(rec);

            if (sm && ws && user) {
                sm.enqueue({
                    table: 'transactions',
                    recordId: rec.id,
                    op: 'insert',
                    payload: {
                        id: rec.id,
                        workspace_id: ws.id,
                        title: rec.title,
                        amount: rec.amount,
                        type: rec.type,
                        workspace_scope: rec.workspaceScope,
                        tx_date: rec.txDate,
                        month_key: rec.monthKey,
                        category_id: rec.categoryId,
                        category_name: rec.categoryName,
                        account_id: rec.accountId,
                        payment_method: rec.paymentMethod,
                        note: rec.note,
                        status: 'completed',
                        created_by_name: actor,
                        updated_by_name: actor
                    }
                });
                await sm.flushQueue(appBridge.getSupabase());
            }
            appBridge.showToast(formType === 'income' ? 'Pemasukan dicatat' : 'Pengeluaran dicatat');
        }

        editingTxId = '';
        document.getElementById('transaction-form-modal').classList.add('hidden');
        if (appBridge && appBridge.renderHomeDashboard) appBridge.renderHomeDashboard();
    }

    /* =======================================================================
       MODAL DETAIL TRANSAKSI, VOID & HAPUS (#transaction-detail-modal)
       ======================================================================= */
    function openTransactionDetailModal(txId) {
        const mod = p2();
        if (!mod || !global.FrenProFinance) return;

        const legacyIncs = appBridge && appBridge.getIncomes ? appBridge.getIncomes() : [];
        const eff = global.FrenProFinance.buildEffectiveTransactions(mod.getTransactions(), legacyIncs);
        const tx = eff.find((t) => t.id === txId);
        if (!tx) return;

        detailTxId = tx.id;
        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const accMap = new Map(mod.getAccounts().map((a) => [a.id, a.name]));
        const isVoid = tx.status === 'void';
        const prefix = tx.type === 'income' ? '+ ' : tx.type === 'expense' ? '- ' : '';

        document.getElementById('tx-detail-title').textContent = tx.title || 'Transaksi';
        document.getElementById('tx-detail-subtitle').textContent = `${tx.txDate} · ${getScopeLabel(tx.workspaceScope)} · v${tx.version || 1}`;
        const amtEl = document.getElementById('tx-detail-amount');
        amtEl.textContent = hideNom ? 'Rp ••••••••' : prefix + fmtIDR(tx.amount);
        amtEl.className = 'fp-font-display text-[22px] mt-0.5 ' + (isVoid ? 't-muted line-through' : tx.type === 'income' ? 't-green' : tx.type === 'expense' ? 't-red' : 't-primary');

        const statusBadge = document.getElementById('tx-detail-status-badge');
        statusBadge.textContent = isVoid ? 'VOID' : (tx.type || 'completed').toUpperCase();
        statusBadge.className = 'fp-badge ' + (isVoid ? 'fp-badge-amber' : tx.type === 'income' ? 'fp-badge-green' : 'fp-badge-mono');

        const accLabel = tx.type === 'transfer'
            ? `${accMap.get(tx.accountId) || 'Rekening'} → ${accMap.get(tx.toAccountId) || 'Rekening'}`
            : (accMap.get(tx.accountId) || '—');

        document.getElementById('tx-detail-account').textContent = accLabel;
        document.getElementById('tx-detail-category').textContent = tx.categoryName || 'Lainnya';
        document.getElementById('tx-detail-method').textContent = tx.paymentMethod || '—';
        document.getElementById('tx-detail-actor').textContent = tx.createdByName || 'Perangkat Ini';
        document.getElementById('tx-detail-note').textContent = tx.note || 'Tidak ada catatan';

        const voidBanner = document.getElementById('tx-detail-void-banner');
        if (isVoid) {
            voidBanner.textContent = `Transaksi di-VOID: ${tx.voidReason || 'Tanpa keterangan'}`;
            voidBanner.classList.remove('hidden');
        } else {
            voidBanner.classList.add('hidden');
        }

        const systemNotice = document.getElementById('tx-detail-system-notice');
        const legacyBtn = document.getElementById('btn-tx-open-legacy-income');
        if (tx.invoicePaymentId) {
            systemNotice.textContent = 'Transaksi ini terhubung otomatis dengan Pembayaran Invoice. Perubahan/VOID dilakukan langsung dari modul Invoice agar saldo dan status pembayaran tetap konsisten.';
            systemNotice.classList.remove('hidden');
            legacyBtn.classList.add('hidden');
        } else if (tx.legacyIncomeId) {
            systemNotice.textContent = 'Transaksi ini berasal dari Input Pemasukan (Legacy). Kelola dari layar Input Pemasukan agar data tetap sinkron 1:1.';
            systemNotice.classList.remove('hidden');
            legacyBtn.classList.remove('hidden');
        } else {
            systemNotice.classList.add('hidden');
            legacyBtn.classList.add('hidden');
        }

        const allowEdit = canEditTx(tx);
        const allowVoidDel = canVoidOrDeleteTx(tx);
        document.getElementById('btn-tx-edit').classList.toggle('hidden', !allowEdit);
        document.getElementById('btn-tx-open-void').classList.toggle('hidden', !(allowVoidDel && !isVoid));
        document.getElementById('btn-tx-delete').classList.toggle('hidden', !allowVoidDel);
        document.getElementById('tx-void-panel').classList.add('hidden');
        document.getElementById('tx-void-reason').value = '';

        document.getElementById('transaction-detail-modal').classList.remove('hidden');
    }

    async function submitVoidTransaction(e) {
        e.preventDefault();
        const mod = p2();
        const sm = getSyncManager();
        if (!mod || !detailTxId) return;

        const prev = mod.getTransactions().find((t) => t.id === detailTxId);
        if (!prev || !canVoidOrDeleteTx(prev) || prev.status === 'void') {
            appBridge.showToast('Transaksi ini tidak dapat di-VOID');
            return;
        }
        const reason = document.getElementById('tx-void-reason').value.trim();
        if (!reason) { appBridge.showToast('Alasan VOID wajib diisi untuk jejak audit'); return; }

        const ws = sm ? sm.getWorkspace() : null;
        const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
        const actor = appBridge && appBridge.getActorName ? appBridge.getActorName() : '';
        const baseVersion = Number(prev.version) || 1;
        const nowISO = new Date().toISOString();

        const updated = Object.assign({}, prev, {
            status: 'void',
            voidReason: reason,
            updatedBy: user ? user.id : prev.updatedBy,
            updatedByName: actor,
            updatedAt: nowISO,
            version: baseVersion + 1
        });
        mod.upsertLocalTransaction(updated);

        if (sm && ws && user) {
            sm.enqueue({
                table: 'transactions',
                recordId: updated.id,
                op: 'update',
                baseVersion,
                payload: {
                    status: 'void',
                    void_reason: reason,
                    updated_by_name: actor,
                    version: baseVersion
                }
            });
            await sm.flushQueue(appBridge.getSupabase());
        }

        document.getElementById('tx-void-panel').classList.add('hidden');
        openTransactionDetailModal(updated.id);
        if (appBridge && appBridge.renderHomeDashboard) appBridge.renderHomeDashboard();
        appBridge.showToast('Transaksi berhasil di-VOID (saldo otomatis disesuaikan)');
    }

    async function deleteTransactionPermanent() {
        const mod = p2();
        const sm = getSyncManager();
        if (!mod || !detailTxId) return;

        const prev = mod.getTransactions().find((t) => t.id === detailTxId);
        if (!prev || !canVoidOrDeleteTx(prev)) {
            appBridge.showToast('Transaksi ini tidak dapat dihapus');
            return;
        }
        if (!confirm(`Hapus permanen transaksi "${prev.title}"?\nSaran: gunakan VOID agar histori audit tetap tersimpan.`)) return;

        mod.deleteLocalTransaction(prev.id);
        const ws = sm ? sm.getWorkspace() : null;
        const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
        if (sm && ws && user) {
            sm.enqueue({ table: 'transactions', recordId: prev.id, op: 'delete', payload: {} });
            await sm.flushQueue(appBridge.getSupabase());
        }

        document.getElementById('transaction-detail-modal').classList.add('hidden');
        detailTxId = '';
        if (appBridge && appBridge.renderHomeDashboard) appBridge.renderHomeDashboard();
        appBridge.showToast('Transaksi dihapus');
    }

    /* =======================================================================
       INIT & EVENT BINDING
       ======================================================================= */
    function init(bridge) {
        appBridge = bridge;

        const bindClick = (id, fn) => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('click', fn);
        };

        // Tombol aksi cepat di #view-transactions
        bindClick('btn-trx-add-income', () => openTransactionFormModal('income', ''));
        bindClick('btn-trx-add-expense', () => openTransactionFormModal('expense', ''));
        bindClick('btn-trx-toggle-filters', () => {
            const panel = document.getElementById('trx-advanced-filters');
            if (panel) panel.classList.toggle('hidden');
        });
        bindClick('btn-trx-reset-filters', () => {
            filterState = {
                search: '',
                scope: 'all',
                type: 'all',
                period: 'MONTH',
                startDate: '',
                endDate: '',
                accountId: 'ALL',
                categoryName: 'ALL',
                sortBy: 'date_desc',
                showVoid: true
            };
            const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
            setVal('trx-search-input', '');
            setVal('trx-filter-period', 'MONTH');
            setVal('trx-filter-start', '');
            setVal('trx-filter-end', '');
            setVal('trx-filter-account', 'ALL');
            setVal('trx-filter-category', 'ALL');
            setVal('trx-filter-sort', 'date_desc');
            const chk = document.getElementById('trx-filter-show-void');
            if (chk) chk.checked = true;
            renderTransactionsScreen();
        });

        // Scope & Type pills
        document.querySelectorAll('[data-trx-scope]').forEach((btn) => {
            btn.addEventListener('click', () => {
                filterState.scope = btn.getAttribute('data-trx-scope');
                renderTransactionsScreen();
            });
        });
        document.querySelectorAll('[data-trx-type]').forEach((btn) => {
            btn.addEventListener('click', () => {
                filterState.type = btn.getAttribute('data-trx-type');
                renderTransactionsScreen();
            });
        });

        // Inputs filter
        const bindInput = (id, ev, handler) => {
            const el = document.getElementById(id);
            if (el) el.addEventListener(ev, handler);
        };
        bindInput('trx-search-input', 'input', (e) => { filterState.search = e.target.value; renderTransactionsScreen(); });
        bindInput('trx-filter-period', 'change', (e) => { filterState.period = e.target.value; renderTransactionsScreen(); });
        bindInput('trx-filter-start', 'change', (e) => { filterState.startDate = e.target.value; renderTransactionsScreen(); });
        bindInput('trx-filter-end', 'change', (e) => { filterState.endDate = e.target.value; renderTransactionsScreen(); });
        bindInput('trx-filter-account', 'change', (e) => { filterState.accountId = e.target.value; renderTransactionsScreen(); });
        bindInput('trx-filter-category', 'change', (e) => { filterState.categoryName = e.target.value; renderTransactionsScreen(); });
        bindInput('trx-filter-sort', 'change', (e) => { filterState.sortBy = e.target.value; renderTransactionsScreen(); });
        bindInput('trx-filter-show-void', 'change', (e) => { filterState.showVoid = e.target.checked; renderTransactionsScreen(); });

        // Klik item transaksi -> buka modal detail
        const listEl = document.getElementById('trx-preview-list');
        if (listEl) {
            listEl.addEventListener('click', (e) => {
                const card = e.target.closest('[data-open-tx]');
                if (card) openTransactionDetailModal(card.getAttribute('data-open-tx'));
            });
        }

        // Modal form transaksi
        bindClick('btn-close-tx-modal', () => {
            editingTxId = '';
            document.getElementById('transaction-form-modal').classList.add('hidden');
        });
        document.querySelectorAll('[data-tx-form-type]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!editingTxId) setTxFormType(btn.getAttribute('data-tx-form-type'));
            });
        });
        bindInput('tx-input-scope', 'change', () => {
            const curAcc = document.getElementById('tx-input-account') ? document.getElementById('tx-input-account').value : '';
            populateTxFormSelectors(curAcc, '');
        });
        const txForm = document.getElementById('transaction-form');
        if (txForm) txForm.addEventListener('submit', submitTransactionForm);

        // Modal detail transaksi
        bindClick('btn-close-tx-detail', () => {
            detailTxId = '';
            document.getElementById('transaction-detail-modal').classList.add('hidden');
        });
        bindClick('btn-tx-edit', () => {
            const idToEdit = detailTxId;
            document.getElementById('transaction-detail-modal').classList.add('hidden');
            openTransactionFormModal('', idToEdit);
        });
        bindClick('btn-tx-open-void', () => {
            const panel = document.getElementById('tx-void-panel');
            if (panel) panel.classList.toggle('hidden');
        });
        bindClick('btn-tx-delete', deleteTransactionPermanent);
        bindClick('btn-tx-open-legacy-income', () => {
            document.getElementById('transaction-detail-modal').classList.add('hidden');
            if (appBridge && appBridge.switchScreen) appBridge.switchScreen('income');
        });
        const voidForm = document.getElementById('tx-void-form');
        if (voidForm) voidForm.addEventListener('submit', submitVoidTransaction);

        // Backdrop close modals
        ['transaction-form-modal', 'transaction-detail-modal'].forEach((mid) => {
            const m = document.getElementById(mid);
            if (m) {
                m.addEventListener('click', (e) => {
                    if (e.target && e.target.id === mid) {
                        m.classList.add('hidden');
                        if (mid === 'transaction-form-modal') editingTxId = '';
                        if (mid === 'transaction-detail-modal') detailTxId = '';
                    }
                });
            }
        });

        // Switcher Grafik Analisis di Beranda (#home-analysis-card)
        document.querySelectorAll('[data-home-chart-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                homeChartMode = btn.getAttribute('data-home-chart-mode');
                renderHomeAnalysisCard();
            });
        });
        bindClick('btn-home-open-analysis', () => {
            if (appBridge && appBridge.switchScreen) appBridge.switchScreen('analysis');
        });

        renderTransactionsScreen();
        renderHomeAnalysisCard();
    }

    global.FrenProPhase3 = {
        init,
        renderTransactionsScreen,
        renderHomeAnalysisCard,
        openTransactionFormModal,
        openTransactionDetailModal,
        getFilterState: () => Object.assign({}, filterState)
    };
})(typeof window !== 'undefined' ? window : globalThis);
