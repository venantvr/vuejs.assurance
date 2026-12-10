/**
 * Magasin clé → chaîne dans IndexedDB, partagé par tous les onglets.
 *
 * - `loadAll` lit tout au démarrage (l'application travaille ensuite sur une
 *   copie mémoire synchrone, voir storage.js) ;
 * - `put` écrit dans une transaction : `resolveConflict(stocké, nouveau)` peut
 *   y remplacer la valeur à écrire (fusion avec l'écriture d'un autre onglet) ;
 * - chaque écriture est annoncée aux autres onglets par BroadcastChannel.
 *
 * Le localStorage n'est jamais touché ici.
 */
export const IDB_NAME = 'vuejs_assurance'
const STORE = 'kv'
const CHANNEL = 'vuejs_assurance_kv'

function request (req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function done (tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('écriture IndexedDB annulée'))
  })
}

/** Ouvre la base ; rejette si IndexedDB est indisponible (navigation privée stricte, etc.). */
export function openIdbBackend ({ name = IDB_NAME, channelName = CHANNEL } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponible'))
      return
    }
    const open = indexedDB.open(name, 1)
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE)
    }
    open.onblocked = () => reject(new Error('IndexedDB bloquée par un autre onglet'))
    open.onerror = () => reject(open.error)
    open.onsuccess = () => resolve(createBackend(open.result, channelName))
  })
}

function createBackend (db, channelName) {
  const subscribers = new Set()
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(channelName) : null
  if (channel) {
    channel.onmessage = (event) => {
      const { key, value } = event.data || {}
      if (typeof key !== 'string') return
      for (const cb of subscribers) cb({ key, value: typeof value === 'string' ? value : null })
    }
  }
  const announce = (key, value) => {
    try { channel?.postMessage({ key, value }) } catch { /* non bloquant */ }
  }

  return {
    kind: 'indexeddb',

    async loadAll () {
      const tx = db.transaction(STORE, 'readonly')
      const store = tx.objectStore(STORE)
      const [keys, values] = await Promise.all([request(store.getAllKeys()), request(store.getAll())])
      return keys.map((k, i) => [String(k), values[i]]).filter(([, v]) => typeof v === 'string')
    },

    /** Écrit `value` ; retourne la valeur réellement écrite (après éventuelle fusion). */
    async put (key, value, { resolveConflict = null } = {}) {
      const tx = db.transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      let written = value
      const get = store.get(key)
      get.onsuccess = () => {
        const stored = typeof get.result === 'string' ? get.result : null
        if (resolveConflict) {
          const resolved = resolveConflict(stored, value)
          if (typeof resolved === 'string') written = resolved
        }
        store.put(written, key)
      }
      await done(tx)
      announce(key, written)
      return written
    },

    async remove (key) {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(key)
      await done(tx)
      announce(key, null)
    },

    /** Écritures faites par les autres onglets. Retourne de quoi se désabonner. */
    subscribe (cb) {
      subscribers.add(cb)
      return () => subscribers.delete(cb)
    },

    close () {
      try { channel?.close() } catch { /* ignore */ }
      db.close()
    }
  }
}

/**
 * Magasin en mémoire au même contrat, pour les tests (et pour simuler un autre
 * onglet avec `simulateRemoteWrite`). `quota` : taille totale maximale, en caractères.
 */
export function createMemoryBackend (initial = {}, { quota = Infinity } = {}) {
  const data = new Map(Object.entries(initial))
  const subscribers = new Set()
  const used = (exceptKey) => [...data].reduce((sum, [k, v]) => (k === exceptKey ? sum : sum + v.length), 0)
  const quotaError = () => Object.assign(new Error('quota'), { name: 'QuotaExceededError' })

  return {
    kind: 'memory',
    data,
    // synchrone : initStorage s'exécute alors d'une traite (pratique en test)
    loadAll () { return [...data] },
    async put (key, value, { resolveConflict = null } = {}) {
      const stored = data.has(key) ? data.get(key) : null
      const resolved = resolveConflict ? resolveConflict(stored, value) : null
      const written = typeof resolved === 'string' ? resolved : value
      if (used(key) + written.length > quota) throw quotaError()
      data.set(key, written)
      return written
    },
    async remove (key) { data.delete(key) },
    subscribe (cb) {
      subscribers.add(cb)
      return () => subscribers.delete(cb)
    },
    /** Écriture faite « par un autre onglet » : stockée puis annoncée. */
    simulateRemoteWrite (key, value) {
      if (value === null) data.delete(key)
      else data.set(key, value)
      for (const cb of subscribers) cb({ key, value })
    },
    close () {}
  }
}
