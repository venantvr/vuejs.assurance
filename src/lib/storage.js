/**
 * Base locale (IndexedDB, via une copie mémoire synchrone).
 *
 * L'application lit et écrit une copie en mémoire, chargée au démarrage par
 * `initStorage` ; chaque écriture part ensuite dans IndexedDB (voir idb.js).
 * L'ancien stockage (localStorage) n'est plus que lu : recopié une fois au
 * premier lancement, il reste intact et consultable comme archive.
 *
 * Règle d'or : rien n'est jamais écrasé sans filet.
 *  - un contenu illisible est mis de côté (jamais remplacé) ;
 *  - chaque écriture porte un numéro de révision : une écriture concurrente
 *    (autre onglet) est détectée et fusionnée au lieu d'être écrasée ;
 *  - les dossiers supprimés vont dans une corbeille ;
 *  - des sauvegardes tournantes sont conservées à côté de la base.
 */
import { sanitizeCategories, sanitizeDossier } from './model.js'

export const DB_KEY = 'vuejs_assurance_db_v1'
export const PREFS_KEY = 'vuejs_assurance_prefs_v1'
export const BACKUPS_KEY = 'vuejs_assurance_backups_v1'
export const CORRUPT_PREFIX = 'vuejs_assurance_illisible_'

/** Clés historiques reprises au premier lancement (jamais effacées). */
const LEGACY_KEYS = ['chronoassur_db_v2', 'chronoassur_dossier_v1']

const BACKUP_SLOTS = 8
const BACKUP_MIN_INTERVAL = 2 * 60 * 1000 // 2 min entre deux sauvegardes automatiques

/** Marque posée une fois l'ancien stockage (localStorage) recopié dans IndexedDB. */
export const MIGRATION_KEY = 'vuejs_assurance_migration_v1'

/* ------------------------------------------------------------------ magasin */

const memory = new Map()
let backend = null
let unsubscribe = null
let pending = Promise.resolve()
const inflightDb = new Set() // écritures de base en cours (avec leurs reprises sur quota)
const externalListeners = new Set()

const isQuotaError = (error) => error?.name === 'QuotaExceededError' || /quota/i.test(String(error?.message))

/** Lecture seule de l'ancien stockage : rien n'y est jamais écrit ni effacé. */
function readLocal (key) {
  try { return localStorage.getItem(key) } catch { return null }
}

function kvGet (key) {
  return memory.has(key) ? memory.get(key) : null
}

/** Écritures IndexedDB mises en file : elles s'appliquent dans l'ordre. */
function write (fn) {
  const task = backend ? pending.then(fn, fn) : Promise.reject(new Error('stockage IndexedDB indisponible dans ce navigateur'))
  pending = task.catch(() => {})
  return task
}

function kvSet (key, value, options) {
  memory.set(key, value)
  return write(() => backend.put(key, value, options))
}

function kvRemove (key) {
  memory.delete(key)
  return write(() => backend.remove(key))
}

/**
 * Charge le magasin avant le démarrage de l'application. Au premier lancement,
 * la base et les préférences de l'ancien stockage sont recopiées (sans y toucher).
 * Sans `backend` (IndexedDB indisponible), on travaille en mémoire et chaque
 * enregistrement échoue, ce que l'application signale.
 */
