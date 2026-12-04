/**
 * LinkMágico Visual Charts (LMCharts)
 * Biblioteca isolada e zero-dependência em HTML5 Canvas para Dashboard, Analytics e CRM.
 * Compatível com CSP 'self', escalonamento Retina (devicePixelRatio) e tooltips interativos.
 */
(function (global) {
    'use strict';

    const DEFAULT_COLORS = Object.freeze({
        primary: '#7c3aed',
        primaryDark: '#6d28d9',
        emerald: '#10b981',
        blue: '#3b82f6',
        amber: '#f59e0b',
        danger: '#ef4444',
        text: '#0f172a',
        muted: '#64748b',
        grid: 'rgba(124, 58, 237, 0.10)',
        surface: '#ffffff',
        tooltipBg: '#0f172a',
        tooltipText: '#f8fafc'
    });

    const _registry = new WeakMap();

    function _resolveCanvas(canvasOrId) {
        if (!canvasOrId) return null;
        if (typeof canvasOrId === 'string') {
            return document.getElementById(canvasOrId);
        }
        return canvasOrId;
    }

    function _prepareCanvas(canvas, desiredHeight) {
        const parent = canvas.parentElement;
        const width = Math.max((parent ? parent.clientWidth : canvas.clientWidth) || 320, 220);
        const height = desiredHeight || parseInt(canvas.getAttribute('data-height') || canvas.height || '240', 10) || 240;
        const dpr = Math.min(global.devicePixelRatio || 1, 2);

        canvas.style.width = '100%';
        canvas.style.height = height + 'px';
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);

        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        return { ctx, width, height };
    }

    function _drawEmptyState(ctx, width, height, message) {
        ctx.save();
        ctx.fillStyle = DEFAULT_COLORS.muted;
        ctx.font = '500 13px Inter, -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(message || 'Sem dados suficientes no período selecionado.', width / 2, height / 2);
        ctx.restore();
    }

    function _drawRoundedRect(ctx, x, y, w, h, r) {
        const radius = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.arcTo(x + w, y, x + w, y + h, radius);
        ctx.arcTo(x + w, y + h, x, y + h, radius);
        ctx.arcTo(x, y + h, x, y, radius);
        ctx.arcTo(x, y, x + w, y, radius);
        ctx.closePath();
    }

    function _getTooltipEl() {
        let el = document.getElementById('lmChartsFloatingTooltip');
        if (!el) {
            el = document.createElement('div');
            el.id = 'lmChartsFloatingTooltip';
            el.style.cssText = [
                'position:fixed',
                'pointer-events:none',
                'z-index:100001',
                'background:#1e1b4b',
                'color:#ffffff',
                'border:1px solid rgba(139,92,246,0.65)',
                'padding:9px 13px',
                'border-radius:10px',
                'font-size:12px',
                'font-weight:500',
                'font-family:Inter,sans-serif',
                'line-height:1.45',
                'box-shadow:0 12px 28px rgba(15,23,42,0.34)',
                'opacity:0',
                'white-space:nowrap'
            ].join(';');
            document.body.appendChild(el);
        }
        return el;
    }

    function _hideTooltip() {
        const el = document.getElementById('lmChartsFloatingTooltip');
        if (el) el.style.opacity = '0';
    }

    function _attachHover(canvas, hitTestFn, redrawFn) {
        const prev = _registry.get(canvas);
        if (prev && prev.cleanup) {
            prev.cleanup();
        }

        const onMove = function (evt) {
            const rect = canvas.getBoundingClientRect();
            const mx = evt.clientX - rect.left;
            const my = evt.clientY - rect.top;
            const hit = hitTestFn(mx, my);
            const tip = _getTooltipEl();

            if (hit) {
                tip.innerHTML = hit.html;
                tip.style.left = Math.min(evt.clientX + 12, global.innerWidth - tip.offsetWidth - 16) + 'px';
                tip.style.top = Math.max(evt.clientY - 40, 8) + 'px';
                tip.style.opacity = '1';
                canvas.style.cursor = 'pointer';
            } else {
                tip.style.opacity = '0';
                canvas.style.cursor = 'default';
            }
        };

        const onLeave = function () {
            _hideTooltip();
            canvas.style.cursor = 'default';
        };

        const onResize = function () {
            redrawFn();
        };

        canvas.addEventListener('mousemove', onMove);
        canvas.addEventListener('mouseleave', onLeave);
        global.addEventListener('resize', onResize);

        _registry.set(canvas, {
            cleanup: function () {
                canvas.removeEventListener('mousemove', onMove);
                canvas.removeEventListener('mouseleave', onLeave);
                global.removeEventListener('resize', onResize);
                _hideTooltip();
            }
        });
    }

    function _escapeHtml(val) {
        return String(val === null || val === undefined ? '' : val)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Renderiza gráfico combinado de barras e linhas temporais com área suave.
     * @param {string|HTMLCanvasElement} canvasOrId
     * @param {{ labels: string[], series: Array<{ label: string, values: number[], color: string, type?: 'line'|'bar' }>, height?: number, emptyText?: string }} config
     */
    function renderLineBarChart(canvasOrId, config) {
        const canvas = _resolveCanvas(canvasOrId);
        if (!canvas || !config) return;

        const draw = function () {
            const { ctx, width, height } = _prepareCanvas(canvas, config.height || 230);
            const labels = Array.isArray(config.labels) ? config.labels : [];
            const series = Array.isArray(config.series) ? config.series : [];

            const hasAnyValue = labels.length > 0 && series.some(s => (s.values || []).some(v => Number(v) > 0));
            if (labels.length === 0 || (!hasAnyValue && config.hideEmptyZero !== true && config.showZeroGrid === false)) {
                _drawEmptyState(ctx, width, height, config.emptyText);
                return;
            }

            const pad = { top: 28, right: 18, bottom: 34, left: 42 };
            const chartW = Math.max(width - pad.left - pad.right, 60);
            const chartH = Math.max(height - pad.top - pad.bottom, 60);

            let maxVal = 0;
            for (const s of series) {
                for (const v of (s.values || [])) {
                    const num = Number(v) || 0;
                    if (num > maxVal) maxVal = num;
                }
            }
            if (maxVal === 0) maxVal = 4;
            const yMax = Math.ceil(maxVal * 1.15);

            // Legenda superior compacta
            let legX = pad.left;
            ctx.font = '600 11px Inter, sans-serif';
            ctx.textBaseline = 'middle';
            for (const s of series) {
                ctx.fillStyle = s.color || DEFAULT_COLORS.primary;
                _drawRoundedRect(ctx, legX, 8, 10, 10, 3);
                ctx.fill();
                ctx.fillStyle = DEFAULT_COLORS.text;
                ctx.textAlign = 'left';
                ctx.fillText(s.label || '', legX + 15, 13);
                legX += ctx.measureText(s.label || '').width + 32;
            }

            // Grid horizontal + eixos Y
            const ticks = 4;
            ctx.font = '500 11px Inter, sans-serif';
            ctx.textAlign = 'right';
            for (let t = 0; t <= ticks; t++) {
                const ratio = t / ticks;
                const y = pad.top + chartH - ratio * chartH;
                const valLabel = Math.round(ratio * yMax);

                ctx.strokeStyle = DEFAULT_COLORS.grid;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(pad.left, y);
                ctx.lineTo(pad.left + chartW, y);
                ctx.stroke();

                ctx.fillStyle = DEFAULT_COLORS.muted;
                ctx.fillText(String(valLabel), pad.left - 8, y);
            }

            const count = labels.length;
            const stepX = chartW / count;
            const barSeries = series.filter(s => (s.type || 'bar') === 'bar');
            const lineSeries = series.filter(s => s.type === 'line');

            // Barras
            if (barSeries.length > 0) {
                const groupW = Math.min(stepX * 0.65, 36);
                const barW = Math.max(groupW / barSeries.length - 2, 4);
                barSeries.forEach((s, bIdx) => {
                    ctx.fillStyle = s.color || DEFAULT_COLORS.primary;
                    for (let i = 0; i < count; i++) {
                        const val = Number((s.values || [])[i]) || 0;
                        const bh = (val / yMax) * chartH;
                        const bx = pad.left + i * stepX + (stepX - groupW) / 2 + bIdx * (barW + 2);
                        const by = pad.top + chartH - bh;
                        if (bh > 0) {
                            _drawRoundedRect(ctx, bx, by, barW, bh, 4);
                            ctx.fill();
                        }
                    }
                });
            }

            // Linhas com área suave
            lineSeries.forEach((s) => {
                const color = s.color || DEFAULT_COLORS.primary;
                const pts = labels.map((_, i) => {
                    const val = Number((s.values || [])[i]) || 0;
                    return {
                        x: pad.left + i * stepX + stepX / 2,
                        y: pad.top + chartH - (val / yMax) * chartH,
                        val
                    };
                });

                if (pts.length > 0) {
                    const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + chartH);
                    grad.addColorStop(0, color + '33');
                    grad.addColorStop(1, color + '03');

                    ctx.beginPath();
                    ctx.moveTo(pts[0].x, pad.top + chartH);
                    pts.forEach(p => ctx.lineTo(p.x, p.y));
                    ctx.lineTo(pts[pts.length - 1].x, pad.top + chartH);
                    ctx.closePath();
                    ctx.fillStyle = grad;
                    ctx.fill();

                    ctx.beginPath();
                    pts.forEach((p, idx) => {
                        if (idx === 0) ctx.moveTo(p.x, p.y);
                        else ctx.lineTo(p.x, p.y);
                    });
                    ctx.strokeStyle = color;
                    ctx.lineWidth = 2.5;
                    ctx.lineJoin = 'round';
                    ctx.stroke();

                    pts.forEach(p => {
                        ctx.beginPath();
                        ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
                        ctx.fillStyle = DEFAULT_COLORS.surface;
                        ctx.fill();
                        ctx.strokeStyle = color;
                        ctx.lineWidth = 2;
                        ctx.stroke();
                    });
                }
            });

            // Labels eixo X espaçadas automaticamente
            const maxXLabels = Math.max(Math.floor(chartW / 54), 3);
            const labelEvery = Math.max(1, Math.ceil(count / maxXLabels));
            ctx.fillStyle = DEFAULT_COLORS.muted;
            ctx.font = '500 10.5px Inter, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            for (let i = 0; i < count; i++) {
                if (i % labelEvery === 0 || i === count - 1) {
                    const lx = pad.left + i * stepX + stepX / 2;
                    ctx.fillText(labels[i], lx, pad.top + chartH + 8);
                }
            }

            // Tooltip hit test por faixa X
            _attachHover(canvas, function (mx, my) {
                if (mx < pad.left || mx > pad.left + chartW || my < pad.top || my > pad.top + chartH) {
                    return null;
                }
                const idx = Math.min(Math.max(Math.floor((mx - pad.left) / stepX), 0), count - 1);
                const linesHtml = series.map(s => {
                    const v = Number((s.values || [])[idx]) || 0;
                    const suffix = config.valueSuffix || '';
                    return `<div style="display:flex;align-items:center;gap:6px;">
                        <span style="width:8px;height:8px;border-radius:50%;background:${_escapeHtml(s.color || DEFAULT_COLORS.primary)};display:inline-block;"></span>
                        <span>${_escapeHtml(s.label)}: <strong>${v.toLocaleString('pt-BR')}${_escapeHtml(suffix)}</strong></span>
                    </div>`;
                }).join('');
                return {
                    html: `<div style="font-weight:700;margin-bottom:4px;color:#c4b5fd;">${_escapeHtml(labels[idx])}</div>${linesHtml}`
                };
            }, draw);
        };

        draw();
    }

    /**
     * Renderiza gráfico de barras horizontais (ideal para Funil por Estágio e Receita por Canal).
     * @param {string|HTMLCanvasElement} canvasOrId
     * @param {{ items: Array<{ label: string, value: number, displayValue?: string, color?: string, subtext?: string }>, height?: number, emptyText?: string }} config
     */
    function renderHorizontalBarChart(canvasOrId, config) {
        const canvas = _resolveCanvas(canvasOrId);
        if (!canvas || !config) return;

        const draw = function () {
            const items = Array.isArray(config.items) ? config.items : [];
            const rowHeight = 38;
            const autoHeight = Math.max(items.length * rowHeight + 24, 180);
            const { ctx, width, height } = _prepareCanvas(canvas, config.height || autoHeight);

            if (items.length === 0) {
                _drawEmptyState(ctx, width, height, config.emptyText);
                return;
            }

            const maxVal = Math.max(...items.map(i => Number(i.value) || 0), 1);
            const labelW = Math.min(Math.max(width * 0.30, 105), 165);
            const rightPad = 76;
            const barMaxW = Math.max(width - labelW - rightPad - 16, 40);
            const hitBoxes = [];

            items.forEach((item, idx) => {
                const y = 14 + idx * rowHeight;
                const val = Number(item.value) || 0;
                const fillW = Math.max((val / maxVal) * barMaxW, val > 0 ? 8 : 0);
                const color = item.color || DEFAULT_COLORS.primary;

                // Nome do item
                ctx.fillStyle = DEFAULT_COLORS.text;
                ctx.font = '600 12px Inter, sans-serif';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                const labelTxt = String(item.label || '').length > 20
                    ? String(item.label).slice(0, 19) + '…'
                    : String(item.label || '');
                ctx.fillText(labelTxt, 6, y + 14);

                // Trilha de fundo
                ctx.fillStyle = '#f3e8ff';
                _drawRoundedRect(ctx, labelW, y + 5, barMaxW, 18, 9);
                ctx.fill();

                // Barra preenchida
                if (fillW > 0) {
                    ctx.fillStyle = color;
                    _drawRoundedRect(ctx, labelW, y + 5, fillW, 18, 9);
                    ctx.fill();
                }

                // Rótulo de valor à direita
                ctx.fillStyle = DEFAULT_COLORS.text;
                ctx.font = '700 12px Inter, sans-serif';
                ctx.textAlign = 'right';
                ctx.fillText(item.displayValue || val.toLocaleString('pt-BR'), width - 6, y + 14);

                hitBoxes.push({ x: 0, y, w: width, h: rowHeight, item });
            });

            _attachHover(canvas, function (mx, my) {
                const hit = hitBoxes.find(b => mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h);
                if (!hit) return null;
                return {
                    html: `<div style="font-weight:700;color:#c4b5fd;">${_escapeHtml(hit.item.label)}</div>
                           <div>${_escapeHtml(hit.item.displayValue || hit.item.value)}</div>
                           ${hit.item.subtext ? `<div style="color:#cbd5e1;font-size:11px;">${_escapeHtml(hit.item.subtext)}</div>` : ''}`
                };
            }, draw);
        };

        draw();
    }

    /**
     * Renderiza gráfico de rosca (Doughnut) com legenda lateral e total centralizado.
     * @param {string|HTMLCanvasElement} canvasOrId
     * @param {{ items: Array<{ label: string, value: number, color: string }>, centerLabel?: string, height?: number, emptyText?: string }} config
     */
    function renderDoughnutChart(canvasOrId, config) {
        const canvas = _resolveCanvas(canvasOrId);
        if (!canvas || !config) return;

        const draw = function () {
            const { ctx, width, height } = _prepareCanvas(canvas, config.height || 220);
            const items = Array.isArray(config.items) ? config.items : [];
            const total = items.reduce((sum, item) => sum + (Number(item.value) || 0), 0);

            if (items.length === 0 || total === 0) {
                _drawEmptyState(ctx, width, height, config.emptyText);
                return;
            }

            const compact = width < 330;
            const cx = compact ? width / 2 : Math.min(width * 0.34, height * 0.55);
            const cy = compact ? height * 0.42 : height / 2;
            const outerR = Math.min(compact ? width * 0.28 : width * 0.25, height * 0.38);
            const innerR = outerR * 0.58;

            let startAngle = -Math.PI / 2;
            const slices = [];

            items.forEach((item) => {
                const val = Number(item.value) || 0;
                if (val <= 0) return;
                const angle = (val / total) * Math.PI * 2;
                const endAngle = startAngle + angle;

                ctx.beginPath();
                ctx.arc(cx, cy, outerR, startAngle, endAngle);
                ctx.arc(cx, cy, innerR, endAngle, startAngle, true);
                ctx.closePath();
                ctx.fillStyle = item.color || DEFAULT_COLORS.primary;
                ctx.fill();
                ctx.lineWidth = 2;
                ctx.strokeStyle = DEFAULT_COLORS.surface;
                ctx.stroke();

                slices.push({ startAngle, endAngle, item, pct: Math.round((val / total) * 100) });
                startAngle = endAngle;
            });

            // Centro
            ctx.fillStyle = DEFAULT_COLORS.text;
            ctx.font = '800 18px Inter, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(total.toLocaleString('pt-BR'), cx, cy - 7);
            ctx.fillStyle = DEFAULT_COLORS.muted;
            ctx.font = '600 10.5px Inter, sans-serif';
            ctx.fillText(config.centerLabel || 'TOTAL', cx, cy + 12);

            // Legenda
            ctx.textBaseline = 'middle';
            if (compact) {
                let lx = 12;
                const ly = height - 18;
                ctx.font = '600 11px Inter, sans-serif';
                items.forEach((item) => {
                    const txt = `${item.label} (${item.value})`;
                    ctx.fillStyle = item.color;
                    ctx.beginPath();
                    ctx.arc(lx + 5, ly, 4, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.fillStyle = DEFAULT_COLORS.text;
                    ctx.textAlign = 'left';
                    ctx.fillText(txt, lx + 13, ly);
                    lx += ctx.measureText(txt).width + 24;
                });
            } else {
                const lx = cx + outerR + 24;
                const startY = Math.max(cy - (items.length * 26) / 2, 20);
                items.forEach((item, idx) => {
                    const val = Number(item.value) || 0;
                    const pct = total > 0 ? Math.round((val / total) * 100) : 0;
                    const iy = startY + idx * 28;
                    ctx.fillStyle = item.color;
                    _drawRoundedRect(ctx, lx, iy - 5, 11, 11, 3);
                    ctx.fill();

                    ctx.fillStyle = DEFAULT_COLORS.text;
                    ctx.font = '600 12px Inter, sans-serif';
                    ctx.textAlign = 'left';
                    ctx.fillText(`${item.label}: ${val} (${pct}%)`, lx + 18, iy + 1);
                });
            }

            _attachHover(canvas, function (mx, my) {
                const dx = mx - cx;
                const dy = my - cy;
                const dist = Math.sqrt(dx * dx + dy * dy);
                if (dist < innerR || dist > outerR) return null;
                let angle = Math.atan2(dy, dx);
                if (angle < -Math.PI / 2) angle += Math.PI * 2;
                const slice = slices.find(s => angle >= s.startAngle && angle <= s.endAngle);
                if (!slice) return null;
                return {
                    html: `<div style="font-weight:700;color:#c4b5fd;">${_escapeHtml(slice.item.label)}</div>
                           <div>${Number(slice.item.value).toLocaleString('pt-BR')} (${slice.pct}%)</div>`
                };
            }, draw);
        };

        draw();
    }

    global.LMCharts = Object.freeze({
        DEFAULT_COLORS,
        renderLineBarChart,
        renderHorizontalBarChart,
        renderDoughnutChart
    });
})(window);
