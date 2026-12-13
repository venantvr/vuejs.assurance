import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { installBrowserEnv } from './helpers/browser-env.js'
import { buildArchive } from '@/lib/archive.js'
import { createDossier, createStep } from '@/lib/model.js'

installBrowserEnv()

describe('archive .zip', () => {
  it('ne copie pas les pièces décochées et les liste à part dans LISEZMOI', async () => {
    const d = createDossier('Sinistre')
    d.steps.push(createStep({
      date: '2026-10-01',
      fact: 'Constat',
      attachments: [
        { code: 'PJ-01', name: 'Gardée', url: 'https://exemple.fr/a.pdf' },
        { code: 'PJ-02', name: 'Décochée', url: 'https://exemple.fr/b.pdf' }
      ]
    }))
    const [keep, drop] = d.steps[d.steps.length - 1].attachments
    const events = []
    const archive = await buildArchive({
      dossier: d, json: '{}', jsonName: 'dossier.json', token: '', excluded: [drop.id],
      onProgress: (e) => { if (e.status !== 'running') events.push(e) }
    })
    assert.equal(archive.total, 2)
    assert.equal(archive.excluded, 1)
    assert.equal(archive.missing, 1, 'la pièce hors Drive reste « non incluse », pas « décochée »')
    assert.deepEqual(events.map((e) => e.detail), ['hors Drive', 'décochée'])
    const readme = archive.report.find((r) => r.code === 'PJ-02')
    assert.equal(readme.excluded, true)
    assert.ok(keep.id && drop.id && keep.id !== drop.id)
  })
})
