<script setup>
/**
 * Fenêtre d'export courriel :
 * - 4 modèles (Synthèse complète, Relance, Point d'étape, Mise en demeure)
 * - Sections activables à la volée + option « étapes filtrées uniquement »
 * - Détail : étapes, parties et pièces toutes cochées par défaut, décochables une à une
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
import { copyRichHtml, copyToClipboard, downloadFile, formatDateFR, slugify } from '@/lib/format.js'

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

// Détail de l'extrait : tout est coché par défaut, on retient seulement ce qui est décoché.
const showDetail = ref(false)
const excluded = reactive({ steps: new Set(), parties: new Set(), attachments: new Set() })
const excludedCount = computed(() => excluded.steps.size + excluded.parties.size + excluded.attachments.size)

const detailSteps = computed(() => [...(store.active?.steps || [])]
  .sort((a, b) => `${a.date}${a.time || ''}`.localeCompare(`${b.date}${b.time || ''}`)))
const detailParties = computed(() => [...(store.active?.parties || [])]
  .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  .filter((p) => p.name?.trim() || p.role?.trim()))
const detailAttachments = computed(() => detailSteps.value.flatMap((step) =>
  (step.attachments || []).filter((a) => a.code || a.name || a.url).map((a) => ({ step, a }))))

function toggleIn (kind, id) {
  const next = new Set(excluded[kind])
  if (next.has(id)) next.delete(id)
  else next.add(id)
  excluded[kind] = next
}

function setAllIn (kind, ids, checked) {
  excluded[kind] = checked ? new Set() : new Set(ids)
}

const excerpt = (text, max = 70) => {
  const one = String(text || '').replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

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
    categoryOf: (key) => store.category(key),
    excludedSteps: [...excluded.steps],
    excludedParties: [...excluded.parties],
    excludedAttachments: [...excluded.attachments]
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
        :class="{ 'btn-primary': showDetail }"
        title="Cocher / décocher les étapes, parties et pièces à inclure"
        @click="showDetail = !showDetail"
      >✂ Détail<template v-if="excludedCount"> ({{ excludedCount }} décoché{{ excludedCount > 1 ? 's' : '' }})</template></button>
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

    <!-- Détail de l'extrait : tout coché par défaut -->
    <div v-if="showDetail" class="detail grid-3">
      <div class="detail-col">
        <div class="detail-head">
          <b>Étapes {{ detailSteps.length - excluded.steps.size }}/{{ detailSteps.length }}</b>
          <span class="grow" />
          <button type="button" class="link" @click="setAllIn('steps', detailSteps.map((s) => s.id), true)">tout</button>
          <button type="button" class="link" @click="setAllIn('steps', detailSteps.map((s) => s.id), false)">aucune</button>
        </div>
        <ul class="detail-list">
          <li v-for="s in detailSteps" :key="s.id">
            <label :title="s.fact">
              <input type="checkbox" :checked="!excluded.steps.has(s.id)" @change="toggleIn('steps', s.id)">
              <span class="xsmall muted nowrap">{{ formatDateFR(s.date) }}</span>
              <span class="dl-txt">{{ excerpt(s.fact) }}</span>
            </label>
          </li>
        </ul>
      </div>
      <div class="detail-col">
        <div class="detail-head">
          <b>Parties {{ detailParties.length - excluded.parties.size }}/{{ detailParties.length }}</b>
          <span class="grow" />
          <button type="button" class="link" @click="setAllIn('parties', detailParties.map((p) => p.id), true)">tout</button>
          <button type="button" class="link" @click="setAllIn('parties', detailParties.map((p) => p.id), false)">aucune</button>
        </div>
        <ul class="detail-list">
          <li v-for="p in detailParties" :key="p.id">
            <label>
              <input type="checkbox" :checked="!excluded.parties.has(p.id)" @change="toggleIn('parties', p.id)">
              <span class="dl-txt">{{ [p.role, p.name].filter(Boolean).join(' — ') }}</span>
            </label>
          </li>
        </ul>
      </div>
      <div class="detail-col">
        <div class="detail-head">
          <b>Pièces {{ detailAttachments.length - excluded.attachments.size }}/{{ detailAttachments.length }}</b>
          <span class="grow" />
          <button type="button" class="link" @click="setAllIn('attachments', detailAttachments.map((x) => x.a.id), true)">tout</button>
          <button type="button" class="link" @click="setAllIn('attachments', detailAttachments.map((x) => x.a.id), false)">aucune</button>
        </div>
        <ul class="detail-list">
          <li v-for="x in detailAttachments" :key="x.a.id">
            <label :class="{ off: excluded.steps.has(x.step.id) }" :title="excluded.steps.has(x.step.id) ? 'Étape décochée : la pièce n\'apparaît pas' : x.a.name">
              <input type="checkbox" :checked="!excluded.attachments.has(x.a.id)" @change="toggleIn('attachments', x.a.id)">
              <span class="mono xsmall nowrap">{{ x.a.code || 'PJ' }}</span>
              <span class="dl-txt">{{ x.a.name || 'document' }}</span>
            </label>
          </li>
        </ul>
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

.detail {
  padding: 10px 12px; background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}
.detail-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.detail-head { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.detail-head .link {
  border: 0; background: none; padding: 0; font-size: 11.5px; color: var(--brand-ink);
  cursor: pointer; text-decoration: underline;
}
.detail-list {
  list-style: none; margin: 0; padding: 4px 6px; max-height: 220px; overflow: auto;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-sm);
}
.detail-list label { display: flex; align-items: baseline; gap: 6px; font-size: 12px; padding: 2px 0; cursor: pointer; min-width: 0; }
.detail-list input { width: auto; margin: 0; flex: none; }
.detail-list .dl-txt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.detail-list .off { opacity: .45; }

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
