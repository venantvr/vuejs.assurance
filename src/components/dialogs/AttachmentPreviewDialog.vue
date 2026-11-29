<script setup>
/**
 * Fenêtre d'aperçu d'une pièce jointe.
 *
 * Pour un lien Google Drive :
 * - Si un jeton Drive lecture seule est actif, lit les métadonnées puis charge
 *   directement le fichier via l'API Drive pour l'interpréter nativement dans le
 *   navigateur (image avec zoom/rotation, PDF, vidéo, audio, tableau CSV, JSON,
 *   courriel .eml, texte/Markdown, ou export PDF pour Docs/Sheets/Slides).
 * - Pour les formats bureautiques (.docx, .xlsx, .heic…), les très gros médias,
 *   ou sans jeton Drive actif, affiche le lecteur intégrable Google Drive
 *   (`/preview`), avec connexion en un clic si un client ID est configuré.
 * Pour un lien direct hors Drive (image/PDF/vidéo/audio), affichage natif avec
 * repli vers l'ouverture dans un nouvel onglet.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useUiStore } from '@/stores/ui.js'
import { copyToClipboard, downloadFile, formatDateFR } from '@/lib/format.js'
import {
  checkDriveTokenReadonly,
  driveDownloadLink,
  driveIdFromUrl,
  drivePreviewLink,
  fetchDriveFile,
  fetchDriveMetadata,
  fetchDrivePublicProxy,
  requestDriveToken
} from '@/lib/gdrive.js'
import {
  canRenderBlobNatively,
  decodeHtmlBlob,
  formatFileSize,
  mimeLabelFor,
  parseCsv,
  parseEml,
  prepareHtmlForPreview,
  previewKindFor
} from '@/lib/preview.js'

const ui = useUiStore()
const { previewItem } = storeToRefs(ui)

const phase = ref('loading') // loading | native | drive-embed | direct | external | error
const kind = ref('other')
const meta = ref(null)
const notice = ref('')
const errorMsg = ref('')
const blobUrl = ref('')
const rawBlob = ref(null)
const exportedPdf = ref(false)
const effectiveMime = ref('')
const textContent = ref('')
const htmlDoc = ref('')
const formattedJson = ref('')
const csvData = ref(null)
const emlData = ref(null)
const showRaw = ref(false)
const zoom = ref(1)
const rotation = ref(0)
const forceDriveEmbed = ref(false)
const connectingDrive = ref(false)
const mediaLoadFailed = ref(false)
const isPrivateDriveFile = ref(false)

let abortCtrl = null
let loadSeq = 0

const att = computed(() => previewItem.value?.attachment || null)
const step = computed(() => previewItem.value?.step || null)
const list = computed(() => previewItem.value?.list || [])
const currentIndex = computed(() => previewItem.value?.index || 0)
const hasNav = computed(() => list.value.length > 1)

const url = computed(() => att.value?.url || '')
const driveId = computed(() => driveIdFromUrl(url.value))
const driveEmbedUrl = computed(() => drivePreviewLink(url.value))
const externalDownloadUrl = computed(() =>
  meta.value?.webContentLink || att.value?.downloadUrl || driveDownloadLink(url.value) || ''
)

const displayTitle = computed(() => att.value?.name?.trim() || meta.value?.name || 'Pièce jointe')
const displayCode = computed(() => att.value?.code?.trim() || '')

const subtitleParts = computed(() => {
  const parts = []
  if (step.value?.date) parts.push(formatDateFR(step.value.date))
  const typeLabel = mimeLabelFor(
    exportedPdf.value ? (meta.value?.mimeType || '') : (effectiveMime.value || meta.value?.mimeType || ''),
    kind.value,
    exportedPdf.value
  )
  if (typeLabel) parts.push(typeLabel)
  const sizeStr = formatFileSize(meta.value?.size || rawBlob.value?.size)
  if (sizeStr) parts.push(sizeStr)
  return parts.join(' · ')
})

const canToggleMode = computed(() =>
  Boolean(driveId.value && !isPrivateDriveFile.value && (phase.value === 'native' || forceDriveEmbed.value))
)
const isTextKind = computed(() => ['text', 'json', 'csv', 'eml', 'markdown', 'html'].includes(kind.value))

function cleanupBlob () {
  if (blobUrl.value) {
    URL.revokeObjectURL(blobUrl.value)
    blobUrl.value = ''
  }
  rawBlob.value = null
}

function abortCurrent () {
  if (abortCtrl) {
    abortCtrl.abort()
    abortCtrl = null
  }
}

function resetState () {
  abortCurrent()
  cleanupBlob()
  meta.value = null
  notice.value = ''
  errorMsg.value = ''
  exportedPdf.value = false
  effectiveMime.value = ''
  textContent.value = ''
  htmlDoc.value = ''
  formattedJson.value = ''
  csvData.value = null
  emlData.value = null
  showRaw.value = false
  zoom.value = 1
  rotation.value = 0
  mediaLoadFailed.value = false
  isPrivateDriveFile.value = false
}

async function renderBlobResult (seq, fileRes, fallbackName, targetUrl) {
  rawBlob.value = fileRes.blob
  exportedPdf.value = Boolean(fileRes.exported)
  effectiveMime.value = fileRes.mimeType
  const finalKind = previewKindFor(fileRes.mimeType, fileRes.name || fallbackName, targetUrl)
  kind.value = finalKind

  if (!canRenderBlobNatively(finalKind, fileRes.size || fileRes.blob?.size || 0)) {
    notice.value = finalKind === 'office'
      ? 'Format bureautique ou spécifique affiché via le lecteur Google Drive.'
      : 'Ce format est affiché via le lecteur Google Drive.'
    phase.value = 'drive-embed'
    return
  }

  if (finalKind === 'html') {
    const raw = await decodeHtmlBlob(fileRes.blob)
    if (seq !== loadSeq) return
    textContent.value = raw
    htmlDoc.value = prepareHtmlForPreview(raw)
    phase.value = 'native'
    return
  }

  if (['text', 'json', 'csv', 'eml', 'markdown'].includes(finalKind)) {
    const raw = await fileRes.blob.text()
    if (seq !== loadSeq) return
    textContent.value = raw
    if (finalKind === 'json') {
      try { formattedJson.value = JSON.stringify(JSON.parse(raw), null, 2) } catch { formattedJson.value = raw }
    } else if (finalKind === 'csv') {
      csvData.value = parseCsv(raw)
    } else if (finalKind === 'eml') {
      emlData.value = parseEml(raw)
    }
    phase.value = 'native'
    return
  }

  const blobForUrl = (finalKind === 'pdf' && fileRes.blob.type !== 'application/pdf')
    ? new Blob([fileRes.blob], { type: 'application/pdf' })
    : fileRes.blob
  blobUrl.value = URL.createObjectURL(blobForUrl)
  phase.value = 'native'
}

async function loadCurrent () {
  const item = previewItem.value
  if (!item?.attachment?.url) return
  const seq = ++loadSeq
  resetState()

  const targetUrl = item.attachment.url
  const id = driveIdFromUrl(targetUrl)

  // 1. Lien hors Google Drive
  if (!id) {
    kind.value = previewKindFor('', item.attachment.name, targetUrl)
    if (['image', 'pdf', 'video', 'audio'].includes(kind.value)) {
      phase.value = 'direct'
    } else {
      phase.value = 'external'
    }
    return
  }

  // 2. Mode lecteur Google Drive demandé manuellement
  if (forceDriveEmbed.value) {
    kind.value = previewKindFor('', item.attachment.name, targetUrl)
    phase.value = 'drive-embed'
    return
  }

  phase.value = 'loading'
  abortCtrl = new AbortController()
  const { signal } = abortCtrl

  // 3. Si le propriétaire a un jeton Drive actif, lecture directe par l'API Drive (gère privé + public)
  if (!ui.driveTokenStale) {
    const metaRes = await fetchDriveMetadata(ui.driveToken, id, { signal })
    if (seq !== loadSeq || metaRes.aborted) return

    if (metaRes.ok) {
      meta.value = metaRes
      const detectedKind = previewKindFor(metaRes.mimeType, metaRes.name || item.attachment.name, targetUrl)
      kind.value = detectedKind
      if (!canRenderBlobNatively(detectedKind, metaRes.size)) {
        notice.value = detectedKind === 'office'
          ? 'Format bureautique ou spécifique affiché via le lecteur Google Drive.'
          : (metaRes.size > 80 * 1024 * 1024
              ? 'Fichier volumineux lu en streaming via le lecteur Google Drive.'
              : 'Ce format est affiché via le lecteur Google Drive.')
        phase.value = 'drive-embed'
        return
      }
      const fileRes = await fetchDriveFile(ui.driveToken, id, { signal, meta: metaRes })
      if (seq !== loadSeq || fileRes.aborted) return
      if (fileRes.ok) {
        await renderBlobResult(seq, fileRes, item.attachment.name, targetUrl)
        return
      }
      if (fileRes.status === 401) ui.setDriveToken('')
    } else if (metaRes.status === 401) {
      ui.setDriveToken('')
    }
  }

  // 4. Lecture sans compte Google via /api/drive-proxy (fichiers Drive partagés par lien)
  const proxyRes = await fetchDrivePublicProxy(targetUrl, { signal })
  if (seq !== loadSeq || proxyRes.aborted) return

  if (proxyRes.ok) {
    meta.value = { name: proxyRes.name, mimeType: proxyRes.mimeType, size: proxyRes.size }
    await renderBlobResult(seq, proxyRes, item.attachment.name, targetUrl)
    return
  }

  // 5. Repli si le fichier est privé, introuvable ou hors serveur web (file://)
  kind.value = previewKindFor('', item.attachment.name, targetUrl)
  if (proxyRes.code === 'PRIVATE') {
    isPrivateDriveFile.value = true
    const msg = 'Ce fichier Google Drive est en accès restreint (privé). Partagez-le en « Tous les utilisateurs disposant du lien — Lecteur » pour l’afficher sans compte Google.'
    if (kind.value === 'html') {
      errorMsg.value = msg
      phase.value = 'external'
    } else {
      notice.value = msg
      phase.value = 'drive-embed'
    }
    return
  }
  if (proxyRes.code === 'NOT_FOUND') {
    errorMsg.value = proxyRes.error
    phase.value = 'external'
    return
  }
  if (proxyRes.code === 'TOO_LARGE') {
    notice.value = `${proxyRes.error} — affichage via le lecteur Google Drive.`
  }
  phase.value = 'drive-embed'
}

watch(previewItem, () => {
  forceDriveEmbed.value = false
  loadCurrent()
}, { immediate: true })

function toggleMode () {
  forceDriveEmbed.value = phase.value === 'native'
  loadCurrent()
}

async function connectDriveDirect () {
  if (!ui.driveClientId) {
    ui.toast('Configurez votre Client ID OAuth dans « Chercher sur Drive » ▸ ⚙', { type: 'error' })
    return
  }
  connectingDrive.value = true
  const res = await requestDriveToken(ui.driveClientId)
  if (!res.ok) {
    connectingDrive.value = false
    ui.toast(res.error, { type: 'error' })
    return
  }
  const check = await checkDriveTokenReadonly(res.token)
  connectingDrive.value = false
  if (!check.ok) {
    ui.toast(check.error, { type: 'error' })
    return
  }
  ui.setDriveToken(res.token, res.expiresIn)
  forceDriveEmbed.value = false
  loadCurrent()
}

function downloadLocal () {
  if (!rawBlob.value) return
  let filename = meta.value?.name || att.value?.name || 'piece'
  if (exportedPdf.value && !/\.pdf$/i.test(filename)) filename += '.pdf'
  downloadFile(filename, rawBlob.value, effectiveMime.value || rawBlob.value.type)
}

async function copyText () {
  const value = kind.value === 'json' ? (formattedJson.value || textContent.value) : textContent.value
  const ok = await copyToClipboard(value)
  ui.toast(ok ? 'Contenu copié' : 'Copie impossible', { type: ok ? 'info' : 'error' })
}

function zoomIn () { zoom.value = Math.min(4, +(zoom.value + 0.25).toFixed(2)) }
function zoomOut () { zoom.value = Math.max(0.25, +(zoom.value - 0.25).toFixed(2)) }
function resetView () { zoom.value = 1; rotation.value = 0 }
function rotateRight () { rotation.value = (rotation.value + 90) % 360 }

function onKeydown (event) {
  if (!previewItem.value) return
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === 'ArrowLeft' && hasNav.value) {
    event.preventDefault()
    ui.navigatePreview(-1)
  } else if (event.key === 'ArrowRight' && hasNav.value) {
    event.preventDefault()
    ui.navigatePreview(1)
  } else if (kind.value === 'image' && (phase.value === 'native' || phase.value === 'direct')) {
    if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomIn() }
    else if (event.key === '-') { event.preventDefault(); zoomOut() }
    else if (event.key === '0') { event.preventDefault(); resetView() }
    else if (event.key === 'r' || event.key === 'R') { event.preventDefault(); rotateRight() }
  }
}

onMounted(() => document.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  abortCurrent()
  cleanupBlob()
})
</script>

<template>
  <div v-if="att" class="scrim preview-scrim no-print" @click.self="ui.closePreview()">
    <div class="modal preview-modal" role="dialog" aria-modal="true" :aria-label="`Aperçu : ${displayTitle}`">
      <header class="dlg-head preview-head">
        <span v-if="displayCode" class="badge badge-ECHEANCE nowrap">{{ displayCode }}</span>
        <div class="title-col">
          <h3 class="ellipsis" :title="displayTitle">{{ displayTitle }}</h3>
          <span v-if="subtitleParts" class="muted xsmall ellipsis">{{ subtitleParts }}</span>
        </div>

        <div v-if="hasNav" class="nav-group">
          <button class="btn btn-sm btn-ghost" title="Pièce précédente (←)" aria-label="Pièce précédente" @click="ui.navigatePreview(-1)">←</button>
          <span class="xsmall muted nowrap">{{ currentIndex + 1 }} / {{ list.length }}</span>
          <button class="btn btn-sm btn-ghost" title="Pièce suivante (→)" aria-label="Pièce suivante" @click="ui.navigatePreview(1)">→</button>
        </div>

        <button
          v-if="canToggleMode"
          class="btn btn-sm"
          :title="phase === 'native' ? 'Basculer vers le lecteur Google Drive' : 'Basculer vers l\'aperçu natif direct'"
          @click="toggleMode"
        >{{ phase === 'native' ? 'Lecteur Drive' : 'Aperçu natif' }}</button>

        <button
          v-if="rawBlob"
          class="btn btn-sm"
          title="Télécharger le fichier"
          @click="downloadLocal"
        >⬇<span class="hide-sm"> Télécharger</span></button>
        <a
          v-else-if="externalDownloadUrl"
          class="btn btn-sm link-as-btn"
          :href="externalDownloadUrl"
          target="_blank"
          rel="noopener noreferrer"
          title="Télécharger la pièce"
        >⬇<span class="hide-sm"> Télécharger</span></a>

        <a
          class="btn btn-sm link-as-btn"
          :href="url"
          target="_blank"
          rel="noopener noreferrer"
          :title="driveId ? 'Ouvrir dans Google Drive' : 'Ouvrir dans un nouvel onglet'"
        >↗<span class="hide-sm"> {{ driveId ? 'Drive' : 'Ouvrir' }}</span></a>

        <button class="btn btn-ghost btn-icon" title="Fermer (Échap)" aria-label="Fermer" @click="ui.closePreview()">✕</button>
      </header>

      <!-- Barre d'outils contextuelle (images, texte, ou bascule Drive) -->
      <div v-if="(phase === 'native' || phase === 'direct') && kind === 'image' && !mediaLoadFailed" class="preview-bar">
        <button class="btn btn-sm" title="Zoom arrière (-)" @click="zoomOut">−</button>
        <span class="xsmall muted nowrap">{{ Math.round(zoom * 100) }} %</span>
        <button class="btn btn-sm" title="Zoom avant (+)" @click="zoomIn">＋</button>
        <button class="btn btn-sm" title="Pivoter de 90° (R)" @click="rotateRight">↻ 90°</button>
        <button v-if="zoom !== 1 || rotation !== 0" class="btn btn-sm btn-ghost" title="Réinitialiser (0)" @click="resetView">Réinitialiser</button>
      </div>

      <div v-else-if="phase === 'native' && isTextKind" class="preview-bar">
        <button
          v-if="kind === 'html' || kind === 'csv' || kind === 'eml'"
          class="btn btn-sm"
          @click="showRaw = !showRaw"
        >{{ showRaw ? 'Vue interprétée' : (kind === 'html' ? 'Code source' : 'Texte brut') }}</button>
        <button class="btn btn-sm" @click="copyText">⧉ {{ kind === 'html' ? 'Copier le HTML' : 'Copier le texte' }}</button>
        <span v-if="kind === 'html' && !showRaw" class="xsmall muted">Rendu isolé (scripts désactivés)</span>
        <span v-if="kind === 'csv' && csvData" class="xsmall muted">
          {{ csvData.rows.length }} ligne(s){{ csvData.truncated ? ' (tronqué à 500)' : '' }}
        </span>
      </div>

      <div v-else-if="phase === 'drive-embed' && notice" class="preview-bar preview-bar-info">
        <span class="xsmall muted grow">{{ notice }}</span>
        <button
          v-if="isPrivateDriveFile && ui.driveTokenStale && ui.driveClientId"
          class="btn btn-sm btn-primary"
          :disabled="connectingDrive"
          @click="connectDriveDirect"
        >{{ connectingDrive ? 'Connexion…' : '🔐 Connecter mon Drive' }}</button>
      </div>

      <!-- Corps d'affichage -->
      <div class="preview-body" :class="{ 'is-canvas': kind === 'image' || kind === 'video', 'is-frame': phase === 'drive-embed' || (kind === 'pdf' && (phase === 'native' || phase === 'direct')) || (phase === 'native' && kind === 'html' && !showRaw) }">
        <!-- Chargement -->
        <div v-if="phase === 'loading'" class="preview-state">
          <div class="spinner" aria-hidden="true" />
          <p class="small muted">Chargement du fichier depuis Google Drive…</p>
        </div>

        <!-- Lecteur Google Drive intégrable -->
        <iframe
          v-else-if="phase === 'drive-embed' && driveEmbedUrl"
          :src="driveEmbedUrl"
          class="preview-frame"
          :title="displayTitle"
          allow="autoplay; fullscreen"
          allowfullscreen
        />

        <!-- Image (native blob ou URL directe) -->
        <div v-else-if="(phase === 'native' || phase === 'direct') && kind === 'image' && !mediaLoadFailed" class="image-stage">
          <img
            :src="phase === 'native' ? blobUrl : url"
            :alt="displayTitle"
            class="preview-img"
            :style="{ transform: `scale(${zoom}) rotate(${rotation}deg)` }"
            @click="zoom = zoom === 1 ? 1.75 : 1"
            @error="mediaLoadFailed = true"
          >
        </div>

        <!-- PDF (native blob ou URL directe) -->
        <iframe
          v-else-if="(phase === 'native' || phase === 'direct') && kind === 'pdf'"
          :src="phase === 'native' ? blobUrl : url"
          class="preview-frame"
          :title="displayTitle"
        />

        <!-- Vidéo -->
        <div v-else-if="(phase === 'native' || phase === 'direct') && kind === 'video' && !mediaLoadFailed" class="media-stage">
          <video
            :src="phase === 'native' ? blobUrl : url"
            class="preview-video"
            controls
            playsinline
            @error="mediaLoadFailed = true"
          />
        </div>

        <!-- Audio -->
        <div v-else-if="(phase === 'native' || phase === 'direct') && kind === 'audio' && !mediaLoadFailed" class="preview-state">
          <div class="audio-ico">🔊</div>
          <b>{{ displayTitle }}</b>
          <audio
            :src="phase === 'native' ? blobUrl : url"
            controls
            class="preview-audio"
            @error="mediaLoadFailed = true"
          />
        </div>

        <!-- Page HTML rendue dans une iframe isolée (sans script ni accès à l'app) -->
        <iframe
          v-else-if="phase === 'native' && kind === 'html' && !showRaw"
          :srcdoc="htmlDoc"
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          referrerpolicy="no-referrer"
          class="preview-frame"
          :title="displayTitle"
        />

        <!-- CSV interprété en tableau -->
        <div v-else-if="phase === 'native' && kind === 'csv' && !showRaw && csvData && csvData.headers.length" class="csv-wrap">
          <table class="csv-table">
            <thead>
              <tr>
                <th v-for="(h, hi) in csvData.headers" :key="hi">{{ h }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(r, ri) in csvData.rows" :key="ri">
                <td v-for="(cell, ci) in r" :key="ci">{{ cell }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Courriel .eml interprété -->
        <div v-else-if="phase === 'native' && kind === 'eml' && !showRaw && emlData" class="eml-wrap">
          <dl class="eml-headers">
            <template v-if="emlData.subject"><dt>Objet</dt><dd><b>{{ emlData.subject }}</b></dd></template>
            <template v-if="emlData.from"><dt>De</dt><dd>{{ emlData.from }}</dd></template>
            <template v-if="emlData.to"><dt>À</dt><dd>{{ emlData.to }}</dd></template>
            <template v-if="emlData.cc"><dt>Cc</dt><dd>{{ emlData.cc }}</dd></template>
            <template v-if="emlData.date"><dt>Date</dt><dd>{{ emlData.date }}</dd></template>
          </dl>
          <iframe
            v-if="emlData.html"
            :srcdoc="emlData.html"
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            referrerpolicy="no-referrer"
            class="eml-frame"
            :title="emlData.subject || displayTitle"
          />
          <pre v-else class="text-view eml-body">{{ emlData.body || '(Corps de message vide)' }}</pre>
        </div>

        <!-- Texte / JSON / Markdown / brut -->
        <div v-else-if="phase === 'native' && isTextKind" class="text-wrap">
          <pre class="text-view">{{ kind === 'json' && !showRaw ? formattedJson : textContent }}</pre>
        </div>

        <!-- Repli externe ou média illisible -->
        <div v-else class="preview-state">
          <b>{{ mediaLoadFailed ? 'Impossible de charger cet aperçu directement' : 'Aperçu intégré non disponible pour ce lien' }}</b>
          <p v-if="errorMsg" class="small muted fallback-url">{{ errorMsg }}</p>
          <p class="xsmall muted fallback-url mono">{{ url }}</p>
          <div class="row">
            <button
              v-if="isPrivateDriveFile && ui.driveTokenStale && ui.driveClientId"
              class="btn btn-primary"
              :disabled="connectingDrive"
              @click="connectDriveDirect"
            >{{ connectingDrive ? 'Connexion…' : '🔐 Connecter mon Drive' }}</button>
            <a
              class="btn link-as-btn"
              :class="{ 'btn-primary': !(isPrivateDriveFile && ui.driveTokenStale && ui.driveClientId) }"
              :href="url"
              target="_blank"
              rel="noopener noreferrer"
            >↗ Ouvrir dans un nouvel onglet</a>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.preview-scrim { z-index: 70; padding: 14px; }
.preview-modal {
  width: min(1060px, 100%);
  height: min(88vh, 860px);
  max-height: 92vh;
}
.preview-head { gap: 8px; flex-wrap: nowrap; }
.title-col { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.title-col h3 { line-height: 1.2; }
.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav-group { display: inline-flex; align-items: center; gap: 2px; border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 1px 4px; background: var(--surface-2); }
.link-as-btn { text-decoration: none; }

.preview-bar {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 7px 16px; border-bottom: 1px solid var(--border);
  background: var(--surface-2);
}
.preview-bar-info { background: var(--blue-soft); }

.preview-body {
  flex: 1 1 auto; min-height: 0; overflow: auto;
  display: flex; flex-direction: column;
  background: var(--bg);
}
.preview-body.is-frame { overflow: hidden; }
.preview-body.is-canvas { background: #0f172a; }

.preview-frame {
  width: 100%; height: 100%; border: 0; flex: 1 1 auto;
  background: #fff;
}

.image-stage {
  flex: 1 1 auto; min-height: 0; overflow: auto;
  display: grid; place-items: center; padding: 16px;
}
.preview-img {
  max-width: 100%; max-height: 100%; object-fit: contain;
  border-radius: 6px; cursor: zoom-in;
  transition: transform .15s ease-out;
  box-shadow: 0 10px 30px rgba(0, 0, 0, .45);
}

.media-stage {
  flex: 1 1 auto; display: grid; place-items: center; padding: 16px; min-height: 0;
}
.preview-video { max-width: 100%; max-height: 100%; border-radius: 8px; background: #000; }
.preview-audio { width: min(460px, 90%); margin-top: 6px; }
.audio-ico { font-size: 38px; line-height: 1; }

.preview-state {
  flex: 1 1 auto; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 10px; padding: 28px; text-align: center;
}
.fallback-url { max-width: 560px; word-break: break-all; }

.spinner {
  width: 28px; height: 28px; border-radius: 99px;
  border: 3px solid var(--border); border-top-color: var(--brand);
  animation: spin .75s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

.text-wrap { padding: 16px 20px; flex: 1 1 auto; overflow: auto; }
.text-view {
  margin: 0; white-space: pre-wrap; word-break: break-word;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px; line-height: 1.6; color: var(--text);
}

.csv-wrap { flex: 1 1 auto; overflow: auto; }
.csv-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.csv-table thead th { position: sticky; top: 0; z-index: 1; }

.eml-wrap { padding: 16px 20px; display: flex; flex-direction: column; gap: 14px; flex: 1 1 auto; overflow: auto; }
.eml-headers {
  margin: 0; padding: 12px 14px; background: var(--surface);
  border: 1px solid var(--border); border-radius: var(--radius-sm);
  display: grid; grid-template-columns: auto 1fr; gap: 5px 12px; font-size: 12.5px;
}
.eml-headers dt { font-weight: 650; color: var(--text-faint); }
.eml-headers dd { margin: 0; word-break: break-word; }
.eml-body {
  padding: 14px 16px; background: var(--surface);
  border: 1px solid var(--border); border-radius: var(--radius-sm);
  font-family: var(--sans); font-size: 13.5px;
}
.eml-frame {
  flex: 1 1 auto; min-height: 360px; width: 100%;
  border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: #fff;
}

@media (max-width: 640px) {
  .preview-scrim { padding: 0; }
  .preview-modal { height: 94vh; }
  .preview-head { padding: 10px 12px; gap: 6px; }
}
</style>
