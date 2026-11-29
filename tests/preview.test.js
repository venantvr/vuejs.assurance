import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { installBrowserEnv } from './helpers/browser-env.js'
import { driveDocTypeFromUrl, drivePreviewLink, fetchDriveFile, fetchDriveMetadata, fetchDrivePublicProxy } from '@/lib/gdrive.js'
import {
  canRenderBlobNatively,
  decodeHtmlBlob,
  formatFileSize,
  isModifiedClick,
  mimeLabelFor,
  parseCsv,
  parseEml,
  prepareHtmlForPreview,
  previewKindFor
} from '@/lib/preview.js'
import { useUiStore } from '@/stores/ui.js'

const env = installBrowserEnv()

beforeEach(() => {
  env.reset()
  setActivePinia(createPinia())
})

describe('drivePreviewLink', () => {
  it('dérive les URL /preview pour Drive, Docs, Sheets et Slides', () => {
    assert.equal(
      drivePreviewLink('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view?usp=sharing'),
      'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/preview'
    )
    assert.equal(
      drivePreviewLink('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQr'),
      'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/preview'
    )
    assert.equal(
      drivePreviewLink('https://docs.google.com/document/d/1DocId1234567890/edit'),
      'https://docs.google.com/document/d/1DocId1234567890/preview'
    )
    assert.equal(
      drivePreviewLink('https://docs.google.com/spreadsheets/d/1SheetId1234567890/edit#gid=0'),
      'https://docs.google.com/spreadsheets/d/1SheetId1234567890/preview'
    )
    assert.equal(
      drivePreviewLink('https://docs.google.com/presentation/d/1SlideId1234567890/edit'),
      'https://docs.google.com/presentation/d/1SlideId1234567890/preview'
    )
    assert.equal(drivePreviewLink('https://example.com/facture.pdf'), '')
    assert.equal(drivePreviewLink(''), '')
  })
})

