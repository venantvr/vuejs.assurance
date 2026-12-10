import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { installBrowserEnv } from './helpers/browser-env.js'
import {
  cloneDossier, createDossier, createLink, createParty, createQuestion, createStep, safeUrl
} from '@/lib/model.js'
import { tokenizeTextLinks, urlHostLabel } from '@/lib/format.js'
import {
  BACKUPS_KEY, CORRUPT_PREFIX, DB_KEY, MIGRATION_KEY, PREFS_KEY, clearBackups, emptyDb, flushStorage, listBackups,
  listLegacyBackups, listPreserved, loadDb, loadPrefs, mergeDb, readPreserved, readRawDb, rotateBackup, saveDb, savePrefs
} from '@/lib/storage.js'
import { createMemoryBackend } from '@/lib/idb.js'

const env = installBrowserEnv()

beforeEach(() => {
  env.reset()
})

describe('model', () => {
  it('safeUrl n’accepte que http(s) et rejette les schémas dangereux', () => {
    assert.equal(safeUrl('https://drive.google.com/file/d/abc1234567/view'), 'https://drive.google.com/file/d/abc1234567/view')
    assert.equal(safeUrl('drive.google.com/file/d/abc'), 'https://drive.google.com/file/d/abc')
    assert.equal(safeUrl('javascript:alert(1)'), '')
    assert.equal(safeUrl('data:text/html,<script>alert(1)</script>'), '')
    assert.equal(safeUrl(''), '')
  })

  it('cloneDossier avec newIds régénère les identifiants des dossiers, étapes, pièces, liens, parties et questions', () => {
    const orig = createDossier('Orig')
    orig.steps.push(createStep({
      fact: 'Fait',
      attachments: [{ code: 'PJ-01', name: 'Facture' }],
      links: [createLink({ label: 'AppSheet', url: 'https://www.appsheet.com/start/abc' })]
    }))
    orig.parties.push(createParty({ role: 'Assuré', name: 'Martin' }))
    orig.globalQuestions.push(createQuestion({ text: 'Question ?' }))

    const copy = cloneDossier(orig, { newIds: true, name: 'Copie' })
    assert.equal(copy.name, 'Copie')
    assert.notEqual(copy.id, orig.id)
    assert.notEqual(copy.steps[0].id, orig.steps[0].id)
    assert.notEqual(copy.steps[0].attachments[0].id, orig.steps[0].attachments[0].id)
    assert.notEqual(copy.steps[0].links[0].id, orig.steps[0].links[0].id)
    assert.equal(copy.steps[0].links[0].url, 'https://www.appsheet.com/start/abc')
    assert.notEqual(copy.parties[0].id, orig.parties[0].id)
    assert.notEqual(copy.globalQuestions[0].id, orig.globalQuestions[0].id)
  })

  it('tokenizeTextLinks détecte URLs brutes, ponctuation finale et liens Markdown', () => {
    const tokens = tokenizeTextLinks(
      'Voir https://www.appsheet.com/start/63e3c2ac. Ou [Portail](https://assureur.fr/dossier) et (https://ex.test/a(b)).'
    )
    assert.deepEqual(tokens, [
      { type: 'text', text: 'Voir ' },
      { type: 'link', label: 'https://www.appsheet.com/start/63e3c2ac', url: 'https://www.appsheet.com/start/63e3c2ac' },
      { type: 'text', text: '.' },
      { type: 'text', text: ' Ou ' },
      { type: 'link', label: 'Portail', url: 'https://assureur.fr/dossier' },
      { type: 'text', text: ' et (' },
      { type: 'link', label: 'https://ex.test/a(b)', url: 'https://ex.test/a(b)' },
      { type: 'text', text: ').' }
    ])
    assert.equal(urlHostLabel('https://www.appsheet.com/start/63e3c2ac'), 'appsheet.com')
  })
})

