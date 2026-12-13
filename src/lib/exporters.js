/** Générateurs de sorties : CSV et courriers (HTML enrichi pour Gmail/Outlook + texte brut). */
import { CATEGORIES, actorsLabel, channelOf, daysBetween, safeUrl, todayISO } from './model.js'
import { formatCurrency, formatDateFR, pjFilename, tokenizeTextLinks, urlHostLabel } from './format.js'

const byDate = (a, b) => `${a.date}T${a.time || '00:00'}`.localeCompare(`${b.date}T${b.time || '00:00'}`)

function csvCell (value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`
}

export function dossierToCsv (dossier) {
  const header = ['Date', 'Heure', 'Catégorie', 'Fait', 'Acteur', 'Canal', 'Montant EUR', 'Impact', 'Code PJ', 'Nom PJ', 'Lien PJ', 'Téléchargement PJ', 'Liens', 'Question', 'Question résolue', 'Réponse']
  const rows = [header.map(csvCell).join(';')]
  for (const step of [...dossier.steps].sort(byDate)) {
    rows.push([
      step.date,
      step.time,
      CATEGORIES[step.category]?.short || step.category,
      step.fact,
      actorsLabel(step),
      channelOf(step.channel)?.short || '',
      (Number.parseFloat(step.amount) || 0).toFixed(2).replace('.', ','),
      step.impact,
      (step.attachments || []).map((a) => a.code).join(' ; '),
      (step.attachments || []).map((a) => a.name).join(' ; '),
      (step.attachments || []).map((a) => a.url).filter(Boolean).join(' ; '),
      (step.attachments || []).map((a) => a.downloadUrl).filter(Boolean).join(' ; '),
      (step.links || []).map((l) => (l.label ? `${l.label} (${l.url})` : l.url)).filter(Boolean).join(' ; '),
      step.question,
      step.question ? (step.questionResolved ? 'oui' : 'non') : '',
      step.questionAnswer
    ].map(csvCell).join(';'))
  }
  return `﻿${rows.join('\r\n')}`
}

export const MAIL_KINDS = [
  { key: 'SYNTHESE', label: 'Synthèse complète', subject: 'chronologie factuelle et pièces justificatives' },
  { key: 'RELANCE', label: 'Relance', subject: "relance et point d'avancement du dossier" },
  { key: 'POINT', label: "Point d'étape", subject: "point d'étape sur les derniers éléments du dossier" },
  { key: 'FORMEL', label: 'Mise en demeure', subject: 'demande de position écrite sous quinzaine' }
]

const MAIL_KIND_MAP = Object.fromEntries(MAIL_KINDS.map((k) => [k.key, k]))

function escHtml (value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Convertit un texte libre avec URLs / liens Markdown en HTML inline sûr (compatible Gmail). */
function linkifyHtml (text) {
  return tokenizeTextLinks(text).map((tok) => {
    if (tok.type === 'link') {
      const href = safeUrl(tok.url)
      if (!href) return escHtml(tok.label)
      return `<a href="${escHtml(href)}" target="_blank" rel="noopener noreferrer" style="color:#1d4ed8;text-decoration:underline;">${escHtml(tok.label)}</a>`
    }
    return escHtml(tok.text).replace(/\n/g, '<br>')
  }).join('')
}

/** Extrait les adresses e-mail présentes dans la section Parties (et assureur). */
export function extractPartyEmails (dossier) {
  const seen = new Set()
  const out = []
  const re = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
  const addFrom = (text, label) => {
    for (const match of String(text || '').match(re) || []) {
      const email = match.toLowerCase()
      if (seen.has(email)) continue
      seen.add(email)
      out.push({ email, label: label || email })
    }
  }
  for (const p of dossier?.parties || []) {
    const label = [p.role, p.name].filter(Boolean).join(' — ')
    addFrom(p.contact, label)
    addFrom(p.notes, label)
  }
  addFrom(dossier?.meta?.insurer, 'Assureur / gestionnaire')
  return out
}

/** URL de rédaction Gmail Web (destinataire + objet pré-remplis, prêt pour Ctrl+V). */
export function gmailComposeUrl ({ to = '', subject = '', body = '' } = {}) {
  const params = new URLSearchParams({ view: 'cm', fs: '1' })
  if (String(to || '').trim()) params.set('to', String(to).trim())
  if (String(subject || '').trim()) params.set('su', String(subject).trim())
  if (String(body || '').trim()) params.set('body', String(body).trim())
  return `https://mail.google.com/mail/?${params.toString()}`
}

