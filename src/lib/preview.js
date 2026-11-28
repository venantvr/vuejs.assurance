/**
 * Classification et interprétation des fichiers pour la fenêtre d'aperçu :
 * images, PDF, vidéos, audio, CSV, JSON, courriels (.eml), texte/Markdown,
 * et documents bureautiques ou Google natifs. 100 % pur JS, sans dépendance.
 */

const GOOGLE_EXPORTABLE_MIMES = new Set([
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.spreadsheet',
  'application/vnd.google-apps.presentation',
  'application/vnd.google-apps.drawing'
])

const NATIVE_IMAGE_MIMES = new Set([
  'image/jpeg', 'image/jpg', 'image/png', 'image/webp',
  'image/gif', 'image/svg+xml', 'image/bmp', 'image/avif', 'image/x-icon'
])

const NATIVE_VIDEO_MIMES = new Set([
  'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'
])

const OFFICE_MIMES = new Set([
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'application/rtf',
  'text/rtf'
])

const EXT_KINDS = {
  jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', svg: 'image', bmp: 'image', avif: 'image',
  pdf: 'pdf',
  mp4: 'video', webm: 'video', ogv: 'video', mov: 'video',
  mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio', opus: 'audio',
  csv: 'csv', tsv: 'csv',
  json: 'json',
  eml: 'eml',
  md: 'markdown', markdown: 'markdown',
  html: 'html', htm: 'html', xhtml: 'html',
  txt: 'text', log: 'text', xml: 'text', yaml: 'text', yml: 'text', ini: 'text', conf: 'text',
  doc: 'office', docx: 'office', xls: 'office', xlsx: 'office', ppt: 'office', pptx: 'office',
  odt: 'office', ods: 'office', odp: 'office', rtf: 'office', heic: 'office', heif: 'office'
}