export async function initStorage ({ backend: next = null } = {}) {
  unsubscribe?.()
  unsubscribe = null
  externalListeners.clear()
  memory.clear()
  backend = null
  pending = Promise.resolve()
  inflightDb.clear()
  let loadError = null
  if (next) {
    try {
      // Le magasin n'est branché qu'une fois lu en entier : si la lecture échoue,
      // rien n'y sera écrit (sinon un dossier de démonstration écraserait la base).
      const loaded = next.loadAll()
      for (const [key, value] of (typeof loaded?.then === 'function' ? await loaded : loaded)) memory.set(key, value)
      backend = next
      unsubscribe = backend.subscribe(({ key, value }) => {
        if (value === null) memory.delete(key)
        else memory.set(key, value)
        for (const cb of externalListeners) cb(key)
      })
    } catch (error) {
      memory.clear()
      loadError = error
    }
  }
  if (!memory.has(MIGRATION_KEY)) {
    const legacyDb = memory.has(DB_KEY) ? null : readLocal(DB_KEY)
    const legacyPrefs = memory.has(PREFS_KEY) ? null : readLocal(PREFS_KEY)
    if (legacyDb) kvSet(DB_KEY, legacyDb).catch(() => {})
    if (legacyPrefs) kvSet(PREFS_KEY, legacyPrefs).catch(() => {})
    kvSet(MIGRATION_KEY, JSON.stringify({ at: new Date().toISOString(), db: Boolean(legacyDb), prefs: Boolean(legacyPrefs) })).catch(() => {})
  }
  return { persistent: Boolean(backend), error: loadError }
}

/** Promesse résolue quand toutes les écritures en cours sont terminées. */
export async function flushStorage () {
  while (inflightDb.size) await Promise.allSettled([...inflightDb])
  await pending
}

/** Écritures d'un autre onglet (clé modifiée). Retourne de quoi se désabonner. */
export function onExternalChange (cb) {
  externalListeners.add(cb)
  return () => externalListeners.delete(cb)
}

export function emptyDb () {
  return { version: 1, rev: 0, activeId: null, dossiers: [], trash: [], actors: [], categories: [] }
}

/** Liste d'acteurs : chaînes non vides, dédoublonnées, triées. */
export function sanitizeActors (list) {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const name = String(raw || '').trim()
    const key = name.toLowerCase()
    if (name && !seen.has(key)) {
      seen.add(key)
      out.push(name)
    }
  }
  return out.sort((a, b) => a.localeCompare(b, 'fr'))
}

/* ------------------------------------------------------------------ lecture */

function readLegacy () {
  const dossiers = []
  for (const key of LEGACY_KEYS) {
    try {
      const raw = readLocal(key)
      if (!raw) continue
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed?.dossiers)) {
        parsed.dossiers.forEach((d) => dossiers.push(sanitizeDossier(d)))
      } else if (parsed?.steps || parsed?.meta) {
        dossiers.push(sanitizeDossier(parsed, 'Dossier repris (ancienne version)'))
      }
    } catch { /* clé illisible : ignorée, jamais effacée */ }
    if (dossiers.length) break
  }
  return dossiers
}

/** Transforme un JSON déjà analysé en base normalisée. */
export function normalizeDb (parsed) {
  const db = emptyDb()
  if (!parsed || !Array.isArray(parsed.dossiers)) return null
  db.rev = Number.isFinite(parsed.rev) ? parsed.rev : 0
  db.dossiers = parsed.dossiers.map((d) => sanitizeDossier(d))
  db.trash = (Array.isArray(parsed.trash) ? parsed.trash : []).map((d) => {
    const dossier = sanitizeDossier(d)
    dossier.deletedAt = d?.deletedAt || new Date().toISOString()
    return dossier
  })
  db.activeId = parsed.activeId || db.dossiers[0]?.id || null
  db.actors = sanitizeActors(parsed.actors)
  db.categories = sanitizeCategories(parsed.categories)
  return db
}

/**
 * Met un contenu illisible à l'abri sous une clé horodatée. Il ne sera jamais
 * écrasé par la base : on pourra toujours tenter de le récupérer à la main.
 */
function preserveUnreadable (raw) {
  const key = `${CORRUPT_PREFIX}${Date.now()}`
  kvSet(key, raw).catch(() => {})
  return key
}

/** Contenu brut courant (null si absent). */
export function readRawDb () {
  return kvGet(DB_KEY)
}

/** Base stockée telle quelle, ou null si absente / illisible. */
export function readStoredDb () {
  const raw = readRawDb()
  if (!raw) return null
  try { return normalizeDb(JSON.parse(raw)) } catch { return null }
}