/** Lien mailto: standard (corps borné pour rester accepté par tous les OS). */
export function mailtoUrl ({ to = '', subject = '', body = '' } = {}) {
  const params = new URLSearchParams()
  if (String(subject || '').trim()) params.set('subject', String(subject).trim())
  if (String(body || '').trim()) {
    const text = String(body).trim()
    params.set('body', text.length > 1800 ? `${text.slice(0, 1800)}\n[…]` : text)
  }
  const query = params.toString().replace(/\+/g, '%20')
  return `mailto:${encodeURIComponent(String(to || '').trim())}${query ? `?${query}` : ''}`
}

function selectSteps (dossier, { kind, steps: customSteps }) {
  const base = [...(Array.isArray(customSteps) ? customSteps : dossier.steps || [])].sort(byDate)
  if (kind !== 'POINT' || base.length <= 5) return base
  const today = todayISO()
  const recent = base.filter((s) => {
    const delta = daysBetween(s.date, today)
    return delta !== null && delta <= 30
  })
  return recent.length >= 2 ? recent : base.slice(-5)
}

/**
 * Génère le courriel complet sous forme structurée :
 * { subject, html, text, fullText, stepsCount, openQuestionsCount, attachmentsCount, total, daysSinceLast }
 * Le HTML utilise exclusivement des styles inline compatibles Gmail / Outlook / Thunderbird.
 */
