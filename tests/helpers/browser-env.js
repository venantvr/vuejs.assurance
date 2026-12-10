/**
 * Environnement navigateur minimal en mémoire pour tester les stores Pinia et
 * composables sous Node.js.
 */
import { createMemoryBackend } from '../../src/lib/idb.js'
import { initStorage } from '../../src/lib/storage.js'

export function installBrowserEnv () {
  const storage = new Map()
  const winListeners = new Map()
  const docListeners = new Map()

  const add = (map) => (event, fn) => {
    if (!map.has(event)) map.set(event, [])
    map.get(event).push(fn)
  }

  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)) },
    removeItem: (k) => { storage.delete(k) },
    clear: () => { storage.clear() },
    get length () { return storage.size },
    key: (i) => [...storage.keys()][i] ?? null
  }

  globalThis.window = {
    location: { protocol: 'https:', pathname: '/', search: '' },
    addEventListener: add(winListeners),
    removeEventListener: () => {}
  }

  globalThis.document = {
    visibilityState: 'visible',
    documentElement: { setAttribute: () => {} },
    addEventListener: add(docListeners),
    removeEventListener: () => {},
    createElement: () => ({})
  }

  // Magasin IndexedDB simulé en mémoire, chargé de façon synchrone (voir initStorage)
  const env = {
    storage,
    backend: null,
    useBackend (backend) {
      env.backend = backend
      initStorage({ backend })
      return backend
    },
    dispatchWindow (event, payload = {}) {
      for (const fn of winListeners.get(event) || []) fn(payload)
    },
    reset () {
      storage.clear()
      winListeners.clear()
      docListeners.clear()
      env.useBackend(createMemoryBackend())
    }
  }
  env.useBackend(createMemoryBackend())
  return env
}
