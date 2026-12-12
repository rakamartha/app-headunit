// Uji regresi modul Catatan BBM Real tanpa odometer (Input Cepat bulan lalu & sekarang, Rekap Bulanan & Tahunan) di PangLink.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../app/src/main/assets/index.html'), 'utf8');

[
    'btn-open-fuel-quick', 'fl-tab-month', 'fl-tab-year',
    'fl-nav-prev', 'fl-period-label', 'fl-nav-next',
    'fl-sum-rp-label', 'fl-sum-liters-label', 'fl-sum-third-label', 'fl-sum-fourth-label',
    'fl-sum-rp', 'fl-sum-count', 'fl-sum-liters', 'fl-sum-avgprice',
    'fl-sum-kml', 'fl-sum-kml-sub', 'fl-sum-rpkm', 'fl-sum-compare',
    'fl-type-breakdown', 'fl-yearly-section', 'fl-yearly-peak',
    'fl-yearly-bars', 'fl-yearly-labels', 'fl-yearly-month-list',
    'fl-history-title', 'fl-history-toggle-btn', 'fl-history-list',
    'fuel-quick-modal', 'fl-modal-title', 'fl-fuel-chips',
    'fl-in-total-rp', 'fl-in-liters', 'fl-in-price', 'fl-in-preview',
    'fl-in-date', 'fl-in-note', 'fl-modal-save-btn'
].forEach(id => {
    assert.ok(html.includes(`id="${id}"`), `Missing PangLink Fuel Log element #${id}`);
});

// Pastikan input odometer & checkbox full tank tidak ada lagi agar mudah input bulan sebelumnya
assert.ok(!html.includes('id="fl-in-odo"'), 'Odometer input must be removed from Quick Fuel modal');
assert.ok(!html.includes('id="fl-in-full"'), 'Full Tank checkbox must be removed from Quick Fuel modal');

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
    setTimeout: () => 1,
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
assert.equal(vm.runInContext(`sanitizeFuelLogEntry({ dateIso: '2026-10-10', totalRp: 500, liters: 10 })`, ctx), null);
assert.equal(vm.runInContext(`sanitizeFuelLogEntry({ dateIso: '2026-10-10', totalRp: 100000, liters: 0 })`, ctx), null);

// 2. Buka bulan lalu (Okt 2026) lalu ketuk + Isi BBM -> tanggal otomatis mengarah ke 2026-10-01 tanpa odometer!
vm.runInContext(`jumpToFuelMonth('2026-10'); openFuelQuickModal();`, ctx);
assert.equal(getEl('fl-in-date').value, '2026-10-01', 'past month selection pre-fills date in that month');
vm.runInContext(`selectFuelQuickType('Pertalite'); applyFuelQuickNominal(200000);`, ctx);
assert.equal(getEl('fl-in-price').value, '10000');
assert.equal(getEl('fl-in-liters').value, '20.00', '200rb Pertalite auto-calculates 20.00 L');
getEl('fl-in-date').value = '2026-10-14';
getEl('fl-in-note').value = '<img src=x onerror=alert(1)> SPBU 34.101';
assert.equal(vm.runInContext('saveFuelQuickEntry()', ctx), true);
assert.equal(ctx.vehiclesMap.CAR1.fuelLogs.length, 1);
assert.equal(saveCount, 1);
assert.ok(!getEl('fl-history-list').innerHTML.includes('<img src=x'), 'fuel note must be HTML-escaped');
assert.ok(getEl('fl-history-list').innerHTML.includes('&lt;img src=x'), 'escaped note present');
assert.ok(!getEl('fl-history-list').innerHTML.includes('Odo '), 'history row stays clean without odometer text');

// 3. Rekap bulan lalu (Okt 2026) tanpa data perjalanan/OBD: tampilkan Rata-rata/isi & Isi Terbesar
ctx.vehiclesMap.CAR1.fuelLogs.push(
    { id: 'FUEL-OKT-2', dateIso: '2026-10-28', fuelType: 'Pertalite', pricePerLiter: 10000, totalRp: 100000, liters: 10.0, note: 'Isi kedua', createdAt: 2 },
    { id: 'FUEL-DES-1', dateIso: '2026-12-05', fuelType: 'Pertalite', pricePerLiter: 10000, totalRp: 250000, liters: 25.0, note: 'Des 1', createdAt: 3 },
    { id: 'FUEL-DES-2', dateIso: '2026-12-11', fuelType: 'Pertalite', pricePerLiter: 10000, totalRp: 250000, liters: 25.0, note: 'Des 2', createdAt: 4 },
    { id: 'FUEL-JUN-26', dateIso: '2026-06-20', fuelType: 'Pertamax', pricePerLiter: 12400, totalRp: 620000, liters: 50.0, note: 'Juni puncak', createdAt: 1 },
    { id: 'FUEL-DEC-25', dateIso: '2025-12-20', fuelType: 'Pertalite', pricePerLiter: 10000, totalRp: 150000, liters: 15.0, note: 'Tahun lalu', createdAt: 1 }
);