describe('previewKindFor & canRenderBlobNatively', () => {
  it('classe correctement MIME, Google natifs, HEIC et extensions', () => {
    assert.equal(previewKindFor('image/jpeg', 'photo.jpg'), 'image')
    assert.equal(previewKindFor('image/heic', 'IMG_001.heic'), 'office')
    assert.equal(previewKindFor('application/pdf', 'devis.pdf'), 'pdf')
    assert.equal(previewKindFor('application/vnd.google-apps.document', 'Courrier'), 'pdf')
    assert.equal(previewKindFor('video/mp4', 'fuite.mp4'), 'video')
    assert.equal(previewKindFor('audio/mpeg', 'appel.mp3'), 'audio')
    assert.equal(previewKindFor('text/csv', 'tableau.csv'), 'csv')
    assert.equal(previewKindFor('text/plain', 'export.csv'), 'csv')
    assert.equal(previewKindFor('application/json', 'dossier.json'), 'json')
    assert.equal(previewKindFor('message/rfc822', 'reponse.eml'), 'eml')
    assert.equal(previewKindFor('text/plain', 'echange.eml'), 'eml')
    assert.equal(previewKindFor('text/html', 'courrier.html'), 'html')
    assert.equal(previewKindFor('text/plain', 'page.htm'), 'html')
    assert.equal(previewKindFor('', 'extrait.html'), 'html')
    assert.equal(previewKindFor('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'lettre.docx'), 'office')
    assert.equal(previewKindFor('', '', 'https://cdn.example.com/photos/degat.webp?v=2'), 'image')
    assert.equal(previewKindFor('', '', 'https://example.com/page'), 'other')
  })

  it('limite le rendu blob natif aux types et tailles raisonnables', () => {
    assert.equal(canRenderBlobNatively('image', 2 * 1024 * 1024), true)
    assert.equal(canRenderBlobNatively('pdf', 10 * 1024 * 1024), true)
    assert.equal(canRenderBlobNatively('video', 95 * 1024 * 1024), false)
    assert.equal(canRenderBlobNatively('text', 6 * 1024 * 1024), false)
    assert.equal(canRenderBlobNatively('office', 100_000), false)
    assert.equal(canRenderBlobNatively('other', 1000), false)
  })

  it('formate tailles, libellés MIME et détecte les clics modifiés', () => {
    assert.equal(formatFileSize(0), '')
    assert.equal(formatFileSize(512), '512 o')
    assert.equal(formatFileSize(2560), '2,5 Ko')
    assert.equal(formatFileSize(1_572_864), '1,5 Mo')
    assert.equal(mimeLabelFor('application/vnd.google-apps.spreadsheet', 'pdf', true), 'Google Sheets (export PDF)')
    assert.equal(mimeLabelFor('image/jpeg', 'image', false), 'Image JPEG')
    assert.equal(isModifiedClick({ button: 0 }), false)
    assert.equal(isModifiedClick({ button: 0, ctrlKey: true }), true)
    assert.equal(isModifiedClick({ button: 1 }), true)
  })
})

describe('parseCsv', () => {
  it('détecte le point-virgule français et gère les guillemets échappés', () => {
    const csv = '\uFEFFDate;Libellé;Montant\r\n2026-01-10;"Devis ""plomberie""; urgent";285,50\r\n2026-01-12;Facture;120,00'
    const res = parseCsv(csv)
    assert.equal(res.delimiter, ';')
    assert.deepEqual(res.headers, ['Date', 'Libellé', 'Montant'])
    assert.equal(res.rows.length, 2)
    assert.deepEqual(res.rows[0], ['2026-01-10', 'Devis "plomberie"; urgent', '285,50'])
    assert.equal(res.truncated, false)
  })

  it('gère les virgules et tronque au-delà de maxRows', () => {
    const csv = 'a,b\n1,2\n3,4\n5,6'
    const res = parseCsv(csv, 2)
    assert.equal(res.delimiter, ',')
    assert.equal(res.rows.length, 2)
    assert.equal(res.truncated, true)
  })
})

describe('parseEml', () => {
  it('décode les en-têtes RFC 2047 et le corps multipart quoted-printable', () => {
    const eml = [
      'From: =?UTF-8?Q?Service_Sinistres_=C3=A9quipe?= <sinistres@assureur.fr>',
      'To: assure@example.com',
      'Subject: =?UTF-8?B?UmVwb25zZSByw6ljbGFtYXRpb24=?=',
      'Date: Tue, 10 Nov 2026 09:15:00 +0100',
      'Content-Type: multipart/alternative; boundary="bnd123"',
      '',
      '--bnd123',
      'Content-Type: text/plain; charset="utf-8"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Bonjour,',
      'Votre dossier est pris en charge =C3=A0 hauteur de 450 =E2=82=AC.',
      '--bnd123',
      'Content-Type: text/html; charset="utf-8"',
      '',
      '<p>HTML ignoré car text/plain présent</p>',
      '--bnd123--'
    ].join('\r\n')

    const parsed = parseEml(eml)
    assert.equal(parsed.from, 'Service Sinistres équipe <sinistres@assureur.fr>')
    assert.equal(parsed.to, 'assure@example.com')
    assert.equal(parsed.subject, 'Reponse réclamation')
    assert.match(parsed.body, /pris en charge à hauteur de 450 €/)
    assert.match(parsed.html, /<base target="_blank">/)
    assert.match(parsed.html, /<p>HTML ignoré car text\/plain présent<\/p>/)
  })
})

describe('HTML preview helpers', () => {
  it('prépare un document complet ou un fragment avec base target=_blank', () => {
    const full = prepareHtmlForPreview('<html><head><title>Test</title></head><body><p>Bonjour</p></body></html>')
    assert.match(full, /<head><base target="_blank"><title>Test<\/title><\/head>/)
    const frag = prepareHtmlForPreview('<h1>Titre</h1><p>Contenu</p>')
    assert.match(frag, /^<!doctype html>/)
    assert.match(frag, /<base target="_blank">/)
    assert.match(frag, /<body><h1>Titre<\/h1><p>Contenu<\/p><\/body>/)
  })

  it('décode un blob HTML en respectant le meta charset windows-1252', async () => {
    // "é" en windows-1252 = 0xE9
    const head = '<meta charset="windows-1252"><p>D'
    const tail = 'gât</p>'
    const bytes = Uint8Array.from([
      ...[...head].map((c) => c.charCodeAt(0)),
      0xe9,
      ...[...tail].map((c) => (c === 'â' ? 0xe2 : c.charCodeAt(0)))
    ])
    const decoded = await decodeHtmlBlob(new Blob([bytes], { type: 'text/html' }))
    assert.match(decoded, /<p>Dégât<\/p>/)
  })
})

describe('fetchDriveMetadata & fetchDriveFile', () => {
  it('réutilise les métadonnées préchargées sans double appel et expose size/originalMimeType', async () => {
    const calls = []
    const origFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
      calls.push(String(url))
      if (String(url).includes('fields=')) {
        return new Response(JSON.stringify({ id: 'file12345678', name: 'rapport.pdf', mimeType: 'application/pdf', size: '4200' }), { status: 200 })
      }
      return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200, headers: { 'Content-Type': 'application/pdf' } })
    }
    try {
      const meta = await fetchDriveMetadata('tok', 'file12345678')
      assert.equal(meta.ok, true)
      assert.equal(meta.size, 4200)
      const file = await fetchDriveFile('tok', 'file12345678', { meta })
      assert.equal(file.ok, true)
      assert.equal(file.mimeType, 'application/pdf')
      assert.equal(file.size, 4200)
      assert.equal(calls.length, 2) // 1 meta + 1 media (pas de 2e appel meta)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('fetchDrivePublicProxy décode X-Drive-Mime, X-Drive-Filename et gère le code PRIVATE', async () => {
    assert.equal(driveDocTypeFromUrl('https://docs.google.com/document/d/1DocId1234567890/edit'), 'document')
    assert.equal(driveDocTypeFromUrl('https://drive.google.com/file/d/1FileId1234567890/view'), '')

    const origFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
      assert.equal(String(url), '/api/drive-proxy?id=1HtmlFile1234567')
      return new Response('<h1>OK</h1>', {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Drive-Mime': 'text/html',
          'X-Drive-Filename': encodeURIComponent('Courrier été.html')
        }
      })
    }
    try {
      const res = await fetchDrivePublicProxy('https://drive.google.com/file/d/1HtmlFile1234567/view')
      assert.equal(res.ok, true)
      assert.equal(res.mimeType, 'text/html')
      assert.equal(res.name, 'Courrier été.html')
      assert.equal(await res.blob.text(), '<h1>OK</h1>')
    } finally {
      globalThis.fetch = origFetch
    }

    globalThis.fetch = async () => new Response(JSON.stringify({ code: 'PRIVATE', error: 'privé' }), { status: 403 })
    try {
      const res = await fetchDrivePublicProxy('https://drive.google.com/file/d/1PrivFile1234567/view')
      assert.equal(res.ok, false)
      assert.equal(res.code, 'PRIVATE')
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

describe('useUiStore preview state', () => {
  it('ouvre, navigue entre pièces et ferme en priorité via closeTopLayer', () => {
    const ui = useUiStore()
    const step = { id: 's1', date: '2026-10-01' }
    const a1 = { id: 'a1', code: 'PJ-01', name: 'Photo 1', url: 'https://drive.google.com/file/d/11111111111/view' }
    const a2 = { id: 'a2', code: 'PJ-02', name: 'Facture', url: 'https://drive.google.com/file/d/22222222222/view' }

    ui.openDrawer(step)
    ui.openPreview(a1, { step, list: [{ attachment: a1, step }, { attachment: a2, step }], index: 0 })
    assert.equal(ui.previewItem.attachment.id, 'a1')
    assert.equal(ui.hasOverlay, true)

    ui.navigatePreview(1)
    assert.equal(ui.previewItem.attachment.id, 'a2')
    ui.navigatePreview(1)
    assert.equal(ui.previewItem.attachment.id, 'a1')

    // Échap ferme d'abord la popup d'aperçu, le tiroir reste ouvert dessous
    assert.equal(ui.closeTopLayer(), true)
    assert.equal(ui.previewItem, null)
    assert.ok(ui.drawerStep)
    assert.equal(ui.closeTopLayer(), true)
    assert.equal(ui.drawerStep, null)
  })

  it('replie les sections 1, 2, 3 et 5 par défaut et mémorise les changements dans les préférences', () => {
    const ui = useUiStore()
    assert.equal(ui.isCollapsed('summary'), true)
    assert.equal(ui.isCollapsed('capture'), true)
    assert.equal(ui.isCollapsed('parties'), true)
    assert.equal(ui.isCollapsed('questions'), true)

    ui.toggleSection('summary')
    ui.expandSection('questions')
    assert.equal(ui.isCollapsed('summary'), false)
    assert.equal(ui.isCollapsed('questions'), false)

    // Recharge du store : l'état mémorisé est conservé
    setActivePinia(createPinia())
    const ui2 = useUiStore()
    assert.equal(ui2.isCollapsed('summary'), false)
    assert.equal(ui2.isCollapsed('capture'), true)
    assert.equal(ui2.isCollapsed('parties'), true)
    assert.equal(ui2.isCollapsed('questions'), false)
  })
})
