<script setup>
/**
 * Fenêtre d'export courriel :
 * - 4 modèles (Synthèse complète, Relance, Point d'étape, Mise en demeure)
 * - Sections activables à la volée + option « étapes filtrées uniquement »
 * - Aperçu HTML fidèle (prêt à coller dans Gmail / Outlook) + vue texte brut éditable
 * - Destinataire suggéré depuis les Parties, objet séparé, signature mémorisée localement
 * - Action directe « Copier & ouvrir Gmail » (copie HTML + ouvre Gmail avec À et Objet)
 */
import { computed, reactive, ref, watch } from 'vue'
import BaseDialog from '../BaseDialog.vue'
import { useDossiersStore } from '@/stores/dossiers.js'
import { useUiStore } from '@/stores/ui.js'
import { useTimeline } from '@/composables/useTimeline.js'
import {
  MAIL_KINDS,
  buildMailData,
  extractPartyEmails,
  gmailComposeUrl,
  mailtoUrl
} from '@/lib/exporters.js'
import { copyRichHtml, copyToClipboard, downloadFile, slugify } from '@/lib/format.js'

const store = useDossiersStore()
const ui = useUiStore()
const { visibleSteps } = useTimeline()

const kind = ref('SYNTHESE')
const view = ref('html') // html | text
const showSignature = ref(false)
const useFiltered = ref(false)

const sections = reactive({
  parties: true,
  timeline: true,
  amounts: true,
  questions: true,
  bordereau: true
})

const partyEmails = computed(() => (store.active ? extractPartyEmails(store.active) : []))
const to = ref(partyEmails.value[0]?.email || '')

const sigName = ref(ui.mailSignature.name)
const sigPhone = ref(ui.mailSignature.phone)
const sigEmail = ref(ui.mailSignature.email)

watch([sigName, sigPhone, sigEmail], ([name, phone, email]) => {
  ui.setMailSignature({ name, phone, email })
})

const mailData = computed(() => {
  if (!store.active) {
    return { subject: '', html: '', text: '', fullText: '', stepsCount: 0, openQuestionsCount: 0, attachmentsCount: 0, total: 0, daysSinceLast: null }
  }
  return buildMailData(store.active, {
    kind: kind.value,
    steps: useFiltered.value && ui.filtersActive ? visibleSteps.value : null,
    sections,
    signature: { name: sigName.value, phone: sigPhone.value, email: sigEmail.value },
    categoryOf: (key) => store.category(key)
  })
})

const subject = ref('')
const editableText = ref('')

watch(() => mailData.value.subject, (v) => { subject.value = v }, { immediate: true })
watch(() => mailData.value.text, (v) => { editableText.value = v }, { immediate: true })

const previewSrcdoc = computed(() =>
  `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>body{margin:18px 22px;background:#fff;color:#0f172a;}</style></head><body>${mailData.value.html}</body></html>`
)

const mailtoHref = computed(() => mailtoUrl({ to: to.value, subject: subject.value, body: editableText.value }))

async function copySubject () {
  const ok = await copyToClipboard(subject.value)
  ui.toast(ok ? 'Objet copié' : 'Copie impossible', { type: ok ? 'info' : 'error' })
}

async function copyBody () {
  const ok = view.value === 'text'
    ? await copyToClipboard(editableText.value)
    : await copyRichHtml(mailData.value.html, editableText.value)
  ui.toast(
    ok
      ? (view.value === 'text' ? 'Texte brut copié' : 'Mail mis en forme copié — faites Ctrl+V dans Gmail ou Outlook')
      : 'Copie impossible',
    { type: ok ? 'info' : 'error' }
  )
  return ok
}

async function copyAndOpenGmail () {
  await copyRichHtml(mailData.value.html, editableText.value)
  const url = gmailComposeUrl({ to: to.value, subject: subject.value })
  window.open(url, '_blank', 'noopener,noreferrer')
  ui.toast('Mail mis en forme copié — faites Ctrl+V dans la fenêtre Gmail', { duration: 4500 })
}

function downloadHtml () {
  const base = slugify(store.active?.meta.ref || store.active?.name || 'dossier')
  downloadFile(`${kind.value.toLowerCase()}_${base}.html`, previewSrcdoc.value, 'text/html')
  ui.toast('Courrier HTML téléchargé')
}

function downloadTxt () {
  const base = slugify(store.active?.meta.ref || store.active?.name || 'dossier')
  downloadFile(`${kind.value.toLowerCase()}_${base}.txt`, `Objet : ${subject.value}\n\n${editableText.value}`, 'text/plain')
  ui.toast('Courrier texte téléchargé')
}
</script>

