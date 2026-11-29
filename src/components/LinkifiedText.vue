<script setup>
/**
 * Affiche un texte libre en rendant cliquables les URL http(s)://… et les
 * liens Markdown [libellé](https://…), sans jamais recourir à v-html.
 * Les liens Google Drive ouvrent la popup d'aperçu ; les autres s'ouvrent dans
 * un nouvel onglet.
 */
import { computed } from 'vue'
import { useUiStore } from '@/stores/ui.js'
import { tokenizeTextLinks } from '@/lib/format.js'
import { driveIdFromUrl } from '@/lib/gdrive.js'
import { isModifiedClick } from '@/lib/preview.js'

const props = defineProps({
  text: { type: String, default: '' },
  step: { type: Object, default: null }
})

const ui = useUiStore()
const tokens = computed(() => tokenizeTextLinks(props.text))

function onClick (event, token) {
  if (!driveIdFromUrl(token.url) || isModifiedClick(event)) return
  event.preventDefault()
  ui.openPreview({ id: token.url, code: '', name: token.label, url: token.url }, { step: props.step })
}
</script>

<template>
  <template v-for="(tok, idx) in tokens" :key="idx">
    <a
      v-if="tok.type === 'link'"
      class="inline-url"
      :href="tok.url"
      target="_blank"
      rel="noopener noreferrer"
      :title="driveIdFromUrl(tok.url) ? `Aperçu : ${tok.label} (Ctrl+clic : nouvel onglet)` : tok.url"
      @click="onClick($event, tok)"
    >{{ tok.label }}</a>
    <template v-else>{{ tok.text }}</template>
  </template>
</template>

<style scoped>
.inline-url {
  color: var(--brand);
  text-decoration: underline;
  text-underline-offset: 2px;
  word-break: break-all;
}
.inline-url:hover { color: var(--brand-ink); }
</style>
