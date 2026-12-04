(function (root) {
    'use strict';
    let database;
    const urls = new Map();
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
    root.TripStudioStorage = {
        load: key => transact('drafts', 'readonly', s => s.get(key)),
        save: (key, state) => transact('drafts', 'readwrite', s => s.put({ savedAt: Date.now(), state }, key)),
        remove: key => transact('drafts', 'readwrite', s => s.delete(key)),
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