vm.runInContext(`
    fuelRecapMode = 'MONTH';
    fuelSelectedMonthKey = '2026-10';
    renderFuelLogCard(vehiclesMap.CAR1, '2026-12', 420, 450000, 45);
`, ctx);
assert.equal(getEl('fl-period-label').innerText, 'OKT 2026');
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 300.000');
assert.equal(getEl('fl-sum-count').innerText, '2\u00D7 pengisian');
assert.equal(getEl('fl-sum-liters').innerText, '30,0 L');
assert.equal(getEl('fl-sum-third-label').innerText, 'RATA-RATA / ISI');
assert.equal(getEl('fl-sum-kml').innerText, 'Rp 150.000');
assert.equal(getEl('fl-sum-kml-sub').innerText, '15,0 L / isi');
assert.equal(getEl('fl-sum-fourth-label').innerText, 'ISI TERBESAR');
assert.equal(getEl('fl-sum-rpkm').innerText, 'Rp 200.000');

// 4. Rekap bulan berjalan (Des 2026) yang punya KM & estimasi OBD -> tampilkan Biaya/KM & vs OBD
vm.runInContext(`
    fuelRecapMode = 'MONTH';
    fuelSelectedMonthKey = '2026-12';
    renderFuelLogCard(vehiclesMap.CAR1, '2026-12', 420, 450000, 45);
`, ctx);
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 500.000');
assert.equal(getEl('fl-sum-fourth-label').innerText, 'BIAYA / KM (REAL)');
assert.equal(getEl('fl-sum-rpkm').innerText, 'Rp 1.190/km');
assert.ok(getEl('fl-sum-compare').innerText.includes('+11%'), 'compares real monthly spend vs OBD-II estimate');

// 5. Switch ke mode TAHUNAN (2026): Okt (300k) + Des (500k) + Jun (620k) = Rp 1.420.000, 130 L, 5x, 3 bulan aktif (tidak ikut 2025)
vm.runInContext(`setFuelRecapMode('YEAR')`, ctx);
assert.equal(getEl('fl-period-label').innerText, '2026');
assert.equal(getEl('fl-sum-rp-label').innerText, 'PENGELUARAN SETAHUN');
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 1.420.000', 'yearly 2026 total excludes 2025');
assert.equal(getEl('fl-sum-count').innerText, '5\u00D7 pengisian');
assert.equal(getEl('fl-sum-liters').innerText, '130,0 L');
assert.equal(getEl('fl-sum-third-label').innerText, 'RATA-RATA / BULAN');
assert.equal(getEl('fl-sum-kml').innerText, 'Rp 473.333');
assert.equal(getEl('fl-sum-kml-sub').innerText, 'Dari 3 bulan aktif');
assert.equal(getEl('fl-sum-fourth-label').innerText, 'RATA-RATA / ISI');
assert.equal(getEl('fl-sum-rpkm').innerText, 'Rp 284.000');
assert.ok(!getEl('fl-yearly-section').classList.contains('hidden'), 'yearly 12-month chart visible in YEAR mode');
assert.ok(getEl('fl-yearly-peak').innerText.includes('Jun'), 'June (620rb) detected as peak spending month');

// Bagikan rekap tahunan
vm.runInContext('shareFuelRecap()', ctx);
assert.equal(sharedPayloads.length, 1);
assert.ok(sharedPayloads[0].text.includes('REKAP BBM REAL PANGLINK (2026)'));
assert.ok(sharedPayloads[0].text.includes('Rp 1.420.000'));
assert.ok(sharedPayloads[0].text.includes('Rincian Per Bulan:'));

// Navigasi ke tahun sebelumnya (2025)
vm.runInContext('stepFuelRecapPeriod(-1)', ctx);
assert.equal(getEl('fl-period-label').innerText, '2025');
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 150.000');
assert.equal(getEl('fl-sum-count').innerText, '1\u00D7 pengisian');

// Ketuk batang bulan Juni 2026 -> lompat ke bulan Juni 2026, Edit & Hapus 2-ketuk
vm.runInContext(`jumpToFuelMonth('2026-06'); openFuelQuickModal('FUEL-JUN-26');`, ctx);
assert.equal(getEl('fl-modal-title').innerText, 'Edit Pengisian BBM');
getEl('fl-in-total-rp').value = '500000';
vm.runInContext('onFuelQuickTotalInput(); saveFuelQuickEntry();', ctx);
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 500.000', 'edited entry updated cleanly');

assert.equal(vm.runInContext(`deleteFuelLogEntry('FUEL-JUN-26')`, ctx), false, 'first delete tap asks confirmation');
assert.ok(getEl('fl-history-list').innerHTML.includes('Yakin?'));
assert.equal(vm.runInContext(`deleteFuelLogEntry('FUEL-JUN-26')`, ctx), true, 'second delete tap removes entry');
assert.equal(getEl('fl-sum-rp').innerText, 'Rp 0');

console.log('PASS: PangLink Fuel Real Log without odometer (Past-Month Quick Input, Monthly & Yearly 12-month Recap, OBD comparison, Edit/Delete, XSS safety).');