function extensionFrom (str) {
  const clean = String(str || '').split(/[?#]/)[0]
  const match = clean.match(/\.([A-Za-z0-9]{1,8})$/)
  return match ? match[1].toLowerCase() : ''
}

/**
 * Détermine comment afficher le fichier :
 * 'image' | 'pdf' | 'video' | 'audio' | 'csv' | 'json' | 'eml' | 'markdown' | 'text' | 'office' | 'other'
 */
export function previewKindFor (mimeType = '', filename = '', url = '') {
  const mime = String(mimeType || '').split(';')[0].trim().toLowerCase()
  const ext = extensionFrom(filename) || extensionFrom(url)

  if (mime) {
    if (mime === 'application/pdf' || GOOGLE_EXPORTABLE_MIMES.has(mime)) return 'pdf'
    if (NATIVE_IMAGE_MIMES.has(mime)) return 'image'
    if (mime === 'image/heic' || mime === 'image/heif') return 'office' // non natif dans Chrome/Firefox → lecteur Drive
    if (NATIVE_VIDEO_MIMES.has(mime)) return 'video'
    if (mime.startsWith('audio/')) return 'audio'
    if (mime === 'text/csv' || mime === 'text/tab-separated-values') return 'csv'
    if (mime === 'application/json' || mime.endsWith('+json')) return 'json'
    if (mime === 'message/rfc822') return 'eml'
    if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'html'
    if (mime === 'text/markdown' || mime === 'text/x-markdown') return 'markdown'
    if (OFFICE_MIMES.has(mime)) return 'office'
    if (mime.startsWith('text/') || mime === 'application/xml' || mime.endsWith('+xml')) {
      if (ext === 'html' || ext === 'htm' || ext === 'xhtml') return 'html'
      if (ext === 'csv' || ext === 'tsv') return 'csv'
      if (ext === 'eml') return 'eml'
      if (ext === 'md' || ext === 'markdown') return 'markdown'
      if (ext === 'json') return 'json'
      return 'text'
    }
  }

  if (ext && EXT_KINDS[ext]) return EXT_KINDS[ext]
  return 'other'
}

const MAX_TEXT_BYTES = 5 * 1024 * 1024
const MAX_HTML_BYTES = 15 * 1024 * 1024
const MAX_MEDIA_BYTES = 80 * 1024 * 1024

/** Indique si le navigateur peut interpréter directement le blob (sans passer par l'iframe Drive). */
export function canRenderBlobNatively (kind, size = 0) {
  const bytes = Number(size) || 0
  if (kind === 'image' || kind === 'pdf' || kind === 'audio') return bytes <= MAX_MEDIA_BYTES
  if (kind === 'video') return bytes <= MAX_MEDIA_BYTES
  if (kind === 'html') return bytes <= MAX_HTML_BYTES
  if (kind === 'text' || kind === 'json' || kind === 'csv' || kind === 'eml' || kind === 'markdown') {
    return bytes <= MAX_TEXT_BYTES
  }
  return false
}

/** Libellé court du type de fichier pour l'en-tête de la popup. */
export function mimeLabelFor (mimeType = '', kind = 'other', exported = false) {
  const mime = String(mimeType || '').split(';')[0].trim().toLowerCase()
  if (exported) {
    if (mime.includes('spreadsheet')) return 'Google Sheets (export PDF)'
    if (mime.includes('presentation')) return 'Google Slides (export PDF)'
    if (mime.includes('document')) return 'Google Docs (export PDF)'
    return 'Document Google (export PDF)'
  }
  const labels = {
    image: 'Image',
    pdf: 'PDF',
    video: 'Vidéo',
    audio: 'Audio',
    csv: 'Tableau CSV',
    json: 'JSON',
    eml: 'Courriel (.eml)',
    html: 'Page HTML',
    markdown: 'Markdown',
    text: 'Texte',
    office: 'Document'
  }
  if (mime === 'image/jpeg') return 'Image JPEG'
  if (mime === 'image/png') return 'Image PNG'
  if (mime === 'image/webp') return 'Image WebP'
  if (mime === 'image/heic' || mime === 'image/heif') return 'Image HEIC'
  if (mime === 'video/mp4') return 'Vidéo MP4'
  return labels[kind] || ''
}

/** Formate une taille en octets lisible en français. */
export function formatFileSize (bytes) {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n < 1024) return `${n} o`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0).replace('.', ',')} Ko`
  return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`
}

/** Vrai si le clic utilise un modificateur (Ctrl/Cmd/Maj/Alt ou clic non principal) → laisser le navigateur ouvrir un onglet. */
export function isModifiedClick (event) {
  return Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey || event?.altKey || (typeof event?.button === 'number' && event.button !== 0))
}

/**
 * Parseur CSV/TSV léger (détecte automatiquement `;`, `,` ou `\t`, gère les guillemets RFC 4180).
 * Retourne { headers, rows, delimiter, truncated }.
 */
export function parseCsv (raw, maxRows = 500) {
  const text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const firstLine = text.split('\n').find((l) => l.trim().length > 0) || ''
  const counts = { ';': 0, ',': 0, '\t': 0 }
  let inQuotes = false
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes
    else if (!inQuotes && ch in counts) counts[ch] += 1
  }
  const delimiter = counts['\t'] > counts[';'] && counts['\t'] > counts[',']
    ? '\t'
    : (counts[';'] >= counts[','] && counts[';'] > 0 ? ';' : ',')

  const allRows = []
  let row = []
  let cell = ''
  inQuotes = false
  let truncated = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1 }
        else inQuotes = false
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      cell = ''
      if (row.some((c) => c.trim() !== '')) {
        if (allRows.length > maxRows) { truncated = true; break }
        allRows.push(row)
      }
      row = []
    } else {
      cell += ch
    }
  }
  if (!truncated && (cell.length > 0 || row.length > 0)) {
    row.push(cell)
    if (row.some((c) => c.trim() !== '')) {
      if (allRows.length > maxRows) truncated = true
      else allRows.push(row)
    }
  }

  const headers = allRows[0] || []
  const rows = allRows.slice(1)
  return { headers, rows, delimiter, truncated }
}

