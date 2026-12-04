/* PangLink Trip Share Studio — data/model layer. No access to pairing secrets. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.TripStudioCore = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';
    const clone = value => JSON.parse(JSON.stringify(value));
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
    const number = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null;
    const fonts = { modern: 'StudioSpace, sans-serif', technical: 'monospace', classic: 'serif', rounded: 'StudioNunito, sans-serif' };
    const templates = [
        ['racing', 'Racing Circuit', '#ff4058', 'SECTOR / CIRCUIT'],
        ['ticket', 'Travel Ticket', '#00e5ff', 'BOARDING / JOURNEY'],
        ['highway', 'Highway Sign', '#b3f56c', 'NEXT / DESTINATION'],
        ['metro', 'Metro Route', '#ffb846', 'LINE / JOURNEY'],
        ['stamp', 'Postage Stamp', '#ff8b6c', 'POST / MEMORIES'],
        ['digital', 'Digital Speedometer', '#00e5ff', 'DRIVE / TELEMETRY'],
        ['minimal', 'Minimalist', '#00e5ff', 'LESS / MORE'],
        ['cinematic', 'Cinematic', '#e6cda2', 'A JOURNEY / A STORY'],
        ['sport', 'Sport Dashboard', '#ff4545', 'PERFORMANCE / DRIVE'],
        ['journey', 'Journey Map', '#34dfa9', 'EXPLORE / DISCOVER'],
        ['glass', 'Glassmorphism', '#c19cff', 'REFLECTION / MOTION'],
        ['retro', 'Retro Automotive', '#df9f5b', 'MOTOR / JOURNAL']
    ].map(t => ({ id: t[0], name: t[1], accent: t[2], caption: t[3] }));
    const ratios = { '9:16': 9 / 16, '4:5': 4 / 5, '1:1': 1, '16:9': 16 / 9, '3:4': 3 / 4 };
    const styles = ['classic', 'heatmap', 'sector', 'neon', 'minimal', 'dashed', 'markers'];
    function decode(encoded) {
        if (typeof encoded !== 'string' || encoded.length > 100000) return [];
        let i = 0, lat = 0, lng = 0; const result = [];
        function delta() {
            let n = 0, shift = 0, c;
            do {
                if (i >= encoded.length || shift > 30) throw Error('Invalid polyline');
                c = encoded.charCodeAt(i++) - 63;
                if (c < 0 || c > 63) throw Error('Invalid polyline');
                n |= (c & 31) << shift; shift += 5;
            } while (c >= 32);
            return n & 1 ? ~(n >> 1) : n >> 1;
        }
        try {
            while (i < encoded.length) {
                lat += delta(); lng += delta();
                if (Math.abs(lat / 1e5) > 90 || Math.abs(lng / 1e5) > 180) return [];
                result.push({ lat: lat / 1e5, lng: lng / 1e5, speed: null });
            }
            return result;
        } catch (_) { return []; }
    }
    function point(p) {
        if (!p) return null;
        const lat = number(Array.isArray(p) ? p[0] : p.lat);
        const lng = number(Array.isArray(p) ? p[1] : (p.lng === undefined ? p.lon : p.lng));
        // Never interpret an undocumented third array value as speed (it may be altitude).
        const speed = Array.isArray(p) ? null : number(p.speedKmh);
        return lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
            ? { lat, lng, speed: speed !== null && speed >= 0 && speed <= 400 ? speed : null } : null;
    }
    function routes(route) {
        let raw = route && route.segments !== undefined ? route.segments : route;
        if (typeof raw === 'string') return [decode(raw)].filter(s => s.length >= 2);
        if (!Array.isArray(raw)) return [];
        if (!raw.length) return [];
        if (typeof raw[0] !== 'string' && !(Array.isArray(raw[0]) && (Array.isArray(raw[0][0]) || typeof raw[0][0] === 'object'))) {
            if (!raw[0] || !Array.isArray(raw[0].points)) raw = [raw];
        }
        const output = [];
        raw.slice(0, 100).forEach((segment, si) => {
            if (typeof segment === 'string') { const s = decode(segment); if (s.length >= 2) output.push(s); return; }
            const source = segment.points || segment;
            if (!Array.isArray(source)) return;
            let current = [];
            source.slice(0, 10000).forEach((p, pi) => {
                const q = point(p);
                if (!q) { if (current.length >= 2) output.push(current); current = []; return; }
                const speedSeries = route && route.speedKmh && route.speedKmh[si];
                if (Array.isArray(speedSeries) && speedSeries.length === source.length) {
                    const speed = number(speedSeries[pi]);
                    q.speed = speed !== null && speed >= 0 && speed <= 400 ? speed : null;
                }
                current.push(q);
            });
            if (current.length >= 2) output.push(current);
        });
        // Optional aligned speed arrays also support encoded segments without inventing values.
        if (route && Array.isArray(route.speedKmh) && route.speedKmh.length === output.length) {
            output.forEach((s, i) => { const speeds = route.speedKmh[i];
                if (Array.isArray(speeds) && speeds.length === s.length) s.forEach((p, j) => {
                    const v = number(speeds[j]); p.speed = v !== null && v >= 0 && v <= 400 ? v : null;
                });
            });
        }
        return output;
    }
    function tripData(car, trip) {
        const n = (key, unit, decimals) => {
            const v = number(trip[key]);
            return v !== null && v >= 0 ? v.toLocaleString('id-ID', { maximumFractionDigits: decimals }) + unit : null;
        };
        const distance = n('distanceKm', ' km', 1), duration = n('durationMinutes', ' mnt', 1);
        let avg = n('avgSpeedKmh', ' km/j', 1);
        if (avg === null && number(trip.distanceKm) !== null && Number(trip.durationMinutes) > 0) {
            avg = (Number(trip.distanceKm) * 60 / Number(trip.durationMinutes)).toLocaleString('id-ID', { maximumFractionDigits: 1 }) + ' km/j';
        }
        const fuel = Number(trip.fuelUsedL) > 0 ? n('fuelUsedL', ' L', 2) : (Number(trip.avgKmL) > 0 ? n('avgKmL', ' km/L', 1) : null);
        const dateParts = [trip.dateIso, [trip.startTime, trip.endTime].filter(Boolean).join(' – ')].filter(Boolean);
        const fields = {
            vehicle: { label: 'KENDARAAN', value: String(car.vehicleName || 'Kendaraan') },
            title: { label: 'PERJALANAN', value: String(trip.title || trip.name || ('Perjalanan ' + (trip.category || 'saya'))) },
            date: { label: 'TANGGAL / WAKTU', value: dateParts.length ? dateParts.join(' · ') : null },
            distance: { label: 'JARAK', value: distance }, duration: { label: 'DURASI', value: duration },
            max: { label: 'KECEPATAN MAKS.', value: n('maxSpeedKmh', ' km/j', 0) },
            avg: { label: 'RATA-RATA', value: avg }, fuel: { label: 'ESTIMASI BBM', value: fuel },
            style: { label: 'GAYA BERKENDARA', value: typeof trip.drivingStyle === 'string' ? trip.drivingStyle.slice(0, 80) : null }
        };
        const segments = routes(trip.route);
        return { id: String(trip.tripId || ''), carId: String(car.carId || ''), fields, segments,
            heatmap: segments.length > 0 && segments.every(s => s.every(p => p.speed !== null)) };
    }
    function metres(a, b) {
        const r = Math.PI / 180, dlat = (b.lat - a.lat) * r, dlng = (b.lng - a.lng) * r;
        const v = Math.sin(dlat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dlng / 2) ** 2;
        return 12742000 * Math.asin(Math.sqrt(Math.min(1, v)));
    }
    function privateRoutes(segments, privacy) {
        if (!segments.length) return [];
        const zones = (privacy.zones || []).filter(z => point(z)).map(z => ({ lat: z.lat, lng: z.lng, radius: clamp(z.radius, 50, 10000) }));
        if (privacy.hideEnds) {
            zones.push(Object.assign({}, segments[0][0], { radius: clamp(privacy.radius, 50, 3000) }));
            const last = segments[segments.length - 1]; zones.push(Object.assign({}, last[last.length - 1], { radius: clamp(privacy.radius, 50, 3000) }));
        }
        if (!zones.length) return segments;
        // Split gaps, including segments crossing a zone whose endpoints lie outside it.
        const nearEdge = (a, b, z) => {
            const k = Math.cos(z.lat * Math.PI / 180), wrap = x => ((x + 540) % 360) - 180;
            const ax = wrap(a.lng - z.lng) * k * 111195, ay = (a.lat - z.lat) * 111195;
            const bx = wrap(b.lng - z.lng) * k * 111195, by = (b.lat - z.lat) * 111195;
            const dx = bx - ax, dy = by - ay, t = clamp(-(ax * dx + ay * dy) / (dx * dx + dy * dy || 1), 0, 1);
            return Math.hypot(ax + t * dx, ay + t * dy) <= z.radius;
        };
        const out = [];
        segments.forEach(s => {
            let current = [];
            s.forEach(p => {
                const hidden = zones.some(z => metres(p, z) <= z.radius);
                const crosses = current.length && zones.some(z => nearEdge(current[current.length - 1], p, z));
                if (hidden || crosses) { if (current.length >= 2) out.push(current); current = []; }
                if (!hidden) current.push(p);
            });
            if (current.length >= 2) out.push(current);
        });
        return out;
    }
    function size(state, longSide) {
        const ratio = state.ratio === 'original' ? clamp(state.photoRatio || 9 / 16, 0.25, 4) : (ratios[state.ratio] || ratios['9:16']);
        return ratio > 1 ? { w: longSide, h: Math.round(longSide / ratio) } : { w: Math.round(longSide * ratio), h: longSide };
    }
    function element(id, kind, x, y, w, h, extra) {
        return Object.assign({ id, kind, x, y, w, h, rotation: 0, opacity: 1, visible: true, locked: false, font: 'modern', fontSize: 32, color: '', align: 'left' }, extra || {});
    }
    function layout(state, data) {
        const t = state.template, color = state.light && !['highway', 'stamp', 'cinematic'].includes(t) ? '#12212d' : '#f5f7fa';
        let route = [.12, .26, .76, .36], top = .70, cols = 2;
        if (t === 'racing') { route = [.08, .25, .51, .48]; top = .32; cols = 1; }
        if (t === 'ticket') { route = [.12, .29, .76, .26]; top = .65; }
        if (t === 'highway') { route = [.12, .36, .76, .26]; top = .73; }
        if (t === 'metro') { route = [.12, .25, .76, .40]; top = .74; }
        if (t === 'stamp') { route = [.2, .30, .6, .32]; top = .73; }
        if (t === 'digital' || t === 'sport') { route = [.1, .45, .8, .23]; top = .76; }
        if (t === 'minimal') { route = [.16, .25, .68, .34]; top = .70; }
        if (t === 'cinematic') { route = [.64, .52, .27, .23]; top = .80; cols = 3; }
        if (t === 'journey') { route = [.04, .20, .92, .51]; top = .79; }
        if (t === 'glass') { route = [.12, .26, .76, .33]; top = .70; }
        if (t === 'retro') { route = [.15, .29, .7, .33]; top = .73; }
        const font = t === 'retro' || t === 'stamp' ? 'classic' : (t === 'digital' || t === 'ticket' ? 'technical' : 'modern');
        const els = [
            element('vehicle', 'stat', .09, .09, .82, .065, { field: 'vehicle', fontSize: 36, font, color }),
            element('title', 'stat', .09, .16, .82, .055, { field: 'title', fontSize: 26, font, color }),
            element('date', 'stat', .09, .215, .82, .035, { field: 'date', fontSize: 18, font: 'technical', color }),
            element('route', 'route', ...route, { visible: true })
        ];
        const fields = ['distance', 'duration', 'max', 'avg', 'fuel', 'style'];
        fields.forEach((field, i) => {
            const x = t === 'racing' ? .65 : .09 + (i % cols) * (.82 / cols);
            const y = top + Math.floor(i / cols) * (t === 'racing' ? .085 : .078);
            els.push(element(field, 'stat', x, y, t === 'racing' ? .27 : .77 / cols, .068,
                { field, visible: data.fields[field].value !== null, fontSize: t === 'cinematic' ? 26 : 31, font, color }));
        });
        if (t === 'digital' || t === 'sport') { const d = els.find(e => e.id === 'max'); Object.assign(d, { x: .15, y: .29, w: .7, h: .13, fontSize: 74, align: 'center' }); }
        els.push(element('subject', 'subject', .5, .5, 1, 1, { visible: false, locked: true, opacity: 1 }));
        els.filter(e => e.kind !== 'subject').forEach(e => fitElement(e, state));
        return els;
    }
    function create(data, template) {
        const state = { version: 1, template: template || 'racing', ratio: '9:16', photoRatio: 9 / 16, mode: 'poster', light: false,
            accent: '#ff4058', background: { type: 'builtin', preset: 'carbon', color: '#10141d', color2: '#263249', angle: 135,
                photo: '', x: 0, y: 0, zoom: 1, rotation: 0, blur: 0, brightness: 1, contrast: 1, saturation: 1, overlay: .25, overlayColor: '#000000' },
            route: { style: 'sector', color: '#00e5ff', width: 5, opacity: 1, outline: 3, glow: 0, map: false },
            privacy: { hideEnds: false, radius: 300, hideDate: false, hideTitle: false, zones: [], noMap: false },
            depth: { enabled: false, asset: '', polygon: [] }, elements: [] };
        return applyTemplate(state, data, state.template);
    }
    function applyTemplate(state, data, id) {
        const t = templates.find(t => t.id === id) || templates[0];
        state.template = t.id; state.accent = t.accent; state.elements = layout(state, data);
        state.route.style = id === 'racing' ? 'sector' : (id === 'metro' ? 'markers' : id === 'digital' ? 'neon' : 'classic');
        state.route.map = id === 'journey';
        if (state.depth.enabled) state.elements.find(e => e.id === 'subject').visible = true;
        return state;
    }
    function fitElement(el, state) {
        const s = size(state, 1000), rad = el.rotation * Math.PI / 180;
        const width = el.w * s.w, height = el.h * s.h;
        const bw = Math.abs(Math.cos(rad) * width) + Math.abs(Math.sin(rad) * height);
        const bh = Math.abs(Math.sin(rad) * width) + Math.abs(Math.cos(rad) * height);
        const scale = Math.min(1, s.w * .98 / (bw || 1), s.h * .98 / (bh || 1));
        el.w *= scale; el.h *= scale;
        const hx = bw * scale / (2 * s.w), hy = bh * scale / (2 * s.h);
        el.x = clamp(el.x, hx - el.w / 2, 1 - hx - el.w / 2);
        el.y = clamp(el.y, hy - el.h / 2, 1 - hy - el.h / 2);
    }
    function fitPhoto(background, image, canvas) {
        if (!image || !image.width || !image.height) return;
        const a = background.rotation * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
        const extentX = Math.abs(canvas.w * cos) + Math.abs(canvas.h * sin), extentY = Math.abs(canvas.w * sin) + Math.abs(canvas.h * cos);
        const scale = Math.max(extentX / image.width, extentY / image.height) * background.zoom;
        const mx = Math.max(0, (image.width * scale - extentX) / 2), my = Math.max(0, (image.height * scale - extentY) / 2);
        const dx = background.x * canvas.w, dy = background.y * canvas.h;
        const x = clamp(dx * cos + dy * sin, -mx, mx), y = clamp(-dx * sin + dy * cos, -my, my);
        background.x = (x * cos - y * sin) / canvas.w; background.y = (x * sin + y * cos) / canvas.h;
    }
    function changeRatio(state, ratio) {
        const old = size(state, 1000); state.ratio = ratio; const next = size(state, 1000);
        state.elements.filter(e => e.kind !== 'subject').forEach(e => {
            const cx = e.x + e.w / 2, cy = e.y + e.h / 2;
            // Preserve physical aspect of every layer; fit rather than stretch.
            e.w = e.w * old.w / next.w; e.h = e.h * old.h / next.h;
            e.x = cx - e.w / 2; e.y = cy - e.h / 2; fitElement(e, state);
        });
        return state;
    }
    function restore(saved, data) {
        if (!saved || saved.version !== 1 || !Array.isArray(saved.elements) || saved.elements.length > 80) return null;
        const base = create(data); const s = Object.assign(base, clone(saved));
        if (!templates.some(t => t.id === s.template)) return null;
        if (s.ratio !== 'original' && !ratios[s.ratio]) return null;
        if (!s.background || !s.route || !s.privacy || !s.depth) return null;
        if (!Array.isArray(s.privacy.zones) || !Array.isArray(s.depth.polygon)) return null;
        for (const e of s.elements) {
            if (!['stat', 'route', 'text', 'sticker', 'subject'].includes(e.kind)) return null;
            if (!['x', 'y', 'w', 'h', 'rotation', 'opacity', 'fontSize'].every(k => Number.isFinite(e[k]))) return null;
            if (e.field && !data.fields[e.field]) return null;
        }
        return s;
    }
    class History {
        constructor(state) { this.items = [JSON.stringify(state)]; this.index = 0; }
        push(state) {
            const text = JSON.stringify(state); if (text === this.items[this.index]) return;
            this.items.splice(this.index + 1); this.items.push(text);
            if (this.items.length > 40) this.items.shift(); this.index = this.items.length - 1;
        }
        undo() { if (this.index > 0) this.index--; return JSON.parse(this.items[this.index]); }
        redo() { if (this.index < this.items.length - 1) this.index++; return JSON.parse(this.items[this.index]); }
    }
    return { clone, clamp, number, fonts, templates, ratios, styles, decode, routes, tripData, metres, privateRoutes, size, element, create, applyTemplate, changeRatio, fitElement, fitPhoto, restore, History };
}));
