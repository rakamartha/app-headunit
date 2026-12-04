/* Pure model regressions. Fixture data is never included in the Android assets. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const C = require('../app/src/main/assets/studio/core.js');
const assets = path.resolve(__dirname, '../app/src/main/assets');
for (const file of ['core.js', 'renderer.js', 'storage.js', 'editor.js']) new vm.Script(fs.readFileSync(path.join(assets, 'studio', file), 'utf8'), { filename: file });
const html = fs.readFileSync(path.join(assets, 'index.html'), 'utf8');
for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) if (script[1].trim()) new vm.Script(script[1]);
const car = { carId: 'test-only', vehicleName: 'Fixture vehicle', pairingSecret: 'must-never-enter-design' };
const trip = { tripId: 'trip-1', distanceKm: 22.5, durationMinutes: 30, maxSpeedKmh: 86, dateIso: '2026-12-04', startTime: '06:00', endTime: '06:30',
    route: { segments: ['_p~iF~ps|U_ulLnnqC_mqNvxq`@'] } };
const before = JSON.stringify({ car, trip });
const data = C.tripData(car, trip);
assert.equal(data.fields.avg.value, '45 km/j');
assert.equal(data.fields.fuel.value, null);
assert.equal(data.fields.style.value, null);
assert.equal(data.heatmap, false);
assert(!JSON.stringify(data).includes(car.pairingSecret));
assert.equal(data.segments[0].length, 3);
assert.equal(data.segments[0][0].lat, 38.5);
assert.equal(C.decode('????~').length, 0, 'truncated polyline is not a route');
assert.equal(C.decode('\u0000').length, 0);
assert.equal(C.routes([[95, 1], [95.1, 1]]).length, 0);
assert.equal(C.routes([[0, 0, 500], [0, .01, 600]])[0][0].speed, null, 'altitude must never be read as speed');
const heatmap = C.tripData(car, { tripId: 'gps', route: [[{ lat: 0, lng: 0, speedKmh: 0 }, { lat: 0, lng: .01, speedKmh: 35 }], [{ lat: 1, lng: 1, speedKmh: 10 }, { lat: 1, lng: 1.01, speedKmh: 20 }]] });
assert.equal(heatmap.heatmap, true);
assert.equal(heatmap.segments.length, 2, 'GPS gaps remain disconnected');
assert.equal(C.tripData(car, { route: { segments: trip.route.segments, speedKmh: [[0, 44, 65]] } }).heatmap, true);
assert.equal(C.tripData(car, { route: { segments: trip.route.segments, speedKmh: [[44, 65]] } }).heatmap, false, 'misaligned speed series cannot be guessed');
const line = Array.from({ length: 11 }, (_, i) => ({ lat: 0, lng: i * .001, speed: 20 }));
const privateLine = C.privateRoutes([line], { hideEnds: true, radius: 250, zones: [] });
assert(privateLine[0].every(p => C.metres(p, line[0]) > 250 && C.metres(p, line[10]) > 250), 'both endpoint areas removed');
const crossZone = C.privateRoutes([[{ lat: 0, lng: -.02 }, { lat: 0, lng: -.01 }, { lat: 0, lng: .01 }, { lat: 0, lng: .02 }]], { zones: [{ lat: 0, lng: 0, radius: 500 }] });
assert.equal(crossZone.length, 2, 'a line crossing a private zone must break, even if endpoints lie outside');
assert.equal(C.privateRoutes([line], { hideEnds: true, radius: 3000, zones: [] }).length, 0, 'short trip entirely private');
for (const t of C.templates) {
    const state = C.create(data, t.id);
    assert.equal(state.template, t.id);
    for (const ratio of [...Object.keys(C.ratios), 'original']) {
        const prior = C.clone(state), oldSize = C.size(state, 1000);
        C.changeRatio(state, ratio); const nextSize = C.size(state, 1000);
        for (const e of state.elements.filter(e => e.kind !== 'subject')) {
            assert(e.x >= -.001 && e.y >= -.001 && e.x + e.w <= 1.001 && e.y + e.h <= 1.001, t.id + ': fits ' + ratio);
            const original = prior.elements.find(v => v.id === e.id);
            assert(Math.abs((e.w * nextSize.w / (e.h * nextSize.h)) - (original.w * oldSize.w / (original.h * oldSize.h))) < .001, 'ratio preserves element proportions');
        }
    }
    state.elements[0].rotation = 45; C.fitElement(state.elements[0], state);
    const restored = C.restore(JSON.parse(JSON.stringify(state)), data);
    assert.deepEqual(restored, state);
    const history = new C.History(state); state.background.color = '#ff0000'; history.push(state); state.background.color = '#00ff00'; history.push(state);
    assert.equal(history.undo().background.color, '#ff0000'); assert.equal(history.redo().background.color, '#00ff00');
    history.undo(); state.background.color = '#0000ff'; history.push(state); assert.equal(history.redo().background.color, '#0000ff', 'edit after undo discards redo branch');
}
assert.equal(C.templates.length, 12);
assert.equal(C.restore({ version: 7 }, data), null);
assert.equal(before, JSON.stringify({ car, trip }), 'editing must not mutate trip/vehicle data');
const missing = C.tripData(car, { tripId: 'empty' });
assert.equal(missing.fields.distance.value, null);
assert.equal(missing.fields.duration.value, null);
assert.equal(missing.fields.avg.value, null);
assert.equal(missing.segments.length, 0);
const photo = { x: .7, y: -.7, zoom: 1, rotation: 37 };
C.fitPhoto(photo, { width: 800, height: 1200 }, { w: 540, h: 960 });
const rad = photo.rotation * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
const scale = Math.max((540 * Math.abs(cos) + 960 * Math.abs(sin)) / 800, (540 * Math.abs(sin) + 960 * Math.abs(cos)) / 1200);
for (const x of [0, 540]) for (const y of [0, 960]) {
    const dx = x - 270 - photo.x * 540, dy = y - 480 - photo.y * 960;
    assert(Math.abs((dx * cos + dy * sin) / scale) <= 400.001 && Math.abs((-dx * sin + dy * cos) / scale) <= 600.001, 'rotated crop covers every canvas corner');
}

// Regression 1: Postage Stamp in light mode must use dark text on cream background (#faead7).
{
    const lightStamp = C.create(data, 'stamp');
    lightStamp.light = true;
    C.applyTemplate(lightStamp, data, 'stamp');
    const stat = lightStamp.elements.find(e => e.kind === 'stat');
    assert.equal(stat.color, '#12212d', 'Postage Stamp light mode must use dark text');
}

// Regression 2: Background=map renders full-bleed map background and OSM attribution.
{
    const calls = [];
    const fakeCtx = {
        clearRect() {}, save() {}, restore() {}, fillRect(...a) { calls.push(['fillRect', a]); },
        strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {},
        fill() {}, arc() {}, arcTo() {}, clip() {}, setLineDash() {}, translate() {}, rotate() {},
        scale() {}, drawImage(...a) { calls.push(['drawImage', a]); },
        measureText: t => ({ width: String(t).length * 7 }),
        fillText(t) { calls.push(['fillText', String(t)]); },
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} })
    };
    const rCtx = vm.createContext({ window: { TripStudioCore: C }, Math, Object, Array, String, Number, Promise, Map, JSON });
    rCtx.window.TripStudioCore = C;
    vm.runInContext(fs.readFileSync(path.join(assets, 'studio', 'renderer.js'), 'utf8'), rCtx);
    const R = rCtx.window.TripStudioRenderer;
    const state = C.create(data, 'cinematic');
    state.background.type = 'map';
    const fakeCanvas = { width: 540, height: 960, getContext: () => fakeCtx };
    const fakeAssets = {
        map: { canvas: { id: 'osm-map' }, world: 256, cx: 0.5, cy: 0.5, width: 540, height: 960 },
        get: () => null
    };
    R.render(fakeCanvas, state, data, fakeAssets);
    assert(calls.some(c => c[0] === 'drawImage' && c[1][0] && c[1][0].id === 'osm-map' && c[1][3] === 540 && c[1][4] === 960),
        'background.type=map must render map tiles across the full poster canvas');
    assert(calls.some(c => c[0] === 'fillText' && c[1].includes('OpenStreetMap')),
        'background.type=map must keep OpenStreetMap attribution on top');
}

// Regression 3: TripStudioStorage caps localStorage drafts, cleans by carId, and lists active assets without touching vehicle keys.
(async () => {
    const storeMap = new Map([['gc_hp_vehicles_v4', '{"CAR1":{}}']]);
    const localStorage = {
        get length() { return storeMap.size; },
        key: i => Array.from(storeMap.keys())[i] || null,
        getItem: k => storeMap.has(k) ? storeMap.get(k) : null,
        setItem: (k, v) => storeMap.set(k, String(v)),
        removeItem: k => storeMap.delete(k)
    };
    const sCtx = vm.createContext({ window: {}, localStorage, Date, JSON, Array, Object, String, Number, Set, Map, Promise, Math });
    vm.runInContext(fs.readFileSync(path.join(assets, 'studio', 'storage.js'), 'utf8'), sCtx);
    const Store = sCtx.window.TripStudioStorage;
    const asset1 = 'https://studio.panglink.local/image/11111111-1111-1111-1111-111111111111.jpg';
    const asset2 = 'https://studio.panglink.local/image/22222222-2222-2222-2222-222222222222.png';
    for (let i = 0; i < 30; i++) {
        const carId = i < 5 ? 'CAR-OLD' : 'CAR-KEEP';
        await Store.save(JSON.stringify([carId, 'trip-' + i]), {
            background: { photo: i === 29 ? asset1 : '' },
            depth: { asset: i === 29 ? asset2 : '' }
        });
    }
    const studioKeys = Array.from(storeMap.keys()).filter(k => k.startsWith('panglink-trip-studio:draft:'));
    assert(studioKeys.length <= 25, 'localStorage studio drafts must be capped at 25');
    assert.equal(storeMap.get('gc_hp_vehicles_v4'), '{"CAR1":{}}', 'vehicle storage key must never be pruned');
    const urls = await Store.listAssetUrls();
    assert.deepEqual(urls.sort(), [asset1, asset2].sort(), 'active draft assets must be listed');
    await Store.removeByCar('CAR-KEEP');
    const afterDelete = Array.from(storeMap.keys()).filter(k => k.includes('CAR-KEEP'));
    assert.equal(afterDelete.length, 0, 'removeByCar must remove all drafts for deleted vehicle');
    console.log('Trip Studio model OK: real-data adapter, missing data, GPS gaps, measured speed, privacy zones/crossings, 12 templates, ratios, history, draft validation, light stamp contrast, map background, storage quota cap & cleanup, no trip mutation.');
})().catch(err => { console.error(err); process.exitCode = 1; });
