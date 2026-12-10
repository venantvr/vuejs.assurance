import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { installBrowserEnv } from './helpers/browser-env.js'
import { useDossiersStore } from '@/stores/dossiers.js'
import { DB_KEY, MIGRATION_KEY, flushStorage, readRawDb } from '@/lib/storage.js'
import { createMemoryBackend } from '@/lib/idb.js'
import { createDossier, createParty, createStep } from '@/lib/model.js'

const env = installBrowserEnv()

beforeEach(() => {
  env.reset()
  setActivePinia(createPinia())
})

describe('useDossiersStore', () => {
  it('init crée le dossier de démo une fois, sans réécrire sur un rechargement sain', async () => {
    const store = useDossiersStore()
    store.init()
    await nextTick()
    await new Promise((r) => setTimeout(r, 360))
    await flushStorage()
    assert.equal(JSON.parse(readRawDb()).rev, 1)
    assert.equal(JSON.parse(env.backend.data.get(DB_KEY)).rev, 1, 'écrit dans IndexedDB')
    assert.equal(store.saveState, 'saved')
    assert.equal(store.dossiers[0].id, 'dos-demo')

    // Second chargement (ex. autre onglet) : aucune migration, rev reste à 1
    setActivePinia(createPinia())
    const store2 = useDossiersStore()
    store2.init()
    await nextTick()
    await new Promise((r) => setTimeout(r, 360))
    assert.equal(JSON.parse(readRawDb()).rev, 1)
  })

  it('init persiste si la lecture a migré/complété un champ (ex. deletedAt manquant)', () => {
    const store = useDossiersStore()
    store.init()
    const raw = JSON.parse(readRawDb())
    raw.trash = [{ id: 'dos-old', name: 'Ancien', steps: [] }]
    // rechargement de la page sur une base IndexedDB ainsi modifiée
    env.useBackend(createMemoryBackend({ [DB_KEY]: JSON.stringify(raw), [MIGRATION_KEY]: '{}' }))

    setActivePinia(createPinia())
    const store2 = useDossiersStore()
    store2.init()
    const after = JSON.parse(readRawDb())
    assert.equal(after.rev, 2)
    assert.ok(after.trash[0].deletedAt)
  })

  it('une écriture d’un autre onglet recharge sans boucle de réécriture', async () => {
    const store = useDossiersStore()
    store.init()
    await nextTick()
    await flushStorage()

    const tab2 = JSON.parse(readRawDb())
    tab2.rev = 2
    tab2.dossiers[0].meta.status = 'Modifié dans l’onglet 2'
    tab2.dossiers[0].updatedAt = '2026-11-19T12:00:00.000Z'
    env.backend.simulateRemoteWrite(DB_KEY, JSON.stringify(tab2))

    await nextTick()
    await new Promise((r) => setTimeout(r, 380))
    await flushStorage()

    assert.equal(JSON.parse(readRawDb()).rev, 2)
    assert.equal(JSON.parse(env.backend.data.get(DB_KEY)).rev, 2, 'aucune réécriture')
    assert.equal(store.active.meta.status, 'Modifié dans l’onglet 2')
  })

  it('n’affiche « enregistré » qu’une fois IndexedDB à jour, et signale un échec d’écriture', async () => {
    const store = useDossiersStore()
    store.init()
    store.renameActive('Après modification')
    store.persistNow()
    assert.equal(store.saveState, 'pending')
    await flushStorage()
    await nextTick()
    assert.equal(store.saveState, 'saved')
    assert.ok(env.backend.data.get(DB_KEY).includes('Après modification'))

    env.backend.put = async () => { throw new Error('disque indisponible') }
    store.renameActive('Encore')
    store.persistNow()
    await flushStorage()
    await nextTick()
    assert.equal(store.saveState, 'error')
    assert.match(store.saveError, /disque indisponible/)
    assert.equal(JSON.parse(readRawDb()).dossiers.find((d) => d.id === store.activeId).name, 'Encore', 'la copie mémoire garde la saisie')
  })

  it('réimporter un dossier existant le met à jour au lieu d’empiler une copie', () => {
    const store = useDossiersStore()
    store.init()
    const src = createDossier('Sinistre')
    store.importPayload({ dossier: src }, { mode: 'merge' })
    const countAfterFirst = store.dossiers.length
    const trashAfterFirst = store.trash.length

    const v2 = JSON.parse(JSON.stringify(src))
    v2.steps.push(createStep({ fact: 'Nouvelle étape' }))
    const result = store.importPayload({ dossier: v2 }, { mode: 'merge' })
    assert.equal(result.updated, 1)
    assert.equal(store.dossiers.length, countAfterFirst)
    assert.equal(store.trash.length, trashAfterFirst)
    const current = store.dossiers.find((d) => d.id === src.id)
    assert.ok(current.steps.some((s) => s.fact === 'Nouvelle étape'))

    // Mode « remplacer le dossier courant » avec la même version : pas de copie à la corbeille
    store.selectDossier(src.id)
    store.importPayload({ dossier: v2 }, { mode: 'replace' })
    assert.equal(store.trash.length, trashAfterFirst)
    // …mais un autre dossier importé à sa place y laisse l'ancienne version
    store.importPayload({ dossier: createDossier('Autre') }, { mode: 'replace' })
    assert.equal(store.trash.length, trashAfterFirst + 1)
  })

  it('importPayload en copie régénère les identifiants des parties et pièces jointes', () => {
    const store = useDossiersStore()
    store.init()
    const src = createDossier('Source')
    src.steps.push(createStep({ fact: 'F1', attachments: [{ code: 'PJ-01', name: 'Doc' }] }))
    src.parties.push(createParty({ role: 'Assureur', name: 'Mutuelle' }))

    store.importPayload({ dossier: src }, { mode: 'merge', asCopies: true })
    const imported = store.dossiers[store.dossiers.length - 1]
    assert.notEqual(imported.id, src.id)
    assert.notEqual(imported.steps[0].attachments[0].id, src.steps[0].attachments[0].id)
    assert.notEqual(imported.parties[0].id, src.parties[0].id)
  })

  it('mergeRemoteDb remplace la démo intacte sur un appareil neuf, mais fusionne si modifiée', () => {
    const store = useDossiersStore()
    store.init()
    const remoteDossier = createDossier('Dossier réel')
    const remoteDb = { version: 1, activeId: remoteDossier.id, dossiers: [remoteDossier], trash: [], actors: [], categories: [] }

    // Démo intacte → adoptée telle quelle (pas de pollution par dos-demo)
    assert.equal(store.mergeRemoteDb(remoteDb), true)
    assert.deepEqual(store.dossiers.map((d) => d.name), ['Dossier réel'])

    // Démo modifiée localement → fusionnée pour ne pas perdre la saisie
    env.reset()
    setActivePinia(createPinia())
    const edited = useDossiersStore()
    edited.init()
    edited.renameActive('Mon vrai dossier')
    assert.equal(edited.mergeRemoteDb(remoteDb), true)
    assert.deepEqual(edited.dossiers.map((d) => d.name).sort(), ['Dossier réel', 'Mon vrai dossier'])
  })
})
