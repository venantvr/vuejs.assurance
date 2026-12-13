import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { installBrowserEnv } from './helpers/browser-env.js'
import { createDossier, createLink, createParty, createStep } from '@/lib/model.js'
import { buildMail, buildMailData, extractPartyEmails, gmailComposeUrl, mailtoUrl } from '@/lib/exporters.js'
import { useUiStore } from '@/stores/ui.js'

const env = installBrowserEnv()

beforeEach(() => {
  env.reset()
  setActivePinia(createPinia())
})

function sampleDossier () {
  const d = createDossier('Sinistre eau')
  d.meta.ref = 'SIN-2026-42'
  d.meta.project = 'Extension maison'
  d.meta.object = 'Infiltration plafond séjour'
  d.meta.status = 'En attente de validation'
  d.parties.push(createParty({ role: 'Assureur', name: 'Mutuelle X', contact: 'M. Durand — sinistres@mutuelle-x.fr' }))
  d.parties.push(createParty({ role: 'Expert', name: 'Cabinet Y', contact: 'contact@cabinet-y.fr' }))
  d.steps.push(createStep({
    date: '2026-10-01',
    category: 'SINISTRE',
    fact: 'Constat fuite — voir https://www.appsheet.com/start/abc123',
    actors: ['Assuré'],
    amount: 285,
    attachments: [{ code: 'PJ-01', name: 'Facture plombier', url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view' }],
    links: [createLink({ label: 'Suivi AppSheet', url: 'https://www.appsheet.com/start/abc123' })],
    question: 'Confirmez-vous la prise en charge des 285 € ?'
  }))
  return d
}

describe('mail exporter', () => {
  it('produit objet séparé, HTML inline sûr avec liens cliquables et texte brut', () => {
    const d = sampleDossier()
    const mail = buildMailData(d, {
      kind: 'SYNTHESE',
      signature: { name: 'Jean Martin', phone: '06 11 22 33 44', email: 'jean@example.com' }
    })

    assert.equal(mail.subject, 'SIN-2026-42 — chronologie factuelle et pièces justificatives')
    assert.match(mail.html, /Chronologie factuelle/)
    // Ordre dans chaque carte : date au-dessus -> texte -> liens/PJ en dessous
    const idxDate = mail.html.indexOf('01/10/2026')
    const idxFact = mail.html.indexOf('Constat fuite')
    const idxPj = mail.html.indexOf('📎 PJ-01')
    assert.ok(idxDate > 0 && idxFact > idxDate && idxPj > idxFact)
    assert.match(mail.html, /href="https:\/\/drive\.google\.com\/file\/d\/1AbCdEfGhIjKlMn\/view"/)
    assert.match(mail.html, /href="https:\/\/www\.appsheet\.com\/start\/abc123"/)
    assert.match(mail.html, /Jean Martin/)
    assert.match(mail.html, /06 11 22 33 44/)
    // Synthèse : questions présentées comme celles que se pose l'expéditeur, sans exiger de position
    assert.match(mail.html, /Questions que je me pose/)
    assert.ok(!mail.html.includes('position écrite'))
    assert.match(mail.text, /— QUESTIONS QUE JE ME POSE —/)
    assert.match(mail.html, /votre éclairage sur les questions que je me pose/)
    assert.ok(!mail.html.includes('[Nom, prénom]'))
    assert.match(buildMail(d), /^Objet : SIN-2026-42/)
  })

  it('respecte les sections désactivées et échappe le HTML dangereux', () => {
    const d = sampleDossier()
    d.steps[0].fact = '<script>alert(1)</script> & devis'
    const mail = buildMailData(d, {
      kind: 'FORMEL',
      sections: { parties: false, bordereau: false, amounts: false }
    })

    assert.ok(!mail.html.includes('<script>'))
    assert.match(mail.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; devis/)
    assert.ok(!mail.html.includes('Parties concernées'))
    assert.ok(!mail.html.includes('Bordereau des pièces jointes'))
    assert.match(mail.html, /Médiateur de l&#39;Assurance/)
    // Mise en demeure : la demande de position écrite est conservée
    assert.match(mail.html, /Points nécessitant votre position écrite/)
    assert.match(mail.text, /— POINTS NÉCESSITANT VOTRE POSITION ÉCRITE —/)
  })

  it('extrait les adresses e-mail des parties et construit les URLs Gmail / mailto', () => {
    const d = sampleDossier()
    const emails = extractPartyEmails(d)
    assert.deepEqual(emails.map((e) => e.email), ['sinistres@mutuelle-x.fr', 'contact@cabinet-y.fr'])

    const gm = gmailComposeUrl({ to: 'sinistres@mutuelle-x.fr', subject: 'Relance SIN-42' })
    assert.match(gm, /^https:\/\/mail\.google\.com\/mail\/\?view=cm&fs=1/)
    assert.match(gm, /to=sinistres%40mutuelle-x\.fr/)
    assert.match(gm, /su=Relance\+SIN-42/)

    const mt = mailtoUrl({ to: 'sinistres@mutuelle-x.fr', subject: 'Relance', body: 'Bonjour' })
    assert.equal(mt, 'mailto:sinistres%40mutuelle-x.fr?subject=Relance&body=Bonjour')
  })

  it('exclut les étapes, parties et pièces décochées ; tout est inclus par défaut', () => {
    const d = sampleDossier()
    d.steps.push(createStep({
      date: '2026-10-05', category: 'SINISTRE', fact: 'Deuxième constat',
      attachments: [{ code: 'PJ-02', name: 'Photo plafond', url: 'https://drive.google.com/file/d/2ZzZzZzZzZz/view' }]
    }))
    const full = buildMailData(d, { kind: 'SYNTHESE' })
    assert.equal(full.stepsCount, 2)
    assert.equal(full.attachmentsCount, 2)
    assert.match(full.text, /Cabinet Y/)

    const [s1, s2] = d.steps
    const partial = buildMailData(d, {
      kind: 'SYNTHESE',
      excludedSteps: [s2.id],
      excludedParties: [d.parties[1].id],
      excludedAttachments: [s1.attachments[0].id]
    })
    assert.equal(partial.stepsCount, 1)
    assert.ok(!partial.text.includes('Deuxième constat'))
    assert.ok(!partial.text.includes('Cabinet Y'))
    assert.match(partial.text, /Mutuelle X/)
    assert.equal(partial.attachmentsCount, 0)
    assert.ok(!partial.text.includes('PJ-01'), 'pièce absente de la chronologie et du bordereau')
    assert.ok(!partial.html.includes('PJ-01'))
  })

  it('mémorise la signature courriel dans le store UI', () => {
    const ui = useUiStore()
    ui.setMailSignature({ name: 'Marie Curie', phone: '0600000000', email: 'marie@example.com' })
    setActivePinia(createPinia())
    const ui2 = useUiStore()
    assert.deepEqual(ui2.mailSignature, { name: 'Marie Curie', phone: '0600000000', email: 'marie@example.com' })
  })
})
