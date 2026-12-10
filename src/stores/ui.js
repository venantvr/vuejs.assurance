/**
 * Store d'interface : thème, filtres, dialogues, notifications.
 */
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { loadPrefs, savePrefs } from '@/lib/storage.js'

export const useUiStore = defineStore('ui', () => {
  const prefs = loadPrefs()

  const theme = ref(prefs.theme === 'dark' ? 'dark' : 'light')
  const density = ref(prefs.density === 'compact' ? 'compact' : 'cosy')
  // Bandeau d'indicateurs : masqué par défaut, l'essentiel est déjà dans la chronologie
  const showKpis = ref(prefs.showKpis === true)
  /** Écarts de temps entre étapes : affichés par défaut, désactivables. */
  const showGaps = ref(prefs.showGaps !== false)
  /** Sections repliées par défaut : 1 (summary), 2 (capture), 3 (parties), 5 (questions). */
  const DEFAULT_COLLAPSED = { summary: true, capture: true, parties: true, questions: true }
  const collapsedSections = ref({
    ...DEFAULT_COLLAPSED,
    ...(prefs.collapsedSections && typeof prefs.collapsedSections === 'object' ? prefs.collapsedSections : {})
  })
  /** Signature courriel mémorisée localement (jamais exportée dans le dossier). */
  const mailSignature = ref({
    name: typeof prefs.mailSignature?.name === 'string' ? prefs.mailSignature.name : '',
    phone: typeof prefs.mailSignature?.phone === 'string' ? prefs.mailSignature.phone : '',
    email: typeof prefs.mailSignature?.email === 'string' ? prefs.mailSignature.email : ''
  })
  /**
   * Jeton d'accès Google Drive (lecture). Préférence locale du navigateur :
   * jamais inclus dans la base, les exports .json ou le courrier généré.
   */
  const driveToken = ref(typeof prefs.driveToken === 'string' ? prefs.driveToken : '')
  /** Date d'expiration du jeton Drive (ms epoch), 0 si inconnue. */
  const driveTokenExpiresAt = ref(Number(prefs.driveTokenExpiresAt) || 0)
  /**
   * Client ID OAuth (type « Application Web ») pour la connexion Google en un
   * clic. Identifiant public par conception, stocké ici, dans ce navigateur :
   * jamais dans le code, la base, les exports.
   */
  const driveClientId = ref(typeof prefs.driveClientId === 'string' ? prefs.driveClientId : '')
  /** Dossier Drive ouvert par défaut dans le sélecteur (chemin depuis la racine). */
  const driveFolder = ref(typeof prefs.driveFolder === 'string' ? prefs.driveFolder : 'Assurance')
  /** Jeton d'accès à l'API de synchronisation (préférence locale, jamais exportée). */
  const syncToken = ref(typeof prefs.syncToken === 'string' ? prefs.syncToken : '')
  /** Dernière révision serveur connue (gestion des écritures concurrentes). */
  const syncRev = ref(Number.isFinite(prefs.syncRev) ? prefs.syncRev : 0)
  const syncAt = ref(typeof prefs.syncAt === 'string' ? prefs.syncAt : '')
  /**
   * Passphrase de chiffrement, mémorisée dans ce navigateur (préférences locales,
   * jamais exportée ni envoyée) pour que la synchronisation soit automatique.
   * La base en clair est déjà dans le même stockage (IndexedDB) : rien d'exposé en plus.
   */
  const syncPassphrase = ref(typeof prefs.syncPassphrase === 'string' ? prefs.syncPassphrase : '')
  /** Synchronisation automatique active (par défaut dès que jeton + passphrase sont posés). */
  const syncAuto = ref(prefs.syncAuto !== false)
  /** Empreinte de la base lors de la dernière synchronisation réussie. */
  const syncFp = ref(typeof prefs.syncFp === 'string' ? prefs.syncFp : '')
  /** Le réglage de la synchronisation a déjà été proposé sur cet appareil. */
  const syncPrompted = ref(prefs.syncPrompted === true)
  /** État courant : 'off' | 'idle' | 'syncing' | 'offline' | 'error' (non persisté). */
  const syncStatus = ref('off')
  const syncError = ref('')

  // Filtres de la chronologie
  const search = ref('')
  const category = ref('ALL')
  const onlyOpenQuestions = ref(false)
  const onlyWithoutPj = ref(false)
  const channel = ref('ALL')

  // Dialogues
  const dialog = ref(null) // 'presets' | 'new-dossier' | 'help' | 'mail'
  const drawerStep = ref(null)
  const previewItem = ref(null) // { attachment, step, list, index }
  const confirmBox = ref(null)
  const toasts = ref([])

  let toastSeq = 0

  const filtersActive = computed(
    () => Boolean(search.value.trim()) || category.value !== 'ALL' || channel.value !== 'ALL' || onlyOpenQuestions.value || onlyWithoutPj.value
  )

  watch(theme, (value) => {
    document.documentElement.setAttribute('data-theme', value)
    savePrefs({ ...loadPrefs(), theme: value })
  }, { immediate: true })

  watch(density, (value) => {
    document.documentElement.setAttribute('data-density', value)
    savePrefs({ ...loadPrefs(), density: value })
  }, { immediate: true })

  function toggleTheme () {
    theme.value = theme.value === 'dark' ? 'light' : 'dark'
  }

  function toggleGaps () {
    showGaps.value = !showGaps.value
    savePrefs({ ...loadPrefs(), showGaps: showGaps.value })
  }

  function isCollapsed (key) {
    return collapsedSections.value[key] === true
  }

  function setSectionCollapsed (key, value) {
    collapsedSections.value = { ...collapsedSections.value, [key]: Boolean(value) }
    savePrefs({ ...loadPrefs(), collapsedSections: collapsedSections.value })
  }

  function toggleSection (key) {
    setSectionCollapsed(key, !isCollapsed(key))
  }

  function expandSection (key) {
    if (isCollapsed(key)) setSectionCollapsed(key, false)
  }

  function setMailSignature (patch = {}) {
    mailSignature.value = {
      name: String(patch.name ?? mailSignature.value.name ?? '').trim(),
      phone: String(patch.phone ?? mailSignature.value.phone ?? '').trim(),
      email: String(patch.email ?? mailSignature.value.email ?? '').trim()
    }
    savePrefs({ ...loadPrefs(), mailSignature: mailSignature.value })
  }

  function setDriveToken (value, expiresIn = 0) {
    driveToken.value = String(value || '').trim()
    driveTokenExpiresAt.value = driveToken.value && expiresIn ? Date.now() + expiresIn * 1000 : 0
    savePrefs({ ...loadPrefs(), driveToken: driveToken.value, driveTokenExpiresAt: driveTokenExpiresAt.value })
  }

  function setDriveFolder (value) {
    driveFolder.value = String(value || '').trim().replace(/^\/+|\/+$/g, '')
    savePrefs({ ...loadPrefs(), driveFolder: driveFolder.value })
  }

  function setDriveClientId (value) {
    driveClientId.value = String(value || '').trim()
    savePrefs({ ...loadPrefs(), driveClientId: driveClientId.value })
  }

  /** Vrai si le jeton Drive est absent ou connu comme expiré (marge d'une minute). */
  const driveTokenStale = computed(() =>
    !driveToken.value || (driveTokenExpiresAt.value > 0 && Date.now() > driveTokenExpiresAt.value - 60_000)
  )

  function setSyncToken (value) {
    syncToken.value = String(value || '').trim()
    savePrefs({ ...loadPrefs(), syncToken: syncToken.value })
  }

  function setSyncState ({ rev, at, fp } = {}) {
    if (Number.isFinite(rev)) syncRev.value = rev
    if (at !== undefined) syncAt.value = at || ''
    if (typeof fp === 'string') syncFp.value = fp
    savePrefs({ ...loadPrefs(), syncRev: syncRev.value, syncAt: syncAt.value, syncFp: syncFp.value })
  }

  function setSyncPassphrase (value) {
    syncPassphrase.value = String(value || '')
    savePrefs({ ...loadPrefs(), syncPassphrase: syncPassphrase.value })
  }

  function markSyncPrompted () {
    syncPrompted.value = true
    savePrefs({ ...loadPrefs(), syncPrompted: true })
  }

  function setSyncAuto (value) {
    syncAuto.value = Boolean(value)
    savePrefs({ ...loadPrefs(), syncAuto: syncAuto.value })
  }

  function toggleKpis () {
    showKpis.value = !showKpis.value
    savePrefs({ ...loadPrefs(), showKpis: showKpis.value })
  }

  function toggleDensity () {
    density.value = density.value === 'compact' ? 'cosy' : 'compact'
  }

  function resetFilters () {
    search.value = ''
    category.value = 'ALL'
    onlyOpenQuestions.value = false
    onlyWithoutPj.value = false
    channel.value = 'ALL'
  }

  function toast (message, { type = 'info', duration } = {}) {
    const id = ++toastSeq
    toasts.value.push({ id, message, type })
    setTimeout(() => {
      toasts.value = toasts.value.filter((t) => t.id !== id)
    }, duration ?? (type === 'error' ? 6000 : 2800))
    return id
  }

  function dismissToast (id) {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }

  function openDialog (name) { dialog.value = name }
  function closeDialog () { dialog.value = null }

  function openDrawer (step) { drawerStep.value = step }
  function closeDrawer () { drawerStep.value = null }

  function openPreview (attachment, { step = null, list = null, index = 0 } = {}) {
    if (!attachment?.url) return
    const items = Array.isArray(list) && list.length ? list : [{ attachment, step }]
    const safeIndex = Math.max(0, Math.min(index, items.length - 1))
    previewItem.value = {
      attachment: items[safeIndex].attachment,
      step: items[safeIndex].step ?? step,
      list: items,
      index: safeIndex
    }
  }

  function navigatePreview (delta) {
    const cur = previewItem.value
    if (!cur || !cur.list || cur.list.length < 2) return
    const next = (cur.index + delta + cur.list.length) % cur.list.length
    previewItem.value = {
      ...cur,
      index: next,
      attachment: cur.list[next].attachment,
      step: cur.list[next].step ?? cur.step
    }
  }

  function closePreview () { previewItem.value = null }

  function confirm ({ title, message, confirmLabel = 'Confirmer', danger = true, onConfirm }) {
    confirmBox.value = { title, message, confirmLabel, danger, onConfirm }
  }

  function resolveConfirm (accepted) {
    const box = confirmBox.value
    confirmBox.value = null
    if (accepted) box?.onConfirm?.()
  }

  /** Ferme le premier calque ouvert ; indique si quelque chose a été fermé. */
  function closeTopLayer () {
    if (confirmBox.value) { confirmBox.value = null; return true }
    if (previewItem.value) { previewItem.value = null; return true }
    if (dialog.value) { dialog.value = null; return true }
    if (drawerStep.value) { drawerStep.value = null; return true }
    return false
  }

  const hasOverlay = computed(() => Boolean(confirmBox.value || previewItem.value || dialog.value || drawerStep.value))

  return {
    theme,
    density,
    showKpis,
    showGaps,
    collapsedSections,
    isCollapsed,
    toggleSection,
    expandSection,
    mailSignature,
    setMailSignature,
    driveToken,
    driveTokenExpiresAt,
    driveTokenStale,
    driveClientId,
    driveFolder,
    setDriveToken,
    setDriveClientId,
    setDriveFolder,
    syncToken,
    setSyncToken,
    syncRev,
    syncAt,
    setSyncState,
    syncPassphrase,
    setSyncPassphrase,
    syncAuto,
    syncPrompted,
    markSyncPrompted,
    setSyncAuto,
    syncFp,
    syncStatus,
    syncError,
    search,
    category,
    onlyOpenQuestions,
    onlyWithoutPj,
    channel,
    filtersActive,
    dialog,
    drawerStep,
    previewItem,
    confirmBox,
    toasts,
    hasOverlay,
    toggleTheme,
    toggleDensity,
    toggleKpis,
    toggleGaps,
    resetFilters,
    toast,
    dismissToast,
    openDialog,
    closeDialog,
    openDrawer,
    closeDrawer,
    openPreview,
    navigatePreview,
    closePreview,
    confirm,
    resolveConfirm,
    closeTopLayer
  }
})
