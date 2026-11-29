<script setup>
import { computed } from 'vue'
import { useDossiersStore } from '@/stores/dossiers.js'
import { useUiStore } from '@/stores/ui.js'
import { formatCurrency, formatDateFR, urlHostLabel } from '@/lib/format.js'
import { actorsLabel, channelOf } from '@/lib/model.js'
import { driveIdFromUrl } from '@/lib/gdrive.js'
import { isModifiedClick } from '@/lib/preview.js'
import LinkifiedText from './LinkifiedText.vue'

const props = defineProps({ steps: { type: Array, required: true } })
const store = useDossiersStore()
const ui = useUiStore()
defineEmits(['edit', 'remove'])

const total = computed(() => props.steps.reduce((sum, s) => sum + (Number.parseFloat(s.amount) || 0), 0))

function onPreviewClick (event, step, att) {
  if (isModifiedClick(event)) return
  event.preventDefault()
  const linked = (step.attachments || []).filter((a) => a.url).map((a) => ({ attachment: a, step }))
  const index = Math.max(0, linked.findIndex((item) => item.attachment.id === att.id))
  ui.openPreview(att, { step, list: linked, index })
}

function onStepLinkClick (event, step, link) {
  if (!driveIdFromUrl(link.url) || isModifiedClick(event)) return
  event.preventDefault()
  ui.openPreview({ id: link.id, code: '', name: link.label || urlHostLabel(link.url), url: link.url }, { step })
}
</script>

<template>
  <div class="tbl-wrap">
    <table>
      <thead>
        <tr>
          <th>Date</th><th>Catégorie</th><th>Fait constaté</th><th>Acteur</th>
          <th>Canal</th><th class="num">Montant</th><th>Impact</th><th>PJ</th><th class="no-print" />
        </tr>
      </thead>
      <tbody>
        <tr v-for="step in steps" :key="step.id">
          <td class="nowrap">
            {{ formatDateFR(step.date) }}<br><span class="xsmall muted">{{ step.time }}</span>
          </td>
          <td>
            <span class="badge cat-badge" :style="{ '--cat': store.category(step.category).color }">
              {{ store.category(step.category).short }}
            </span>
          </td>
          <td class="fact">
            <LinkifiedText :text="step.fact" :step="step" />
            <div v-if="step.question && !step.questionResolved" class="xsmall pending no-print">● <LinkifiedText :text="step.question" :step="step" /></div>
          </td>
          <td>{{ actorsLabel(step) }}</td>
          <td class="nowrap">{{ channelOf(step.channel) ? `${channelOf(step.channel).icon} ${channelOf(step.channel).short}` : '—' }}</td>
          <td class="num">{{ Number.parseFloat(step.amount) ? formatCurrency(step.amount) : '—' }}</td>
          <td>{{ step.impact }}</td>
          <td class="nowrap">
            <template v-if="(step.attachments || []).length || (step.links || []).length">
              <template v-for="(att, idx) in (step.attachments || [])" :key="att.id">
                <template v-if="idx > 0">, </template>
                <a
                  v-if="att.url"
                  :href="att.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  :title="`Aperçu de ${att.name || att.code || 'la pièce'} (Ctrl+clic : nouvel onglet)`"
                  @click="onPreviewClick($event, step, att)"
                >{{ att.code || 'PJ' }}</a>
                <span v-else>{{ att.code || 'PJ' }}</span>
              </template>
              <template v-if="(step.attachments || []).length && (step.links || []).length"> · </template>
              <template v-for="(link, lidx) in (step.links || [])" :key="link.id">
                <template v-if="lidx > 0">, </template>
                <a
                  :href="link.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  :title="link.url"
                  @click="onStepLinkClick($event, step, link)"
                >🌐 {{ link.label || urlHostLabel(link.url) }}</a>
              </template>
            </template>
            <template v-else>—</template>
          </td>
          <td class="no-print nowrap">
            <button class="btn btn-sm btn-ghost" title="Modifier" @click="$emit('edit', step)">✎</button>
            <button class="btn btn-sm btn-ghost btn-danger" title="Supprimer" @click="$emit('remove', step)">🗑</button>
          </td>
        </tr>
      </tbody>
      <tfoot>
        <tr>
          <td colspan="5" class="total-label">Total chiffré</td>
          <td class="num total-value">{{ formatCurrency(total) }}</td>
          <td colspan="3" />
        </tr>
      </tfoot>
    </table>
  </div>
</template>

<style scoped>
.fact { min-width: 260px; }
.pending { color: var(--violet); margin-top: 4px; }
.total-label { text-align: right; font-weight: 650; }
.total-value { font-weight: 700; }
</style>