<template>
  <BaseDialog title="Courrier / mail prêt à envoyer" width="960px" @close="ui.closeDialog()">
    <template #head-actions>
      <div class="kind-tabs">
        <button
          v-for="k in MAIL_KINDS"
          :key="k.key"
          class="btn btn-sm"
          :class="{ 'btn-primary': kind === k.key }"
          @click="kind = k.key"
        >{{ k.label }}</button>
      </div>
    </template>

    <!-- Destinataire & Objet -->
    <div class="mail-meta">
      <div class="meta-row">
        <label class="meta-lbl" for="mail-to">À</label>
        <input
          id="mail-to"
          v-model="to"
          list="mail-party-emails"
          placeholder="Destinataire (ex : sinistres@assureur.fr)"
          autocomplete="off"
        >
        <datalist id="mail-party-emails">
          <option v-for="p in partyEmails" :key="p.email" :value="p.email">{{ p.label }}</option>
        </datalist>
      </div>
      <div v-if="partyEmails.length" class="row email-chips">
        <button
          v-for="p in partyEmails"
          :key="p.email"
          type="button"
          class="chip"
          :class="{ on: to.toLowerCase() === p.email }"
          :title="p.email"
          @click="to = p.email"
        >{{ p.label }}</button>
      </div>
      <div class="meta-row">
        <label class="meta-lbl" for="mail-subject">Objet</label>
        <input id="mail-subject" v-model="subject" placeholder="Objet du message">
        <button class="btn btn-sm" type="button" title="Copier l'objet" @click="copySubject">⧉ Objet</button>
      </div>
    </div>

    <!-- Options & bascule de vue -->
    <div class="opts-bar">
      <label class="opt"><input v-model="sections.timeline" type="checkbox"> Chronologie ({{ mailData.stepsCount }})</label>
      <label class="opt"><input v-model="sections.amounts" type="checkbox"> Montants</label>
      <label class="opt"><input v-model="sections.questions" type="checkbox"> Questions ({{ mailData.openQuestionsCount }})</label>
      <label class="opt"><input v-model="sections.parties" type="checkbox"> Parties</label>
      <label class="opt"><input v-model="sections.bordereau" type="checkbox"> Bordereau PJ ({{ mailData.attachmentsCount }})</label>
      <label v-if="ui.filtersActive" class="opt opt-filter">
        <input v-model="useFiltered" type="checkbox"> Filtre actif uniquement ({{ visibleSteps.length }})
      </label>
      <span class="grow" />
      <button
        type="button"
        class="btn btn-sm"
        :class="{ 'btn-primary': showSignature }"
        title="Renseigner votre signature (mémorisée localement)"
        @click="showSignature = !showSignature"
      >✍ Signature</button>
      <div class="view-toggle">
        <button type="button" class="btn btn-sm" :class="{ 'btn-primary': view === 'html' }" @click="view = 'html'">Aperçu</button>
        <button type="button" class="btn btn-sm" :class="{ 'btn-primary': view === 'text' }" @click="view = 'text'">Texte brut</button>
      </div>
    </div>

    <!-- Signature mémorisée -->
    <div v-if="showSignature" class="sig-bar grid-3">
      <label class="field">
        <span>Nom / prénom</span>
        <input v-model="sigName" placeholder="Ex : Jean Martin">
      </label>
      <label class="field">
        <span>Téléphone</span>
        <input v-model="sigPhone" placeholder="Ex : 06 12 34 56 78">
      </label>
      <label class="field">
        <span>Courriel</span>
        <input v-model="sigEmail" placeholder="Ex : jean.martin@mail.fr">
      </label>
    </div>

    <!-- Aperçu visuel HTML ou Texte brut éditable -->
    <iframe
      v-if="view === 'html'"
      :srcdoc="previewSrcdoc"
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      class="mail-frame"
      title="Aperçu du courriel mis en forme"
    />
    <textarea v-else v-model="editableText" class="mail-out" spellcheck="false" />

    <template #footer>
      <button class="btn btn-primary" type="button" @click="copyAndOpenGmail">✉ Copier &amp; ouvrir Gmail</button>
      <button class="btn" type="button" @click="copyBody">
        {{ view === 'text' ? '⧉ Copier le texte' : '⧉ Copier mis en forme' }}
      </button>
      <a class="btn link-btn" :href="mailtoHref" title="Ouvrir dans votre client mail par défaut">↗ Messagerie</a>
      <span class="grow" />
      <button class="btn btn-sm btn-ghost" type="button" title="Télécharger en HTML" @click="downloadHtml">⬇ .html</button>
      <button class="btn btn-sm btn-ghost" type="button" title="Télécharger en texte brut" @click="downloadTxt">⬇ .txt</button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.kind-tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.mail-meta { display: flex; flex-direction: column; gap: 7px; }
.meta-row { display: flex; align-items: center; gap: 8px; }
.meta-lbl {
  width: 44px; flex: none; font-size: 11px; font-weight: 650;
  text-transform: uppercase; letter-spacing: .05em; color: var(--text-faint);
}
.meta-row input { flex: 1; min-width: 0; padding: 6px 10px; font-size: 13px; }
.email-chips { padding-left: 52px; gap: 5px; }

.opts-bar {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 8px 10px; background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--radius-sm); font-size: 12px;
}
.opt { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; color: var(--text-soft); white-space: nowrap; }
.opt input { width: auto; margin: 0; }
.opt-filter { color: var(--brand-ink); font-weight: 600; }
.view-toggle { display: inline-flex; gap: 3px; }

.sig-bar {
  padding: 10px 12px; background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}
.sig-bar .field > span {
  font-size: 10.5px; font-weight: 650; text-transform: uppercase;
  letter-spacing: .06em; color: var(--text-faint);
}
.sig-bar input { padding: 6px 8px; font-size: 12.5px; }

.mail-frame {
  width: 100%; height: 400px; border: 1px solid var(--border);
  border-radius: var(--radius-sm); background: #fff;
}
.mail-out { min-height: 400px; }
.link-btn { text-decoration: none; }

@media (max-width: 640px) {
  .email-chips { padding-left: 0; }
  .mail-frame { height: 320px; }
}
</style>
