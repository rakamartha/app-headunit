(function (root) {
    'use strict';
    let database;
    const urls = new Map();
    const DRAFT_PREFIX = 'panglink-trip-studio:draft:';
    const ASSET_PREFIX = 'https://studio.panglink.local/image/';
    const MAX_LOCAL_DRAFTS = 25;
    const MAX_LOCAL_BYTES = 512 * 1024;
    function draftKey(key) { return DRAFT_PREFIX + key; }
    function readLocal(key) {
        try { const raw = localStorage.getItem(draftKey(key)); return raw ? JSON.parse(raw) : null; }
        catch (_) { return null; }
    }
    function listLocalDrafts() {
        const items = [];
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const storageKey = localStorage.key(i);
                if (!storageKey || !storageKey.startsWith(DRAFT_PREFIX)) continue;
                const raw = localStorage.getItem(storageKey) || '';
                let parsed = null;
                try { parsed = JSON.parse(raw); } catch (_) {}
                items.push({
                    storageKey,
                    draftKey: storageKey.slice(DRAFT_PREFIX.length),
                    savedAt: parsed && Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0,
                    size: storageKey.length + raw.length,
                    state: parsed && parsed.state ? parsed.state : null
                });
            }
        } catch (_) {}
        items.sort((a, b) => a.savedAt - b.savedAt);
        return items;
    }
    function pruneLocal(keepStorageKey, maxCount, maxBytes) {
        const items = listLocalDrafts().filter(item => item.storageKey !== keepStorageKey);
        let count = items.length;
        let totalBytes = items.reduce((sum, item) => sum + item.size, 0);
        let removed = 0;
        for (const item of items) {
            if (count <= maxCount && totalBytes <= maxBytes) break;
            try { localStorage.removeItem(item.storageKey); } catch (_) {}
            count--;
            totalBytes -= item.size;
            removed++;
        }
        return removed;
    }
    function writeLocal(key, value) {
        const skey = draftKey(key);
        const raw = JSON.stringify(value);
        pruneLocal(skey, MAX_LOCAL_DRAFTS - 1, Math.max(0, MAX_LOCAL_BYTES - skey.length - raw.length));
        try {
            localStorage.setItem(skey, raw);
        } catch (err) {
            // Bebaskan ruang dari draft Studio lama terlebih dahulu tanpa menyentuh data mobil.
            if (pruneLocal(skey, 0, 0) > 0) {
                localStorage.setItem(skey, raw);
            } else {
                throw err;
            }
        }
    }
    function removeLocal(key) { try { localStorage.removeItem(draftKey(key)); } catch (_) {} }
    function collectStateAssets(state, set) {
        if (!state || typeof state !== 'object') return;
        const photo = state.background && state.background.photo;
        const depthAsset = state.depth && state.depth.asset;
        if (typeof photo === 'string' && photo.startsWith(ASSET_PREFIX)) set.add(photo);
        if (typeof depthAsset === 'string' && depthAsset.startsWith(ASSET_PREFIX)) set.add(depthAsset);
    }
    function db() {
        if (database) return database;
        database = new Promise((resolve, reject) => {
            const request = indexedDB.open('panglink-trip-studio', 1);
            request.onupgradeneeded = () => { request.result.createObjectStore('drafts'); request.result.createObjectStore('images'); };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => { database = null; reject(Error('Penyimpanan draft tidak tersedia.')); };
        });
        return database;
    }
    async function transact(store, mode, operation) {
        const database = await db();
        return new Promise((resolve, reject) => {
            const tx = database.transaction(store, mode), request = operation(tx.objectStore(store));
            tx.oncomplete = () => resolve(request.result);
            tx.onerror = tx.onabort = () => reject(Error('Gagal menyimpan draft. Periksa ruang penyimpanan perangkat.'));
        });
    }
    async function legacyLoad(key) {
        try { return await transact('drafts', 'readonly', s => s.get(key)); }
        catch (_) { return null; }
    }
    async function legacyAllDrafts() {
        try {
            if (typeof indexedDB === 'undefined') return [];
            const rows = await transact('drafts', 'readonly', s => s.getAll());
            return Array.isArray(rows) ? rows : [];
        } catch (_) { return []; }
    }
    async function removeByCar(carId) {
        const target = String(carId || '');
        if (!target) return 0;
        let removed = 0;
        for (const item of listLocalDrafts()) {
            try {
                const parsed = JSON.parse(item.draftKey);
                if (Array.isArray(parsed) && String(parsed[0] || '') === target) {
                    localStorage.removeItem(item.storageKey);
                    removed++;
                }
            } catch (_) {}
        }
        try {
            if (typeof indexedDB !== 'undefined') {
                const keys = await transact('drafts', 'readonly', s => s.getAllKeys());
                if (Array.isArray(keys)) {
                    for (const k of keys) {
                        try {
                            const parsed = JSON.parse(String(k));
                            if (Array.isArray(parsed) && String(parsed[0] || '') === target) {
                                await transact('drafts', 'readwrite', s => s.delete(k));
                                removed++;
                            }
                        } catch (_) {}
                    }
                }
            }
        } catch (_) {}
        return removed;
    }
    async function listAssetUrls(extraStates) {
        const active = new Set();
        for (const item of listLocalDrafts()) collectStateAssets(item.state, active);
        if (Array.isArray(extraStates)) {
            for (const st of extraStates) collectStateAssets(st, active);
        }
        const legacy = await legacyAllDrafts();
        for (const row of legacy) collectStateAssets(row && row.state, active);
        return Array.from(active);
    }
    root.TripStudioStorage = {
        // localStorage is reliable on Android WebView file:// pages; IndexedDB is kept as
        // a fallback and for drafts created by earlier builds.
        load: async key => {
            const local = readLocal(key);
            if (local) return local;
            const legacy = await legacyLoad(key);
            if (legacy) { try { writeLocal(key, legacy); } catch (_) {} }
            return legacy;
        },
        save: async (key, state) => {
            const value = { savedAt: Date.now(), state };
            try { writeLocal(key, value); return value; }
            catch (_) { await transact('drafts', 'readwrite', s => s.put(value, key)); return value; }
        },
        remove: async key => {
            removeLocal(key);
            try { await transact('drafts', 'readwrite', s => s.delete(key)); } catch (_) {}
        },
        removeByCar,
        pruneLocal: (maxCount, maxBytes) => pruneLocal('', maxCount === undefined ? MAX_LOCAL_DRAFTS : maxCount, maxBytes === undefined ? MAX_LOCAL_BYTES : maxBytes),
        listAssetUrls,
        image: async blob => { const id = 'studio-asset:' + Date.now() + '-' + Math.random().toString(36).slice(2); await transact('images', 'readwrite', s => s.put(blob, id)); return id; },
        url: async id => {
            if (!id.startsWith('studio-asset:')) return id;
            if (urls.has(id)) return urls.get(id);
            const blob = await transact('images', 'readonly', s => s.get(id));
            if (!blob) throw Error('Foto draft tidak ditemukan. Pilih foto kembali.');
            const url = URL.createObjectURL(blob); urls.set(id, url); return url;
        },
        release: () => { urls.forEach(url => URL.revokeObjectURL(url)); urls.clear(); }
    };
}(window));
