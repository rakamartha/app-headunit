(function (root) {
    'use strict';
    const C = root.TripStudioCore;
    function rounded(ctx, x, y, w, h, r) {
        r = Math.min(r, w / 2, h / 2); ctx.beginPath();
        ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
    }
    function mercator(p, origin) {
        let lng = p.lng;
        while (lng - origin > 180) lng -= 360;
        while (lng - origin < -180) lng += 360;
        const sin = Math.sin(C.clamp(p.lat, -85, 85) * Math.PI / 180);
        return { x: (lng + 180) / 360, y: .5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI), speed: p.speed };
    }
    function projection(segments, w, h, padding) {
        if (!segments.length) return null;
        const origin = segments[0][0].lng;
        const points = segments.map(s => s.map(p => mercator(p, origin)));
        let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
        points.forEach(s => s.forEach(p => { xmin = Math.min(xmin, p.x); ymin = Math.min(ymin, p.y); xmax = Math.max(xmax, p.x); ymax = Math.max(ymax, p.y); }));
        const scale = Math.min(w * (1 - 2 * padding) / Math.max(xmax - xmin, .000005), h * (1 - 2 * padding) / Math.max(ymax - ymin, .000005));
        const cx = (xmin + xmax) / 2, cy = (ymin + ymax) / 2;
        return { points: points.map(s => s.map(p => ({ x: (p.x - cx) * scale + w / 2, y: (p.y - cy) * scale + h / 2, speed: p.speed }))), scale, cx, cy };
    }
    class Assets {
        constructor() { this.images = new Map(); this.map = null; this.mapKey = ''; this.mapStatus = ''; this.mapGeneration = 0; this.mapPromise = Promise.resolve(); }
        async image(src) {
            if (!src) return null;
            if (this.images.has(src)) return this.images.get(src);
            const task = new Promise((resolve, reject) => {
                const im = new Image(); im.crossOrigin = 'anonymous';
                im.onload = () => resolve(im); im.onerror = () => reject(Error('Foto tidak dapat dibaca. Pilih foto kembali.'));
                Promise.resolve(root.TripStudioStorage ? root.TripStudioStorage.url(src) : src).then(url => { im.src = url; }, reject);
            });
            this.images.set(src, task);
            try {
                const image = await task; this.images.set(src, image);
                while (this.images.size > 3) this.images.delete(this.images.keys().next().value);
                return image;
            }
            catch (e) { this.images.delete(src); throw e; }
        }
        get(src) { const img = this.images.get(src); if (img) { this.images.delete(src); this.images.set(src, img); } return img && typeof img.then !== 'function' ? img : null; }
        clear() { this.images.clear(); this.mapGeneration++; this.map = null; this.mapKey = ''; }
        prepareMap(segments, aspect) {
            const key = JSON.stringify([segments.map(s => s.map(p => [p.lat, p.lng])), Math.round(aspect * 1000)]);
            if (key === this.mapKey) return this.mapPromise;
            this.mapPromise = this.loadMap(segments, aspect, key);
            return this.mapPromise;
        }
        async loadMap(segments, aspect, key) {
            this.mapKey = key; this.map = null; this.mapStatus = 'Memuat peta…';
            const generation = ++this.mapGeneration;
            if (!segments.length) { this.mapStatus = 'Rute belum tersedia'; return; }
            const width = aspect >= 1 ? 1024 : Math.round(1024 * aspect), height = aspect >= 1 ? Math.round(1024 / aspect) : 1024;
            const p = projection(segments, width, height, .09);
            let z = Math.max(1, Math.min(17, Math.floor(Math.log2(p.scale / 256))));
            // At most 25 visible tiles, no prefetch or bulk/offline map downloads.
            let world, left, top, x0, y0, x1, y1;
            do {
                world = 256 * 2 ** z; left = p.cx * world - width / 2; top = p.cy * world - height / 2;
                x0 = Math.floor(left / 256); y0 = Math.floor(top / 256); x1 = Math.floor((left + width) / 256); y1 = Math.floor((top + height) / 256);
                if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 25) break;
                z--;
            } while (z > 0);
            const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
            const ctx = canvas.getContext('2d'); ctx.fillStyle = '#d8e0e4'; ctx.fillRect(0, 0, width, height);
            const jobs = []; let failed = false;
            for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
                if (y < 0 || y >= 2 ** z) continue;
                jobs.push({ x, y });
            }
            let cursor = 0;
            const worker = async () => {
                while (cursor < jobs.length) {
                    const { x, y } = jobs[cursor++];
                    try {
                        const img = await new Promise((resolve, reject) => {
                            const im = new Image(); const timer = setTimeout(() => { im.src = ''; reject(Error('timeout')); }, 12000);
                            im.crossOrigin = 'anonymous'; im.onload = () => { clearTimeout(timer); resolve(im); }; im.onerror = () => { clearTimeout(timer); reject(Error('tile')); };
                            im.src = 'https://tile.openstreetmap.org/' + z + '/' + ((x % 2 ** z + 2 ** z) % 2 ** z) + '/' + y + '.png';
                        });
                        ctx.drawImage(img, x * 256 - left, y * 256 - top);
                    } catch (_) { failed = true; }
                }
            };
            await Promise.all([worker(), worker(), worker()]);
            if (generation !== this.mapGeneration) return;
            // Never export a partial/broken map. Offline fallback is the actual route on a grid.
            this.map = failed ? null : { canvas, world, cx: p.cx, cy: p.cy, width, height, key };
            this.mapStatus = failed ? 'Peta offline / gagal dimuat — jalur GPS tetap tersedia' : '© OpenStreetMap contributors';
        }
    }
    function photoTransform(ctx, image, b, w, h) {
        const angle = b.rotation * Math.PI / 180;
        const cover = Math.max((Math.abs(w * Math.cos(angle)) + Math.abs(h * Math.sin(angle))) / image.width,
            (Math.abs(w * Math.sin(angle)) + Math.abs(h * Math.cos(angle))) / image.height) * b.zoom;
        ctx.translate(w / 2 + b.x * w, h / 2 + b.y * h); ctx.rotate(angle); ctx.scale(cover, cover);
        return { x: -image.width / 2, y: -image.height / 2 };
    }
    function drawPhoto(ctx, image, b, w, h, polygon) {
        ctx.save();
        if ('filter' in ctx) ctx.filter = 'blur(' + b.blur * w / 600 + 'px) brightness(' + b.brightness + ') contrast(' + b.contrast + ') saturate(' + b.saturation + ')';
        const p = photoTransform(ctx, image, b, w, h);
        if (polygon && polygon.length >= 3) {
            ctx.beginPath(); polygon.forEach((v, i) => { const x = p.x + v.x * image.width, y = p.y + v.y * image.height; if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); }); ctx.closePath(); ctx.clip();
        }
        ctx.drawImage(image, p.x, p.y); ctx.restore();
    }
    function background(ctx, state, assets, w, h) {
        const b = state.background;
        if (state.mode === 'sticker' || b.type === 'transparent') return false;
        if (b.type === 'photo' && state.mode !== 'card' && state.mode !== 'map') {
            const image = assets.get(b.photo);
            if (image) drawPhoto(ctx, image, b, w, h);
            else { ctx.fillStyle = '#161b25'; ctx.fillRect(0, 0, w, h); }
        } else if (b.type === 'map' && state.mode !== 'card' && state.mode !== 'map' && !state.privacy.noMap) {
            if (assets.map) {
                ctx.drawImage(assets.map.canvas, 0, 0, w, h);
                ctx.save(); ctx.fillStyle = state.light ? 'rgba(255,255,255,0.24)' : 'rgba(8,12,20,0.42)'; ctx.fillRect(0, 0, w, h); ctx.restore();
                return true;
            }
            ctx.fillStyle = state.light ? '#e4ebf0' : '#172530'; ctx.fillRect(0, 0, w, h);
            ctx.save(); ctx.strokeStyle = state.light ? '#15202e18' : '#ffffff12'; ctx.lineWidth = Math.max(1, w / 600);
            for (let i = 1; i < 10; i++) { ctx.beginPath(); ctx.moveTo(i * w / 10, 0); ctx.lineTo(i * w / 10, h); ctx.moveTo(0, i * h / 10); ctx.lineTo(w, i * h / 10); ctx.stroke(); }
            ctx.restore();
            return false;
        } else if (b.type === 'gradient') {
            const rad = b.angle * Math.PI / 180, dx = Math.cos(rad) * w / 2, dy = Math.sin(rad) * h / 2;
            const g = ctx.createLinearGradient(w / 2 - dx, h / 2 - dy, w / 2 + dx, h / 2 + dy); g.addColorStop(0, b.color); g.addColorStop(1, b.color2); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
        } else {
            ctx.fillStyle = b.type === 'solid' ? b.color : (state.light ? '#edf1f4' : '#10141d'); ctx.fillRect(0, 0, w, h);
            if (b.type === 'builtin') {
                const g = ctx.createRadialGradient(w * .85, h * .12, 0, w * .6, h * .3, h * .9);
                g.addColorStop(0, b.preset === 'sunset' ? '#b4455b' : b.preset === 'arctic' ? '#215869' : '#223346'); g.addColorStop(1, state.light ? '#e3e8ed' : '#080b11'); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
                ctx.save(); ctx.globalAlpha = .08; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = w / 800;
                for (let x = -h; x < w + h; x += w / 24) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + h, h); ctx.stroke(); } ctx.restore();
            }
        }
        if (b.type === 'photo' && state.mode !== 'card' && state.mode !== 'map') { ctx.save(); ctx.globalAlpha = b.overlay; ctx.fillStyle = b.overlayColor; ctx.fillRect(0, 0, w, h); ctx.restore(); }
        return false;
    }
    function decoration(ctx, s, w, h) {
        if (s.mode === 'sticker' || s.mode === 'map' || s.mode === 'overlay') return;
        const x = w * .045, y = h * .04, cw = w * .91, ch = h * .92;
        const t = s.template, fg = s.light ? '#14202b' : '#f4f7fc';
        ctx.save(); ctx.lineWidth = w / 350; ctx.strokeStyle = s.accent;
        if (t === 'ticket') {
            ctx.fillStyle = s.light ? '#fffffff0' : '#162132e8'; rounded(ctx, x, y, cw, ch, w * .03); ctx.fill();
            ctx.setLineDash([w * .014, w * .013]); ctx.beginPath(); ctx.moveTo(x, h * .60); ctx.lineTo(w - x, h * .60); ctx.stroke(); ctx.setLineDash([]);
            ctx.fillStyle = s.accent; for (let i = 0; i < 37; i++) ctx.fillRect(w * .15 + i * w * .019, h * .925, w * (i % 3 === 0 ? .006 : .002), h * .022);
        } else if (t === 'highway') {
            ctx.fillStyle = '#0b563d'; rounded(ctx, x, y, cw, ch, w * .04); ctx.fill(); ctx.strokeStyle = '#e7f4dd'; rounded(ctx, x + w * .018, y + w * .018, cw - w * .036, ch - w * .036, w * .025); ctx.stroke();
            ctx.fillStyle = '#ffffff'; ctx.font = 'bold ' + w * .14 + 'px sans-serif'; ctx.fillText('↗', w * .77, h * .34);
        } else if (t === 'stamp') {
            ctx.fillStyle = s.light ? '#faead7' : '#ab4438'; ctx.fillRect(x, y, cw, ch);
            ctx.strokeStyle = s.light ? '#b88b61' : '#efdfbe'; ctx.lineWidth = w * .018; ctx.setLineDash([w * .018, w * .016]); ctx.strokeRect(x, y, cw, ch); ctx.setLineDash([]);
            ctx.strokeStyle = s.light ? '#c9a882' : '#f9debb'; ctx.lineWidth = w * .002; ctx.strokeRect(x + w * .025, y + w * .025, cw - w * .05, ch - w * .05);
        } else if (t === 'glass') {
            // Blur only the already-rendered background, using the very same canvas in preview/export.
            ctx.save(); rounded(ctx, x, h * .635, cw, h * .31, w * .04); ctx.clip();
            if ('filter' in ctx) { ctx.filter = 'blur(' + w * .018 + 'px)'; ctx.drawImage(ctx.canvas, 0, 0); }
            ctx.restore();
            ctx.fillStyle = s.light ? '#ffffffa8' : '#e3ddff1b'; rounded(ctx, x, h * .635, cw, h * .31, w * .04); ctx.fill(); ctx.strokeStyle = '#ffffff55'; ctx.stroke();
        } else if (t === 'sport' || t === 'digital') {
            ctx.strokeStyle = '#ffffff24'; ctx.lineWidth = w * .018; ctx.beginPath(); ctx.ellipse(w / 2, h * .43, w * .35, h * .16, 0, Math.PI, Math.PI * 2); ctx.stroke();
            ctx.strokeStyle = s.accent; ctx.lineWidth = w * .009; ctx.beginPath(); ctx.ellipse(w / 2, h * .43, w * .35, h * .16, 0, Math.PI, Math.PI * 1.8); ctx.stroke();
        } else if (t === 'retro') {
            ctx.strokeStyle = s.accent; ctx.strokeRect(x, y, cw, ch); ctx.strokeRect(x + w * .012, y + w * .012, cw - w * .024, ch - w * .024);
            ctx.globalAlpha = .12; for (let i = 0; i < 90; i++) { ctx.beginPath(); ctx.moveTo(0, i * h / 90); ctx.lineTo(w, i * h / 90); ctx.stroke(); } ctx.globalAlpha = 1;
        } else if (t === 'cinematic') {
            const g = ctx.createLinearGradient(0, h * .5, 0, h); g.addColorStop(0, '#00000000'); g.addColorStop(1, '#000000ee'); ctx.fillStyle = g; ctx.fillRect(0, h * .5, w, h / 2);
        } else if (t === 'metro') {
            ctx.strokeStyle = s.accent; ctx.lineWidth = w * .012; ctx.beginPath(); ctx.moveTo(w * .07, h * .1); ctx.lineTo(w * .07, h * .91); ctx.stroke();
        } else if (t === 'minimal' || t === 'journey') {
            ctx.fillStyle = s.accent; ctx.fillRect(w * .09, h * .66, w * .12, h * .003);
        } else {
            ctx.fillStyle = s.accent; ctx.fillRect(w * .09, h * .06, w * .12, h * .004);
        }
        ctx.fillStyle = fg; ctx.globalAlpha = .65; ctx.font = 'bold ' + w * .016 + 'px monospace'; ctx.textAlign = 'right'; ctx.fillText('PANGLINK', w * .91, h * .065); ctx.restore();
    }
    function drawRoute(ctx, segments, s, assets, w, h, scale, allowMap) {
        const p = projection(segments, w, h, .09); if (!p) return false;
        let points = p.points, usedMap = false;
        if (allowMap && !s.privacy.noMap) {
            ctx.save(); rounded(ctx, 0, 0, w, h, Math.min(w, h) * .04); ctx.clip();
            if (assets.map) {
                const m = assets.map; ctx.drawImage(m.canvas, 0, 0, w, h); usedMap = true;
                const origin = segments[0][0].lng;
                points = segments.map(seg => seg.map(pt => { const q = mercator(pt, origin); return { x: ((q.x - m.cx) * m.world + m.width / 2) * w / m.width, y: ((q.y - m.cy) * m.world + m.height / 2) * h / m.height, speed: q.speed }; }));
            } else {
                ctx.fillStyle = '#172530'; ctx.fillRect(0, 0, w, h); ctx.strokeStyle = '#ffffff12'; ctx.lineWidth = 1;
                for (let i = 0; i < 10; i++) { ctx.beginPath(); ctx.moveTo(i * w / 10, 0); ctx.lineTo(i * w / 10, h); ctx.moveTo(0, i * h / 10); ctx.lineTo(w, i * h / 10); ctx.stroke(); }
            }
            ctx.restore();
        }
        const r = s.route, line = Math.max(.5, r.width * scale);
        const distances = segments.map(seg => seg.map((pt, i) => i ? C.metres(seg[i - 1], pt) : 0));
        const total = distances.reduce((n, seg) => n + seg.reduce((a, b) => a + b, 0), 0); let covered = 0;
        ctx.save(); ctx.globalAlpha *= r.opacity; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        const path = seg => { ctx.beginPath(); seg.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); };
        if (r.outline > 0) { ctx.strokeStyle = '#071019'; ctx.lineWidth = line + r.outline * 2 * scale; points.forEach(seg => { path(seg); ctx.stroke(); }); }
        ctx.lineWidth = r.style === 'minimal' ? Math.max(1, line * .55) : line;
        ctx.shadowColor = r.color; ctx.shadowBlur = (r.glow + (r.style === 'neon' ? 14 : 0)) * scale;
        if (r.style === 'dashed') ctx.setLineDash([line * 2.5, line * 2]);
        points.forEach((seg, si) => {
            if (r.style === 'sector' || r.style === 'heatmap') {
                for (let i = 1; i < seg.length; i++) {
                    const speed = seg[i].speed;
                    ctx.strokeStyle = r.style === 'sector' ? ['#ff455c', '#2caaff', '#ffda4e'][Math.min(2, Math.floor((covered + distances[si][i] / 2) / Math.max(1, total) * 3))]
                        : speed === null ? r.color : 'hsl(' + (220 - C.clamp(speed, 0, 120) * 220 / 120) + ',95%,60%)';
                    path([seg[i - 1], seg[i]]); ctx.stroke();
                    covered += distances[si][i];
                }
            } else { ctx.strokeStyle = r.color; path(seg); ctx.stroke(); }
        });
        ctx.setLineDash([]); ctx.shadowBlur = 0;
        if (r.style === 'markers' && !s.privacy.hideEnds) {
            const last = points[points.length - 1]; [points[0][0], last[last.length - 1]].forEach((p, i) => {
                ctx.fillStyle = i ? '#ff4058' : '#28d687'; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2 * scale; ctx.beginPath(); ctx.arc(p.x, p.y, 6 * scale, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            });
        }
        if (r.style === 'heatmap') {
            const grad = ctx.createLinearGradient(w * .2, 0, w * .8, 0); grad.addColorStop(0, '#3399ff'); grad.addColorStop(.5, '#c3f54d'); grad.addColorStop(1, '#ff3333'); ctx.fillStyle = grad; ctx.fillRect(w * .2, h * .92, w * .6, 3 * scale);
            ctx.fillStyle = s.light ? '#15202e' : '#ffffff'; ctx.font = 11 * scale + 'px monospace'; ctx.fillText('0       GPS km/j       120+', w * .2, h * .98);
        }
        if (r.style === 'sector') {
            ctx.font = '600 ' + 11 * scale + 'px monospace';
            ['#ff455c', '#2caaff', '#ffda4e'].forEach((color, i) => { ctx.fillStyle = color; ctx.fillRect(w * (.23 + i * .22), h * .95, 12 * scale, 3 * scale); ctx.fillText('S' + (i + 1), w * (.23 + i * .22) + 17 * scale, h * .96); });
        }
        ctx.restore(); return usedMap;
    }
    function text(ctx, el, data, s, w, h, scale) {
        const field = el.kind === 'stat' ? data.fields[el.field] : null;
        const value = field ? field.value : (el.text || ''); if (value === null) return;
        const label = field ? field.label : ''; const font = C.fonts[el.font] || 'sans-serif';
        const color = el.color || (s.light ? '#12212d' : '#f5f7fa');
        ctx.textBaseline = 'top'; ctx.textAlign = el.align || 'left'; const x = el.align === 'center' ? w / 2 : el.align === 'right' ? w : 0;
        if (label && !['vehicle', 'title', 'date'].includes(el.field)) {
            ctx.fillStyle = s.accent; ctx.font = '600 ' + Math.min(11 * scale, h * .22) + 'px monospace'; ctx.fillText(label, x, 0, w);
        }
        let fs = Math.min(el.fontSize * scale, h * (label && !['vehicle', 'title', 'date'].includes(el.field) ? .64 : .9));
        const lines = String(value).slice(0, 500).split('\n').slice(0, 6); fs = Math.min(fs, h / (lines.length * 1.15));
        ctx.font = (el.kind === 'text' ? '500 ' : '800 ') + fs + 'px ' + font;
        const max = Math.max(...lines.map(l => ctx.measureText(l).width), 1);
        if (max > w) fs *= w / max;
        ctx.font = (el.kind === 'text' ? '500 ' : '800 ') + fs + 'px ' + font;
        ctx.fillStyle = color; const ty = label && !['vehicle', 'title', 'date'].includes(el.field) ? h * .31 : 0;
        lines.forEach((l, i) => ctx.fillText(l, x, ty + i * fs * 1.15));
    }
    function visible(el, state) {
        if (!el.visible || el.opacity <= 0) return false;
        if (state.privacy.hideDate && el.field === 'date') return false;
        if (state.privacy.hideTitle && el.field === 'title') return false;
        if (state.mode === 'map' && el.kind !== 'route') return false;
        if (el.kind === 'subject' && (!state.depth.enabled || state.background.type !== 'photo' || state.mode === 'card' || state.mode === 'sticker')) return false;
        return true;
    }
    function render(canvas, state, data, assets) {
        const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height, scale = Math.min(w, h) / 600;
        ctx.clearRect(0, 0, w, h); ctx.save();
        let mapUsed = background(ctx, state, assets, w, h);
        const segments = C.privateRoutes(data.segments, state.privacy);
        decoration(ctx, state, w, h);
        state.elements.forEach(el => {
            if (!visible(el, state)) return;
            ctx.save(); ctx.globalAlpha = el.opacity;
            if (el.kind === 'subject') {
                const image = assets.get(state.depth.asset || state.background.photo);
                if (image) {
                    ctx.translate((el.x - .5) * w, (el.y - .5) * h);
                    drawPhoto(ctx, image, Object.assign({}, state.background, { blur: 0 }), w, h, state.depth.asset ? null : state.depth.polygon);
                }
            } else {
                const ew = el.w * w, eh = el.h * h; ctx.translate((el.x + el.w / 2) * w, (el.y + el.h / 2) * h); ctx.rotate(el.rotation * Math.PI / 180); ctx.translate(-ew / 2, -eh / 2);
                if (el.kind === 'route') mapUsed = drawRoute(ctx, segments, state, assets, ew, eh, scale, state.mode !== 'sticker' && (state.route.map || state.mode === 'map' || (state.background.type === 'map' && state.mode === 'card'))) || mapUsed;
                else text(ctx, el, data, state, ew, eh, scale);
            }
            ctx.restore();
        });
        // Provider attribution is always on top, never a removable/cropped editor layer.
        if (mapUsed) {
            const fs = Math.max(9, 11 * scale); ctx.font = fs + 'px sans-serif'; const label = '© OpenStreetMap contributors';
            const width = ctx.measureText(label).width + fs * 1.2; ctx.fillStyle = '#fffffff0'; ctx.fillRect(w - width - 4 * scale, h - fs * 1.9, width, fs * 1.6);
            ctx.fillStyle = '#172333'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(label, w - fs * .8, h - fs * 1.1);
        }
        ctx.restore();
    }
    function inversePhoto(x, y, image, b, w, h) {
        const angle = b.rotation * Math.PI / 180;
        const cover = Math.max((Math.abs(w * Math.cos(angle)) + Math.abs(h * Math.sin(angle))) / image.width,
            (Math.abs(w * Math.sin(angle)) + Math.abs(h * Math.cos(angle))) / image.height) * b.zoom;
        const dx = x - w / 2 - b.x * w, dy = y - h / 2 - b.y * h;
        return { x: C.clamp((dx * Math.cos(angle) + dy * Math.sin(angle)) / cover / image.width + .5, 0, 1), y: C.clamp((-dx * Math.sin(angle) + dy * Math.cos(angle)) / cover / image.height + .5, 0, 1) };
    }
    root.TripStudioRenderer = { Assets, render, visible, projection, inversePhoto, rounded };
}(window));