/**
 * Charge la base. Retourne aussi `preserved` : clé sous laquelle un contenu
 * illisible a été mis de côté, le cas échéant.
 */
export function loadDb () {
  let db = null
  let preserved = null
  const raw = readRawDb()

  if (raw) {
    try {
      db = normalizeDb(JSON.parse(raw))
    } catch { db = null }
    if (!db) preserved = preserveUnreadable(raw)
  }

  if (!db) db = emptyDb()

  if (!db.dossiers.length && !db.trash.length) {
    const legacy = readLegacy()
    if (legacy.length) {
      db.dossiers = legacy
      db.activeId = legacy[0].id
    }
  }

  if (db.dossiers.length && !db.dossiers.some((d) => d.id === db.activeId)) {
    db.activeId = db.dossiers[0].id
  }
  return { db, preserved }
}

/* ------------------------------------------------------------------ fusion */

const newer = (a, b) => (String(b.updatedAt || '') > String(a.updatedAt || '') ? b : a)

/**
 * Deux versions d'un même dossier : la plus récente fixe le cadre (synthèse,
 * nom, tri…), mais aucune étape, partie ni question présente d'un côté n'est
 * perdue — l'union par identifiant l'emporte sur la suppression. Dans la
 * fenêtre de course entre deux onglets, ressusciter vaut mieux que perdre.
 */
function mergeDossier (a, b) {
  const base = newer(a, b)
  const other = base === a ? b : a
  const merged = { ...base }
  const stepIds = new Set(base.steps.map((s) => s.id))
  merged.steps = [...base.steps, ...other.steps.filter((s) => !stepIds.has(s.id))]
  const partyIds = new Set((base.parties || []).map((p) => p.id))
  merged.parties = [...(base.parties || []), ...(other.parties || []).filter((p) => !partyIds.has(p.id))]
  const qIds = new Set(base.globalQuestions.map((q) => q.id))
  merged.globalQuestions = [...base.globalQuestions, ...other.globalQuestions.filter((q) => !qIds.has(q.id))]
  return merged
}

/**
 * Fusionne deux bases sans rien perdre : un dossier présent d'un seul côté est
 * conservé ; présent des deux côtés, la version la plus récente l'emporte ;
 * acteurs et catégories sont réunis ; une catégorie restaurée d'un côté n'est
 * pas resupprimée par l'autre.
 */
export function mergeDb (stored, local) {
  const out = emptyDb()
  out.activeId = local.activeId || stored.activeId

  const byId = new Map()
  for (const d of [...(stored.dossiers || []), ...(local.dossiers || [])]) {
    byId.set(d.id, byId.has(d.id) ? mergeDossier(byId.get(d.id), d) : d)
  }
  const trashById = new Map()
  for (const d of [...(stored.trash || []), ...(local.trash || [])]) {
    trashById.set(d.id, trashById.has(d.id) ? newer(trashById.get(d.id), d) : d)
  }
  // Un dossier à la fois actif et en corbeille : l'état le plus récent l'emporte,
  // à égalité on le garde actif (jamais perdu).
  for (const [id, trashed] of trashById) {
    if (byId.has(id)) {
      const active = byId.get(id)
      if (String(trashed.deletedAt || '') > String(active.updatedAt || '')) byId.delete(id)
      else trashById.delete(id)
    }
  }
  out.dossiers = [...byId.values()]
  out.trash = [...trashById.values()]
  out.actors = sanitizeActors([...(stored.actors || []), ...(local.actors || [])])

  const cats = new Map()
  for (const c of [...(stored.categories || []), ...(local.categories || [])]) {
    const prev = cats.get(c.key)
    if (!prev) cats.set(c.key, { ...c })
    else cats.set(c.key, { ...prev, ...c, deleted: Boolean(prev.deleted && c.deleted) })
  }
  out.categories = sanitizeCategories([...cats.values()])
  return out
}

/* ----------------------------------------------------------------- écriture */

