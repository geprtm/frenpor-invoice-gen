/* ============================================================================
   FREN PRO — SINGLE SOURCE OF TRUTH FINANCE ENGINE (js/finance-engine.js)
   - Sumber tunggal perhitungan kas: transactions (status === 'completed')
   - Anti double-counting: pembayaran invoice & legacy incomes (legacyIncomeId)
   - Pemisahan ketat: Omzet Invoice vs Kas Diterima vs Piutang vs Non-Invoice
   - Pemisahan ruang keuangan: Personal | Bisnis | Gabungan (all)
   - Transfer antar-rekening bukan pemasukan & bukan pengeluaran
   ============================================================================ */
(function (global) {
    'use strict';

    const DEFAULT_CATEGORIES = [
        // Pemasukan
        { id: 'cat_inc_gaji', name: 'Gaji', type: 'income', workspaceScope: 'personal', icon: 'briefcase', isDefault: true, isActive: true },
        { id: 'cat_inc_freelance', name: 'Freelance', type: 'income', workspaceScope: 'both', icon: 'laptop', isDefault: true, isActive: true },
        { id: 'cat_inc_bisnis', name: 'Bisnis', type: 'income', workspaceScope: 'business', icon: 'store', isDefault: true, isActive: true },
        { id: 'cat_inc_affiliate', name: 'Affiliate', type: 'income', workspaceScope: 'both', icon: 'link', isDefault: true, isActive: true },
        { id: 'cat_inc_penjualan', name: 'Penjualan', type: 'income', workspaceScope: 'business', icon: 'bag', isDefault: true, isActive: true },
        { id: 'cat_inc_komisi', name: 'Komisi', type: 'income', workspaceScope: 'both', icon: 'percent', isDefault: true, isActive: true },
        { id: 'cat_inc_bonus', name: 'Bonus', type: 'income', workspaceScope: 'personal', icon: 'gift', isDefault: true, isActive: true },
        { id: 'cat_inc_lainnya', name: 'Lainnya', type: 'income', workspaceScope: 'both', icon: 'dots', isDefault: true, isActive: true },
        // Pengeluaran
        { id: 'cat_exp_makanan', name: 'Makanan', type: 'expense', workspaceScope: 'personal', icon: 'utensils', isDefault: true, isActive: true },
        { id: 'cat_exp_transport', name: 'Transportasi', type: 'expense', workspaceScope: 'both', icon: 'car', isDefault: true, isActive: true },
        { id: 'cat_exp_tagihan', name: 'Tagihan', type: 'expense', workspaceScope: 'both', icon: 'bolt', isDefault: true, isActive: true },
        { id: 'cat_exp_belanja', name: 'Belanja', type: 'expense', workspaceScope: 'personal', icon: 'cart', isDefault: true, isActive: true },
        { id: 'cat_exp_kesehatan', name: 'Kesehatan', type: 'expense', workspaceScope: 'personal', icon: 'heart', isDefault: true, isActive: true },
        { id: 'cat_exp_hiburan', name: 'Hiburan', type: 'expense', workspaceScope: 'personal', icon: 'film', isDefault: true, isActive: true },
        { id: 'cat_exp_pendidikan', name: 'Pendidikan', type: 'expense', workspaceScope: 'personal', icon: 'book', isDefault: true, isActive: true },
        { id: 'cat_exp_operasional', name: 'Operasional', type: 'expense', workspaceScope: 'business', icon: 'cog', isDefault: true, isActive: true },
        { id: 'cat_exp_lainnya', name: 'Lainnya', type: 'expense', workspaceScope: 'both', icon: 'dots', isDefault: true, isActive: true }
    ];

    function toNum(v) {
        const n = Number(v);
        return Number.isFinite(n) ? n : 0;
    }

    function roundMoney(v) {
        return Math.round(toNum(v) * 100) / 100;
    }

    function formatDateISO(d) {
        const dt = d instanceof Date ? d : new Date();
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, '0');
        const day = String(dt.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function isValidISODate(str) {
        if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
        const [y, m, d] = str.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
    }

    function resolveDateRange(period, customRange, nowDate) {
        const now = nowDate instanceof Date ? nowDate : new Date();
        const today = formatDateISO(now);
        const key = String(period || 'ALL').toUpperCase();

        if (key === 'TODAY') {
            return { startDate: today, endDate: today };
        }
        if (key === 'WEEK') {
            const dow = now.getDay(); // 0=Sun..6=Sat -> Monday start
            const diffToMon = dow === 0 ? 6 : dow - 1;
            const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMon);
            return { startDate: formatDateISO(mon), endDate: today };
        }
        if (key === 'MONTH') {
            const first = new Date(now.getFullYear(), now.getMonth(), 1);
            const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
            return { startDate: formatDateISO(first), endDate: formatDateISO(last) };
        }
        if (key === 'YEAR') {
            const y = now.getFullYear();
            return { startDate: `${y}-01-01`, endDate: `${y}-12-31` };
        }
        if (key === 'CUSTOM' && customRange) {
            return {
                startDate: isValidISODate(customRange.startDate) ? customRange.startDate : null,
                endDate: isValidISODate(customRange.endDate) ? customRange.endDate : null
            };
        }
        return { startDate: null, endDate: null };
    }

    function inDateRange(isoDate, range) {
        if (!range || (!range.startDate && !range.endDate)) return true;
        if (!isoDate || !isValidISODate(isoDate)) return false;
        if (range.startDate && isoDate < range.startDate) return false;
        if (range.endDate && isoDate > range.endDate) return false;
        return true;
    }

    function inMonthRange(monthKey, range) {
        if (!range || (!range.startDate && !range.endDate)) return true;
        if (!monthKey || !/^\d{4}-\d{2}$/.test(monthKey)) return false;
        const startM = range.startDate ? range.startDate.slice(0, 7) : null;
        const endM = range.endDate ? range.endDate.slice(0, 7) : null;
        if (startM && monthKey < startM) return false;
        if (endM && monthKey > endM) return false;
        return true;
    }

    function matchScope(itemScope, filterScope) {
        const f = (filterScope || 'all').toLowerCase();
        if (f === 'all') return true;
        const s = (itemScope || 'business').toLowerCase();
        return s === f;
    }

    /**
     * Proyeksikan transaksi efektif untuk kalkulasi kas:
     * - Sumber utama adalah `transactions`.
     * - Jika ada `legacyIncomes` offline yang belum tercermin di `transactions` (via legacyIncomeId),
     *   proyeksikan sementara agar tidak hilang saat offline, TANPA double-counting.
     */
    function buildEffectiveTransactions(transactions, legacyIncomes) {
        const list = Array.isArray(transactions) ? transactions.slice() : [];
        if (!Array.isArray(legacyIncomes) || legacyIncomes.length === 0) {
            return list;
        }
        const mirroredLegacyIds = new Set();
        for (let i = 0; i < list.length; i++) {
            const lid = list[i] && (list[i].legacyIncomeId || list[i].legacy_income_id);
            if (lid) mirroredLegacyIds.add(lid);
        }

        for (let i = 0; i < legacyIncomes.length; i++) {
            const inc = legacyIncomes[i];
            if (!inc || !inc.id || mirroredLegacyIds.has(inc.id)) continue;
            const txDate = isValidISODate(inc.date)
                ? inc.date
                : formatDateISO(inc.createdAt ? new Date(inc.createdAt) : new Date());
            list.push({
                id: 'trx_legacy_inc_' + inc.id,
                title: inc.title || 'Pemasukan Legacy',
                amount: toNum(inc.amount),
                type: 'income',
                workspaceScope: 'business',
                txDate,
                monthKey: inc.monthKey || txDate.slice(0, 7),
                categoryId: null,
                categoryName: inc.category || 'Lainnya',
                accountId: null,
                toAccountId: null,
                paymentMethod: '',
                note: inc.note || '',
                status: 'completed',
                invoicePaymentId: null,
                legacyIncomeId: inc.id,
                createdByName: inc.createdByName || '',
                createdAt: inc.createdAt || ''
            });
        }
        return list;
    }

    function calcInvoiceGrandTotal(inv) {
        if (!inv) return 0;
        if (Number.isFinite(Number(inv.grandTotal)) && Number(inv.grandTotal) > 0) {
            return roundMoney(inv.grandTotal);
        }
        if (Number.isFinite(Number(inv.grand_total)) && Number(inv.grand_total) > 0) {
            return roundMoney(inv.grand_total);
        }
        const items = Array.isArray(inv.items) ? inv.items : [];
        return roundMoney(items.reduce((s, it) => s + toNum(it.qty) * toNum(it.price), 0));
    }

    function computeInvoiceMetrics(invoices, invoicePayments, todayISO) {
        const today = isValidISODate(todayISO) ? todayISO : formatDateISO(new Date());
        const paidMap = new Map();
        const paymentListMap = new Map();

        (invoicePayments || []).forEach((p) => {
            if (!p || !p.invoiceId) return;
            if (!paymentListMap.has(p.invoiceId)) paymentListMap.set(p.invoiceId, []);
            paymentListMap.get(p.invoiceId).push(p);
            if ((p.status || 'posted') === 'posted') {
                paidMap.set(p.invoiceId, roundMoney((paidMap.get(p.invoiceId) || 0) + toNum(p.amount)));
            }
        });

        const enriched = (invoices || []).map((inv) => {
            const grandTotal = calcInvoiceGrandTotal(inv);
            const isVoid = Boolean(inv.deletedAt || inv.deleted_at) || inv.paymentStatus === 'void' || inv.payment_status === 'void';
            const paidTotal = paymentListMap.has(inv.id)
                ? (paidMap.get(inv.id) || 0)
                : roundMoney(toNum(inv.paidTotal != null ? inv.paidTotal : inv.paid_total));
            const remaining = isVoid ? 0 : roundMoney(Math.max(0, grandTotal - paidTotal));
            const dueDate = inv.dueDate || inv.due_date || null;

            let status = 'unpaid';
            if (isVoid) status = 'void';
            else if (grandTotal > 0 && paidTotal >= grandTotal) status = 'paid';
            else if (paidTotal > 0) status = 'partial';
            else if (dueDate && isValidISODate(dueDate) && dueDate < today) status = 'overdue';

            return {
                id: inv.id,
                invNo: inv.invNo || inv.inv_no || '',
                reportMonth: inv.reportMonth || inv.report_month || '',
                workspaceScope: inv.workspaceScope || inv.workspace_scope || 'business',
                dueDate,
                grandTotal,
                paidTotal,
                remaining,
                status,
                paymentStatus: status,
                isVoid,
                paymentsHistory: paymentListMap.get(inv.id) || [],
                raw: inv
            };
        });

        return enriched;
    }

    /**
     * Hitung saldo berjalan setiap rekening dari seluruh transaksi berstatus 'completed'.
     * Rumus: initial_balance + income - expense + transfer_in - transfer_out + adjustment
     */
    function computeAccountBalances(accounts, transactions, legacyIncomes, opts) {
        const options = opts || {};
        const effectiveTx = buildEffectiveTransactions(transactions, legacyIncomes);
        const upToDate = options.upToDate && isValidISODate(options.upToDate) ? options.upToDate : null;

        const map = new Map();
        (accounts || []).forEach((acc) => {
            if (!acc || !acc.id) return;
            map.set(acc.id, {
                id: acc.id,
                name: acc.name || '',
                provider: acc.provider || '',
                accountNumber: acc.accountNumber || acc.account_number || '',
                accountType: acc.accountType || acc.account_type || 'bank',
                workspaceScope: acc.workspaceScope || acc.workspace_scope || 'business',
                initialBalance: roundMoney(toNum(acc.initialBalance != null ? acc.initialBalance : acc.initial_balance)),
                initialBalanceDate: acc.initialBalanceDate || acc.initial_balance_date || '',
                isActive: acc.isActive !== false && acc.is_active !== false,
                totalIn: 0,
                totalOut: 0,
                transferIn: 0,
                transferOut: 0,
                adjustments: 0,
                currentBalance: roundMoney(toNum(acc.initialBalance != null ? acc.initialBalance : acc.initial_balance)),
                txCount: 0
            });
        });

        effectiveTx.forEach((tx) => {
            if (!tx || (tx.status || 'completed') !== 'completed') return;
            const txDate = tx.txDate || tx.tx_date || '';
            if (upToDate && isValidISODate(txDate) && txDate > upToDate) return;

            const amt = toNum(tx.amount);
            const accId = tx.accountId || tx.account_id || null;
            const toAccId = tx.toAccountId || tx.to_account_id || null;

            if (tx.type === 'income' && accId && map.has(accId)) {
                const a = map.get(accId);
                a.totalIn = roundMoney(a.totalIn + amt);
                a.currentBalance = roundMoney(a.currentBalance + amt);
                a.txCount++;
            } else if (tx.type === 'expense' && accId && map.has(accId)) {
                const a = map.get(accId);
                a.totalOut = roundMoney(a.totalOut + amt);
                a.currentBalance = roundMoney(a.currentBalance - amt);
                a.txCount++;
            } else if (tx.type === 'transfer') {
                if (accId && map.has(accId)) {
                    const src = map.get(accId);
                    src.transferOut = roundMoney(src.transferOut + amt);
                    src.currentBalance = roundMoney(src.currentBalance - amt);
                    src.txCount++;
                }
                if (toAccId && map.has(toAccId)) {
                    const dst = map.get(toAccId);
                    dst.transferIn = roundMoney(dst.transferIn + amt);
                    dst.currentBalance = roundMoney(dst.currentBalance + amt);
                    dst.txCount++;
                }
            } else if (tx.type === 'adjustment' && accId && map.has(accId)) {
                // Adjustment mendukung arah masuk/keluar melalui transferKind atau tanda nominal/direction
                const dir = tx.direction === 'out' || tx.transferKind === 'owner_draw' ? -1 : 1;
                const delta = roundMoney(amt * dir);
                const a = map.get(accId);
                a.adjustments = roundMoney(a.adjustments + delta);
                a.currentBalance = roundMoney(a.currentBalance + delta);
                a.txCount++;
            }
        });

        return Array.from(map.values());
    }

    /**
     * Hitung ringkasan keuangan lengkap (1 sumber kebenaran untuk Beranda, Analisis & Laporan).
     */
    function computeFinanceSummary(input) {
        const accounts = (input && input.accounts) || [];
        const transactions = (input && input.transactions) || [];
        const legacyIncomes = (input && input.legacyIncomes) || [];
        const invoices = (input && input.invoices) || [];
        const invoicePayments = (input && input.invoicePayments) || [];
        const period = (input && input.period) || 'ALL';
        const customRange = (input && input.customRange) || null;
        const scope = (input && input.scope) || 'all'; // 'all' | 'business' | 'personal'
        const now = (input && input.now) || new Date();
        const todayISO = formatDateISO(now);
        const range = resolveDateRange(period, customRange, now);

        // 1. Saldo seluruh rekening (terfilter scope jika scope != 'all')
        const allAccountBalances = computeAccountBalances(accounts, transactions, legacyIncomes);
        const scopedAccounts = allAccountBalances.filter((a) => matchScope(a.workspaceScope, scope));
        const activeScopedAccounts = scopedAccounts.filter((a) => a.isActive);
        const totalBalance = roundMoney(activeScopedAccounts.reduce((s, a) => s + a.currentBalance, 0));

        // 2. Transaksi efektif terfilter periode & scope (hanya status === 'completed')
        const effectiveTx = buildEffectiveTransactions(transactions, legacyIncomes);
        const periodCompletedTx = effectiveTx.filter((tx) => {
            if (!tx || (tx.status || 'completed') !== 'completed') return false;
            const txDate = tx.txDate || tx.tx_date || '';
            if (!inDateRange(txDate, range)) return false;
            return matchScope(tx.workspaceScope || tx.workspace_scope || 'business', scope);
        });

        let invoicePaidCash = 0;
        let nonInvoiceIncome = 0;
        let totalExpense = 0;
        let totalTransferVolume = 0;
        let ownerDrawTotal = 0;
        const expenseByCategory = new Map();
        const incomeByCategory = new Map();

        periodCompletedTx.forEach((tx) => {
            const amt = toNum(tx.amount);
            const cat = tx.categoryName || tx.category_name || 'Lainnya';
            const invPayId = tx.invoicePaymentId || tx.invoice_payment_id || null;

            if (tx.type === 'income') {
                if (invPayId) {
                    invoicePaidCash = roundMoney(invoicePaidCash + amt);
                } else {
                    nonInvoiceIncome = roundMoney(nonInvoiceIncome + amt);
                }
                incomeByCategory.set(cat, roundMoney((incomeByCategory.get(cat) || 0) + amt));
            } else if (tx.type === 'expense') {
                totalExpense = roundMoney(totalExpense + amt);
                expenseByCategory.set(cat, roundMoney((expenseByCategory.get(cat) || 0) + amt));
            } else if (tx.type === 'transfer') {
                totalTransferVolume = roundMoney(totalTransferVolume + amt);
                if ((tx.transferKind || tx.transfer_kind) === 'owner_draw') {
                    ownerDrawTotal = roundMoney(ownerDrawTotal + amt);
                }
            }
        });

        const totalCashIn = roundMoney(invoicePaidCash + nonInvoiceIncome);
        const netCashFlow = roundMoney(totalCashIn - totalExpense);
        const netProfit = netCashFlow; // Keuntungan bersih berbasis kas diterima - pengeluaran diakui
        const expenseRatio = totalCashIn > 0 ? roundMoney((totalExpense / totalCashIn) * 100) : 0;

        // 3. Metrik Invoice (Omzet vs Piutang — dipisahkan tegas dari Kas Masuk)
        const allEnrichedInvoices = computeInvoiceMetrics(invoices, invoicePayments, todayISO);
        const scopedInvoices = allEnrichedInvoices.filter((inv) => {
            if (inv.isVoid) return false;
            if (!matchScope(inv.workspaceScope, scope)) return false;
            return inMonthRange(inv.reportMonth, range);
        });

        const invoiceOmzet = roundMoney(scopedInvoices.reduce((s, inv) => s + inv.grandTotal, 0));
        const totalReceivables = roundMoney(
            allEnrichedInvoices
                .filter((inv) => !inv.isVoid && matchScope(inv.workspaceScope, scope))
                .reduce((s, inv) => s + inv.remaining, 0)
        );
        const periodReceivables = roundMoney(scopedInvoices.reduce((s, inv) => s + inv.remaining, 0));

        const topExpenseCategories = Array.from(expenseByCategory.entries())
            .map(([name, total]) => ({
                name,
                total,
                sharePct: totalExpense > 0 ? roundMoney((total / totalExpense) * 100) : 0
            }))
            .sort((a, b) => b.total - a.total);

        const topIncomeCategories = Array.from(incomeByCategory.entries())
            .map(([name, total]) => ({
                name,
                total,
                sharePct: totalCashIn > 0 ? roundMoney((total / totalCashIn) * 100) : 0
            }))
            .sort((a, b) => b.total - a.total);

        return {
            period,
            range,
            scope,
            totalBalance,
            accountBalances: scopedAccounts,
            allAccountBalances,
            // 7 Metrik Keuangan Terpisah & Konsisten
            invoiceOmzet,
            invoicePaidCash,
            totalReceivables,
            periodReceivables,
            nonInvoiceIncome,
            totalCashIn,
            totalExpense,
            netProfit,
            netCashFlow,
            expenseRatio,
            totalTransferVolume,
            ownerDrawTotal,
            // Detail & Breakdown
            txCount: periodCompletedTx.length,
            invoiceCount: scopedInvoices.length,
            invoices: allEnrichedInvoices,
            topExpenseCategories,
            topIncomeCategories
        };
    }

    /**
     * Tren bulanan N bulan terakhir (untuk grafik Pemasukan vs Pengeluaran & Arus Kas).
     */
    function computeMonthlyTrends(transactions, legacyIncomes, opts) {
        const options = opts || {};
        const monthsCount = Math.max(1, Math.min(24, Number(options.months) || 6));
        const scope = options.scope || 'all';
        const now = options.now instanceof Date ? options.now : new Date();
        const effectiveTx = buildEffectiveTransactions(transactions, legacyIncomes);

        const buckets = [];
        const bucketMap = new Map();
        for (let i = monthsCount - 1; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            const row = { monthKey: key, income: 0, expense: 0, cashFlow: 0 };
            buckets.push(row);
            bucketMap.set(key, row);
        }

        effectiveTx.forEach((tx) => {
            if (!tx || (tx.status || 'completed') !== 'completed') return;
            if (!matchScope(tx.workspaceScope || tx.workspace_scope || 'business', scope)) return;
            const mk = tx.monthKey || tx.month_key || String(tx.txDate || tx.tx_date || '').slice(0, 7);
            if (!bucketMap.has(mk)) return;
            const b = bucketMap.get(mk);
            const amt = toNum(tx.amount);
            if (tx.type === 'income') b.income = roundMoney(b.income + amt);
            else if (tx.type === 'expense') b.expense = roundMoney(b.expense + amt);
            b.cashFlow = roundMoney(b.income - b.expense);
        });

        return buckets;
    }

    /**
     * Progres Anggaran Bulanan dari transaksi pengeluaran aktual (50% / 80% / 100% / >100%).
     */
    function computeBudgetUsage(budgets, transactions, monthKey) {
        const targetMonth = monthKey || formatDateISO(new Date()).slice(0, 7);
        const completedExpenses = (transactions || []).filter((tx) => {
            if (!tx || tx.type !== 'expense' || (tx.status || 'completed') !== 'completed') return false;
            const mk = tx.monthKey || tx.month_key || String(tx.txDate || tx.tx_date || '').slice(0, 7);
            return mk === targetMonth;
        });

        return (budgets || [])
            .filter((b) => b && (b.isActive !== false && b.is_active !== false) && (b.monthKey || b.month_key) === targetMonth)
            .map((b) => {
                const limit = roundMoney(toNum(b.limitAmount != null ? b.limitAmount : b.limit_amount));
                const bScope = (b.workspaceScope || b.workspace_scope || 'all').toLowerCase();
                const bCatId = b.categoryId || b.category_id || null;
                const bCatName = (b.categoryName || b.category_name || '').trim().toLowerCase();

                const spent = roundMoney(
                    completedExpenses
                        .filter((tx) => {
                            if (!matchScope(tx.workspaceScope || tx.workspace_scope || 'business', bScope)) return false;
                            const txCatId = tx.categoryId || tx.category_id || null;
                            const txCatName = (tx.categoryName || tx.category_name || '').trim().toLowerCase();
                            if (bCatId && txCatId) return txCatId === bCatId;
                            if (bCatName) return txCatName === bCatName;
                            return true;
                        })
                        .reduce((s, tx) => s + toNum(tx.amount), 0)
                );

                const pct = limit > 0 ? roundMoney((spent / limit) * 100) : 0;
                const overAmount = spent > limit ? roundMoney(spent - limit) : 0;
                const remaining = spent < limit ? roundMoney(limit - spent) : 0;

                let alertLevel = 'normal';
                if (pct > 100) alertLevel = 'over';
                else if (pct >= 100) alertLevel = 'reached';
                else if (pct >= 80) alertLevel = 'warning';
                else if (pct >= 50) alertLevel = 'progress';

                return {
                    id: b.id,
                    monthKey: targetMonth,
                    categoryId: bCatId,
                    categoryName: b.categoryName || b.category_name || 'Semua Kategori',
                    workspaceScope: bScope,
                    limitAmount: limit,
                    spentAmount: spent,
                    remainingAmount: remaining,
                    overAmount,
                    pct,
                    alertLevel
                };
            });
    }

    global.FrenProFinance = {
        DEFAULT_CATEGORIES,
        toNum,
        roundMoney,
        formatDateISO,
        isValidISODate,
        resolveDateRange,
        inDateRange,
        inMonthRange,
        matchScope,
        buildEffectiveTransactions,
        calcInvoiceGrandTotal,
        computeInvoiceMetrics,
        computeAccountBalances,
        computeFinanceSummary,
        computeMonthlyTrends,
        computeBudgetUsage
    };
})(typeof window !== 'undefined' ? window : globalThis);
