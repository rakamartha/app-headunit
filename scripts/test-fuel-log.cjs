// Uji regresi modul Catatan BBM Real (Input Cepat, Full-to-Full, Rekap Bulanan & Tahunan) di PangLink.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../app/src/main/assets/index.html'), 'utf8');

[
    'btn-open-fuel-quick', 'fl-tab-month', 'fl-tab-year',
    'fl-nav-prev', 'fl-period-label', 'fl-nav-next',
    'fl-sum-rp', 'fl-sum-count', 'fl-sum-liters', 'fl-sum-avgprice',
    'fl-sum-kml', 'fl-sum-kml-sub', 'fl-sum-rpkm', 'fl-sum-compare',
    'fl-type-breakdown', 'fl-yearly-section', 'fl-yearly-peak',
    'fl-yearly-bars', 'fl-yearly-labels', 'fl-yearly-month-list',
    'fl-history-title', 'fl-history-toggle-btn', 'fl-history-list',
    'fuel-quick-modal', 'fl-modal-title', 'fl-fuel-chips',
    'fl-in-total-rp', 'fl-in-liters', 'fl-in-price', 'fl-in-preview',
    'fl-in-odo', 'fl-in-odo-hint', 'fl-in-date', 'fl-in-full', 'fl-in-note',
    'fl-modal-save-btn'
].forEach(id => {
    assert.ok(html.includes(`id="${id}"`), `Missing PangLink Fuel Log element #${id}`);
});

const start = html.indexOf('        // MODUL CATATAN BBM REAL');
const end = html.indexOf('        // Akhir Modul Catatan BBM Real', start);
assert.ok(start > 0 && end > start, 'Fuel Log module section not found in PangLink index.html');
const code = html.slice(start, end);

const elements = new Map();
const makeEl = id => {
    const classes = new Set();
    return {
        id,
        style: {},
        innerText: '',
        innerHTML: '',
        value: '',
        checked: false,
        className: '',
        classList: {
            add: c => classes.add(c),
            remove: c => classes.delete(c),
            contains: c => classes.has(c)
        }
    };
};
const getEl = id => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
};

const storage = new Map();
let saveCount = 0;
let toasts = [];
let sharedPayloads = [];

const ctx = vm.createContext({
    Date,
    Number,
    Math,
    Map,
    Array,
    Object,
    JSON,
    String,
    isFinite,
    parseInt,
    setTimeout: fn => 1,
    clearTimeout() {},
    localStorage: {
        getItem: k => storage.get(k) ?? null,
        setItem: (k, v) => storage.set(k, String(v))
    },
    document: {
        getElementById: getEl
    },
    window: {
        AndroidBridge: {
            shareText: (title, text) => sharedPayloads.push({ title, text })
        }
    },
    navigator: {},
    vehiclesMap: {
        CAR1: {
            vehicleName: 'Avanza Veloz',
            odometerKm: 50000,
            fuelLogs: []
        }
    },
    activeCarCode: 'CAR1',
    saveVehiclesToStorage: () => { saveCount++; },
    showToast: msg => { toasts.push(msg); }
});

vm.runInContext(code, ctx);

// 1. Validasi sanitasi & penolakan input rusak
assert.equal(vm.runInContext(`sanitizeFuelLogEntry({ dateIso: 'bad', totalRp: 100000, liters: 10 })`, ctx), null);
assert.equal(vm.runInContext(`sanitizeFuelLogEntry({ dateIso: '2026-12-10', totalRp: 500, liters: 10 })`, ctx), null);
assert.equal(vm.runInContext(`sanitizeFuelLogEntry({ dateIso: '2026-12-10', totalRp: 100000, liters: 0 })`, ctx), null);

// 2. Input cepat modal: pre-fill odometer dari headunit, 1-tap jenis BBM + nominal 200rb -> 20,00 L
vm.runInContext('openFuelQuickModal()', ctx);
assert.equal(getEl('fl-in-odo').value, '50000', 'odometer pre-filled from Headunit OBD-II');
vm.runInContext(`selectFuelQuickType('Pertalite'); applyFuelQuickNominal(200000);`, ctx);
assert.equal(getEl('fl-in-price').value, '10000');
assert.equal(getEl('fl-in-liters').value, '20.00', '200rb Pertalite auto-calculates 20.00 L');
getEl('fl-in-date').value = '2026-12-01';
getEl('fl-in-full').checked = true;
getEl('fl-in-note').value = '<img src=x onerror=alert(1)> SPBU 34.101';
assert.equal(vm.runInContext('saveFuelQuickEntry()', ctx), true);
assert.equal(ctx.vehiclesMap.CAR1.fuelLogs.length, 1);
assert.equal(saveCount, 1);
// XSS check in rendered history HTML
assert.ok(!getEl('fl-history-list').innerHTML.includes('<img src=x'), 'fuel note must be HTML-escaped');
assert.ok(getEl('fl-history-list').innerHTML.includes('&lt;img src=x'), 'escaped note present');