function serialize (db, rev) {
  return JSON.stringify({
    version: 1,
    rev,
    savedAt: new Date().toISOString(),
    activeId: db.activeId,
    dossiers: db.dossiers,
    trash: db.trash || [],
    actors: db.actors || [],
    categories: db.categories || []
  })
}

/**
 * Écrit la base. `knownRev` est la révision lue au chargement (ou au dernier
 * enregistrement) : si le stockage a avancé entre-temps (autre onglet), la
 * base stockée est fusionnée avec la nôtre avant écriture.
 *
 * La copie mémoire est à jour au retour ; `written` se résout quand IndexedDB
 * l'est aussi (avec { backupsTrimmed }), ou se rejette avec le motif de l'échec.
 *
 * Retourne { ok, rev, merged, db, written }.
 */
export function saveDb (db, knownRev) {
  let toWrite = db
  let merged = false
  let baseRev = knownRev

  const stored = readStoredDb()
  if (stored && Number.isFinite(knownRev) && stored.rev !== knownRev) {
    toWrite = mergeDb(stored, db)
    merged = true
    baseRev = stored.rev
  } else if (stored && !Number.isFinite(knownRev)) {
    baseRev = stored.rev
  }

  const rev = (Number.isFinite(baseRev) ? baseRev : 0) + 1
  const payload = serialize(toWrite, rev)
  memory.set(DB_KEY, payload)
  const written = writeDb(payload)
  inflightDb.add(written)
  written.catch(() => {}).finally(() => inflightDb.delete(written)) // l'appelant traite l'échec
  return { ok: true, rev, merged, db: toWrite, written }
}

/**
 * Dans la transaction d'écriture : si un autre onglet a écrit une révision au
 * moins égale à la nôtre depuis notre lecture, on fusionne au lieu d'écraser.
 */
function resolveDbConflict (storedRaw, nextRaw) {
  if (!storedRaw) return nextRaw
  let stored
  let next
  try {
    stored = JSON.parse(storedRaw)
    next = JSON.parse(nextRaw)
  } catch {
    return nextRaw
  }
  if (!Number.isFinite(stored?.rev) || !Number.isFinite(next?.rev) || stored.rev < next.rev) return nextRaw
  const a = normalizeDb(stored)
  const b = normalizeDb(next)
  if (!a || !b) return nextRaw
  return serialize(mergeDb(a, b), stored.rev + 1)
}

/** La transaction a fusionné avec l'écriture d'un autre onglet : la mémoire s'aligne. */
function adoptWritten (written, payload) {
  if (written === payload || memory.get(DB_KEY) !== payload) return
  memory.set(DB_KEY, written)
  for (const cb of externalListeners) cb(DB_KEY)
}

const saveError = (error) => new Error(isQuotaError(error) ? 'stockage du navigateur saturé' : String(error?.message || error))

/** Écrit la base dans IndexedDB ; en cas de quota, les sauvegardes cèdent la place à la base. */
async function writeDb (payload) {
  const options = { resolveConflict: resolveDbConflict }
  try {
    adoptWritten(await write(() => backend.put(DB_KEY, payload, options)), payload)
    return { backupsTrimmed: false }
  } catch (error) {
    if (!isQuotaError(error)) throw saveError(error)
  }
  for (const keep of [3, 1, 0]) {
    if (!(await trimBackups(keep))) continue
    try {
      adoptWritten(await write(() => backend.put(DB_KEY, payload, options)), payload)
      return { backupsTrimmed: true }
    } catch (error) {
      if (!isQuotaError(error)) throw saveError(error)
    }
  }
  throw new Error('stockage du navigateur saturé')
}

/* --------------------------------------------------------------- sauvegardes */

export function listBackups () {
  try {
    const parsed = JSON.parse(kvGet(BACKUPS_KEY))
    return Array.isArray(parsed) ? parsed.filter((b) => b && b.at && b.json) : []
  } catch {
    return []
  }
}