/** Décode les mots encodés RFC 2047 dans un en-tête de courriel (=?UTF-8?Q?...?= / =?UTF-8?B?...?=). */
function decodeRfc2047 (value) {
  return String(value || '').replace(/=\?([^?]+)\?([QBqb])\?([^?]*)\?=/g, (full, charset, enc, data) => {
    try {
      let bytes
      if (enc.toUpperCase() === 'B') {
        const bin = atob(data)
        bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
      } else {
        const q = data.replace(/_/g, ' ')
        const out = []
        for (let i = 0; i < q.length; i++) {
          if (q[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(q.slice(i + 1, i + 3))) {
            out.push(Number.parseInt(q.slice(i + 1, i + 3), 16))
            i += 2
          } else {
            out.push(q.charCodeAt(i))
          }
        }
        bytes = new Uint8Array(out)
      }
      return new TextDecoder(charset.toLowerCase(), { fatal: false }).decode(bytes)
    } catch {
      return full
    }
  })
}

function decodeQuotedPrintable (text, charset = 'utf-8') {
  const unfolded = String(text || '').replace(/=\r?\n/g, '')
  const out = []
  for (let i = 0; i < unfolded.length; i++) {
    if (unfolded[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      out.push(Number.parseInt(unfolded.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      out.push(unfolded.charCodeAt(i) & 0xff)
    }
  }
  try {
    return new TextDecoder(charset.toLowerCase(), { fatal: false }).decode(new Uint8Array(out))
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(out))
  }
}

function decodeBody (raw, transferEncoding = '', charset = 'utf-8') {
  const enc = String(transferEncoding || '').trim().toLowerCase()
  if (enc === 'quoted-printable') return decodeQuotedPrintable(raw, charset)
  if (enc === 'base64') {
    try {
      const bin = atob(String(raw || '').replace(/\s+/g, ''))
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
      return new TextDecoder(charset.toLowerCase(), { fatal: false }).decode(bytes)
    } catch {
      return raw
    }
  }
  return raw
}

function stripHtmlToText (html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function parseHeadersBlock (headerText) {
  const unfolded = String(headerText || '').replace(/\r?\n[ \t]+/g, ' ')
  const headers = {}
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    const val = line.slice(idx + 1).trim()
    if (!headers[key]) headers[key] = val
  }
  return headers
}

/**
 * Décode un Blob HTML en respectant le charset déclaré (<meta charset="..."> ou
 * Content-Type), utile pour d'anciennes pages ou courriels encodés en ISO-8859-1 /
 * Windows-1252.
 */
export async function decodeHtmlBlob (blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const probe = new TextDecoder('latin1').decode(bytes.subarray(0, 4096))
  const match = probe.match(/charset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)/i)
  const charset = (match?.[1] || 'utf-8').toLowerCase()
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes)
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  }
}

/**
 * Prépare un document ou fragment HTML pour un affichage dans une iframe
 * sandboxée (sans script ni accès à l'origine parente) :
 * - garantit `<base target="_blank">` pour que les liens s'ouvrent dans un onglet
 * - enveloppe proprement les fragments sans `<html>`/`<body>` avec une mise en page lisible
 */