describe('storage', () => {
  it('mergeDb unit les étapes, parties et questions sans rien perdre', () => {
    const newerDossier = createDossier('Sinistre')
    newerDossier.updatedAt = '2026-11-19T10:00:00.000Z'
    newerDossier.steps = [createStep({ id: 's-1', fact: 'Fait 1' })]
    newerDossier.parties = [createParty({ id: 'p-1', role: 'Assuré', name: 'A' })]
    newerDossier.globalQuestions = [createQuestion({ id: 'q-1', text: 'Q1' })]

    const olderDossier = JSON.parse(JSON.stringify(newerDossier))
    olderDossier.updatedAt = '2026-11-19T09:00:00.000Z'
    olderDossier.steps.push(createStep({ id: 's-2', fact: 'Fait 2' }))
    olderDossier.parties.push(createParty({ id: 'p-2', role: 'Expert', name: 'B' }))
    olderDossier.globalQuestions.push(createQuestion({ id: 'q-2', text: 'Q2' }))

    const merged = mergeDb(
      { ...emptyDb(), dossiers: [olderDossier], actors: ['Expert'] },
      { ...emptyDb(), dossiers: [newerDossier], actors: ['Assuré'] }
    )
    const d = merged.dossiers[0]
    assert.deepEqual(d.steps.map((s) => s.id), ['s-1', 's-2'])
    assert.deepEqual(d.parties.map((p) => p.id), ['p-1', 'p-2'])
    assert.deepEqual(d.globalQuestions.map((q) => q.id), ['q-1', 'q-2'])
    assert.deepEqual(merged.actors, ['Assuré', 'Expert'])
  })

  it('saveDb détecte une révision concurrente et fusionne automatiquement', () => {
    const d1 = createDossier('Dossier 1')
    const r1 = saveDb({ ...emptyDb(), activeId: d1.id, dossiers: [d1] }, 0)
    assert.equal(r1.ok, true)
    assert.equal(r1.rev, 1)
    assert.equal(r1.merged, false)

    // Un autre onglet ajoute Dossier 2 sur rev 1 → rev 2
    const d2 = createDossier('Dossier 2')
    const r2 = saveDb({ ...emptyDb(), activeId: d2.id, dossiers: [d1, d2] }, 1)
    assert.equal(r2.rev, 2)

    // Premier onglet encore à knownRev = 1 ajoute Dossier 3 → fusionne avec rev 2
    const d3 = createDossier('Dossier 3')
    const r3 = saveDb({ ...emptyDb(), activeId: d3.id, dossiers: [d1, d3] }, 1)
    assert.equal(r3.ok, true)
    assert.equal(r3.merged, true)
    assert.equal(r3.rev, 3)
    assert.deepEqual(r3.db.dossiers.map((d) => d.name).sort(), ['Dossier 1', 'Dossier 2', 'Dossier 3'])
  })

  it('saveDb réduit les sauvegardes automatiques quand le stockage est plein, puis enregistre', async () => {
    const big = 'x'.repeat(4000)
    const backups = JSON.stringify(
      Array.from({ length: 8 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 8 - i)).toISOString(), label: '', json: big }))
    )
    // Quota simulé : 20 000 caractères au total dans IndexedDB
    env.useBackend(createMemoryBackend({ [BACKUPS_KEY]: backups, [MIGRATION_KEY]: '{}' }, { quota: 20000 }))
    const d = createDossier('Gros dossier')
    d.steps.push(createStep({ fact: 'y'.repeat(6000) }))
    const result = saveDb({ ...emptyDb(), activeId: d.id, dossiers: [d] }, 0)
    assert.equal(result.ok, true)
    assert.deepEqual(await result.written, { backupsTrimmed: true })
    assert.ok(listBackups().length < 8)
    assert.ok(env.backend.data.get(DB_KEY).includes('Gros dossier'))
  })

  it('saveDb signale « stockage saturé » si la base seule dépasse le quota', async () => {
    env.useBackend(createMemoryBackend({ [MIGRATION_KEY]: '{}' }, { quota: 100 }))
    const d = createDossier('Trop gros')
    d.steps.push(createStep({ fact: 'z'.repeat(500) }))
    const result = saveDb({ ...emptyDb(), activeId: d.id, dossiers: [d] }, 0)
    await assert.rejects(result.written, /stockage du navigateur saturé/)
    assert.ok(readRawDb().includes('Trop gros'), 'la copie mémoire garde la saisie')
  })

  it('clearBackups vide l’anneau de sauvegardes', async () => {
    rotateBackup('{"dossiers":[]}', { force: true })
    assert.equal(listBackups().length, 1)
    assert.equal(await clearBackups(), true)
    assert.equal(listBackups().length, 0)
    assert.equal(await clearBackups(), false)
  })

  it('loadDb met un contenu illisible de côté sans jamais l’effacer', async () => {
    env.useBackend(createMemoryBackend({ [DB_KEY]: '{json cassé', [MIGRATION_KEY]: '{}' }))
    const { db, preserved } = loadDb()
    assert.ok(preserved && preserved.startsWith(CORRUPT_PREFIX))
    await flushStorage()
    assert.equal(env.backend.data.get(preserved), '{json cassé')
    assert.equal(db.dossiers.length, 0)
    const list = listPreserved()
    assert.equal(list.length, 1)
    assert.equal(readPreserved(list[0]), '{json cassé')
  })

  it('écriture concurrente d’un autre onglet : fusion dans la transaction, rien n’est écrasé', async () => {
    const d1 = createDossier('Onglet 1')
    await saveDb({ ...emptyDb(), activeId: d1.id, dossiers: [d1] }, 0).written
    // L'autre onglet écrit la révision 2 sans que celui-ci en soit encore informé
    const d2 = createDossier('Onglet 2')
    env.backend.data.set(DB_KEY, JSON.stringify({ version: 1, rev: 2, activeId: d2.id, dossiers: [d1, d2], trash: [], actors: [], categories: [] }))
    const d3 = createDossier('Onglet 1 bis')
    const result = saveDb({ ...emptyDb(), activeId: d3.id, dossiers: [d1, d3] }, 1)
    assert.equal(result.rev, 2)
    await result.written
    const stored = JSON.parse(env.backend.data.get(DB_KEY))
    assert.equal(stored.rev, 3)
    assert.deepEqual(stored.dossiers.map((d) => d.name).sort(), ['Onglet 1', 'Onglet 1 bis', 'Onglet 2'])
    assert.equal(readRawDb(), env.backend.data.get(DB_KEY), 'la mémoire s’aligne sur la fusion')
  })
})