/**
 * Conserve une copie de la base (JSON brut) dans un anneau de sauvegardes.
 * Sans `force`, deux sauvegardes sont espacées d'au moins deux minutes pour
 * que l'anneau couvre une vraie période et pas les 8 dernières frappes.
 */
export function rotateBackup (rawJson, { force = false, label = '' } = {}) {
  if (!rawJson) return false
  const backups = listBackups()
  const last = backups[0]
  if (!force && last && Date.now() - new Date(last.at).getTime() < BACKUP_MIN_INTERVAL) return false
  if (last && last.json === rawJson) return false
  const next = [{ at: new Date().toISOString(), label, json: rawJson }, ...backups].slice(0, BACKUP_SLOTS)
  // quota : on garde moins d'entrées, puis on renonce (la base passe avant)
  kvSet(BACKUPS_KEY, JSON.stringify(next))
    .catch(() => kvSet(BACKUPS_KEY, JSON.stringify(next.slice(0, 3))))
    .catch(() => kvRemove(BACKUPS_KEY))
    .catch(() => {})
  return true
}

/**
 * Réduit l'anneau de sauvegardes à ses `keep` entrées les plus récentes (0 = le vider).
 * Résout à true si de la place a été libérée. Ne touche jamais l'ancien stockage.
 */
export async function trimBackups (keep = 0) {
  if (keep <= 0) {
    if (!memory.has(BACKUPS_KEY)) return false
    await kvRemove(BACKUPS_KEY).catch(() => {})
    return true
  }
  const backups = listBackups()
  if (backups.length <= keep) return false
  try {
    await kvSet(BACKUPS_KEY, JSON.stringify(backups.slice(0, keep)))
  } catch {
    await kvRemove(BACKUPS_KEY).catch(() => {})
  }
  return true
}

/** Vide l'anneau de sauvegardes automatiques (pas celles de l'ancien stockage). */
export function clearBackups () {
  return trimBackups(0)
}

/**
 * Archive de l'ancien stockage (localStorage), en lecture seule : la base qui s'y
 * trouvait au moment du passage à IndexedDB, puis ses sauvegardes automatiques.
 */
export function listLegacyBackups () {
  const out = []
  const base = readLocal(DB_KEY)
  if (base) {
    let at = ''
    try { at = JSON.parse(base)?.savedAt || '' } catch { /* illisible : listée quand même */ }
    out.push({ at: at || new Date(0).toISOString(), label: 'base de l\'ancien stockage', json: base, legacy: true })
  }
  try {
    const parsed = JSON.parse(readLocal(BACKUPS_KEY))
    if (Array.isArray(parsed)) {
      parsed.filter((b) => b && b.at && b.json).forEach((b) => out.push({ ...b, legacy: true }))
    }
  } catch { /* rien de lisible */ }
  return out
}

/** Contenus illisibles mis de côté (clé + taille), y compris ceux de l'ancien stockage. */
export function listPreserved () {
  const at = (key) => new Date(Number(key.slice(CORRUPT_PREFIX.length))).toISOString()
  const out = []
  for (const [key, value] of memory) {
    if (key.startsWith(CORRUPT_PREFIX)) out.push({ key, at: at(key), size: value.length, legacy: false })
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith(CORRUPT_PREFIX)) {
        out.push({ key, at: at(key), size: (readLocal(key) || '').length, legacy: true })
      }
    }
  } catch { /* ignore */ }
  return out.sort((a, b) => b.at.localeCompare(a.at))
}

/** Contenu d'un élément de `listPreserved`. */
export function readPreserved (entry) {
  return (entry?.legacy ? readLocal(entry.key) : kvGet(entry?.key)) || ''
}

/* ----------------------------------------------------------------- préfs */

export function loadPrefs () {
  try { return JSON.parse(kvGet(PREFS_KEY)) || {} } catch { return {} }
}

export function savePrefs (prefs) {
  kvSet(PREFS_KEY, JSON.stringify(prefs)).catch(() => { /* non bloquant */ })
}