// 3. Tambahkan pengisian parsial + pengisian Full Tank untuk uji Full-to-Full km/L & Rp/km akurat
// Baseline Full @ 50.000 km -> Parsial 10 L (Rp 100.000) @ 50.150 km -> Full 20 L (Rp 200.000) @ 50.420 km
// Total jarak = 420 km, total bensin terpakai = 10 + 20 = 30 L => 14.0 km/L, Rp 300.000 / 420 km = Rp 714/km
ctx.vehiclesMap.CAR1.fuelLogs.push(
    { id: 'FUEL-PART-1', dateIso: '2026-12-05', fuelType: 'Pertalite', pricePerLiter: 10000, totalRp: 100000, liters: 10.0, odometerKm: 50150, fullTank: false, note: 'Parsial', createdAt: 2 },
    { id: 'FUEL-FULL-2', dateIso: '2026-12-10', fuelType: 'Pertalite', pricePerLiter: 10000, totalRp: 200000, liters: 20.0, odometerKm: 50420, fullTank: true, note: 'Full kedua', createdAt: 3 },
    // Pengisian di bulan & tahun berbeda untuk uji rekap tahunan 2026 dan pemisahan tahun 2025
    { id: 'FUEL-JAN-26', dateIso: '2026-01-15', fuelType: 'Pertamax', pricePerLiter: 12400, totalRp: 310000, liters: 25.0, odometerKm: 41000, fullTank: true, note: 'Januari 2026', createdAt: 1 },
    { id: 'FUEL-JUN-26', dateIso: '2026-06-20', fuelType: 'Pertamax', pricePerLiter: 12400, totalRp: 620000, liters: 50.0, odometerKm: 45000, fullTank: true, note: 'Juni puncak', createdAt: 1 },
    { id: 'FUEL-DEC-25', dateIso: '2025-12-20', fuelType: 'Pertalite', pricePerLiter: 10000, totalRp: 150000, liters: 15.0, odometerKm: 39000, fullTank: true, note: 'Tahun lalu', createdAt: 1 }
);

// Render mode BULANAN Des 2026 + pembanding OBD-II (Rp 450.000 vs Real Rp 500.000 = +11%)
vm.runInContext(`
    fuelRecapMode = 'MONTH';
    fuelSelectedMonthKey = '2026-12';
    renderFuelLogCard(vehiclesMap.CAR1, '2026-12', 420, 450000, 45);
`, ctx);
assert.equal(getEl('fl-period-label').innerText, 'DES 2026');
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 500.000', 'monthly real total = 200k + 100k + 200k');
assert.equal(getEl('fl-sum-count').innerText, '3\u00D7 pengisian');
assert.equal(getEl('fl-sum-liters').innerText, '50,0 L');
assert.equal(getEl('fl-sum-kml').innerText, '14,0 km/L', 'exact Full-to-Full across partial refill: 420 km / 30 L = 14.0 km/L');
assert.equal(getEl('fl-sum-rpkm').innerText, 'Rp 714/km', 'exact Rp/km: 300.000 / 420 km = Rp 714/km');
assert.ok(getEl('fl-sum-compare').innerText.includes('+11%'), 'compares real monthly spend vs OBD-II estimate');
assert.ok(getEl('fl-yearly-section').classList.contains('hidden'), 'yearly 12-month chart hidden in MONTH mode');

// 4. Switch ke mode TAHUNAN (2026): harus menjumlahkan Jan + Jun + Des 2026 (Rp 1.430.000, 125 L, 5x), TIDAK memasukkan Des 2025!
vm.runInContext(`setFuelRecapMode('YEAR')`, ctx);
assert.equal(getEl('fl-period-label').innerText, '2026');
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 1.430.000', 'yearly 2026 total excludes 2025');
assert.equal(getEl('fl-sum-count').innerText, '5\u00D7 pengisian');
assert.equal(getEl('fl-sum-liters').innerText, '125,0 L');
assert.ok(!getEl('fl-yearly-section').classList.contains('hidden'), 'yearly 12-month chart visible in YEAR mode');
assert.ok(getEl('fl-yearly-peak').innerText.includes('Jun'), 'June (620rb) detected as peak spending month');
assert.ok(getEl('fl-type-breakdown').innerText.includes('Pertamax') && getEl('fl-type-breakdown').innerText.includes('Pertalite'), 'fuel type breakdown rendered');

// Bagikan rekap tahunan
vm.runInContext('shareFuelRecap()', ctx);
assert.equal(sharedPayloads.length, 1);
assert.ok(sharedPayloads[0].text.includes('REKAP BBM REAL PANGLINK (2026)'));
assert.ok(sharedPayloads[0].text.includes('Rp 1.430.000'));
assert.ok(sharedPayloads[0].text.includes('Rincian Per Bulan:'));

// Navigasi ke tahun sebelumnya (2025) hanya menampilkan catatan 2025
vm.runInContext('stepFuelRecapPeriod(-1)', ctx);
assert.equal(getEl('fl-period-label').innerText, '2025');
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 150.000');
assert.equal(getEl('fl-sum-count').innerText, '1\u00D7 pengisian');

// Ketuk batang bulan di grafik -> lompat langsung ke mode BULANAN bulan tersebut
vm.runInContext(`jumpToFuelMonth('2026-06')`, ctx);
assert.equal(getEl('fl-period-label').innerText, 'JUN 2026');
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 620.000');

// 5. Edit & hapus aman 2-ketuk
vm.runInContext(`openFuelQuickModal('FUEL-JUN-26')`, ctx);
assert.equal(getEl('fl-modal-title').innerText, 'Edit Pengisian BBM');
getEl('fl-in-total-rp').value = '500000';
vm.runInContext('onFuelQuickTotalInput(); saveFuelQuickEntry();', ctx);
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 500.000', 'edited entry updated cleanly');

assert.equal(vm.runInContext(`deleteFuelLogEntry('FUEL-JUN-26')`, ctx), false, 'first delete tap asks confirmation');
assert.ok(getEl('fl-history-list').innerHTML.includes('Yakin?'));
assert.equal(vm.runInContext(`deleteFuelLogEntry('FUEL-JUN-26')`, ctx), true, 'second delete tap removes entry');
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 0');

console.log('PASS: PangLink Fuel Real Log (Quick Input, Full-to-Full km/L, Monthly & Yearly 12-month Recap, OBD comparison, Edit/Delete, XSS safety).');
