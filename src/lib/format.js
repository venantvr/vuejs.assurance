/** Formatage et helpers d'affichage. */
import { safeUrl, todayISO } from './model.js'
import { loadPrefs, savePrefs } from './storage.js'

export function formatDateFR (iso) {
  if (!iso) return '—'
  const parts = String(iso).split('-')
  if (parts.length !== 3) return iso
  return `${parts[2]}/${parts[1]}/${parts[0]}`
}

export function formatCurrency (value) {
  const n = Number.parseFloat(value) || 0
  return n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })
}

export function formatRelative (iso) {
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return '—'
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return "à l'instant"
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`
  return `le ${new Date(t).toLocaleDateString('fr-FR')}`
}

export function slugify (str) {
  return String(str || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'document'
}

/** Nom de fichier normalisé d'une pièce : PJ-01_2026-09-12_Nom.pdf */
export function pjFilename (attachment, date) {
  const code = (attachment?.code || 'PJ').trim().replace(/\s+/g, '-')
  return `${code}_${date || 'date'}_${slugify(attachment?.name || 'document')}.pdf`
}

/**
 * Nom de fichier précédé du compteur du jour : 01_nom.ext, 02_nom.ext…
 * Le compteur est global (tous types de téléchargements), repart à 01 au premier
 * téléchargement de chaque jour et vit dans les préférences locales du navigateur.
 */
export function nextDownloadName (filename, { today = todayISO(), commit = true } = {}) {
  const prefs = loadPrefs()
  const state = prefs.downloadCounter
  const n = (state && state.date === today && Number.isInteger(state.n) ? state.n : 0) + 1
  if (commit) savePrefs({ ...prefs, downloadCounter: { date: today, n } })
  return `${String(n).padStart(2, '0')}_${filename}`
}

export function downloadFile (filename, content, mime = 'text/plain') {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = nextDownloadName(filename)
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}

export async function copyToClipboard (text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch { /* bascule sur la méthode de repli */ }
  }
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch { ok = false }
  document.body.removeChild(ta)
  return ok
}

/**
 * Copie un contenu riche (HTML + repli texte brut) dans le presse-papiers pour
 * coller directement la mise en forme dans Gmail, Outlook, Thunderbird ou Mail.
 */
export async function copyRichHtml (html, plainText = '') {
  const htmlStr = String(html || '')
  const textStr = String(plainText || '')
  if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([htmlStr], { type: 'text/html' }),
          'text/plain': new Blob([textStr], { type: 'text/plain' })
        })
      ])
      return true
    } catch { /* bascule sur la méthode de repli */ }
  }
  try {
    const host = document.createElement('div')
    host.contentEditable = 'true'
    host.style.position = 'fixed'
    host.style.left = '-9999px'
    host.style.opacity = '0'
    host.innerHTML = htmlStr
    document.body.appendChild(host)
    const range = document.createRange()
    range.selectNodeContents(host)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    const ok = document.execCommand('copy')
    sel.removeAllRanges()
    document.body.removeChild(host)
    if (ok) return true
  } catch { /* repli texte brut */ }
  return copyToClipboard(textStr)
}

/** Nom d'hôte court d'une URL (« appsheet.com »), utile quand un lien n'a pas de libellé. */
export function urlHostLabel (rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '')
  } catch {
    return String(rawUrl || '')
  }
}

/**
 * Découpe un texte libre en segments texte / liens cliquables (sans HTML).
 * Reconnaît les liens Markdown `[libellé](https://…)` ainsi que les URL
 * `http(s)://…` collées directement, en laissant hors du lien la ponctuation
 * finale (`.`, `,`, `;`, `)`, `]`, …).
 */
export function tokenizeTextLinks (text) {
  const input = String(text ?? '')
  if (!input) return []
  const re = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"']+)/gi
  const tokens = []
  let lastIndex = 0
  let match

  while ((match = re.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', text: input.slice(lastIndex, match.index) })
    }
    if (match[1] && match[2]) {
      const url = safeUrl(match[2])
      if (url) tokens.push({ type: 'link', label: match[1].trim() || urlHostLabel(url), url })
      else tokens.push({ type: 'text', text: match[0] })
      lastIndex = re.lastIndex
      continue
    }
    let rawUrl = match[3]
    let trailing = ''
    while (rawUrl.length) {
      const last = rawUrl[rawUrl.length - 1]
      if (/[.,;:!?]/.test(last)) {
        trailing = last + trailing
        rawUrl = rawUrl.slice(0, -1)
        continue
      }
      if (last === ')' && (rawUrl.match(/\(/g)?.length || 0) < (rawUrl.match(/\)/g)?.length || 0)) {
        trailing = last + trailing
        rawUrl = rawUrl.slice(0, -1)
        continue
      }
      if (last === ']' && (rawUrl.match(/\[/g)?.length || 0) < (rawUrl.match(/\]/g)?.length || 0)) {
        trailing = last + trailing
        rawUrl = rawUrl.slice(0, -1)
        continue
      }
      break
    }
    const url = safeUrl(rawUrl)
    if (url) tokens.push({ type: 'link', label: rawUrl, url })
    else tokens.push({ type: 'text', text: rawUrl })
    if (trailing) tokens.push({ type: 'text', text: trailing })
    lastIndex = re.lastIndex
  }

  if (lastIndex < input.length) {
    tokens.push({ type: 'text', text: input.slice(lastIndex) })
  }
  return tokens
}