export function buildMailData (dossier, {
  kind = 'SYNTHESE',
  steps: customSteps = null,
  sections: rawSections = {},
  signature = {},
  categoryOf = null,
  // Éléments décochés dans le détail de l'extrait (identifiants) : tout est inclus par défaut
  excludedSteps = [],
  excludedParties = [],
  excludedAttachments = []
} = {}) {
  const skipStep = new Set(excludedSteps)
  const skipParty = new Set(excludedParties)
  const skipAtt = new Set(excludedAttachments)
  const stepAttachments = (step) => (step.attachments || []).filter((a) => !skipAtt.has(a.id))
  const sections = {
    parties: true,
    timeline: true,
    amounts: true,
    questions: true,
    bordereau: true,
    ...rawSections
  }
  const catOf = (key) => (categoryOf ? categoryOf(key) : CATEGORIES[key]) || { short: key, icon: '', color: '#475569' }
  const allSteps = [...(dossier.steps || [])].sort(byDate)
  const steps = selectSteps(dossier, { kind, steps: customSteps }).filter((s) => !skipStep.has(s.id))
  const total = steps.reduce((sum, s) => sum + (Number.parseFloat(s.amount) || 0), 0)
  const lastStep = allSteps[allSteps.length - 1] || null
  const daysSinceLast = lastStep ? Math.max(0, daysBetween(lastStep.date, todayISO()) ?? 0) : null

  const openQuestions = [
    ...steps.filter((s) => s.question?.trim() && !s.questionResolved).map((s) => ({ date: s.date, text: s.question.trim() })),
    ...(dossier.globalQuestions || []).filter((q) => q.status !== 'RESOLVED' && q.text?.trim()).map((q) => ({ date: '', text: q.text.trim() }))
  ]
  const asksQuestions = sections.questions && openQuestions.length > 0
  // Relance et mise en demeure exigent une réponse ; ailleurs (synthèse pour un expert,
  // point d'étape), les questions sont présentées comme celles que se pose l'expéditeur.
  const questionsHeading = kind === 'RELANCE' || kind === 'FORMEL'
    ? 'Points nécessitant votre position écrite'
    : 'Questions que je me pose'

  const oneLine = (value) => String(value || '').replace(/\s+/g, ' ').trim()
  const meta = dossier.meta || {}
  const reference = oneLine(meta.ref)
  const project = oneLine(meta.project)
  const comment = oneLine(meta.comment)
  const object = oneLine(meta.object)
  const status = oneLine(meta.status)

  const kindDef = MAIL_KIND_MAP[kind] || MAIL_KIND_MAP.SYNTHESE
  const subject = `${reference ? `${reference} — ` : (dossier.name ? `${oneLine(dossier.name)} — ` : '')}${kindDef.subject}`

  const parties = [...(dossier.parties || [])]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .filter((p) => (p.name?.trim() || p.role?.trim()) && !skipParty.has(p.id))

  const attachments = steps.flatMap((s) => stepAttachments(s).filter((a) => a.code || a.name || a.url).map((a) => ({ step: s, a })))

  const introByKind = {
    SYNTHESE: "Afin de faciliter l'instruction de ce dossier, vous trouverez ci-dessous la synthèse factuelle, la chronologie des événements et les pièces justificatives associées.",
    RELANCE: `Je reviens vers vous au sujet du dossier ci-dessous, resté sans avancée depuis le ${lastStep ? formatDateFR(lastStep.date) : formatDateFR(todayISO())}${daysSinceLast ? ` (${daysSinceLast} jours)` : ''}.`,
    POINT: "Voici un point d'étape synthétique reprenant les derniers éléments intervenus sur le dossier.",
    FORMEL: `Malgré mes précédents échanges${lastStep ? ` (dernier élément en date du ${formatDateFR(lastStep.date)}${daysSinceLast ? `, soit ${daysSinceLast} jours` : ''})` : ''}, ce dossier demeure en attente de règlement ou de position motivée. Vous trouverez ci-dessous l'état chronologique complet et les justificatifs opposables.`
  }

  const outroByKind = {
    SYNTHESE: asksQuestions
      ? 'Je reste à votre disposition pour tout complément et vous remercie par avance de votre éclairage sur les questions que je me pose.'
      : 'Je reste à votre disposition pour tout complément.',
    RELANCE: "Je vous remercie de bien vouloir m'indiquer par écrit, dans les meilleurs délais, la suite réservée aux points en attente ainsi que votre calendrier de traitement.",
    POINT: "Je vous remercie par avance de votre retour sur ces éléments.",
    FORMEL: "À défaut de réponse écrite motivée sous quinzaine à compter de ce message, je me verrai contraint de saisir le service réclamations puis, le cas échéant, le Médiateur de l'Assurance."
  }

  const sigName = String(signature?.name || '').trim() || '[Nom, prénom]'
  const sigRef = reference ? `Référence dossier : ${reference}` : ''
  const sigContact = [String(signature?.phone || '').trim(), String(signature?.email || '').trim()].filter(Boolean).join(' · ') || '[Téléphone / courriel]'

  /* ------------------------------------------------------------- Texte brut */
  const lines = ['Madame, Monsieur,', '']
  lines.push(introByKind[kind] || introByKind.SYNTHESE)

  const summaryItems = [
    project && `Projet : ${project}`,
    object && `Objet : ${object}`,
    reference && `Référence : ${reference}`,
    status && `État actuel : ${status}`,
    comment && `Commentaires : ${comment}`,
    sections.amounts && total > 0 && `Sommes engagées / chiffrées : ${formatCurrency(total)}`
  ].filter(Boolean)
  if (summaryItems.length) {
    lines.push('', '— SYNTHÈSE DU DOSSIER —')
    summaryItems.forEach((item) => lines.push(`• ${item}`))
  }

  if (sections.parties && parties.length) {
    lines.push('', '— PARTIES —')
    for (const p of parties) {
      const head = [p.role, p.name].filter(Boolean).join(' : ')
      const extra = [p.address, p.identifiers, p.references, p.contact].filter(Boolean).join(' — ')
      lines.push(`• ${head}${extra ? ` — ${extra}` : ''}`)
    }
  }

  if (sections.timeline && steps.length) {
    lines.push('', kind === 'POINT' ? '— DERNIERS ÉVÉNEMENTS —' : '— CHRONOLOGIE FACTUELLE —')
    for (const step of steps) {
      const details = []
      const who = actorsLabel(step)
      if (who) details.push(who)
      const ch = channelOf(step.channel)
      if (ch) details.push(ch.short)
      if (sections.amounts && Number.parseFloat(step.amount) > 0) details.push(formatCurrency(step.amount))
      const codes = stepAttachments(step).map((a) => a.code || a.name).filter(Boolean)
      if (codes.length) details.push(codes.join(', '))
      const linkLabels = (step.links || []).filter((l) => l.url).map((l) => (l.label ? `${l.label} : ${l.url}` : l.url))
      if (linkLabels.length) details.push(linkLabels.join(' ; '))
      const suffix = details.length ? ` (${details.join(' · ')})` : ''
      lines.push(`• ${formatDateFR(step.date)}${step.time ? ` ${step.time}` : ''} — ${oneLine(step.fact)}${suffix}`)
    }
  }

  if (asksQuestions) {
    lines.push('', `— ${questionsHeading.toUpperCase()} —`)
    openQuestions.forEach((q, i) => lines.push(`${i + 1}. ${q.date ? `[${formatDateFR(q.date)}] ` : ''}${q.text}`))
  }

  if (sections.bordereau && attachments.length) {
    lines.push('', '— BORDEREAU DES PIÈCES JOINTES —')
    attachments.forEach(({ step: s, a }) => {
      lines.push(`• ${a.code || 'PJ'} — ${a.name || 'document'} (${formatDateFR(s.date)}) — ${pjFilename(a, s.date)}${a.url ? ` — ${a.url}` : ''}`)
    })
  }

  lines.push('', outroByKind[kind] || outroByKind.SYNTHESE)
  lines.push('', "Dans l'attente de votre retour, je vous prie d'agréer, Madame, Monsieur, l'expression de mes salutations distinguées.")
  lines.push('', sigName)
  if (sigRef) lines.push(sigRef)
  lines.push(sigContact)

  const text = lines.join('\n')
  const fullText = `Objet : ${subject}\n\n${text}`

  /* ------------------------------------------------ HTML inline (Gmail-safe) */
  const showAmountCol = Boolean(sections.amounts && total > 0)
  const h = []
  h.push('<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#0f172a;max-width:780px;">')
  h.push('<p style="margin:0 0 12px 0;">Madame, Monsieur,</p>')
  h.push(`<p style="margin:0 0 16px 0;">${escHtml(introByKind[kind] || introByKind.SYNTHESE)}</p>`)

  // Bandeau synthèse
  const metaRows = [
    reference && ['Référence', reference],
    project && ['Projet', project],
    object && ['Objet', object],
    status && ['État actuel', status],
    comment && ['Commentaires', comment],
    sections.amounts && total > 0 && ['Total chiffré', formatCurrency(total)]
  ].filter(Boolean)

  if (metaRows.length) {
    h.push('<div style="background:#f8fafc;border:1px solid #cbd5e1;border-left:4px solid #2563eb;border-radius:6px;padding:12px 16px;margin:0 0 18px 0;">')
    h.push('<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#475569;margin:0 0 8px 0;">Synthèse du dossier</div>')
    h.push('<table cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;font-size:13px;">')
    for (const [k, v] of metaRows) {
      h.push(`<tr><td style="padding:2px 12px 2px 0;color:#64748b;font-weight:600;white-space:nowrap;vertical-align:top;">${escHtml(k)}</td><td style="padding:2px 0;color:#0f172a;">${k === 'Total chiffré' ? `<b>${escHtml(v)}</b>` : escHtml(v)}</td></tr>`)
    }
    h.push('</table></div>')
  }

  // Questions en attente (en avant pour la relance et la mise en demeure, sinon après la chronologie)
  const renderQuestionsHtml = () => {
    if (!asksQuestions) return ''
    const q = []
    q.push('<div style="background:#f5f3ff;border:1px solid #ddd6fe;border-left:4px solid #7c3aed;border-radius:6px;padding:12px 16px;margin:0 0 18px 0;">')
    q.push(`<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#6d28d9;margin:0 0 8px 0;">${escHtml(questionsHeading)}</div>`)
    q.push('<ol style="margin:0;padding-left:20px;font-size:13.5px;color:#1e293b;">')
    for (const item of openQuestions) {
      const dateTag = item.date ? `<span style="color:#64748b;font-size:12px;">[${escHtml(formatDateFR(item.date))}] </span>` : ''
      q.push(`<li style="margin:0 0 6px 0;">${dateTag}${linkifyHtml(item.text)}</li>`)
    }
    q.push('</ol></div>')
    return q.join('')
  }

  if (kind === 'RELANCE' || kind === 'FORMEL') {
    h.push(renderQuestionsHtml())
  }

  // Chronologie : blocs pleine largeur (date + méta au-dessus, texte pleine largeur, pièces/liens en dessous)
  if (sections.timeline && steps.length) {
    h.push(`<div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#334155;margin:0 0 10px 0;">${kind === 'POINT' ? 'Derniers événements' : 'Chronologie factuelle'}</div>`)

    for (const step of steps) {
      const cat = catOf(step.category)
      const catColor = cat.color || '#475569'
      const who = actorsLabel(step)
      const ch = channelOf(step.channel)
      const amt = Number.parseFloat(step.amount) || 0

      const headBits = [
        `<b style="color:#0f172a;font-size:13.5px;">${escHtml(formatDateFR(step.date))}${step.time ? ` <span style="font-weight:400;color:#64748b;font-size:12px;">${escHtml(step.time)}</span>` : ''}</b>`,
        `<span style="display:inline-block;padding:1px 7px;border-radius:99px;font-size:11px;font-weight:600;background:#f1f5f9;color:${escHtml(catColor)};">${escHtml(cat.short)}</span>`,
        who ? `<span style="color:#475569;font-size:12.5px;">${escHtml(who)}</span>` : '',
        ch ? `<span style="color:#64748b;font-size:12px;">${escHtml(ch.short)}</span>` : '',
        sections.amounts && amt > 0 ? `<b style="color:#0f172a;font-size:12.5px;">${escHtml(formatCurrency(amt))}</b>` : ''
      ].filter(Boolean).join(' <span style="color:#cbd5e1;">·</span> ')

      const refs = []
      for (const a of stepAttachments(step)) {
        const label = a.code ? `${a.code}${a.name ? ` · ${a.name}` : ''}` : (a.name || 'PJ')
        const href = safeUrl(a.url)
        refs.push(href
          ? `<a href="${escHtml(href)}" target="_blank" rel="noopener noreferrer" style="color:#1d4ed8;text-decoration:underline;font-weight:600;">📎 ${escHtml(label)}</a>`
          : `<span style="color:#334155;font-weight:600;">📎 ${escHtml(label)}</span>`)
      }
      for (const l of step.links || []) {
        const href = safeUrl(l.url)
        if (!href) continue
        refs.push(`<a href="${escHtml(href)}" target="_blank" rel="noopener noreferrer" style="color:#1d4ed8;text-decoration:underline;">🔗 ${escHtml(l.label || urlHostLabel(href))}</a>`)
      }

      h.push(`<div style="border:1px solid #e2e8f0;border-left:3px solid ${escHtml(catColor)};border-radius:6px;padding:10px 14px;margin:0 0 10px 0;background:#ffffff;">`)
      h.push(`<div style="margin:0 0 6px 0;line-height:1.4;">${headBits}</div>`)
      h.push(`<div style="font-size:13.5px;line-height:1.55;color:#1e293b;">${linkifyHtml(step.fact)}</div>`)
      if (step.impact?.trim()) {
        h.push(`<div style="margin-top:5px;font-size:12.5px;color:#475569;">&rarr; ${escHtml(step.impact)}</div>`)
      }
      if (refs.length) {
        h.push(`<div style="margin-top:8px;padding-top:7px;border-top:1px dashed #e2e8f0;font-size:12.5px;line-height:1.6;">${refs.join(' &nbsp;&middot;&nbsp; ')}</div>`)
      }
      h.push('</div>')
    }

    if (showAmountCol) {
      h.push(`<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:8px 14px;margin:0 0 18px 0;font-size:13px;color:#334155;text-align:right;">Total chiffré : <b style="color:#0f172a;">${escHtml(formatCurrency(total))}</b></div>`)
    } else {
      h.push('<div style="height:8px;"></div>')
    }
  }

  if (kind !== 'RELANCE' && kind !== 'FORMEL') {
    h.push(renderQuestionsHtml())
  }

  // Parties
  if (sections.parties && parties.length) {
    h.push('<div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#334155;margin:0 0 6px 0;">Parties concernées</div>')
    h.push('<ul style="margin:0 0 18px 0;padding-left:18px;font-size:13px;color:#334155;">')
    for (const p of parties) {
      const head = [p.role, p.name].filter(Boolean).join(' — ')
      const extra = [p.address, p.identifiers, p.references, p.contact].filter(Boolean).join(' · ')
      h.push(`<li style="margin:0 0 4px 0;"><b>${escHtml(head)}</b>${extra ? `<span style="color:#64748b;"> — ${escHtml(extra)}</span>` : ''}</li>`)
    }
    h.push('</ul>')
  }

  // Bordereau des pièces jointes
  if (sections.bordereau && attachments.length) {
    h.push('<div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#334155;margin:0 0 6px 0;">Bordereau des pièces jointes</div>')
    h.push('<ul style="margin:0 0 18px 0;padding-left:18px;font-size:13px;color:#334155;">')
    for (const { step: s, a } of attachments) {
      const title = `${a.code || 'PJ'} — ${a.name || 'document'}`
      const href = safeUrl(a.url)
      const linkHtml = href
        ? `<a href="${escHtml(href)}" target="_blank" rel="noopener noreferrer" style="color:#1d4ed8;text-decoration:underline;font-weight:600;">${escHtml(title)}</a>`
        : `<b>${escHtml(title)}</b>`
      h.push(`<li style="margin:0 0 4px 0;">${linkHtml} <span style="color:#64748b;font-size:12px;">(${escHtml(formatDateFR(s.date))})</span></li>`)
    }
    h.push('</ul>')
  }

  h.push(`<p style="margin:0 0 12px 0;">${escHtml(outroByKind[kind] || outroByKind.SYNTHESE)}</p>`)
  h.push('<p style="margin:0 0 16px 0;">Dans l\'attente de votre retour, je vous prie d\'agréer, Madame, Monsieur, l\'expression de mes salutations distinguées.</p>')
  h.push(`<p style="margin:0;color:#334155;"><b>${escHtml(sigName)}</b>${sigRef ? `<br><span style="font-size:12.5px;color:#64748b;">${escHtml(sigRef)}</span>` : ''}<br><span style="font-size:12.5px;color:#64748b;">${escHtml(sigContact)}</span></p>`)
  h.push('</div>')

  return {
    subject,
    html: h.join(''),
    text,
    fullText,
    stepsCount: steps.length,
    openQuestionsCount: openQuestions.length,
    attachmentsCount: attachments.length,
    total,
    daysSinceLast
  }
}

/** Rétro-compatibilité : retourne le courrier complet en texte brut (`Objet : …`). */
export function buildMail (dossier, options = {}) {
  return buildMailData(dossier, options).fullText
}
