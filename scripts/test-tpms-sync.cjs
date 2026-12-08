// Uji penerimaan, validasi, dan tampilan kartu TPMS 4 ban di PangLink.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../app/src/main/assets/index.html'), 'utf8');

[
    'hp-tpms-subtitle', 'hp-tpms-unit-btn', 'hp-tpms-status-badge',
    'hp-tpms-card-fl', 'hp-tpms-card-fr', 'hp-tpms-card-rl', 'hp-tpms-card-rr',
    'hp-tpms-val-fl', 'hp-tpms-val-fr', 'hp-tpms-val-rl', 'hp-tpms-val-rr',
    'hp-wheel-fl', 'hp-wheel-fr', 'hp-wheel-rl', 'hp-wheel-rr',
    'hp-tpms-limits', 'hp-tpms-summary-txt'
].forEach(id => {
    assert.ok(html.includes(`id="${id}"`), `Missing PangLink TPMS element #${id}`);
});

const start = html.indexOf('        // MODUL KARTU TPMS 4 BAN');
const end = html.indexOf('        // Akhir Modul Kartu TPMS 4 Ban', start);
assert.ok(start > 0 && end > start, 'TPMS module section not found in PangLink index.html');
const code = html.slice(start, end);

const elements = new Map();
const makeEl = id => {
    const attrs = new Map();
    return {
        id,
        style: {},
        innerText: '',
        className: '',
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; }
    };
};
const getEl = id => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
};
const unitLabels = [makeEl(), makeEl(), makeEl(), makeEl()];
const storage = new Map();

const ctx = vm.createContext({
    Date,
    Number,
    Math,
    localStorage: {
        getItem: k => storage.get(k) ?? null,
        setItem: (k, v) => storage.set(k, String(v))
    },
    document: {
        getElementById: getEl,
        querySelectorAll: sel => sel === '.hp-tpms-unit-lbl' ? unitLabels : []
    },
    vehiclesMap: {},
    activeCarCode: 'CAR1'
});

vm.runInContext(code, ctx);

// 1. Kondisi kosong / menunggu TPMS
ctx.vehiclesMap.CAR1 = { tpmsHealth: null };
vm.runInContext('renderHpTpmsCard(vehiclesMap.CAR1)', ctx);
assert.equal(getEl('hp-tpms-status-badge').innerText, 'MENUNGGU TPMS');
assert.equal(getEl('hp-tpms-val-fl').innerText, '--');
assert.equal(getEl('hp-wheel-fl').getAttribute('fill'), '#475569');

// 2. Sanitasi & tampilan normal 4 ban (35 PSI)
const cleanOk = vm.runInContext(`sanitizeIncomingTpmsHealth({
    u: 'PSI', min: 28, max: 42, tMax: 65, ts: 1796735000000,
    t: {
        fl: { p: 35.0, c: 32, f: 0 },
        fr: { p: 35.1, c: 32, f: 0 },
        rl: { p: 34.0, c: 31, f: 0 },
        rr: { p: 34.2, c: 31, f: 0 }
    }
})`, ctx);
assert.ok(cleanOk);
ctx.vehiclesMap.CAR1.tpmsHealth = cleanOk;
vm.runInContext('renderHpTpmsCard(vehiclesMap.CAR1)', ctx);
assert.equal(getEl('hp-tpms-status-badge').innerText, '4 BAN AMAN');
assert.equal(getEl('hp-tpms-val-fl').innerText, '35');
assert.equal(getEl('hp-tpms-temp-fl').innerText, '32°C');
assert.equal(getEl('hp-wheel-rr').getAttribute('fill'), '#10b981');

// 3. Ganti satuan PSI -> Bar -> kPa
vm.runInContext('cycleHpTpmsUnit()', ctx);
assert.equal(getEl('hp-tpms-unit-btn').innerText, 'Bar');
assert.equal(getEl('hp-tpms-val-fl').innerText, '2,4');
vm.runInContext('cycleHpTpmsUnit()', ctx);
assert.equal(getEl('hp-tpms-unit-btn').innerText, 'kPa');
assert.equal(getEl('hp-tpms-val-fl').innerText, '241');
vm.runInContext('cycleHpTpmsUnit()', ctx);
assert.equal(getEl('hp-tpms-unit-btn').innerText, 'PSI');

// 4. Peringatan ban kempes & baterai lemah
ctx.vehiclesMap.CAR1.tpmsHealth.t.rr = { p: 21.0, c: 42, f: 1 };
vm.runInContext('renderHpTpmsCard(vehiclesMap.CAR1)', ctx);
assert.equal(getEl('hp-tpms-status-badge').innerText, 'CEK BAN!');
assert.equal(getEl('hp-tpms-badge-rr').innerText, 'KEMPES!');
assert.equal(getEl('hp-tpms-bat-rr').innerText, 'Baterai: Lemah!');
assert.equal(getEl('hp-wheel-rr').getAttribute('fill'), '#ef4444');

// 5. Payload rusak ditolak aman
assert.equal(vm.runInContext('sanitizeIncomingTpmsHealth({ t: { fl: { p: -99 } } })', ctx), null);

console.log('PASS: PangLink TPMS sync sanitization, 4-tire chassis card, PSI/Bar/kPa toggle, and flat/battery alerts.');
