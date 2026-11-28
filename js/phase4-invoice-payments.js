/* ============================================================================
   FREN PRO — PHASE 4: INTEGRASI PEMBAYARAN INVOICE (invoice_payments)
   (js/phase4-invoice-payments.js)
   - Catat pembayaran Invoice (DP / Sebagian / Pelunasan) masuk ke Rekening
   - Atomik Payment-to-Cash: server Postgres v6 membuat trx_invpay_<id> & update paid_total;
     lokal memproyeksikan trx_invpay_<id> dengan ID identik (0 double-counting!)
   - Anti-overpayment, validasi rekening aktif, status Unpaid/Partially Paid/Paid/Overdue/Void
   - Riwayat pembayaran per invoice + VOID pembayaran (khusus Owner/Admin + alasan wajib)
   - Soft-delete / Batalkan (VOID) Invoice dengan proteksi pembayaran aktif
   - Tidak pernah menyentuh invoices.payments (instruksi rekening bank pada kertas A4)
   ============================================================================ */
(function (global) {
    'use strict';

    let appBridge = null; // { getSupabase, getUser, getActorName, getHideNominal, getInvoices, updateInvoiceLocal, saveDraftIfNeeded, pushInvoice, emitNotification, showToast, switchScreen, renderMonthlyReport, renderHomeDashboard }
    let activeInvoiceId = '';
    let voidingPaymentId = '';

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

    function formatDigitsIDR(v) {
        const n = Math.max(0, Math.round(Number(v) || 0));
        return n > 0 ? n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.') : '';
    }

    function parseAmountInput(raw) {
        if (raw == null) return 0;
        const cleaned = String(raw).replace(/[^\d]/g, '');
        if (!cleaned) return 0;
        const n = parseInt(cleaned, 10);
        return Number.isFinite(n) ? n : 0;
    }

    function haptic(style) {
        if (typeof global.__fpHaptic === 'function') global.__fpHaptic(style || 'light');
    }

    function showModal(el) {
        if (!el) return;
        if (typeof global.__fpOpenModal === 'function') global.__fpOpenModal(el);
        else el.classList.remove('hidden');
    }

    function hideModal(el) {
        if (!el) return;
        if (typeof global.__fpCloseModal === 'function') global.__fpCloseModal(el);
        else el.classList.add('hidden');
    }

    function genId(prefix) {
        return (prefix || 'invpay_') + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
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

    function canWritePayment() {
        const sm = getSyncManager();
        if (!sm || !sm.getWorkspace()) return true;
        return sm.canWrite();
    }

    function canVoidPayment() {
        const sm = getSyncManager();
        if (!sm || !sm.getWorkspace()) return true;
        return sm.canVoidPayment();
    }

    function canVoidInvoice(inv) {
        if (!inv) return false;
        const sm = getSyncManager();
        if (!sm || !sm.getWorkspace()) return true;
        const user = appBridge && appBridge.getUser ? appBridge.getUser() : null;
        return sm.canEditOwned(inv, user ? user.id : null);
    }

    function getPaymentTypeLabel(pt) {
        if (pt === 'dp') return 'DP';
        if (pt === 'full') return 'PELUNASAN';
        return 'SEBAGIAN';
    }

    function getStatusBadgeInfo(status) {
        switch (status) {
            case 'paid': return { label: 'LUNAS', cls: 'fp-badge-green' };
            case 'partial': return { label: 'SEBAGIAN', cls: 'fp-badge-amber' };
            case 'overdue': return { label: 'JATUH TEMPO', cls: 'fp-badge-amber' };
            case 'void': return { label: 'VOID', cls: 'fp-badge-mono' };
            default: return { label: 'BELUM BAYAR', cls: 'fp-badge-mono' };
        }
    }

    /**
     * Hitung metrik pembayaran & status untuk 1 invoice menggunakan FrenProFinance (1 sumber kebenaran).
     */
    function getInvoiceStatusMeta(inv) {
        const mod = p2();
        const payments = mod ? mod.getInvoicePayments() : [];
        if (!global.FrenProFinance || !inv) {
            const total = Number(inv && inv.grandTotal) || 0;
            return {
                grandTotal: total,
                paidTotal: 0,
                remaining: total,
                paymentStatus: 'unpaid',
                isVoid: false,
                pct: 0,
                badge: getStatusBadgeInfo('unpaid'),
                payments: []
            };
        }
        const enriched = global.FrenProFinance.computeInvoiceMetrics([inv], payments, todayISO())[0];
        const invPays = payments
            .filter((p) => p.invoiceId === inv.id)
            .slice()
            .sort((a, b) => (b.paymentDate || '').localeCompare(a.paymentDate || ''));
        const pct = enriched.grandTotal > 0 ? Math.min(100, Math.round((enriched.paidTotal / enriched.grandTotal) * 100)) : 0;
        const st = enriched.status || enriched.paymentStatus || 'unpaid';
        return {
            grandTotal: enriched.grandTotal,
            paidTotal: enriched.paidTotal,
            remaining: enriched.remaining,
            paymentStatus: st,
            isVoid: enriched.isVoid,
            pct,
            badge: getStatusBadgeInfo(st),
            payments: invPays
        };
    }

    function hasAnyPaymentHistory(invoiceId) {
        const mod = p2();
        if (!mod || !invoiceId) return false;
        return mod.getInvoicePayments().some((p) => p.invoiceId === invoiceId);
    }

    function hasActivePostedPayments(invoiceId) {
        const mod = p2();
        if (!mod || !invoiceId) return false;
        return mod.getInvoicePayments().some((p) => p.invoiceId === invoiceId && p.status === 'posted');
    }

    /* =======================================================================
       MODAL PEMBAYARAN & RIWAYAT INVOICE (#invoice-payment-modal)
       ======================================================================= */
    function renderInvoicePaymentModal() {
        if (!activeInvoiceId || !appBridge) return;
        const mod = p2();
        const inv = (appBridge.getInvoices() || []).find((i) => i.id === activeInvoiceId);
        if (!inv || !mod) return;

        const hideNom = appBridge.getHideNominal ? appBridge.getHideNominal() : false;
        const meta = getInvoiceStatusMeta(inv);
        const v = (n) => (hideNom ? 'Rp •••••' : fmtIDR(n));

        document.getElementById('invpay-inv-no').textContent = inv.invNo || 'Invoice';
        const firstEvent = (inv.eventTitle || '').split('\n')[0] || 'Tanpa judul event';
        document.getElementById('invpay-event-title').textContent = firstEvent;

        const badgeEl = document.getElementById('invpay-status-badge');
        badgeEl.textContent = meta.badge.label;
        badgeEl.className = 'fp-badge ' + meta.badge.cls;

        const dueEl = document.getElementById('invpay-due-date-text');
        if (dueEl) {
            dueEl.textContent = inv.dueDate ? `Jatuh Tempo: ${inv.dueDate}` : `Periode: ${inv.reportMonth || '-'}`;
        }

        document.getElementById('invpay-grand-total').textContent = v(meta.grandTotal);
        document.getElementById('invpay-paid-total').textContent = v(meta.paidTotal);
        document.getElementById('invpay-remaining').textContent = v(meta.remaining);

        const fillEl = document.getElementById('invpay-progress-fill');
        if (fillEl) fillEl.style.width = `${meta.pct}%`;

        // Form catat pembayaran hanya tampil jika belum lunas, bukan void, dan role bisa write
        const canAdd = !meta.isVoid && meta.remaining > 0 && canWritePayment();
        const formSection = document.getElementById('invpay-form-section');
        if (formSection) formSection.classList.toggle('hidden', !canAdd);

        const settledBanner = document.getElementById('invpay-settled-banner');
        if (settledBanner) {
            if (meta.isVoid) {
                settledBanner.textContent = `Invoice ini telah dibatalkan (VOID): ${inv.voidReason || 'Tanpa keterangan'}`;
                settledBanner.classList.remove('hidden');
            } else if (meta.remaining <= 0 && meta.grandTotal > 0) {
                settledBanner.textContent = 'Invoice ini sudah LUNAS 100%. Seluruh pembayaran tercatat otomatis ke Omset & Riwayat Pembayaran.';
                settledBanner.classList.remove('hidden');
            } else {
                settledBanner.classList.add('hidden');
            }
        }

        // Populate metode & nominal awal (rekening aktif dikelola otomatis di latar belakang)
        if (canAdd) {
            const methodSel = document.getElementById('invpay-method');
            if (methodSel && methodSel.options.length === 0) {
                methodSel.innerHTML = PAYMENT_METHODS.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
            }
            const amtInput = document.getElementById('invpay-amount');
            if (amtInput) {
                amtInput.removeAttribute('max');
                const currentAmt = parseAmountInput(amtInput.value);
                if (!currentAmt || currentAmt > meta.remaining) {
                    amtInput.value = formatDigitsIDR(meta.remaining);
                }
            }
            const dateInput = document.getElementById('invpay-date');
            if (dateInput && !dateInput.value) dateInput.value = todayISO();
        }

        // Riwayat pembayaran
        const allowVoidPay = canVoidPayment();
        const histEl = document.getElementById('invpay-history-list');
        if (histEl) {
            if (meta.payments.length === 0) {
                histEl.innerHTML = '<div class="text-center py-4 text-[11.5px] t-muted">Belum ada pembayaran tercatat untuk invoice ini.</div>';
            } else {
                histEl.innerHTML = meta.payments.map((p) => {
                    const isVoid = p.status === 'void';
                    return `
                        <div class="rounded-[15px] bg-soft p-3 space-y-1.5 ${isVoid ? 'opacity-55' : ''}">
                            <div class="flex items-start justify-between gap-2">
                                <div class="min-w-0 flex-1">
                                    <div class="flex items-center gap-1.5 flex-wrap">
                                        <span class="fp-badge ${isVoid ? 'fp-badge-amber' : 'fp-badge-green'}">${esc(getPaymentTypeLabel(p.paymentType))}</span>
                                        ${isVoid ? '<span class="fp-badge fp-badge-amber">VOID</span>' : ''}
                                        <span class="text-[11px] font-bold t-primary">${esc(p.paymentDate)}</span>
                                    </div>
                                    <div class="text-[10.5px] t-muted mt-0.5 truncate">
                                        ${esc(p.paymentMethod || 'Transfer Bank')}${p.createdByName ? ' · ' + esc(p.createdByName) : ''}
                                    </div>
                                    ${p.note ? `<div class="text-[10.5px] t-secondary mt-0.5">${esc(p.note)}</div>` : ''}
                                    ${isVoid && p.voidReason ? `<div class="text-[10px] t-amber mt-0.5">Alasan VOID: ${esc(p.voidReason)}</div>` : ''}
                                </div>
                                <div class="text-right shrink-0 space-y-1">
                                    <div class="text-[12.5px] font-extrabold ${isVoid ? 't-muted line-through' : 't-green'}">${v(p.amount)}</div>
                                    ${!isVoid && allowVoidPay ? `<button type="button" data-void-pay-id="${esc(p.id)}" class="fp-chip-danger text-[9.5px]">VOID</button>` : ''}
                                </div>
                            </div>
                        </div>
                    `;
                }).join('');
            }
        }

        // Bagian Batalkan (VOID) Invoice
        const voidInvWrap = document.getElementById('invpay-void-invoice-section');
        if (voidInvWrap) {
            voidInvWrap.classList.toggle('hidden', meta.isVoid || !canVoidInvoice(inv));
        }
        const voidPayPanel = document.getElementById('invpay-void-pay-panel');
        if (voidPayPanel && !voidingPaymentId) voidPayPanel.classList.add('hidden');
    }

    async function openInvoicePaymentModal(invoiceId) {
        if (!appBridge) return;
        let targetId = invoiceId;
        if (!targetId && appBridge.saveDraftIfNeeded) {
            const saved = appBridge.saveDraftIfNeeded();
            if (saved && saved.id) targetId = saved.id;
        }
        if (!targetId) {
            appBridge.showToast('Simpan invoice terlebih dahulu sebelum mencatat pembayaran');
            return;
        }
        activeInvoiceId = targetId;
        voidingPaymentId = '';
        const dateEl = document.getElementById('invpay-date');
        if (dateEl) dateEl.value = todayISO();
        const noteEl = document.getElementById('invpay-note');
        if (noteEl) noteEl.value = '';
        const amtEl = document.getElementById('invpay-amount');
        if (amtEl) amtEl.value = '';
        const typeEl = document.getElementById('invpay-type');
        if (typeEl) typeEl.value = 'full';

        renderInvoicePaymentModal();
        haptic('light');
        showModal(document.getElementById('invoice-payment-modal'));
    }

    async function submitInvoicePayment(e) {
        e.preventDefault();
        const mod = p2();
        const sm = getSyncManager();
        if (!mod || !appBridge || !activeInvoiceId) return;

        const inv = (appBridge.getInvoices() || []).find((i) => i.id === activeInvoiceId);
        if (!inv) return;

        const meta = getInvoiceStatusMeta(inv);
        if (meta.isVoid) { haptic('error'); appBridge.showToast('Invoice sudah dibatalkan (VOID)'); return; }

        const paymentType = document.getElementById('invpay-type').value || 'partial';
        const amount = parseAmountInput(document.getElementById('invpay-amount').value);
        const paymentDate = document.getElementById('invpay-date').value || todayISO();
        const paymentMethod = document.getElementById('invpay-method').value || 'Transfer Bank';
        const note = document.getElementById('invpay-note').value.trim();

        if (amount <= 0) {
            haptic('error');
            appBridge.showToast('Masukkan nominal pembayaran yang valid');
            return;
        }
        if (amount > meta.remaining) {
            haptic('error');
            appBridge.showToast(`Nominal melebihi sisa piutang (${fmtIDR(meta.remaining)})`);
            return;
        }

        // Pastikan rekening aktif tersedia otomatis di latar belakang (untuk konsistensi FK server)
        const acc = typeof mod.ensureDefaultAccount === 'function'
            ? await mod.ensureDefaultAccount()
            : mod.getAccounts().find((a) => a && a.isActive !== false);
        const accountId = acc ? acc.id : 'acc_default_local';

        const ws = sm ? sm.getWorkspace() : null;
        const user = appBridge.getUser ? appBridge.getUser() : null;
        const actor = appBridge.getActorName ? appBridge.getActorName() : '';
        const nowISO = new Date().toISOString();

        // Pastikan invoice sudah tersinkron ke server sebelum insert invoice_payments (menjaga FK)
        if (appBridge.pushInvoice && appBridge.getSupabase && appBridge.getSupabase() && user) {
            await appBridge.pushInvoice(inv);
        }

        const payId = genId('invpay_');
        const payRec = {
            id: payId,
            workspaceId: ws ? ws.id : 'local',
            invoiceId: inv.id,
            accountId,
            amount,
            paymentDate,
            paymentType,
            paymentMethod,
            note,
            status: 'posted',
            voidReason: '',
            createdBy: user ? user.id : null,
            createdByName: actor,
            version: 1
        };

        // 1. Simpan pembayaran lokal
        mod.upsertLocalInvoicePayment(payRec);

        // 2. Proyeksi lokal transaksi kas 1:1 dengan ID persis sama dengan trigger Postgres ('trx_invpay_' + id)
        //    PENTING: JANGAN enqueue INSERT ke tabel transactions — trigger server yg membuatnya secara atomik!
        const payLabel = paymentType === 'dp' ? 'DP' : paymentType === 'full' ? 'Pelunasan' : 'Pembayaran Sebagian';
        const mirrorTx = {
            id: 'trx_invpay_' + payId,
            workspaceId: ws ? ws.id : 'local',
            title: `${payLabel} Invoice ${inv.invNo || inv.id}`,
            amount,
            type: 'income',
            workspaceScope: inv.workspaceScope || 'business',
            transferKind: null,
            txDate: paymentDate,
            monthKey: paymentDate.slice(0, 7),
            categoryId: null,
            categoryName: 'Pembayaran Invoice',
            accountId,
            toAccountId: null,
            paymentMethod,
            note: note || `Otomatis dari pembayaran invoice ${inv.invNo || inv.id}`,
            status: 'completed',
            voidReason: '',
            invoicePaymentId: payId,
            legacyIncomeId: null,
            createdBy: user ? user.id : null,
            createdByName: actor,
            updatedBy: user ? user.id : null,
            updatedByName: actor,
            createdAt: nowISO,
            updatedAt: nowISO,
            version: 1
        };
        mod.upsertLocalTransaction(mirrorTx);

        // 3. Perbarui cache paidTotal & paymentStatus pada invoice lokal
        const nextMeta = getInvoiceStatusMeta(inv);
        if (appBridge.updateInvoiceLocal) {
            appBridge.updateInvoiceLocal(inv.id, {
                paidTotal: nextMeta.paidTotal,
                paymentStatus: nextMeta.paymentStatus
            });
        }

        // 4. Enqueue ONLY invoice_payments INSERT ke Supabase (trigger Postgres atomik membuat trx_invpay_<id> & update invoice!)
        if (sm && ws && user) {
            sm.enqueue({
                table: 'invoice_payments',
                recordId: payRec.id,
                op: 'insert',
                payload: {
                    id: payRec.id,
                    workspace_id: ws.id,
                    invoice_id: payRec.invoiceId,
                    account_id: payRec.accountId,
                    amount: payRec.amount,
                    payment_date: payRec.paymentDate,
                    payment_type: payRec.paymentType,
                    payment_method: payRec.paymentMethod,
                    note: payRec.note,
                    status: 'posted',
                    created_by_name: actor,
                    updated_by_name: actor
                }
            });
            await sm.flushQueue(appBridge.getSupabase());
        }

        if (appBridge.emitNotification) {
            appBridge.emitNotification('invoice', `${payLabel} Invoice ${inv.invNo}`, `${paymentMethod}`, amount, inv.id);
        }

        document.getElementById('invpay-amount').value = '';
        document.getElementById('invpay-note').value = '';
        haptic('success');
        refreshInvoicePaymentUI();
        appBridge.showToast(`${payLabel} berhasil disimpan ke Omset`);
    }

    async function submitVoidInvoicePayment(e) {
        e.preventDefault();
        const mod = p2();
        const sm = getSyncManager();
        if (!mod || !appBridge || !voidingPaymentId) return;
        if (!canVoidPayment()) {
            haptic('error');
            appBridge.showToast('Hanya Owner dan Admin yang dapat melakukan VOID pembayaran invoice');
            return;
        }

        const prev = mod.getInvoicePayments().find((p) => p.id === voidingPaymentId);
        if (!prev || prev.status === 'void') return;
        const reason = document.getElementById('invpay-void-pay-reason').value.trim();
        if (!reason) { haptic('error'); appBridge.showToast('Alasan VOID pembayaran wajib diisi'); return; }

        const ws = sm ? sm.getWorkspace() : null;
        const user = appBridge.getUser ? appBridge.getUser() : null;
        const actor = appBridge.getActorName ? appBridge.getActorName() : '';
        const baseVersion = Number(prev.version) || 1;
        const nowISO = new Date().toISOString();

        // 1. Update payment lokal menjadi void
        const updatedPay = Object.assign({}, prev, {
            status: 'void',
            voidReason: reason,
            version: baseVersion + 1
        });
        mod.upsertLocalInvoicePayment(updatedPay);

        // 2. Proyeksi lokal VOID pada transaksi kas trx_invpay_<id> (server trigger melakukannya secara atomik!)
        const linkedTx = mod.getTransactions().find((t) => t.invoicePaymentId === prev.id || t.id === ('trx_invpay_' + prev.id));
        if (linkedTx) {
            mod.upsertLocalTransaction(Object.assign({}, linkedTx, {
                status: 'void',
                voidReason: 'VOID pembayaran invoice: ' + reason,
                updatedByName: actor,
                updatedAt: nowISO,
                version: (Number(linkedTx.version) || 1) + 1
            }));
        }

        // 3. Recalc invoice lokal
        const inv = (appBridge.getInvoices() || []).find((i) => i.id === prev.invoiceId);
        if (inv && appBridge.updateInvoiceLocal) {
            const nextMeta = getInvoiceStatusMeta(inv);
            appBridge.updateInvoiceLocal(inv.id, {
                paidTotal: nextMeta.paidTotal,
                paymentStatus: nextMeta.paymentStatus
            });
        }

        // 4. Enqueue ONLY invoice_payments UPDATE dengan optimistic lock baseVersion
        if (sm && ws && user) {
            sm.enqueue({
                table: 'invoice_payments',
                recordId: prev.id,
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

        voidingPaymentId = '';
        document.getElementById('invpay-void-pay-reason').value = '';
        document.getElementById('invpay-void-pay-panel').classList.add('hidden');
        haptic('success');
        refreshInvoicePaymentUI();
        appBridge.showToast('Pembayaran di-VOID; status & sisa piutang dikoreksi otomatis');
    }

    async function submitVoidInvoice(e) {
        e.preventDefault();
        const sm = getSyncManager();
        if (!appBridge || !activeInvoiceId) return;

        const inv = (appBridge.getInvoices() || []).find((i) => i.id === activeInvoiceId);
        if (!inv) return;

        if (hasActivePostedPayments(inv.id)) {
            haptic('error');
            appBridge.showToast('VOID seluruh pembayaran aktif di atas terlebih dahulu sebelum membatalkan invoice');
            return;
        }
        const reason = document.getElementById('invpay-void-inv-reason').value.trim();
        if (!reason) { haptic('error'); appBridge.showToast('Alasan pembatalan invoice wajib diisi'); return; }

        const nowISO = new Date().toISOString();
        const baseVersion = Number(inv.version) || 1;
        const actor = appBridge.getActorName ? appBridge.getActorName() : '';

        if (appBridge.updateInvoiceLocal) {
            appBridge.updateInvoiceLocal(inv.id, {
                paymentStatus: 'void',
                deletedAt: nowISO,
                voidReason: reason,
                version: baseVersion + 1
            });
        }

        const ws = sm ? sm.getWorkspace() : null;
        const user = appBridge.getUser ? appBridge.getUser() : null;
        if (sm && ws && user) {
            sm.enqueue({
                table: 'invoices',
                recordId: inv.id,
                op: 'update',
                baseVersion,
                payload: {
                    payment_status: 'void',
                    deleted_at: nowISO,
                    void_reason: reason,
                    updated_by_name: actor,
                    version: baseVersion
                }
            });
            await sm.flushQueue(appBridge.getSupabase());
        }

        document.getElementById('invpay-void-inv-reason').value = '';
        document.getElementById('invpay-void-inv-panel').classList.add('hidden');
        haptic('success');
        refreshInvoicePaymentUI();
        appBridge.showToast(`Invoice ${inv.invNo} dibatalkan (VOID)`);
    }

    function refreshInvoicePaymentUI() {
        const modalEl = document.getElementById('invoice-payment-modal');
        if (activeInvoiceId && modalEl && !modalEl.classList.contains('hidden')) {
            renderInvoicePaymentModal();
        }
        if (appBridge && appBridge.renderMonthlyReport) appBridge.renderMonthlyReport();
        if (appBridge && appBridge.renderHomeDashboard) appBridge.renderHomeDashboard();
        if (global.FrenProPhase5 && typeof global.FrenProPhase5.renderAnalysisScreen === 'function') {
            global.FrenProPhase5.renderAnalysisScreen();
        }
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

        bindClick('btn-inv-open-payment', () => {
            const activeDraftId = appBridge.getActiveDraftId ? appBridge.getActiveDraftId() : '';
            openInvoicePaymentModal(activeDraftId);
        });

        bindClick('btn-close-invpay-modal', () => {
            activeInvoiceId = '';
            voidingPaymentId = '';
            haptic('light');
            hideModal(document.getElementById('invoice-payment-modal'));
        });

        // Live format ribuan pada kolom Nominal agar bebas dari error validasi step browser
        const amtInput = document.getElementById('invpay-amount');
        if (amtInput) {
            amtInput.addEventListener('input', () => {
                const digits = parseAmountInput(amtInput.value);
                amtInput.value = digits > 0 ? formatDigitsIDR(digits) : '';
            });
        }

        // Quick fill DP 50% & Lunasi Sisa
        bindClick('btn-invpay-fill-dp', () => {
            const inv = (appBridge.getInvoices() || []).find((i) => i.id === activeInvoiceId);
            if (!inv) return;
            const meta = getInvoiceStatusMeta(inv);
            const half = Math.round(meta.remaining / 2);
            document.getElementById('invpay-type').value = 'dp';
            document.getElementById('invpay-amount').value = formatDigitsIDR(Math.max(1, half));
            haptic('selection');
        });
        bindClick('btn-invpay-fill-full', () => {
            const inv = (appBridge.getInvoices() || []).find((i) => i.id === activeInvoiceId);
            if (!inv) return;
            const meta = getInvoiceStatusMeta(inv);
            document.getElementById('invpay-type').value = 'full';
            document.getElementById('invpay-amount').value = formatDigitsIDR(meta.remaining);
            haptic('selection');
        });

        const payForm = document.getElementById('invpay-form');
        if (payForm) payForm.addEventListener('submit', submitInvoicePayment);

        // Klik tombol VOID pada salah satu pembayaran di riwayat
        const histEl = document.getElementById('invpay-history-list');
        if (histEl) {
            histEl.addEventListener('click', (e) => {
                const btn = e.target.closest('[data-void-pay-id]');
                if (!btn) return;
                voidingPaymentId = btn.getAttribute('data-void-pay-id');
                document.getElementById('invpay-void-pay-reason').value = '';
                document.getElementById('invpay-void-pay-panel').classList.remove('hidden');
                haptic('light');
            });
        }

        bindClick('btn-invpay-cancel-void-pay', () => {
            voidingPaymentId = '';
            document.getElementById('invpay-void-pay-panel').classList.add('hidden');
        });
        const voidPayForm = document.getElementById('invpay-void-pay-form');
        if (voidPayForm) voidPayForm.addEventListener('submit', submitVoidInvoicePayment);

        bindClick('btn-invpay-toggle-void-inv', () => {
            document.getElementById('invpay-void-inv-panel').classList.toggle('hidden');
            haptic('light');
        });
        const voidInvForm = document.getElementById('invpay-void-inv-form');
        if (voidInvForm) voidInvForm.addEventListener('submit', submitVoidInvoice);

        // Close on backdrop click
        const modalEl = document.getElementById('invoice-payment-modal');
        if (modalEl) {
            modalEl.addEventListener('click', (e) => {
                if (e.target && e.target.id === 'invoice-payment-modal') {
                    activeInvoiceId = '';
                    voidingPaymentId = '';
                    hideModal(modalEl);
                }
            });
        }
    }

    global.FrenProPhase4 = {
        init,
        openInvoicePaymentModal,
        refreshInvoicePaymentUI,
        getInvoiceStatusMeta,
        hasAnyPaymentHistory,
        hasActivePostedPayments
    };
})(typeof window !== 'undefined' ? window : globalThis);