export function prepareHtmlForPreview (rawHtml) {
  const html = String(rawHtml || '')
  const baseTag = '<base target="_blank">'
  if (/<head[\s>]/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${baseTag}`)
  }
  if (/<html[\s>]/i.test(html)) {
    return html.replace(/<html(\s[^>]*)?>/i, (m) => `${m}<head><meta charset="utf-8">${baseTag}</head>`)
  }
  return `<!doctype html><html><head><meta charset="utf-8">${baseTag}<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.55;color:#0f172a;background:#fff;margin:18px 22px;word-wrap:break-word;}img{max-width:100%;height:auto;}table{max-width:100%;border-collapse:collapse;}</style></head><body>${html}</body></html>`
}

function extractParts (headers, body, cidMap = new Map()) {
  const ct = headers['content-type'] || 'text/plain; charset=utf-8'
  const charset = (ct.match(/charset="?([^";\s]+)"?/i)?.[1]) || 'utf-8'
  const boundaryMatch = ct.match(/boundary="?([^";\r\n]+)"?/i)

  if (ct.toLowerCase().startsWith('multipart/') && boundaryMatch) {
    const boundary = `--${boundaryMatch[1]}`
    const parts = body.split(boundary).slice(1)
    let plain = ''
    let html = ''
    for (const part of parts) {
      if (part.startsWith('--')) break
      const sep = part.search(/\r?\n\r?\n/)
      if (sep < 0) continue
      const pHeaders = parseHeadersBlock(part.slice(0, sep).replace(/^\r?\n/, ''))
      const pBody = part.slice(sep).replace(/^\r?\n\r?\n/, '').replace(/\r?\n$/, '')
      const pCt = (pHeaders['content-type'] || 'text/plain').toLowerCase()
      const cid = (pHeaders['content-id'] || '').replace(/^<|>$/g, '').trim()
      if (cid && pCt.startsWith('image/') && (pHeaders['content-transfer-encoding'] || '').trim().toLowerCase() === 'base64') {
        const mime = pCt.split(';')[0].trim()
        cidMap.set(cid, `data:${mime};base64,${pBody.replace(/\s+/g, '')}`)
        continue
      }
      if (pCt.startsWith('multipart/')) {
        const nested = extractParts(pHeaders, pBody, cidMap)
        if (nested.plain && !plain) plain = nested.plain
        if (nested.html && !html) html = nested.html
      } else if (pCt.startsWith('text/plain') && !plain) {
        const pCharset = (pCt.match(/charset="?([^";\s]+)"?/i)?.[1]) || 'utf-8'
        plain = decodeBody(pBody, pHeaders['content-transfer-encoding'], pCharset).trim()
      } else if (pCt.startsWith('text/html') && !html) {
        const pCharset = (pCt.match(/charset="?([^";\s]+)"?/i)?.[1]) || 'utf-8'
        html = decodeBody(pBody, pHeaders['content-transfer-encoding'], pCharset).trim()
      }
    }
    return { plain, html }
  }

  const decoded = decodeBody(body, headers['content-transfer-encoding'], charset).trim()
  if (ct.toLowerCase().startsWith('text/html')) {
    return { plain: stripHtmlToText(decoded), html: decoded }
  }
  return { plain: decoded, html: '' }
}

/**
 * Parseur léger de fichier courriel `.eml` (RFC 5322) pour aperçu interprété.
 * Retourne { from, to, cc, date, subject, body, html }.
 */
export function parseEml (raw) {
  const normalized = String(raw || '')
  const sep = normalized.search(/\r?\n\r?\n/)
  const headerBlock = sep >= 0 ? normalized.slice(0, sep) : normalized
  const bodyBlock = sep >= 0 ? normalized.slice(sep).replace(/^\r?\n\r?\n/, '') : ''
  const headers = parseHeadersBlock(headerBlock)
  const cidMap = new Map()
  const { plain, html: rawHtml } = extractParts(headers, bodyBlock, cidMap)

  let html = rawHtml
  if (html && cidMap.size) {
    html = html.replace(/cid:([^"'\s)>]+)/gi, (full, id) => cidMap.get(id) || full)
  }

  return {
    from: decodeRfc2047(headers.from || ''),
    to: decodeRfc2047(headers.to || ''),
    cc: decodeRfc2047(headers.cc || ''),
    date: headers.date || '',
    subject: decodeRfc2047(headers.subject || ''),
    body: plain || (html ? stripHtmlToText(html) : ''),
    html: html ? prepareHtmlForPreview(html) : ''
  }
}
