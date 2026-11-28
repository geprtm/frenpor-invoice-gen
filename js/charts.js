/* ============================================================================
   FREN PRO — LIGHTWEIGHT OFFLINE SVG CHARTS (js/charts.js)
   - 100% pure SVG/HTML (zero CDN dependencies, works offline in iOS WKWebView)
   - Adaptif tema iOS 27 Liquid Glass Monokrom Light & Dark via CSS variables
   ============================================================================ */
(function (global) {
    'use strict';

    function esc(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function shortRp(val) {
        const n = Number(val) || 0;
        const abs = Math.abs(n);
        if (abs >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'M';
        if (abs >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'jt';
        if (abs >= 1e3) return Math.round(n / 1e3) + 'rb';
        return String(Math.round(n));
    }

    function shortMonth(monthKey) {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
        const parts = String(monthKey || '').split('-');
        const idx = Number(parts[1]) - 1;
        return idx >= 0 && idx < 12 ? months[idx] : String(monthKey || '');
    }

    /**
     * Grafik Batang Perbandingan Pemasukan vs Pengeluaran Bulanan (SVG).
     */
    function renderIncomeExpenseBarSVG(trends, opts) {
        const options = opts || {};
        const data = Array.isArray(trends) ? trends : [];
        if (data.length === 0) {
            return '<div class="text-center py-6 text-[11.5px] t-muted">Belum ada data grafik</div>';
        }

        const W = 320;
        const H = 148;
        const padL = 10;
        const padR = 10;
        const padT = 16;
        const padB = 26;
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;
        const maxVal = Math.max(
            1,
            ...data.map((d) => Math.max(Number(d.income) || 0, Number(d.expense) || 0))
        );

        const groupW = plotW / data.length;
        const barW = Math.max(6, Math.min(14, (groupW - 10) / 2));

        const gridLines = [0, 0.5, 1].map((ratio) => {
            const y = padT + plotH * (1 - ratio);
            return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--fp-border-subtle)" stroke-dasharray="${ratio === 0 ? '' : '3 3'}" stroke-width="1"/>`;
        }).join('');

        const bars = data.map((d, idx) => {
            const inc = Number(d.income) || 0;
            const exp = Number(d.expense) || 0;
            const incH = Math.max(inc > 0 ? 3 : 0, (inc / maxVal) * plotH);
            const expH = Math.max(exp > 0 ? 3 : 0, (exp / maxVal) * plotH);
            const cx = padL + groupW * idx + groupW / 2;
            const xInc = cx - barW - 1.5;
            const xExp = cx + 1.5;
            const yInc = padT + plotH - incH;
            const yExp = padT + plotH - expH;

            return `
                <g>
                    <rect x="${xInc.toFixed(1)}" y="${yInc.toFixed(1)}" width="${barW.toFixed(1)}" height="${incH.toFixed(1)}" rx="3.5" fill="var(--fp-green)" opacity="0.92">
                        <title>${esc(shortMonth(d.monthKey))} Pemasukan: Rp ${esc(shortRp(inc))}</title>
                    </rect>
                    <rect x="${xExp.toFixed(1)}" y="${yExp.toFixed(1)}" width="${barW.toFixed(1)}" height="${expH.toFixed(1)}" rx="3.5" fill="var(--fp-text-primary)" opacity="0.72">
                        <title>${esc(shortMonth(d.monthKey))} Pengeluaran: Rp ${esc(shortRp(exp))}</title>
                    </rect>
                    <text x="${cx.toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--fp-text-muted)">${esc(shortMonth(d.monthKey))}</text>
                </g>
            `;
        }).join('');

        return `
            <svg viewBox="0 0 ${W} ${H}" class="w-full h-auto block" role="img" aria-label="${esc(options.ariaLabel || 'Grafik Pemasukan dan Pengeluaran')}">
                ${gridLines}
                ${bars}
            </svg>
        `;
    }

    /**
     * Grafik Donat Kategori (SVG monokrom elegan + aksen semantik).
     */
    function renderCategoryDonutSVG(categories, opts) {
        const options = opts || {};
        const list = (Array.isArray(categories) ? categories : []).filter((c) => Number(c.total) > 0).slice(0, 6);
        const total = list.reduce((s, c) => s + Number(c.total), 0);
        if (list.length === 0 || total <= 0) {
            return '<div class="text-center py-6 text-[11.5px] t-muted">Belum ada data kategori</div>';
        }

        const palette = [
            'var(--fp-text-primary)',
            'var(--fp-green)',
            'var(--fp-text-secondary)',
            'var(--fp-amber-text, #b45309)',
            'var(--fp-text-muted)',
            'var(--fp-red)'
        ];
        const r = 42;
        const circ = 2 * Math.PI * r;
        let offset = 0;

        const arcs = list.map((c, idx) => {
            const frac = Number(c.total) / total;
            const dash = frac * circ;
            const seg = `<circle cx="56" cy="56" r="${r}" fill="none" stroke="${palette[idx % palette.length]}" stroke-width="13" stroke-dasharray="${dash.toFixed(2)} ${(circ - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 56 56)"/>`;
            offset += dash;
            return seg;
        }).join('');

        const legend = list.map((c, idx) => `
            <div class="flex items-center justify-between gap-2 text-[11px]">
                <span class="flex items-center gap-1.5 min-w-0">
                    <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background: ${palette[idx % palette.length]};"></span>
                    <span class="t-secondary truncate">${esc(c.name)}</span>
                </span>
                <span class="font-bold t-primary shrink-0">${esc(Math.round(c.sharePct || ((c.total / total) * 100)))}%</span>
            </div>
        `).join('');

        const centerText = options.hideNominal ? '••••' : shortRp(total);

        return `
            <div class="flex items-center gap-4">
                <svg viewBox="0 0 112 112" class="w-[104px] h-[104px] shrink-0" role="img" aria-label="Distribusi Kategori">
                    <circle cx="56" cy="56" r="${r}" fill="none" stroke="var(--fp-surface-subtle)" stroke-width="13"/>
                    ${arcs}
                    <text x="56" y="53" text-anchor="middle" font-size="8.5" font-weight="600" fill="var(--fp-text-muted)">TOTAL</text>
                    <text x="56" y="66" text-anchor="middle" font-size="11.5" font-weight="800" fill="var(--fp-text-primary)">${esc(centerText)}</text>
                </svg>
                <div class="flex-1 min-w-0 space-y-1.5">${legend}</div>
            </div>
        `;
    }

    /**
     * Progress Bar Anggaran dengan indikator 50% / 80% / 100% / >100%.
     */
    function renderBudgetBarHTML(usage) {
        const pct = Math.max(0, Number(usage && usage.pct) || 0);
        const clamped = Math.min(100, pct);
        let barColor = 'var(--fp-text-primary)';
        if (usage.alertLevel === 'over') barColor = 'var(--fp-red)';
        else if (usage.alertLevel === 'reached') barColor = 'var(--fp-amber-text, #d97706)';
        else if (usage.alertLevel === 'warning') barColor = 'var(--fp-amber-text, #d97706)';
        else if (usage.alertLevel === 'progress') barColor = 'var(--fp-green)';

        return `
            <div class="w-full h-2 rounded-full overflow-hidden" style="background: var(--fp-surface-subtle);">
                <div class="h-full rounded-full transition-all duration-300" style="width: ${clamped.toFixed(1)}%; background: ${barColor};"></div>
            </div>
        `;
    }

    /**
     * Grafik Batang Omset Bulanan (Omset Invoice + Pemasukan Lain, tanpa Pengeluaran).
     */
    function renderRevenueBarSVG(trends, opts) {
        const options = opts || {};
        const data = Array.isArray(trends) ? trends : [];
        if (data.length === 0) {
            return '<div class="text-center py-6 text-[11.5px] t-muted">Belum ada data grafik omset</div>';
        }

        const W = 320;
        const H = 152;
        const padL = 10;
        const padR = 10;
        const padT = 18;
        const padB = 26;
        const plotW = W - padL - padR;
        const plotH = H - padT - padB;
        const maxVal = Math.max(
            1,
            ...data.map((d) => Number(d.totalOmset) || ((Number(d.invoiceOmzet) || 0) + (Number(d.manualIncome) || 0)))
        );

        const groupW = plotW / data.length;
        const barW = Math.max(10, Math.min(24, groupW * 0.54));

        const gridLines = [0, 0.5, 1].map((ratio) => {
            const y = padT + plotH * (1 - ratio);
            return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--fp-border-subtle)" stroke-dasharray="${ratio === 0 ? '' : '3 3'}" stroke-width="1"/>`;
        }).join('');

        const bars = data.map((d, idx) => {
            const invVal = Math.max(0, Number(d.invoiceOmzet) || 0);
            const incVal = Math.max(0, Number(d.manualIncome) || 0);
            const totVal = Math.max(invVal + incVal, Number(d.totalOmset) || 0);
            const totH = totVal > 0 ? Math.max(4, (totVal / maxVal) * plotH) : 0;
            const incH = totVal > 0 ? (incVal / totVal) * totH : 0;
            const invH = Math.max(0, totH - incH);

            const cx = padL + groupW * idx + groupW / 2;
            const x = cx - barW / 2;
            const yBottom = padT + plotH;
            const yInv = yBottom - invH;
            const yInc = yBottom - totH;
            const topLabel = (!options.hideNominal && totVal > 0 && data.length <= 6)
                ? `<text x="${cx.toFixed(1)}" y="${Math.max(11, yInc - 5).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="700" fill="var(--fp-text-secondary)">${esc(shortRp(totVal))}</text>`
                : '';

            return `
                <g>
                    ${invH > 0 ? `<rect x="${x.toFixed(1)}" y="${yInv.toFixed(1)}" width="${barW.toFixed(1)}" height="${invH.toFixed(1)}" rx="4" fill="var(--fp-text-primary)" opacity="0.86"><title>${esc(shortMonth(d.monthKey))} Omset Invoice: Rp ${esc(shortRp(invVal))}</title></rect>` : ''}
                    ${incH > 0 ? `<rect x="${x.toFixed(1)}" y="${yInc.toFixed(1)}" width="${barW.toFixed(1)}" height="${incH.toFixed(1)}" rx="4" fill="var(--fp-green)" opacity="0.95"><title>${esc(shortMonth(d.monthKey))} Pemasukan Lain: Rp ${esc(shortRp(incVal))}</title></rect>` : ''}
                    ${topLabel}
                    <text x="${cx.toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--fp-text-muted)">${esc(shortMonth(d.monthKey))}</text>
                </g>
            `;
        }).join('');

        return `
            <svg viewBox="0 0 ${W} ${H}" class="w-full h-auto block" role="img" aria-label="${esc(options.ariaLabel || 'Grafik Tren Omset Bulanan')}">
                ${gridLines}
                ${bars}
            </svg>
        `;
    }

    global.FrenProCharts = {
        shortRp,
        shortMonth,
        renderIncomeExpenseBarSVG,
        renderRevenueBarSVG,
        renderCategoryDonutSVG,
        renderBudgetBarHTML
    };
})(typeof window !== 'undefined' ? window : globalThis);
