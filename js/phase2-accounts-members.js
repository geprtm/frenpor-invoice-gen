/* ============================================================================
   FREN PRO — PHASE 2: SHARED WORKSPACE, REKENING, KATEGORI & ANGGOTA TIM
   (js/phase2-accounts-members.js)
   - Multi-rekening (BCA, Mandiri, BRI, BNI, Cash, E-Wallet, Custom)
   - Saldo awal, saldo berjalan (FrenProFinance), mutasi, transfer, penyesuaian saldo
   - Manajemen Kategori Pemasukan & Pengeluaran (default + custom)
   - Manajemen Anggota Workspace (2-10 user, Owner/Admin/Member/Viewer, cabut akses)
   - Integrasi penuh Offline Sync Queue (FrenProSync), Optimistic Lock & Realtime
   ============================================================================ */
(function (global) {
    'use strict';

    const STORAGE_KEY_ACCOUNTS = 'frenpro_accounts_v1';
    const STORAGE_KEY_CATEGORIES = 'frenpro_categories_v1';
    const STORAGE_KEY_TRANSACTIONS = 'frenpro_transactions_v1';
    const STORAGE_KEY_INV_PAYMENTS = 'frenpro_invoice_payments_v1';
    const STORAGE_KEY_BUDGETS = 'frenpro_budgets_v1';

    let accounts = [];
    let categories = [];
    let transactions = [];
    let invoicePayments = [];
    let budgets = [];

    let syncManager = null;
    let wsRealtimeChannel = null;
    let appBridge = null; // { getSupabase, getUser, getActorName, getHideNominal, getInvoices, getIncomes, showToast, switchScreen, renderAll, performLogout, syncNative }

    let activeAccountScope = 'all'; // 'all' | 'business' | 'personal'
    let activeCategoryTab = 'expense'; // 'income' | 'expense'
    let editingAccountId = '';
    let editingCategoryId = '';
    let detailAccountId = '';
    let seededDefaultCategories = false;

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

    function maskAccNum(raw) {
        const s = String(raw || '').trim();
        if (!s) return '';
        if (s.length <= 4) return '••••';
        return '•••• ' + s.slice(-4);
    }

    function genId(prefix) {
        return (prefix || 'fp_') + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    function todayISO() {
        return global.FrenProFinance ? global.FrenProFinance.formatDateISO(new Date()) : new Date().toISOString().slice(0, 10);
    }

    function getRoleLabel(role) {
        const map = { owner: 'OWNER', admin: 'ADMIN', member: 'MEMBER', viewer: 'VIEWER' };
        return map[role] || 'MEMBER';
    }

    function getScopeLabel(scope) {
        if (scope === 'personal') return 'Personal';
        if (scope === 'business') return 'Bisnis';
        return 'Semua';
    }

    function getAccountTypeLabel(tp) {
        const map = { bank: 'Bank', cash: 'Tunai / Cash', ewallet: 'E-Wallet', custom: 'Custom' };
        return map[tp] || 'Bank';
    }

    /* =======================================================================
       LOCAL STORAGE PERSISTENCE (ADITIF — TIDAK MENYENTUH KEY LAMA)
       ======================================================================= */
    function loadPhase2Local() {
        try {
            const rawAcc = localStorage.getItem(STORAGE_KEY_ACCOUNTS);
            if (rawAcc) { const p = JSON.parse(rawAcc); if (Array.isArray(p)) accounts = p; }
        } catch (err) { console.warn('Load accounts error:', err); }
        try {
            const rawCat = localStorage.getItem(STORAGE_KEY_CATEGORIES);
            if (rawCat) { const p = JSON.parse(rawCat); if (Array.isArray(p)) categories = p; }
        } catch (err) { console.warn('Load categories error:', err); }
        try {
            const rawTx = localStorage.getItem(STORAGE_KEY_TRANSACTIONS);
            if (rawTx) { const p = JSON.parse(rawTx); if (Array.isArray(p)) transactions = p; }
        } catch (err) { console.warn('Load transactions error:', err); }
        try {
            const rawIp = localStorage.getItem(STORAGE_KEY_INV_PAYMENTS);
            if (rawIp) { const p = JSON.parse(rawIp); if (Array.isArray(p)) invoicePayments = p; }
        } catch (err) { console.warn('Load invoicePayments error:', err); }
        try {
            const rawBg = localStorage.getItem(STORAGE_KEY_BUDGETS);
            if (rawBg) { const p = JSON.parse(rawBg); if (Array.isArray(p)) budgets = p; }
        } catch (err) { console.warn('Load budgets error:', err); }

        if (categories.length === 0 && global.FrenProFinance) {
            categories = global.FrenProFinance.DEFAULT_CATEGORIES.map((c) => Object.assign({ version: 1 }, c));
            persistCategories();
        }
    }

    function persistAccounts() {
        try { localStorage.setItem(STORAGE_KEY_ACCOUNTS, JSON.stringify(accounts)); } catch (err) { console.warn(err); }
        if (appBridge && appBridge.syncNative) appBridge.syncNative();
    }
    function persistCategories() {
        try { localStorage.setItem(STORAGE_KEY_CATEGORIES, JSON.stringify(categories)); } catch (err) { console.warn(err); }
        if (appBridge && appBridge.syncNative) appBridge.syncNative();
    }
    function persistTransactions() {
        try { localStorage.setItem(STORAGE_KEY_TRANSACTIONS, JSON.stringify(transactions)); } catch (err) { console.warn(err); }
        if (appBridge && appBridge.syncNative) appBridge.syncNative();
    }
    function persistInvoicePayments() {
        try { localStorage.setItem(STORAGE_KEY_INV_PAYMENTS, JSON.stringify(invoicePayments)); } catch (err) { console.warn(err); }
        if (appBridge && appBridge.syncNative) appBridge.syncNative();
    }
    function persistBudgets() {
        try { localStorage.setItem(STORAGE_KEY_BUDGETS, JSON.stringify(budgets)); } catch (err) { console.warn(err); }
        if (appBridge && appBridge.syncNative) appBridge.syncNative();
    }

    /* =======================================================================
       ROW MAPPERS (SNAKE_CASE DB <-> CAMELCASE APP)
       ======================================================================= */
    function mapAccountRow(r) {
        return {
            id: r.id,
            workspaceId: r.workspace_id,
            name: r.name || '',
            provider: r.provider || '',
            accountNumber: r.account_number || '',
            accountType: r.account_type || 'bank',
            workspaceScope: r.workspace_scope || 'business',
            initialBalance: Number(r.initial_balance) || 0,
            initialBalanceDate: r.initial_balance_date || todayISO(),
            note: r.note || '',
            isActive: r.is_active !== false,
            createdBy: r.created_by || null,
            createdByName: r.created_by_name || '',
            updatedBy: r.updated_by || null,
            updatedByName: r.updated_by_name || '',
            createdAt: r.created_at || '',
            updatedAt: r.updated_at || '',
            version: Number(r.version) || 1
        };
    }

    function mapCategoryRow(r) {
        return {
            id: r.id,
            workspaceId: r.workspace_id,
            name: r.name || '',
            type: r.type || 'expense',
            workspaceScope: r.workspace_scope || 'both',
            icon: r.icon || '',
            isDefault: Boolean(r.is_default),
            isActive: r.is_active !== false,
            version: Number(r.version) || 1
        };
    }

    function mapTransactionRow(r) {
        return {
            id: r.id,
            workspaceId: r.workspace_id,
            title: r.title || '',
            amount: Number(r.amount) || 0,
            type: r.type || 'expense',
            workspaceScope: r.workspace_scope || 'business',
            transferKind: r.transfer_kind || null,
            txDate: r.tx_date || todayISO(),
            monthKey: r.month_key || String(r.tx_date || '').slice(0, 7),
            categoryId: r.category_id || null,
            categoryName: r.category_name || 'Lainnya',
            accountId: r.account_id || null,
            toAccountId: r.to_account_id || null,
            paymentMethod: r.payment_method || '',
            note: r.note || '',
            status: r.status || 'completed',
            voidReason: r.void_reason || '',
            invoicePaymentId: r.invoice_payment_id || null,
            legacyIncomeId: r.legacy_income_id || null,
            createdBy: r.created_by || null,
            createdByName: r.created_by_name || '',
            updatedBy: r.updated_by || null,
            updatedByName: r.updated_by_name || '',
            createdAt: r.created_at || '',
            updatedAt: r.updated_at || '',
            version: Number(r.version) || 1
        };
    }

    function mapInvoicePaymentRow(r) {
        return {
            id: r.id,
            workspaceId: r.workspace_id,
            invoiceId: r.invoice_id,
            accountId: r.account_id,
            amount: Number(r.amount) || 0,
            paymentDate: r.payment_date || todayISO(),
            paymentType: r.payment_type || 'partial',
            paymentMethod: r.payment_method || 'Transfer Bank',
            note: r.note || '',
            status: r.status || 'posted',
            voidReason: r.void_reason || '',
            createdBy: r.created_by || null,
            createdByName: r.created_by_name || '',
            version: Number(r.version) || 1
        };
    }

    function mapBudgetRow(r) {
        return {
            id: r.id,
            workspaceId: r.workspace_id,
            monthKey: r.month_key || todayISO().slice(0, 7),
            categoryId: r.category_id || null,
            categoryName: r.category_name || '',
            workspaceScope: r.workspace_scope || 'all',
            limitAmount: Number(r.limit_amount) || 0,
            note: r.note || '',
            isActive: r.is_active !== false,
            version: Number(r.version) || 1
        };
    }

    /* =======================================================================
       SUPABASE SHARED WORKSPACE SYNC & REALTIME
       ======================================================================= */
    async function syncWorkspaceCloud(silent) {
        const sb = appBridge && appBridge.getSupabase ? appBridge.getSupabase() : null;
        const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
        if (!sb || !user || !syncManager) return;

        try {
            // 1. Muat keanggotaan workspace user saat ini
            const memRes = await sb
                .from('workspace_members')
                .select('*')
                .eq('user_id', user.id)
                .order('joined_at', { ascending: true });

            if (memRes.error) {
                if (!silent) appBridge.showToast('Gagal memuat akses workspace: ' + memRes.error.message);
                return;
            }

            const myMemberships = Array.isArray(memRes.data) ? memRes.data : [];
            const activeMem = myMemberships.find((m) => m.status === 'active') || null;
            const revokedMem = myMemberships.find((m) => m.status === 'revoked') || null;

            if (!activeMem) {
                if (revokedMem) {
                    syncManager.setWorkspaceContext(null, revokedMem, []);
                    showRevokedOverlay();
                }
                return;
            }

            const [wsRes, teamRes] = await Promise.all([
                sb.from('workspaces').select('*').eq('id', activeMem.workspace_id).maybeSingle(),
                sb.from('workspace_members').select('*').eq('workspace_id', activeMem.workspace_id).order('joined_at', { ascending: true })
            ]);

            const ws = wsRes && !wsRes.error ? wsRes.data : { id: activeMem.workspace_id, name: 'FREN PRODUCTION', max_members: 10 };
            const team = teamRes && !teamRes.error && Array.isArray(teamRes.data) ? teamRes.data : [activeMem];
            syncManager.setWorkspaceContext(ws, activeMem, team);
            hideRevokedOverlay();

            // 2. WAJIB: Flush antrean offline dulu sebelum pull (anti timpa data offline!)
            await syncManager.flushQueue(sb);

            // 3. Pull semua tabel keuangan workspace
            const [accRes, catRes, txRes, ipRes, bgRes] = await Promise.all([
                sb.from('accounts').select('*').eq('workspace_id', ws.id).order('created_at', { ascending: true }),
                sb.from('categories').select('*').eq('workspace_id', ws.id).order('created_at', { ascending: true }),
                sb.from('transactions').select('*').eq('workspace_id', ws.id).order('tx_date', { ascending: false }).order('created_at', { ascending: false }),
                sb.from('invoice_payments').select('*').eq('workspace_id', ws.id).order('payment_date', { ascending: false }),
                sb.from('budgets').select('*').eq('workspace_id', ws.id).order('month_key', { ascending: false })
            ]);

            if (!accRes.error && Array.isArray(accRes.data)) {
                accounts = syncManager.safeMergeRemoteList('accounts', accounts, accRes.data.map(mapAccountRow));
                persistAccounts();
            }
            if (!catRes.error && Array.isArray(catRes.data)) {
                if (catRes.data.length === 0 && syncManager.canManage() && !seededDefaultCategories && global.FrenProFinance) {
                    seededDefaultCategories = true;
                    await seedDefaultCategoriesToCloud(sb, ws.id, user);
                } else if (catRes.data.length > 0) {
                    categories = syncManager.safeMergeRemoteList('categories', categories, catRes.data.map(mapCategoryRow));
                    persistCategories();
                }
            }
            if (!txRes.error && Array.isArray(txRes.data)) {
                transactions = syncManager.safeMergeRemoteList('transactions', transactions, txRes.data.map(mapTransactionRow));
                persistTransactions();
            }
            if (!ipRes.error && Array.isArray(ipRes.data)) {
                invoicePayments = syncManager.safeMergeRemoteList('invoice_payments', invoicePayments, ipRes.data.map(mapInvoicePaymentRow));
                persistInvoicePayments();
            }
            if (!bgRes.error && Array.isArray(bgRes.data)) {
                budgets = syncManager.safeMergeRemoteList('budgets', budgets, bgRes.data.map(mapBudgetRow));
                persistBudgets();
            }

            updateDrawerWorkspaceMeta();
            renderPhase2Views();
        } catch (err) {
            console.error('syncWorkspaceCloud error:', err);
            if (!silent && appBridge) appBridge.showToast('Sync gagal: ' + (err && err.message ? err.message : 'Koneksi terputus'));
        }
    }

    async function seedDefaultCategoriesToCloud(sb, workspaceId, user) {
        const actor = appBridge ? appBridge.getActorName() : '';
        const rows = global.FrenProFinance.DEFAULT_CATEGORIES.map((c) => ({
            id: c.id + '_' + workspaceId.slice(-6),
            workspace_id: workspaceId,
            name: c.name,
            type: c.type,
            workspace_scope: c.workspaceScope,
            icon: c.icon,
            is_default: true,
            is_active: true,
            created_by: user.id,
            created_by_name: actor,
            updated_by: user.id,
            updated_by_name: actor
        }));
        const res = await sb.from('categories').upsert(rows, { onConflict: 'id', ignoreDuplicates: true }).select();
        if (!res.error && Array.isArray(res.data) && res.data.length > 0) {
            categories = res.data.map(mapCategoryRow);
            persistCategories();
        }
    }

    function subscribeWorkspaceRealtime() {
        const sb = appBridge && appBridge.getSupabase ? appBridge.getSupabase() : null;
        const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
        const ws = syncManager ? syncManager.getWorkspace() : null;
        if (!sb || !user || !ws) return;

        if (wsRealtimeChannel) {
            try { sb.removeChannel(wsRealtimeChannel); } catch (err) { console.warn(err); }
            wsRealtimeChannel = null;
        }

        const filterStr = 'workspace_id=eq.' + ws.id;
        wsRealtimeChannel = sb
            .channel('frenpro-ws-finance-' + ws.id)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'workspaces', filter: 'id=eq.' + ws.id }, (payload) => {
                if (payload.new) {
                    syncManager.setWorkspaceContext(payload.new, syncManager.getMembership(), syncManager.getMembers());
                    updateDrawerWorkspaceMeta();
                    renderMembersModal();
                }
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'workspace_members', filter: filterStr }, (payload) => {
                if (payload.new && payload.new.user_id === user.id && payload.new.status === 'revoked') {
                    try { sb.removeAllChannels(); } catch (e) {}
                    wsRealtimeChannel = null;
                    showRevokedOverlay();
                    return;
                }
                syncWorkspaceCloud(true);
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'accounts', filter: filterStr }, (payload) => {
                applyRealtimeDelta(accounts, payload, mapAccountRow, persistAccounts);
                renderPhase2Views();
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'categories', filter: filterStr }, (payload) => {
                applyRealtimeDelta(categories, payload, mapCategoryRow, persistCategories);
                renderCategoriesModal();
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'transactions', filter: filterStr }, (payload) => {
                applyRealtimeDelta(transactions, payload, mapTransactionRow, persistTransactions);
                renderPhase2Views();
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'invoice_payments', filter: filterStr }, (payload) => {
                applyRealtimeDelta(invoicePayments, payload, mapInvoicePaymentRow, persistInvoicePayments);
                renderPhase2Views();
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'budgets', filter: filterStr }, (payload) => {
                applyRealtimeDelta(budgets, payload, mapBudgetRow, persistBudgets);
                renderPhase2Views();
            })
            .subscribe();
    }

    function applyRealtimeDelta(listRef, payload, mapper, persistFn) {
        if (payload.eventType === 'DELETE' && payload.old && payload.old.id) {
            const idx = listRef.findIndex((item) => item.id === payload.old.id);
            if (idx >= 0) listRef.splice(idx, 1);
            persistFn();
            return;
        }
        if (payload.new && payload.new.id) {
            const incoming = mapper(payload.new);
            const idx = listRef.findIndex((item) => item.id === incoming.id);
            if (idx >= 0) listRef[idx] = incoming;
            else listRef.unshift(incoming);
            persistFn();
        }
    }

    function disconnectWorkspaceRealtime() {
        const sb = appBridge && appBridge.getSupabase ? appBridge.getSupabase() : null;
        if (sb && wsRealtimeChannel) {
            try { sb.removeChannel(wsRealtimeChannel); } catch (e) {}
        }
        wsRealtimeChannel = null;
    }

    /* =======================================================================
       SYNC STATUS BANNER & CONFLICT RESOLUTION UI
       ======================================================================= */
    function renderSyncBanner(summary) {
        const bar = document.getElementById('sync-status-banner');
        const textEl = document.getElementById('sync-status-text');
        const retryBtn = document.getElementById('btn-sync-retry');
        const conflictBtn = document.getElementById('btn-sync-open-conflicts');
        if (!bar || !textEl) return;

        if (summary.conflictCount > 0) {
            bar.classList.remove('hidden');
            textEl.textContent = `${summary.conflictCount} konflik sinkronisasi perlu diselesaikan`;
            if (retryBtn) retryBtn.classList.add('hidden');
            if (conflictBtn) conflictBtn.classList.remove('hidden');
        } else if (summary.failedCount > 0) {
            bar.classList.remove('hidden');
            textEl.textContent = `${summary.failedCount} data gagal sinkron — ketuk Coba Lagi`;
            if (retryBtn) retryBtn.classList.remove('hidden');
            if (conflictBtn) conflictBtn.classList.add('hidden');
        } else if (summary.pendingCount > 0) {
            bar.classList.remove('hidden');
            textEl.textContent = `${summary.pendingCount} perubahan menunggu koneksi (Pending Sync)`;
            if (retryBtn) retryBtn.classList.remove('hidden');
            if (conflictBtn) conflictBtn.classList.add('hidden');
        } else {
            bar.classList.add('hidden');
        }
    }

    function renderConflictsModal() {
        const listEl = document.getElementById('conflicts-list');
        if (!listEl || !syncManager) return;
        const list = syncManager.getConflicts();
        if (list.length === 0) {
            listEl.innerHTML = '<div class="text-center py-6 text-[12px] t-muted">Tidak ada konflik sinkronisasi.</div>';
            return;
        }
        listEl.innerHTML = list.map((c) => `
            <div class="rounded-[16px] bg-soft p-3.5 space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <span class="fp-badge fp-badge-amber">${esc(c.table.toUpperCase())}</span>
                    <span class="text-[10px] t-muted">v${esc(c.baseVersion || '?')} → Server v${esc(c.serverData && c.serverData.version || '?')}</span>
                </div>
                <div class="text-[11.5px] font-bold t-primary">${esc(c.message)}</div>
                <div class="text-[10.5px] t-muted">Server terakhir diubah oleh: ${esc((c.serverData && c.serverData.updated_by_name) || 'Anggota lain')}</div>
                <div class="grid grid-cols-2 gap-2 pt-1">
                    <button type="button" data-resolve-id="${esc(c.conflictId)}" data-resolve-mode="use_server" class="fp-btn fp-btn-glass py-2 text-[10px]">Pakai Versi Server</button>
                    <button type="button" data-resolve-id="${esc(c.conflictId)}" data-resolve-mode="force_local" class="fp-btn fp-btn-primary py-2 text-[10px]">Timpa Versi Saya</button>
                </div>
            </div>
        `).join('');
    }

    function showRevokedOverlay() {
        const el = document.getElementById('revoked-overlay');
        if (el) el.classList.remove('hidden');
    }
    function hideRevokedOverlay() {
        const el = document.getElementById('revoked-overlay');
        if (el) el.classList.add('hidden');
    }

    function updateDrawerWorkspaceMeta() {
        const roleEl = document.getElementById('drawer-user-role-badge');
        const membersCountEl = document.getElementById('drawer-members-count');
        if (!syncManager) return;
        const role = syncManager.getRole();
        const activeMembers = syncManager.getMembers().filter((m) => m.status === 'active');
        if (roleEl) {
            if (role) {
                roleEl.textContent = getRoleLabel(role);
                roleEl.classList.remove('hidden');
            } else {
                roleEl.classList.add('hidden');
            }
        }
        if (membersCountEl) {
            const ws = syncManager.getWorkspace();
            const maxM = (ws && ws.max_members) || 10;
            membersCountEl.textContent = `${activeMembers.length}/${maxM}`;
        }
    }

    /* =======================================================================
       RENDER SCREEN: REKENING (#view-accounts)
       ======================================================================= */
    function renderAccountsScreen() {
        if (!global.FrenProFinance || !document.getElementById('accounts-list')) return;
        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const legacyIncs = appBridge && appBridge.getIncomes ? appBridge.getIncomes() : [];
        const allBalances = global.FrenProFinance.computeAccountBalances(accounts, transactions, legacyIncs);
        const filtered = activeAccountScope === 'all'
            ? allBalances
            : allBalances.filter((a) => a.workspaceScope === activeAccountScope);

        const activeBalances = filtered.filter((a) => a.isActive);
        const totalSaldo = activeBalances.reduce((s, a) => s + a.currentBalance, 0);
        const bizSaldo = allBalances.filter((a) => a.isActive && a.workspaceScope === 'business').reduce((s, a) => s + a.currentBalance, 0);
        const persSaldo = allBalances.filter((a) => a.isActive && a.workspaceScope === 'personal').reduce((s, a) => s + a.currentBalance, 0);

        const totalEl = document.getElementById('acc-total-balance');
        const bizEl = document.getElementById('acc-biz-balance');
        const persEl = document.getElementById('acc-pers-balance');
        const countEl = document.getElementById('acc-count-badge');
        if (totalEl) totalEl.textContent = hideNom ? 'Rp ••••••••' : fmtIDR(totalSaldo);
        if (bizEl) bizEl.textContent = hideNom ? 'Rp •••••' : fmtIDR(bizSaldo);
        if (persEl) persEl.textContent = hideNom ? 'Rp •••••' : fmtIDR(persSaldo);
        if (countEl) countEl.textContent = `${activeBalances.length} AKTIF`;

        // RBAC tombol aksi
        const canManage = !syncManager || !syncManager.getWorkspace() || syncManager.canManage();
        const canWrite = !syncManager || !syncManager.getWorkspace() || syncManager.canWrite();
        const addBtn = document.getElementById('btn-open-add-account');
        const trfBtn = document.getElementById('btn-open-transfer-modal');
        if (addBtn) addBtn.classList.toggle('hidden', !canManage);
        if (trfBtn) trfBtn.classList.toggle('hidden', !canWrite);

        document.querySelectorAll('[data-acc-scope]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-acc-scope') === activeAccountScope);
        });

        const listEl = document.getElementById('accounts-list');
        if (!listEl) return;

        if (filtered.length === 0) {
            listEl.innerHTML = `
                <div class="fp-glass-card text-center py-8 px-5 space-y-2">
                    <div class="text-[13px] font-bold t-primary">Belum Ada Rekening</div>
                    <p class="text-[11.5px] t-muted leading-relaxed">
                        Tambahkan rekening bank (BCA, Mandiri, BRI, BNI), Cash, atau E-Wallet untuk melacak saldo &amp; mutasi secara otomatis.
                    </p>
                </div>
            `;
            return;
        }

        listEl.innerHTML = filtered.map((acc) => `
            <div data-open-account="${esc(acc.id)}" class="fp-glass-card fp-glass-card-interactive p-4 space-y-2.5 cursor-pointer ${acc.isActive ? '' : 'opacity-60'}">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <span class="text-[13.5px] font-bold t-primary truncate">${esc(acc.name)}</span>
                            <span class="fp-badge ${acc.workspaceScope === 'business' ? 'fp-badge-mono' : 'fp-badge-green'}">${esc(getScopeLabel(acc.workspaceScope).toUpperCase())}</span>
                            ${acc.isActive ? '' : '<span class="fp-badge fp-badge-amber">NONAKTIF</span>'}
                        </div>
                        <div class="text-[11px] t-muted mt-0.5 truncate">
                            ${esc(acc.provider || getAccountTypeLabel(acc.accountType))}${acc.accountNumber ? ' · ' + esc(maskAccNum(acc.accountNumber)) : ''} · ${acc.txCount} mutasi
                        </div>
                    </div>
                    <div class="text-right shrink-0">
                        <div class="text-[14px] font-extrabold ${acc.currentBalance < 0 ? 't-red' : 't-primary'}">${hideNom ? 'Rp •••••' : fmtIDR(acc.currentBalance)}</div>
                        <div class="text-[10px] t-muted">Awal: ${hideNom ? '••••' : fmtIDR(acc.initialBalance)}</div>
                    </div>
                </div>
            </div>
        `).join('');
    }

    function renderTransactionsPreviewScreen() {
        const listEl = document.getElementById('trx-preview-list');
        const countEl = document.getElementById('trx-preview-count');
        if (!listEl || !global.FrenProFinance) return;
        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const legacyIncs = appBridge && appBridge.getIncomes ? appBridge.getIncomes() : [];
        const eff = global.FrenProFinance.buildEffectiveTransactions(transactions, legacyIncs)
            .slice()
            .sort((a, b) => (b.txDate || '').localeCompare(a.txDate || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));

        if (countEl) countEl.textContent = `${eff.length} TRX`;
        if (eff.length === 0) {
            listEl.innerHTML = '<div class="fp-glass-card text-center py-7 px-4 text-[12px] t-muted">Belum ada transaksi tercatat. Gunakan tombol Transfer atau Input Pemasukan, dan pusat transaksi lengkap akan diperluas di Phase 3.</div>';
            return;
        }
        const accMap = new Map(accounts.map((a) => [a.id, a.name]));
        listEl.innerHTML = eff.slice(0, 25).map((tx) => {
            const isVoid = tx.status === 'void';
            const badge = tx.type === 'income' ? ['fp-badge-green', 'MASUK']
                : tx.type === 'expense' ? ['fp-badge-amber', 'KELUAR']
                : tx.type === 'transfer' ? ['fp-badge-mono', 'TRANSFER']
                : ['fp-badge-mono', 'ADJUST'];
            const prefix = tx.type === 'income' ? '+ ' : tx.type === 'expense' ? '- ' : '';
            const accInfo = tx.type === 'transfer'
                ? `${accMap.get(tx.accountId) || 'Rekening'} → ${accMap.get(tx.toAccountId) || 'Rekening'}`
                : (accMap.get(tx.accountId) || tx.categoryName || '');
            return `
                <div class="fp-glass-card p-3.5 flex items-center justify-between gap-2.5 ${isVoid ? 'opacity-50 line-through' : ''}">
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5">
                            <span class="fp-badge ${badge[0]}">${badge[1]}</span>
                            <span class="text-[12.5px] font-bold t-primary truncate">${esc(tx.title)}</span>
                        </div>
                        <div class="text-[10.5px] t-muted mt-0.5 truncate">${esc(tx.txDate)} · ${esc(accInfo)}${tx.createdByName ? ' · ' + esc(tx.createdByName) : ''}</div>
                    </div>
                    <div class="text-[12.5px] font-extrabold ${tx.type === 'income' ? 't-green' : tx.type === 'expense' ? 't-red' : 't-primary'} shrink-0">
                        ${hideNom ? 'Rp •••••' : prefix + fmtIDR(tx.amount)}
                    </div>
                </div>
            `;
        }).join('');
    }

    function renderAnalysisPreviewScreen() {
        const container = document.getElementById('analysis-preview-body');
        if (!container || !global.FrenProFinance || !global.FrenProCharts) return;
        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const summary = global.FrenProFinance.computeFinanceSummary({
            accounts,
            transactions,
            legacyIncomes: appBridge ? appBridge.getIncomes() : [],
            invoices: appBridge ? appBridge.getInvoices() : [],
            invoicePayments,
            period: 'MONTH',
            scope: 'all'
        });
        const trends = global.FrenProFinance.computeMonthlyTrends(
            transactions,
            appBridge ? appBridge.getIncomes() : [],
            { months: 6 }
        );
        const v = (n) => (hideNom ? 'Rp •••••' : fmtIDR(n));

        container.innerHTML = `
            <div class="grid grid-cols-2 gap-2.5">
                <div class="fp-glass-card p-3.5">
                    <div class="text-[10px] font-semibold t-muted">Kas Masuk (Bulan Ini)</div>
                    <div class="text-[14px] font-extrabold t-green mt-1">${v(summary.totalCashIn)}</div>
                </div>
                <div class="fp-glass-card p-3.5">
                    <div class="text-[10px] font-semibold t-muted">Pengeluaran (Bulan Ini)</div>
                    <div class="text-[14px] font-extrabold t-red mt-1">${v(summary.totalExpense)}</div>
                </div>
                <div class="fp-glass-card p-3.5">
                    <div class="text-[10px] font-semibold t-muted">Omzet Invoice</div>
                    <div class="text-[14px] font-extrabold t-primary mt-1">${v(summary.invoiceOmzet)}</div>
                </div>
                <div class="fp-glass-card p-3.5">
                    <div class="text-[10px] font-semibold t-muted">Total Piutang</div>
                    <div class="text-[14px] font-extrabold t-primary mt-1">${v(summary.totalReceivables)}</div>
                </div>
            </div>
            <div class="fp-glass-card p-4 space-y-2">
                <div class="flex items-center justify-between">
                    <div class="fp-font-pixel text-[9.5px] t-muted">TREN 6 BULAN (MASUK VS KELUAR)</div>
                    <span class="fp-badge fp-badge-mono">LIVE</span>
                </div>
                ${global.FrenProCharts.renderIncomeExpenseBarSVG(trends)}
            </div>
        `;
    }

    function renderPhase2Views() {
        renderAccountsScreen();
        if (global.FrenProPhase3 && typeof global.FrenProPhase3.renderTransactionsScreen === 'function') {
            global.FrenProPhase3.renderTransactionsScreen();
        } else {
            renderTransactionsPreviewScreen();
        }
        if (global.FrenProPhase5 && typeof global.FrenProPhase5.renderAnalysisScreen === 'function') {
            global.FrenProPhase5.renderAnalysisScreen();
            global.FrenProPhase5.renderHomeV2Widgets();
        } else {
            renderAnalysisPreviewScreen();
            if (global.FrenProPhase3 && typeof global.FrenProPhase3.renderHomeAnalysisCard === 'function') {
                global.FrenProPhase3.renderHomeAnalysisCard();
            }
        }
        if (global.FrenProPhase4 && typeof global.FrenProPhase4.refreshInvoicePaymentUI === 'function') {
            global.FrenProPhase4.refreshInvoicePaymentUI();
        }
        if (global.FrenProPhase6 && typeof global.FrenProPhase6.renderPhase6Views === 'function') {
            global.FrenProPhase6.renderPhase6Views();
        }
    }

    /* =======================================================================
       CRUD REKENING (ADD, EDIT, TOGGLE ACTIVE, DELETE, DETAIL & ADJUSTMENT)
       ======================================================================= */
    function openAccountFormModal(accId) {
        if (syncManager && syncManager.getWorkspace() && !syncManager.canManage()) {
            appBridge.showToast('Hanya Owner dan Admin yang dapat mengelola rekening');
            return;
        }
        editingAccountId = accId || '';
        const existing = editingAccountId ? accounts.find((a) => a.id === editingAccountId) : null;
        document.getElementById('account-modal-title').textContent = existing ? 'Edit Rekening' : 'Tambah Rekening';
        document.getElementById('acc-input-name').value = existing ? existing.name : '';
        document.getElementById('acc-input-provider').value = existing ? existing.provider : 'BCA';
        document.getElementById('acc-input-number').value = existing ? existing.accountNumber : '';
        document.getElementById('acc-input-type').value = existing ? existing.accountType : 'bank';
        document.getElementById('acc-input-scope').value = existing ? existing.workspaceScope : 'business';
        document.getElementById('acc-input-balance').value = existing ? String(existing.initialBalance) : '0';
        document.getElementById('acc-input-date').value = existing ? existing.initialBalanceDate : todayISO();
        document.getElementById('acc-input-note').value = existing ? existing.note : '';
        document.getElementById('acc-input-balance').disabled = Boolean(existing);
        document.getElementById('acc-input-date').disabled = Boolean(existing);
        document.getElementById('acc-balance-edit-hint').classList.toggle('hidden', !existing);
        document.getElementById('account-form-modal').classList.remove('hidden');
    }

    async function saveAccountForm(e) {
        e.preventDefault();
        const name = document.getElementById('acc-input-name').value.trim();
        const provider = document.getElementById('acc-input-provider').value.trim();
        const accountNumber = document.getElementById('acc-input-number').value.trim();
        const accountType = document.getElementById('acc-input-type').value;
        const workspaceScope = document.getElementById('acc-input-scope').value;
        const initialBalance = Number(document.getElementById('acc-input-balance').value) || 0;
        const initialBalanceDate = document.getElementById('acc-input-date').value || todayISO();
        const note = document.getElementById('acc-input-note').value.trim();

        if (!name) { appBridge.showToast('Nama rekening wajib diisi'); return; }

        const ws = syncManager ? syncManager.getWorkspace() : null;
        const user = appBridge.getUser();
        const actor = appBridge.getActorName();
        const nowISO = new Date().toISOString();

        let shouldFlush = false;
        if (editingAccountId) {
            const idx = accounts.findIndex((a) => a.id === editingAccountId);
            if (idx < 0) return;
            const prev = accounts[idx];
            const baseVersion = Number(prev.version) || 1;
            const updated = Object.assign({}, prev, {
                name, provider, accountNumber, accountType, workspaceScope, note,
                updatedByName: actor, updatedAt: nowISO, version: baseVersion + 1
            });
            accounts[idx] = updated;
            persistAccounts();
            if (syncManager && ws && user) {
                syncManager.enqueue({
                    table: 'accounts',
                    recordId: updated.id,
                    op: 'update',
                    baseVersion,
                    payload: {
                        name, provider, account_number: accountNumber, account_type: accountType,
                        workspace_scope: workspaceScope, note, updated_by_name: actor, version: baseVersion
                    }
                });
                shouldFlush = true;
            }
            appBridge.showToast('Rekening diperbarui');
        } else {
            const rec = {
                id: genId('acc_'),
                workspaceId: ws ? ws.id : 'local',
                name, provider, accountNumber, accountType, workspaceScope,
                initialBalance, initialBalanceDate, note, isActive: true,
                createdBy: user ? user.id : null, createdByName: actor,
                updatedBy: user ? user.id : null, updatedByName: actor,
                createdAt: nowISO, updatedAt: nowISO, version: 1
            };
            accounts.push(rec);
            persistAccounts();
            if (syncManager && ws && user) {
                syncManager.enqueue({
                    table: 'accounts',
                    recordId: rec.id,
                    op: 'insert',
                    payload: {
                        id: rec.id, workspace_id: ws.id, name, provider, account_number: accountNumber,
                        account_type: accountType, workspace_scope: workspaceScope,
                        initial_balance: initialBalance, initial_balance_date: initialBalanceDate,
                        note, is_active: true, created_by_name: actor, updated_by_name: actor
                    }
                });
                shouldFlush = true;
            }
            appBridge.showToast('Rekening baru ditambahkan');
        }

        document.getElementById('account-form-modal').classList.add('hidden');
        renderPhase2Views();
        if (detailAccountId) openAccountDetailModal(detailAccountId);
        if (shouldFlush && syncManager) {
            await syncManager.flushQueue(appBridge.getSupabase());
        }
    }

    function openAccountDetailModal(accId) {
        detailAccountId = accId;
        const hideNom = appBridge && appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const legacyIncs = appBridge ? appBridge.getIncomes() : [];
        const bal = global.FrenProFinance.computeAccountBalances(accounts, transactions, legacyIncs).find((a) => a.id === accId);
        const acc = accounts.find((a) => a.id === accId);
        if (!bal || !acc) return;

        document.getElementById('acc-detail-name').textContent = acc.name;
        document.getElementById('acc-detail-meta').textContent = `${acc.provider || getAccountTypeLabel(acc.accountType)} · ${getScopeLabel(acc.workspaceScope)}${acc.accountNumber ? ' · ' + maskAccNum(acc.accountNumber) : ''}`;
        document.getElementById('acc-detail-balance').textContent = hideNom ? 'Rp ••••••••' : fmtIDR(bal.currentBalance);
        document.getElementById('acc-detail-initial').textContent = hideNom ? 'Rp •••••' : fmtIDR(bal.initialBalance);
        document.getElementById('acc-detail-in').textContent = hideNom ? 'Rp •••••' : fmtIDR(bal.totalIn + bal.transferIn);
        document.getElementById('acc-detail-out').textContent = hideNom ? 'Rp •••••' : fmtIDR(bal.totalOut + bal.transferOut);

        const canManage = !syncManager || !syncManager.getWorkspace() || syncManager.canManage();
        document.getElementById('acc-detail-admin-actions').classList.toggle('hidden', !canManage);
        document.getElementById('btn-acc-toggle-active').textContent = acc.isActive ? 'Nonaktifkan' : 'Aktifkan Kembali';

        const mutasi = transactions
            .filter((t) => (t.accountId === accId || t.toAccountId === accId))
            .sort((a, b) => (b.txDate || '').localeCompare(a.txDate || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));

        const mutListEl = document.getElementById('acc-detail-mutations');
        if (mutasi.length === 0) {
            mutListEl.innerHTML = '<div class="text-center py-5 text-[11.5px] t-muted">Belum ada mutasi pada rekening ini.</div>';
        } else {
            mutListEl.innerHTML = mutasi.slice(0, 30).map((t) => {
                const isIn = (t.type === 'income') || (t.type === 'transfer' && t.toAccountId === accId) || (t.type === 'adjustment' && t.transferKind !== 'owner_draw');
                return `
                    <div class="rounded-[14px] bg-soft px-3 py-2.5 flex items-center justify-between gap-2 ${t.status === 'void' ? 'opacity-50 line-through' : ''}">
                        <div class="min-w-0 flex-1">
                            <div class="text-[12px] font-bold t-primary truncate">${esc(t.title)}</div>
                            <div class="text-[10px] t-muted">${esc(t.txDate)} · ${esc(t.type.toUpperCase())}${t.note ? ' · ' + esc(t.note) : ''}</div>
                        </div>
                        <div class="text-[12px] font-extrabold ${isIn ? 't-green' : 't-red'} shrink-0">
                            ${hideNom ? '••••' : (isIn ? '+ ' : '- ') + fmtIDR(t.amount)}
                        </div>
                    </div>
                `;
            }).join('');
        }

        document.getElementById('account-detail-modal').classList.remove('hidden');
    }

    async function toggleAccountActive() {
        const idx = accounts.findIndex((a) => a.id === detailAccountId);
        if (idx < 0) return;
        const prev = accounts[idx];
        const nextActive = !prev.isActive;
        const baseVersion = Number(prev.version) || 1;
        const actor = appBridge.getActorName();
        accounts[idx] = Object.assign({}, prev, { isActive: nextActive, version: baseVersion + 1, updatedByName: actor });
        persistAccounts();

        const ws = syncManager ? syncManager.getWorkspace() : null;
        if (syncManager && ws && appBridge.getUser()) {
            syncManager.enqueue({
                table: 'accounts',
                recordId: prev.id,
                op: 'update',
                baseVersion,
                payload: { is_active: nextActive, updated_by_name: actor, version: baseVersion }
            });
            await syncManager.flushQueue(appBridge.getSupabase());
        }
        appBridge.showToast(nextActive ? 'Rekening diaktifkan kembali' : 'Rekening dinonaktifkan (histori tetap aman)');
        renderPhase2Views();
        openAccountDetailModal(detailAccountId);
    }

    async function deleteAccountWithValidation() {
        const idx = accounts.findIndex((a) => a.id === detailAccountId);
        if (idx < 0) return;
        const acc = accounts[idx];
        const hasTx = transactions.some((t) => t.accountId === acc.id || t.toAccountId === acc.id)
            || invoicePayments.some((p) => p.accountId === acc.id);
        if (hasTx) {
            appBridge.showToast('Rekening sudah punya histori mutasi — gunakan tombol Nonaktifkan agar histori aman');
            return;
        }
        if (!confirm(`Hapus rekening "${acc.name}" secara permanen?`)) return;

        accounts.splice(idx, 1);
        persistAccounts();
        const ws = syncManager ? syncManager.getWorkspace() : null;
        if (syncManager && ws && appBridge.getUser()) {
            syncManager.enqueue({ table: 'accounts', recordId: acc.id, op: 'delete', payload: {} });
            await syncManager.flushQueue(appBridge.getSupabase());
        }
        document.getElementById('account-detail-modal').classList.add('hidden');
        detailAccountId = '';
        renderPhase2Views();
        appBridge.showToast('Rekening dihapus');
    }

    async function submitBalanceAdjustment(e) {
        e.preventDefault();
        const acc = accounts.find((a) => a.id === detailAccountId);
        if (!acc) return;
        const targetBalance = Number(document.getElementById('adj-target-balance').value);
        const note = document.getElementById('adj-note').value.trim();
        if (!Number.isFinite(targetBalance)) { appBridge.showToast('Masukkan saldo aktual yang valid'); return; }
        if (!note) { appBridge.showToast('Alasan penyesuaian saldo wajib diisi'); return; }

        const legacyIncs = appBridge ? appBridge.getIncomes() : [];
        const bal = global.FrenProFinance.computeAccountBalances(accounts, transactions, legacyIncs).find((a) => a.id === acc.id);
        const diff = global.FrenProFinance.roundMoney(targetBalance - (bal ? bal.currentBalance : 0));
        if (diff === 0) { appBridge.showToast('Saldo sudah sama dengan target'); return; }

        const ws = syncManager ? syncManager.getWorkspace() : null;
        const user = appBridge.getUser();
        const actor = appBridge.getActorName();
        const txDate = todayISO();
        const nowISO = new Date().toISOString();
        const isOut = diff < 0;
        const txRec = {
            id: genId('trx_adj_'),
            workspaceId: ws ? ws.id : 'local',
            title: `Penyesuaian Saldo (${acc.name})`,
            amount: Math.abs(diff),
            type: 'adjustment',
            workspaceScope: acc.workspaceScope,
            transferKind: isOut ? 'owner_draw' : 'owner_deposit',
            txDate,
            monthKey: txDate.slice(0, 7),
            categoryId: null,
            categoryName: 'Penyesuaian Saldo',
            accountId: acc.id,
            toAccountId: null,
            paymentMethod: 'Penyesuaian',
            note,
            status: 'completed',
            createdBy: user ? user.id : null,
            createdByName: actor,
            updatedByName: actor,
            createdAt: nowISO,
            updatedAt: nowISO,
            version: 1
        };

        transactions.unshift(txRec);
        persistTransactions();
        document.getElementById('acc-adjust-form').reset();
        document.getElementById('acc-adjust-panel').classList.add('hidden');
        renderPhase2Views();
        openAccountDetailModal(detailAccountId);
        appBridge.showToast('Penyesuaian saldo tercatat');

        if (syncManager && ws && user) {
            syncManager.enqueue({
                table: 'transactions',
                recordId: txRec.id,
                op: 'insert',
                payload: {
                    id: txRec.id, workspace_id: ws.id, title: txRec.title, amount: txRec.amount,
                    type: 'adjustment', workspace_scope: txRec.workspaceScope, transfer_kind: txRec.transferKind,
                    tx_date: txRec.txDate, month_key: txRec.monthKey, category_name: txRec.categoryName,
                    account_id: txRec.accountId, payment_method: txRec.paymentMethod, note: txRec.note,
                    status: 'completed', created_by_name: actor, updated_by_name: actor
                }
            });
            await syncManager.flushQueue(appBridge.getSupabase());
        }
    }

    /* =======================================================================
       TRANSFER ANTAR-REKENING
       ======================================================================= */
    function openTransferModal() {
        const activeAccs = accounts.filter((a) => a.isActive);
        if (activeAccs.length < 2) {
            appBridge.showToast('Minimal perlu 2 rekening aktif untuk transfer antar-rekening');
            return;
        }
        const optsHtml = activeAccs.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (${esc(getScopeLabel(a.workspaceScope))})</option>`).join('');
        const srcEl = document.getElementById('trf-source-account');
        const dstEl = document.getElementById('trf-dest-account');
        srcEl.innerHTML = optsHtml;
        dstEl.innerHTML = optsHtml;
        if (activeAccs.length >= 2) dstEl.selectedIndex = 1;
        document.getElementById('trf-amount').value = '';
        document.getElementById('trf-date').value = todayISO();
        document.getElementById('trf-note').value = '';
        document.getElementById('transfer-modal').classList.remove('hidden');
    }

    async function submitTransferForm(e) {
        e.preventDefault();
        const srcId = document.getElementById('trf-source-account').value;
        const dstId = document.getElementById('trf-dest-account').value;
        const amount = Number(document.getElementById('trf-amount').value) || 0;
        const txDate = document.getElementById('trf-date').value || todayISO();
        const note = document.getElementById('trf-note').value.trim();

        if (!srcId || !dstId || srcId === dstId) { appBridge.showToast('Rekening sumber dan tujuan harus berbeda'); return; }
        if (amount <= 0) { appBridge.showToast('Nominal transfer harus lebih dari 0'); return; }

        const src = accounts.find((a) => a.id === srcId);
        const dst = accounts.find((a) => a.id === dstId);
        let transferKind = 'internal';
        if (src && dst && src.workspaceScope === 'business' && dst.workspaceScope === 'personal') transferKind = 'owner_draw';
        else if (src && dst && src.workspaceScope === 'personal' && dst.workspaceScope === 'business') transferKind = 'owner_deposit';

        const ws = syncManager ? syncManager.getWorkspace() : null;
        const user = appBridge.getUser();
        const actor = appBridge.getActorName();
        const nowISO = new Date().toISOString();
        const title = transferKind === 'owner_draw'
            ? `Penarikan Pemilik (${src.name} → ${dst.name})`
            : `Transfer ${src ? src.name : ''} → ${dst ? dst.name : ''}`;

        const rec = {
            id: genId('trx_trf_'),
            workspaceId: ws ? ws.id : 'local',
            title,
            amount,
            type: 'transfer',
            workspaceScope: src ? src.workspaceScope : 'business',
            transferKind,
            txDate,
            monthKey: txDate.slice(0, 7),
            categoryId: null,
            categoryName: transferKind === 'owner_draw' ? 'Penarikan Pemilik' : 'Transfer Internal',
            accountId: srcId,
            toAccountId: dstId,
            paymentMethod: 'Transfer',
            note,
            status: 'completed',
            createdBy: user ? user.id : null,
            createdByName: actor,
            updatedByName: actor,
            createdAt: nowISO,
            updatedAt: nowISO,
            version: 1
        };

        transactions.unshift(rec);
        persistTransactions();
        document.getElementById('transfer-modal').classList.add('hidden');
        renderPhase2Views();
        appBridge.showToast('Transfer antar-rekening berhasil dicatat');

        if (syncManager && ws && user) {
            syncManager.enqueue({
                table: 'transactions',
                recordId: rec.id,
                op: 'insert',
                payload: {
                    id: rec.id, workspace_id: ws.id, title: rec.title, amount: rec.amount,
                    type: 'transfer', workspace_scope: rec.workspaceScope, transfer_kind: rec.transferKind,
                    tx_date: rec.txDate, month_key: rec.monthKey, category_name: rec.categoryName,
                    account_id: rec.accountId, to_account_id: rec.toAccountId,
                    payment_method: rec.paymentMethod, note: rec.note, status: 'completed',
                    created_by_name: actor, updated_by_name: actor
                }
            });
            await syncManager.flushQueue(appBridge.getSupabase());
        }
    }

    /* =======================================================================
       MANAJEMEN KATEGORI
       ======================================================================= */
    function renderCategoriesModal() {
        document.querySelectorAll('[data-cat-tab]').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-cat-tab') === activeCategoryTab);
        });
        const canManage = !syncManager || !syncManager.getWorkspace() || syncManager.canManage();
        const formEl = document.getElementById('category-form');
        if (formEl) formEl.classList.toggle('hidden', !canManage);

        const list = categories.filter((c) => c.type === activeCategoryTab && c.isActive !== false);
        const listEl = document.getElementById('categories-list');
        if (!listEl) return;

        if (list.length === 0) {
            listEl.innerHTML = '<div class="text-center py-6 text-[12px] t-muted">Belum ada kategori di tab ini.</div>';
            return;
        }
        listEl.innerHTML = list.map((c) => `
            <div class="rounded-[14px] bg-soft px-3 py-2.5 flex items-center justify-between gap-2">
                <div class="min-w-0 flex-1">
                    <div class="text-[12.5px] font-bold t-primary truncate">${esc(c.name)}</div>
                    <div class="text-[10px] t-muted">${esc(getScopeLabel(c.workspaceScope))}</div>
                </div>
                ${canManage ? `
                    <div class="flex items-center gap-1.5 shrink-0">
                        <button type="button" data-cat-edit="${esc(c.id)}" class="fp-chip-btn">Edit</button>
                        <button type="button" data-cat-del="${esc(c.id)}" class="fp-chip-danger">Hapus</button>
                    </div>
                ` : ''}
            </div>
        `).join('');
    }

    async function saveCategoryForm(e) {
        e.preventDefault();
        const name = document.getElementById('cat-input-name').value.trim();
        const scope = document.getElementById('cat-input-scope').value;
        if (!name) { appBridge.showToast('Nama kategori wajib diisi'); return; }

        const ws = syncManager ? syncManager.getWorkspace() : null;
        const user = appBridge.getUser();
        const actor = appBridge.getActorName();

        if (editingCategoryId) {
            const idx = categories.findIndex((c) => c.id === editingCategoryId);
            if (idx >= 0) {
                const prev = categories[idx];
                const baseVersion = Number(prev.version) || 1;
                categories[idx] = Object.assign({}, prev, { name, workspaceScope: scope, version: baseVersion + 1 });
                persistCategories();
                if (syncManager && ws && user) {
                    syncManager.enqueue({
                        table: 'categories', recordId: prev.id, op: 'update', baseVersion,
                        payload: { name, workspace_scope: scope, updated_by_name: actor, version: baseVersion }
                    });
                    await syncManager.flushQueue(appBridge.getSupabase());
                }
            }
            editingCategoryId = '';
            document.getElementById('btn-cat-submit').textContent = '+ Tambah Kategori';
            appBridge.showToast('Kategori diperbarui');
        } else {
            const rec = {
                id: genId('cat_'),
                workspaceId: ws ? ws.id : 'local',
                name, type: activeCategoryTab, workspaceScope: scope,
                icon: '', isDefault: false, isActive: true, version: 1
            };
            categories.push(rec);
            persistCategories();
            if (syncManager && ws && user) {
                syncManager.enqueue({
                    table: 'categories', recordId: rec.id, op: 'insert',
                    payload: {
                        id: rec.id, workspace_id: ws.id, name, type: rec.type,
                        workspace_scope: scope, is_default: false, is_active: true,
                        created_by_name: actor, updated_by_name: actor
                    }
                });
                await syncManager.flushQueue(appBridge.getSupabase());
            }
            appBridge.showToast('Kategori ditambahkan');
        }
        document.getElementById('cat-input-name').value = '';
        renderCategoriesModal();
    }

    async function deleteCategoryById(catId) {
        const idx = categories.findIndex((c) => c.id === catId);
        if (idx < 0) return;
        const cat = categories[idx];
        if (!confirm(`Hapus kategori "${cat.name}"? Transaksi lama tetap aman menyimpan nama kategori.`)) return;

        categories.splice(idx, 1);
        persistCategories();
        const ws = syncManager ? syncManager.getWorkspace() : null;
        if (syncManager && ws && appBridge.getUser()) {
            syncManager.enqueue({ table: 'categories', recordId: cat.id, op: 'delete', payload: {} });
            await syncManager.flushQueue(appBridge.getSupabase());
        }
        renderCategoriesModal();
        appBridge.showToast('Kategori dihapus');
    }

    /* =======================================================================
       MANAJEMEN ANGGOTA WORKSPACE (2-10 USER — OWNER MANAGED)
       ======================================================================= */
    function renderMembersModal() {
        const ws = syncManager ? syncManager.getWorkspace() : null;
        const myMem = syncManager ? syncManager.getMembership() : null;
        const allMembers = syncManager ? syncManager.getMembers() : [];
        const activeCount = allMembers.filter((m) => m.status === 'active').length;
        const maxM = (ws && ws.max_members) || 10;

        const wsNameEl = document.getElementById('members-ws-name');
        const quotaEl = document.getElementById('members-quota-badge');
        if (wsNameEl) wsNameEl.textContent = (ws && ws.name) || 'FREN PRODUCTION';
        if (quotaEl) quotaEl.textContent = `${activeCount} / ${maxM} ANGGOTA`;

        const listEl = document.getElementById('members-list');
        if (!listEl) return;
        if (allMembers.length === 0) {
            listEl.innerHTML = '<div class="text-center py-6 text-[12px] t-muted">Login ke Supabase untuk melihat anggota workspace.</div>';
            return;
        }

        const myRole = myMem && myMem.status === 'active' ? myMem.role : null;
        const myUid = myMem ? myMem.user_id : null;

        listEl.innerHTML = allMembers.map((m) => {
            const isSelf = m.user_id === myUid;
            const isTargetOwner = m.role === 'owner';
            const canEditThis = !isSelf && !isTargetOwner && (
                myRole === 'owner' || (myRole === 'admin' && (m.role === 'member' || m.role === 'viewer'))
            );
            const roleOpts = myRole === 'owner'
                ? ['admin', 'member', 'viewer']
                : ['member', 'viewer'];

            return `
                <div class="rounded-[16px] bg-soft p-3 space-y-2 ${m.status === 'revoked' ? 'opacity-60' : ''}">
                    <div class="flex items-center justify-between gap-2">
                        <div class="min-w-0 flex-1">
                            <div class="text-[12.5px] font-bold t-primary truncate">
                                ${esc(m.display_name || m.email || 'Anggota')} ${isSelf ? '(Anda)' : ''}
                            </div>
                            <div class="text-[10.5px] t-muted truncate">${esc(m.email)}</div>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                            <span class="fp-badge ${isTargetOwner ? 'fp-badge-mono' : 'fp-badge-green'}">${esc(getRoleLabel(m.role))}</span>
                            ${m.status === 'revoked' ? '<span class="fp-badge fp-badge-amber">DICABUT</span>' : ''}
                        </div>
                    </div>
                    ${canEditThis ? `
                        <div class="flex items-center justify-between gap-2 pt-1.5 border-t border-soft">
                            <select data-member-role-id="${esc(m.id)}" class="fp-input py-1.5 px-2.5 text-[11px] flex-1">
                                ${roleOpts.map((r) => `<option value="${r}" ${m.role === r ? 'selected' : ''}>${getRoleLabel(r)}</option>`).join('')}
                            </select>
                            <button type="button" data-member-toggle-id="${esc(m.id)}" data-member-next-status="${m.status === 'active' ? 'revoked' : 'active'}" class="${m.status === 'active' ? 'fp-chip-danger' : 'fp-chip-btn'}">
                                ${m.status === 'active' ? 'Cabut Akses' : 'Aktifkan'}
                            </button>
                        </div>
                    ` : ''}
                </div>
            `;
        }).join('');
    }

    async function updateWorkspaceMember(memberId, patch) {
        const sb = appBridge && appBridge.getSupabase ? appBridge.getSupabase() : null;
        if (!sb) return;
        const res = await sb.from('workspace_members').update(patch).eq('id', memberId).select();
        if (res.error) {
            appBridge.showToast('Gagal mengubah anggota: ' + res.error.message);
            renderMembersModal();
            return;
        }
        await syncWorkspaceCloud(true);
        renderMembersModal();
        appBridge.showToast('Hak akses anggota diperbarui');
    }

    /* =======================================================================
       INIT & EVENT BINDING
       ======================================================================= */
    function init(bridge) {
        appBridge = bridge;
        loadPhase2Local();

        if (global.FrenProSync) {
            syncManager = global.FrenProSync.createSyncManager({
                onStateChange: renderSyncBanner,
                onConflict: () => {
                    renderConflictsModal();
                    if (appBridge) appBridge.showToast('Terdeteksi konflik sinkronisasi — ketuk Selesaikan');
                },
                onAccessRevoked: () => {
                    disconnectWorkspaceRealtime();
                    showRevokedOverlay();
                }
            });
        }

        // Scope filter pills di #view-accounts
        document.querySelectorAll('[data-acc-scope]').forEach((btn) => {
            btn.addEventListener('click', () => {
                activeAccountScope = btn.getAttribute('data-acc-scope');
                renderAccountsScreen();
            });
        });

        const bindClick = (id, fn) => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('click', fn);
        };

        bindClick('btn-open-add-account', () => openAccountFormModal(''));
        bindClick('btn-close-account-modal', () => document.getElementById('account-form-modal').classList.add('hidden'));
        bindClick('btn-close-account-detail', () => {
            document.getElementById('account-detail-modal').classList.add('hidden');
            detailAccountId = '';
        });
        bindClick('btn-acc-edit', () => {
            document.getElementById('account-detail-modal').classList.add('hidden');
            openAccountFormModal(detailAccountId);
        });
        bindClick('btn-acc-toggle-active', toggleAccountActive);
        bindClick('btn-acc-delete', deleteAccountWithValidation);
        bindClick('btn-acc-open-adjust', () => {
            document.getElementById('acc-adjust-panel').classList.toggle('hidden');
        });

        bindClick('btn-open-transfer-modal', openTransferModal);
        bindClick('btn-trx-quick-transfer', openTransferModal);
        bindClick('btn-close-transfer-modal', () => document.getElementById('transfer-modal').classList.add('hidden'));

        bindClick('btn-open-categories-modal', () => {
            renderCategoriesModal();
            document.getElementById('categories-modal').classList.remove('hidden');
        });
        bindClick('btn-drawer-categories', () => {
            if (appBridge && appBridge.closeDrawer) appBridge.closeDrawer();
            renderCategoriesModal();
            document.getElementById('categories-modal').classList.remove('hidden');
        });
        bindClick('btn-close-categories-modal', () => {
            editingCategoryId = '';
            document.getElementById('categories-modal').classList.add('hidden');
        });

        bindClick('btn-drawer-members', () => {
            if (appBridge && appBridge.closeDrawer) appBridge.closeDrawer();
            renderMembersModal();
            document.getElementById('members-modal').classList.remove('hidden');
        });
        bindClick('btn-close-members-modal', () => document.getElementById('members-modal').classList.add('hidden'));

        bindClick('btn-sync-retry', async () => {
            if (!syncManager || !appBridge) return;
            const res = await syncManager.flushQueue(appBridge.getSupabase());
            if (res.failed === 0 && res.conflicts === 0) {
                await syncWorkspaceCloud(true);
                appBridge.showToast('Sinkronisasi berhasil');
            } else {
                appBridge.showToast(`Sync: ${res.flushed} berhasil, ${res.failed} gagal, ${res.conflicts} konflik`);
            }
        });
        bindClick('btn-sync-open-conflicts', () => {
            renderConflictsModal();
            document.getElementById('conflicts-modal').classList.remove('hidden');
        });
        bindClick('btn-close-conflicts-modal', () => document.getElementById('conflicts-modal').classList.add('hidden'));
        bindClick('btn-revoked-logout', () => {
            if (appBridge && appBridge.performLogout) appBridge.performLogout();
        });

        // Tutup modal saat klik backdrop (kecuali revoked-overlay)
        ['account-form-modal', 'account-detail-modal', 'transfer-modal', 'categories-modal', 'members-modal', 'conflicts-modal'].forEach((modalId) => {
            const mEl = document.getElementById(modalId);
            if (mEl) {
                mEl.addEventListener('click', (e) => {
                    if (e.target && e.target.id === modalId) {
                        mEl.classList.add('hidden');
                        if (modalId === 'account-detail-modal') detailAccountId = '';
                        if (modalId === 'categories-modal') editingCategoryId = '';
                    }
                });
            }
        });

        const accForm = document.getElementById('account-form');
        if (accForm) accForm.addEventListener('submit', saveAccountForm);

        const adjForm = document.getElementById('acc-adjust-form');
        if (adjForm) adjForm.addEventListener('submit', submitBalanceAdjustment);

        const trfForm = document.getElementById('transfer-form');
        if (trfForm) trfForm.addEventListener('submit', submitTransferForm);

        const catForm = document.getElementById('category-form');
        if (catForm) catForm.addEventListener('submit', saveCategoryForm);

        document.querySelectorAll('[data-cat-tab]').forEach((btn) => {
            btn.addEventListener('click', () => {
                activeCategoryTab = btn.getAttribute('data-cat-tab');
                editingCategoryId = '';
                document.getElementById('btn-cat-submit').textContent = '+ Tambah Kategori';
                renderCategoriesModal();
            });
        });

        const accList = document.getElementById('accounts-list');
        if (accList) {
            accList.addEventListener('click', (e) => {
                const card = e.target.closest('[data-open-account]');
                if (card) openAccountDetailModal(card.getAttribute('data-open-account'));
            });
        }

        const catList = document.getElementById('categories-list');
        if (catList) {
            catList.addEventListener('click', (e) => {
                const editBtn = e.target.closest('[data-cat-edit]');
                const delBtn = e.target.closest('[data-cat-del]');
                if (editBtn) {
                    const c = categories.find((x) => x.id === editBtn.getAttribute('data-cat-edit'));
                    if (c) {
                        editingCategoryId = c.id;
                        document.getElementById('cat-input-name').value = c.name;
                        document.getElementById('cat-input-scope').value = c.workspaceScope || 'both';
                        document.getElementById('btn-cat-submit').textContent = 'Simpan Perubahan';
                    }
                } else if (delBtn) {
                    deleteCategoryById(delBtn.getAttribute('data-cat-del'));
                }
            });
        }

        const memList = document.getElementById('members-list');
        if (memList) {
            memList.addEventListener('change', (e) => {
                const sel = e.target.closest('[data-member-role-id]');
                if (sel) {
                    updateWorkspaceMember(sel.getAttribute('data-member-role-id'), { role: sel.value });
                }
            });
            memList.addEventListener('click', (e) => {
                const btn = e.target.closest('[data-member-toggle-id]');
                if (btn) {
                    const id = btn.getAttribute('data-member-toggle-id');
                    const nextStatus = btn.getAttribute('data-member-next-status');
                    if (nextStatus === 'revoked' && !confirm('Cabut akses anggota ini dari workspace?')) return;
                    updateWorkspaceMember(id, { status: nextStatus });
                }
            });
        }

        const confList = document.getElementById('conflicts-list');
        if (confList) {
            confList.addEventListener('click', async (e) => {
                const btn = e.target.closest('[data-resolve-id]');
                if (!btn || !syncManager) return;
                const cid = btn.getAttribute('data-resolve-id');
                const mode = btn.getAttribute('data-resolve-mode');
                syncManager.resolveConflict(cid, mode);
                if (mode === 'force_local') {
                    await syncManager.flushQueue(appBridge.getSupabase());
                }
                await syncWorkspaceCloud(true);
                renderConflictsModal();
                if (syncManager.getConflicts().length === 0) {
                    document.getElementById('conflicts-modal').classList.add('hidden');
                }
                appBridge.showToast('Konflik diselesaikan');
            });
        }

        renderPhase2Views();
        if (syncManager) renderSyncBanner(syncManager.getStatusSummary());
    }

    global.FrenProPhase2 = {
        init,
        syncWorkspaceCloud,
        subscribeWorkspaceRealtime,
        disconnectWorkspaceRealtime,
        renderPhase2Views,
        renderAccountsScreen,
        renderTransactionsPreviewScreen,
        renderAnalysisPreviewScreen,
        getStateSnapshot: () => ({ accounts, categories, transactions, invoicePayments, budgets }),
        getAccounts: () => accounts,
        ensureDefaultAccount: async () => {
            const active = accounts.find((a) => a && a.isActive !== false);
            if (active) return active;
            const ws = syncManager ? syncManager.getWorkspace() : null;
            const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
            const actor = appBridge && appBridge.getActorName ? appBridge.getActorName() : '';
            const wsId = ws && ws.id ? ws.id : 'local';
            const accId = 'acc_default_' + wsId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
            const existing = accounts.find((a) => a && a.id === accId);
            if (existing) {
                existing.isActive = true;
                persistAccounts();
                return existing;
            }
            const defaultAcc = {
                id: accId,
                workspaceId: wsId,
                name: 'Kas Utama',
                provider: 'Kas',
                accountNumber: '',
                accountType: 'cash',
                workspaceScope: 'business',
                initialBalance: 0,
                initialBalanceDate: todayISO(),
                isActive: true,
                note: 'Rekening otomatis penerimaan omset',
                version: 1
            };
            accounts.push(defaultAcc);
            persistAccounts();
            const sb = appBridge && appBridge.getSupabase ? appBridge.getSupabase() : null;
            if (sb && ws && user) {
                try {
                    await sb.from('accounts').upsert({
                        id: defaultAcc.id,
                        workspace_id: ws.id,
                        name: defaultAcc.name,
                        provider: defaultAcc.provider,
                        account_number: '',
                        account_type: 'cash',
                        workspace_scope: 'business',
                        initial_balance: 0,
                        initial_balance_date: defaultAcc.initialBalanceDate,
                        is_active: true,
                        note: defaultAcc.note,
                        created_by_name: actor,
                        updated_by_name: actor,
                        version: 1
                    }, { onConflict: 'id' });
                } catch (e) {}
            }
            return defaultAcc;
        },
        getCategories: () => categories,
        getTransactions: () => transactions,
        getInvoicePayments: () => invoicePayments,
        getBudgets: () => budgets,
        getBridge: () => appBridge,
        upsertLocalTransaction: (txRec) => {
            if (!txRec || !txRec.id) return;
            const idx = transactions.findIndex((t) => t.id === txRec.id);
            if (idx >= 0) transactions[idx] = txRec;
            else transactions.unshift(txRec);
            persistTransactions();
            renderPhase2Views();
        },
        deleteLocalTransaction: (txId) => {
            const idx = transactions.findIndex((t) => t.id === txId);
            if (idx >= 0) {
                transactions.splice(idx, 1);
                persistTransactions();
                renderPhase2Views();
            }
        },
        upsertLocalInvoicePayment: (payRec) => {
            if (!payRec || !payRec.id) return;
            const idx = invoicePayments.findIndex((p) => p.id === payRec.id);
            if (idx >= 0) invoicePayments[idx] = payRec;
            else invoicePayments.unshift(payRec);
            persistInvoicePayments();
            renderPhase2Views();
        },
        upsertLocalBudget: (bRec) => {
            if (!bRec || !bRec.id) return;
            const idx = budgets.findIndex((b) => b.id === bRec.id);
            if (idx >= 0) budgets[idx] = bRec;
            else budgets.unshift(bRec);
            persistBudgets();
            renderPhase2Views();
        },
        deleteLocalBudget: (bId) => {
            const idx = budgets.findIndex((b) => b.id === bId);
            if (idx >= 0) {
                budgets.splice(idx, 1);
                persistBudgets();
                renderPhase2Views();
            }
        },
        importFinanceBundle: (parsed) => {
            const counts = { accounts: 0, categories: 0, transactions: 0, invoicePayments: 0, budgets: 0 };
            if (!parsed || typeof parsed !== 'object') return counts;
            if (Array.isArray(parsed.accounts)) {
                parsed.accounts.forEach((item) => {
                    if (item && item.id && !accounts.some((x) => x.id === item.id)) { accounts.push(item); counts.accounts++; }
                });
                if (counts.accounts > 0) persistAccounts();
            }
            if (Array.isArray(parsed.categories)) {
                parsed.categories.forEach((item) => {
                    if (item && item.id && !categories.some((x) => x.id === item.id)) { categories.push(item); counts.categories++; }
                });
                if (counts.categories > 0) persistCategories();
            }
            if (Array.isArray(parsed.transactions)) {
                parsed.transactions.forEach((item) => {
                    if (item && item.id && !transactions.some((x) => x.id === item.id)) { transactions.push(item); counts.transactions++; }
                });
                if (counts.transactions > 0) persistTransactions();
            }
            if (Array.isArray(parsed.invoicePayments)) {
                parsed.invoicePayments.forEach((item) => {
                    if (item && item.id && !invoicePayments.some((x) => x.id === item.id)) { invoicePayments.push(item); counts.invoicePayments++; }
                });
                if (counts.invoicePayments > 0) persistInvoicePayments();
            }
            if (Array.isArray(parsed.budgets)) {
                parsed.budgets.forEach((item) => {
                    if (item && item.id && !budgets.some((x) => x.id === item.id)) { budgets.push(item); counts.budgets++; }
                });
                if (counts.budgets > 0) persistBudgets();
            }
            renderPhase2Views();
            return counts;
        },
        openTransferModal,
        openAccountFormModal,
        openCategoriesModal: () => {
            renderCategoriesModal();
            const m = document.getElementById('categories-modal');
            if (m) m.classList.remove('hidden');
        },
        hydrateFromNative: (parsed) => {
            if (!parsed || typeof parsed !== 'object') return;
            if (Array.isArray(parsed.accounts) && parsed.accounts.length > 0 && accounts.length === 0) { accounts = parsed.accounts; persistAccounts(); }
            if (Array.isArray(parsed.categories) && parsed.categories.length > 0 && categories.length === 0) { categories = parsed.categories; persistCategories(); }
            if (Array.isArray(parsed.transactions) && parsed.transactions.length > 0 && transactions.length === 0) { transactions = parsed.transactions; persistTransactions(); }
            if (Array.isArray(parsed.invoicePayments) && parsed.invoicePayments.length > 0 && invoicePayments.length === 0) { invoicePayments = parsed.invoicePayments; persistInvoicePayments(); }
            if (Array.isArray(parsed.budgets) && parsed.budgets.length > 0 && budgets.length === 0) { budgets = parsed.budgets; persistBudgets(); }
            renderPhase2Views();
        },
        getSyncManager: () => syncManager
    };
})(typeof window !== 'undefined' ? window : globalThis);
