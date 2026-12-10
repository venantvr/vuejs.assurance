import 'fake-indexeddb/auto'
import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { installBrowserEnv } from './helpers/browser-env.js'
import { openIdbBackend } from '@/lib/idb.js'
import { BACKUPS_KEY, DB_KEY, emptyDb, flushStorage, initStorage, loadDb, readRawDb, saveDb } from '@/lib/storage.js'
import { createDossier } from '@/lib/model.js'

const env = installBrowserEnv()
const opened = []
let counter = 0
const open = (name = `test-${++counter}`, channelName = `canal-${counter}`) =>
  openIdbBackend({ name, channelName }).then((b) => { opened.push(b); return b })

after(() => { for (const b of opened) b.close() })

describe('IndexedDB (idb.js)', () => {
  it('écrit, relit et supprime', async () => {
    const backend = await open()
    assert.equal(await backend.put('a', '1'), '1')
    await backend.put('b', '2')
    await backend.remove('a')
    assert.deepEqual(await backend.loadAll(), [['b', '2']])
  })

  it('applique resolveConflict dans la transaction', async () => {
    const backend = await open()
    await backend.put('k', 'ancien')
    const written = await backend.put('k', 'nouveau', { resolveConflict: (stored, next) => `${stored}+${next}` })
    assert.equal(written, 'ancien+nouveau')
    assert.deepEqual(await backend.loadAll(), [['k', 'ancien+nouveau']])
  })

  it('annonce chaque écriture aux autres onglets', async () => {
    const name = `partage-${++counter}`
    const tab1 = await open(name, `canal-${name}`)
    const tab2 = await open(name, `canal-${name}`)
    const received = new Promise((resolve) => tab2.subscribe(resolve))
    await tab1.put(DB_KEY, '{"rev":7}')
    assert.deepEqual(await received, { key: DB_KEY, value: '{"rev":7}' })
  })

  it('migration complète : du localStorage vers IndexedDB, puis rechargement', async () => {
    env.reset()
    const legacy = JSON.stringify({ version: 1, rev: 5, activeId: 'dos-x', dossiers: [{ id: 'dos-x', name: 'Mon dossier', steps: [] }], trash: [] })
    localStorage.setItem(DB_KEY, legacy)
    localStorage.setItem(BACKUPS_KEY, '[]')
    const before = JSON.stringify([...env.storage].sort())

    const name = `migration-${++counter}`
    await initStorage({ backend: await open(name) })
    const { db } = loadDb()
    assert.equal(db.dossiers[0].name, 'Mon dossier')
    const d = createDossier('Ajouté après migration')
    await saveDb({ ...emptyDb(), ...db, dossiers: [...db.dossiers, d] }, db.rev).written
    await flushStorage()

    // « Rechargement de la page » : une nouvelle connexion relit IndexedDB
    await initStorage({ backend: await open(name) })
    const reloaded = JSON.parse(readRawDb())
    assert.equal(reloaded.rev, 6)
    assert.deepEqual(reloaded.dossiers.map((x) => x.name), ['Mon dossier', 'Ajouté après migration'])
    assert.equal(JSON.stringify([...env.storage].sort()), before, 'localStorage intact')
  })
})
