(function (root) {
    'use strict';
    let database;
    const urls = new Map();
    const DRAFT_PREFIX = 'panglink-trip-studio:draft:';
    function draftKey(key) { return DRAFT_PREFIX + key; }
    function readLocal(key) {
        try { const raw = localStorage.getItem(draftKey(key)); return raw ? JSON.parse(raw) : null; }
        catch (_) { return null; }
    }
    function writeLocal(key, value) { localStorage.setItem(draftKey(key), JSON.stringify(value)); }
    function removeLocal(key) { try { localStorage.removeItem(draftKey(key)); } catch (_) {} }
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