describe('passage du localStorage à IndexedDB', () => {
  const legacyDb = JSON.stringify({ version: 1, rev: 41, savedAt: '2026-11-29T10:00:00.000Z', activeId: 'dos-a', dossiers: [{ id: 'dos-a', name: 'Sinistre', steps: [] }], trash: [] })
  const legacyBackups = JSON.stringify([{ at: '2026-11-28T09:00:00.000Z', label: 'avant import', json: legacyDb }])
  const seedLegacy = () => {
    localStorage.setItem(DB_KEY, legacyDb)
    localStorage.setItem(BACKUPS_KEY, legacyBackups)
    localStorage.setItem(PREFS_KEY, JSON.stringify({ theme: 'dark', syncToken: 'tok' }))
    localStorage.setItem(`${CORRUPT_PREFIX}1700000000000`, '{ancien illisible')
  }
  const snapshot = () => JSON.stringify([...env.storage].sort())

  it('recopie la base et les préférences au premier lancement, sans modifier le localStorage', async () => {
    seedLegacy()
    const before = snapshot()
    env.useBackend(createMemoryBackend())
    assert.equal(readRawDb(), legacyDb)
    assert.equal(loadPrefs().theme, 'dark')
    await flushStorage()
    assert.equal(env.backend.data.get(DB_KEY), legacyDb)
    assert.ok(env.backend.data.has(MIGRATION_KEY))

    // On travaille ensuite normalement : le localStorage n'est jamais touché
    const loaded = loadDb().db
    const d = createDossier('Nouveau')
    await saveDb({ ...loaded, dossiers: [...loaded.dossiers, d] }, loaded.rev).written
    rotateBackup(readRawDb(), { force: true })
    savePrefs({ ...loadPrefs(), theme: 'light' })
    await clearBackups()
    await flushStorage()
    assert.equal(snapshot(), before)
    assert.equal(JSON.parse(env.backend.data.get(DB_KEY)).rev, 42)
  })

  it('ne recopie plus une fois la migration faite', () => {
    seedLegacy()
    env.useBackend(createMemoryBackend({ [MIGRATION_KEY]: '{}', [DB_KEY]: JSON.stringify({ version: 1, rev: 3, dossiers: [] }) }))
    assert.equal(JSON.parse(readRawDb()).rev, 3)
  })

  it('expose l’archive de l’ancien stockage en lecture seule', () => {
    seedLegacy()
    env.useBackend(createMemoryBackend({ [MIGRATION_KEY]: '{}' }))
    const archive = listLegacyBackups()
    assert.equal(archive.length, 2)
    assert.equal(archive[0].json, legacyDb)
    assert.equal(archive[0].at, '2026-11-29T10:00:00.000Z')
    assert.equal(archive[1].label, 'avant import')
    assert.ok(archive.every((b) => b.legacy))
    const preserved = listPreserved()
    assert.equal(preserved.length, 1)
    assert.equal(preserved[0].legacy, true)
    assert.equal(readPreserved(preserved[0]), '{ancien illisible')
  })

  it('sans IndexedDB : la base de l’ancien stockage s’affiche, et l’enregistrement échoue clairement', async () => {
    seedLegacy()
    const before = snapshot()
    env.useBackend(null)
    assert.equal(readRawDb(), legacyDb)
    const loaded = loadDb().db
    await assert.rejects(saveDb(loaded, loaded.rev).written, /IndexedDB indisponible/)
    assert.equal(snapshot(), before)
  })
})
