/* Analytical Dashboard v2.0 — Workflow module (Batch 2: Notes, Tags, Reminders, Stages, Snooze). */
(() => {
  'use strict';

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const TAG_COLORS = ['accent', 'info', 'warn', 'bad', 'neutral'];
  const STAGES = [
    { id: '', label: 'None' },
    { id: 'screening', label: 'Screening' },
    { id: 'interview', label: 'Interview' },
    { id: 'final', label: 'Final Round' },
    { id: 'offer', label: 'Offer' },
    { id: 'rejected', label: 'Rejected' },
    { id: 'withdrawn', label: 'Withdrawn' },
  ];

  // ---------------- F6: Rich Per-Job Notes
  function getNotes(job, state) {
    if (!state || !job) return [];
    return state.data.notes[state.keyOf(job)] || [];
  }
  function addNote(job, text, state) {
    const clean = String(text || '').trim();
    if (!clean || !state || !job) return null;
    const key = state.keyOf(job);
    const list = state.data.notes[key] || (state.data.notes[key] = []);
    const note = { id: 'n-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 5), text: clean.slice(0, 2000), ts: new Date().toISOString() };
    list.push(note);
    state.saveKey('notes');
    state.logActivity('Add note', `${job.company}: ${clean.slice(0, 50)}`);
    return note;
  }
  function deleteNote(job, noteId, state) {
    if (!state || !job) return;
    const key = state.keyOf(job);
    const list = state.data.notes[key];
    if (!Array.isArray(list)) return;
    state.data.notes[key] = list.filter(n => n.id !== noteId);
    if (!state.data.notes[key].length) delete state.data.notes[key];
    state.saveKey('notes');
    state.logActivity('Delete note', job.company);
  }

  // ---------------- F7: Custom User Tags
  function getTags(job, state) {
    if (!state || !job) return [];
    return state.data.tags[state.keyOf(job)] || [];
  }
  function getTagColor(name, state) {
    return state?.data?.tagDefs?.[name]?.color || 'accent';
  }
  function addTag(job, rawName, color, state) {
    const name = String(rawName || '').trim().slice(0, 28);
    if (!name || !state || !job) return false;
    const key = state.keyOf(job);
    if (!state.data.tagDefs[name]) {
      state.data.tagDefs[name] = { color: TAG_COLORS.includes(color) ? color : TAG_COLORS[Object.keys(state.data.tagDefs).length % TAG_COLORS.length] };
      state.saveKey('tagDefs');
    } else if (color && TAG_COLORS.includes(color)) {
      state.data.tagDefs[name].color = color;
      state.saveKey('tagDefs');
    }
    const list = state.data.tags[key] || (state.data.tags[key] = []);
    if (!list.includes(name)) {
      list.push(name);
      state.saveKey('tags');
      state.logActivity('Tag role', `${job.company} → #${name}`);
      return true;
    }
    return false;
  }
  function removeTag(job, name, state) {
    if (!state || !job) return;
    const key = state.keyOf(job);
    if (!Array.isArray(state.data.tags[key])) return;
    state.data.tags[key] = state.data.tags[key].filter(t => t !== name);
    if (!state.data.tags[key].length) delete state.data.tags[key];
    state.saveKey('tags');
    state.logActivity('Remove tag', `${job.company} − #${name}`);
  }
  function tagCls(color) {
    return color === 'accent' ? 'good' : color === 'info' ? 'info' : color === 'warn' ? 'warn' : color === 'bad' ? 'bad' : '';
  }

  // ---------------- F8: Follow-Up Reminders
  function getReminder(job, state) {
    if (!state || !job) return null;
    return state.data.reminders[state.keyOf(job)] || null;
  }
  function setReminder(job, dueDate, note, state) {
    if (!state || !job || !dueDate) return null;
    const key = state.keyOf(job);
    const now = new Date().toISOString();
    const cur = state.data.reminders[key];
    state.data.reminders[key] = {
      due: String(dueDate).slice(0, 10),
      note: String(note || '').trim().slice(0, 200),
      done: false,
      createdAt: cur?.createdAt || now,
      updatedAt: now,
    };
    state.saveKey('reminders');
    state.logActivity('Set reminder', `${job.company} on ${dueDate}`);
    return state.data.reminders[key];
  }
  function shiftReminder(key, days, state) {
    if (!state || !state.data.reminders[key]) return;
    const r = state.data.reminders[key];
    const base = new Date(Math.max(Date.now(), Date.parse(r.due + 'T00:00:00')));
    base.setDate(base.getDate() + days);
    r.due = base.toISOString().slice(0, 10);
    r.done = false;
    r.updatedAt = new Date().toISOString();
    state.saveKey('reminders');
    state.logActivity('Reschedule reminder', `+${days}d → ${r.due}`);
  }
  function completeReminder(key, state) {
    if (!state || !state.data.reminders[key]) return;
    state.data.reminders[key].done = true;
    state.data.reminders[key].updatedAt = new Date().toISOString();
    state.saveKey('reminders');
    state.logActivity('Complete reminder', key);
  }
  function clearReminder(job, state) {
    if (!state || !job) return;
    delete state.data.reminders[state.keyOf(job)];
    state.saveKey('reminders');
    state.logActivity('Clear reminder', job.company);
  }
  function dueReminders(jobs, state) {
    if (!state) return [];
    const today = new Date().toISOString().slice(0, 10);
    const byKey = new Map((jobs || []).map(j => [state.keyOf(j), j]));
    const out = [];
    Object.entries(state.data.reminders || {}).forEach(([k, r]) => {
      if (!r || r.done) return;
      if (r.due <= today) {
        out.push({ key: k, reminder: r, job: byKey.get(k) || null, overdue: r.due < today });
      }
    });
    return out.sort((a, b) => a.reminder.due.localeCompare(b.reminder.due));
  }

  // ---------------- F9: Extended Application Pipeline Stages & Timeline
  function getStage(job, state) {
    if (!state || !job) return null;
    return state.data.stages[state.keyOf(job)] || null;
  }
  function setStage(job, stageId, note, state) {
    if (!state || !job) return;
    const key = state.keyOf(job);
    const now = new Date().toISOString();
    if (!stageId) {
      delete state.data.stages[key];
      state.saveKey('stages');
      state.logActivity('Clear stage', job.company);
      return;
    }
    const cur = state.data.stages[key] || { stage: '', updatedAt: now, history: [] };
    cur.stage = stageId;
    cur.updatedAt = now;
    cur.history = [...(cur.history || []), { stage: stageId, ts: now, note: String(note || '').slice(0, 120) }];
    state.data.stages[key] = cur;
    state.saveKey('stages');
    state.logActivity('Stage → ' + stageLabel(stageId), `${job.company} · ${job.title}`);
  }
  function stageLabel(id) {
    return (STAGES.find(s => s.id === id) || {}).label || id || '';
  }

  // ---------------- F10: Role Snooze
  function isSnoozed(job, state) {
    if (!state || !job) return false;
    const sn = state.data.snoozes[state.keyOf(job)];
    if (!sn || !sn.until) return false;
    if (Date.parse(sn.until) <= Date.now()) {
      delete state.data.snoozes[state.keyOf(job)];
      state.saveKey('snoozes');
      return false;
    }
    return true;
  }
  function snoozeJob(job, hours, state, reason = '') {
    if (!state || !job) return null;
    const key = state.keyOf(job);
    const until = new Date(Date.now() + hours * 3600e3).toISOString();
    state.data.snoozes[key] = { until, reason: String(reason || '').slice(0, 100), createdAt: new Date().toISOString() };
    state.saveKey('snoozes');
    state.logActivity(`Snooze ${hours >= 24 ? Math.round(hours / 24) + 'd' : hours + 'h'}`, `${job.company} · ${job.title}`);
    return until;
  }
  function unsnoozeKey(key, state) {
    if (!state) return;
    delete state.data.snoozes[key];
    state.saveKey('snoozes');
    state.logActivity('Unsnooze', key);
  }
  function activeSnoozes(jobs, state) {
    if (!state) return [];
    const now = Date.now();
    const byKey = new Map((jobs || []).map(j => [state.keyOf(j), j]));
    const out = [];
    let dirty = false;
    Object.entries(state.data.snoozes || {}).forEach(([k, sn]) => {
      if (!sn || Date.parse(sn.until) <= now) { delete state.data.snoozes[k]; dirty = true; return; }
      out.push({ key: k, snooze: sn, job: byKey.get(k) || null });
    });
    if (dirty) state.saveKey('snoozes');
    return out.sort((a, b) => a.snooze.until.localeCompare(b.snooze.until));
  }

  // ---------------- Row meta badges & UI renderers
  function rowBadges(job, state) {
    if (!state) return '';
    const notes = getNotes(job, state);
    const tags = getTags(job, state);
    const stg = getStage(job, state);
    const rem = getReminder(job, state);
    const parts = [];
    if (stg?.stage) parts.push(`<span class="tag info" data-testid="badge-stage">${esc(stageLabel(stg.stage))}</span>`);
    tags.forEach(t => parts.push(`<span class="tag ${tagCls(getTagColor(t, state))}" data-testid="badge-tag">#${esc(t)}</span>`));
    if (notes.length) parts.push(`<span class="tag" data-testid="badge-note" title="${esc(notes[notes.length - 1].text.slice(0, 120))}">📝 ${notes.length}</span>`);
    if (rem && !rem.done) {
      const overdue = rem.due < new Date().toISOString().slice(0, 10);
      parts.push(`<span class="tag ${overdue ? 'bad' : 'warn'}" data-testid="badge-reminder" title="${esc(rem.note || 'Follow-up reminder')}">⏰ ${esc(rem.due)}</span>`);
    }
    return parts.join('');
  }

  function renderDueBanner(jobs, state) {
    const due = dueReminders(jobs, state);
    if (!due.length) return '';
    return `<div class="note warn due-banner" data-testid="banner-due-reminders">
      <span><b>${due.length} follow-up reminder${due.length === 1 ? '' : 's'} due</b>:
      ${due.slice(0, 3).map(d => `<span class="due-item">${esc(d.job?.company || 'Role')}${d.job ? ` (${esc(d.job.title.slice(0, 28))})` : ''} — ${esc(d.reminder.due)}${d.overdue ? ' overdue' : ''}
        <button class="btn sm ghost" data-rem-shift="${esc(d.key)}" data-rem-days="1">+1d</button>
        <button class="btn sm ghost" data-rem-shift="${esc(d.key)}" data-rem-days="3">+3d</button>
        <button class="btn sm" data-rem-done="${esc(d.key)}" data-testid="button-rem-done-${esc(d.key)}">Done</button></span>`).join(' ')}
      ${due.length > 3 ? ` <button class="btn sm ghost" data-act="open-reminders">View all (${due.length})</button>` : ''}</span>
    </div>`;
  }

  function renderRemindersModal(jobs, state) {
    const byKey = new Map((jobs || []).map(j => [state.keyOf(j), j]));
    const items = Object.entries(state?.data?.reminders || {})
      .filter(([, r]) => r && !r.done)
      .sort((a, b) => a[1].due.localeCompare(b[1].due));
    const snoozed = activeSnoozes(jobs, state);
    return `<div class="in" data-testid="modal-reminders">
      <div class="dhead"><div><h2 class="h2">Reminders &amp; snoozed roles</h2><p class="sub">${items.length} active reminders · ${snoozed.length} snoozed</p></div><button class="btn ghost icon x" data-act="close-modal" aria-label="Close">×</button></div>
      <div class="step"><h3>Follow-up reminders</h3>
        ${items.length ? items.map(([k, r]) => {
          const j = byKey.get(k);
          const overdue = r.due < new Date().toISOString().slice(0, 10);
          return `<div class="rem-row"><div><b>${esc(j?.title || k)}</b><div class="sub">${esc(j?.company || '')} · Due <span class="${overdue ? 'danger-txt' : ''}">${esc(r.due)}</span>${r.note ? ' · ' + esc(r.note) : ''}</div></div>
            <div class="links"><button class="btn sm" data-rem-shift="${esc(k)}" data-rem-days="1">+1d</button><button class="btn sm" data-rem-shift="${esc(k)}" data-rem-days="3">+3d</button><button class="btn sm primary" data-rem-done="${esc(k)}">Done</button></div></div>`;
        }).join('') : '<p class="sub">No active follow-up reminders.</p>'}
      </div>
      <div class="step"><h3>Snoozed roles</h3>
        ${snoozed.length ? snoozed.map(s => `<div class="rem-row"><div><b>${esc(s.job?.title || s.key)}</b><div class="sub">${esc(s.job?.company || '')} · Until ${esc(s.snooze.until.slice(0, 16).replace('T', ' '))} UTC</div></div>
          <button class="btn sm" data-unsnooze="${esc(s.key)}" data-testid="button-unsnooze-${esc(s.key)}">Restore</button></div>`).join('') : '<p class="sub">No snoozed roles.</p>'}
      </div>
    </div>`;
  }

  // ---------------- F13: Compensation / CTC & Recruiter Tracker
  function getMeta(job, state) {
    if (!state || !job) return {};
    return state.data.meta[state.keyOf(job)] || {};
  }
  function saveMeta(job, patch, state) {
    if (!state || !job) return;
    const key = state.keyOf(job);
    state.data.meta[key] = { ...(state.data.meta[key] || {}), ...patch, updatedAt: new Date().toISOString() };
    state.saveKey('meta');
    state.logActivity('Update CTC/recruiter', job.company);
  }

  // ---------------- F14: Outreach & Cover-Note Template Generator
  const DEFAULT_TEMPLATES = {
    recruiter: 'Hi {recruiter},\n\nI saw the {title} opening at {company} ({location}). I bring 8+ years of hands-on leadership in analytics using {tools} and would love to discuss how I can contribute to your team.\n\nHappy to share my resume or hop on a quick call.\n\nBest regards,',
    referral: 'Hi [Name],\n\nHope you are doing well! I am applying for the {title} role at {company} ({location}). My background spans {tools} and senior analytics leadership. Would you be open to sharing a referral?\n\nRole link: {url}\n\nThanks!',
    cover: 'Dear Hiring Manager,\n\nI am writing to express my strong interest in the {title} role at {company}. With 8+ years of experience driving data-backed decisions using {tools}, I have consistently delivered measurable impact in analytics strategy, executive reporting, and team leadership.\n\nI would welcome the opportunity to discuss how my experience aligns with {company}\'s goals.\n\nSincerely,',
  };
  function getTemplate(kind, state) {
    return state?.data?.templates?.[kind] || DEFAULT_TEMPLATES[kind] || DEFAULT_TEMPLATES.recruiter;
  }
  function saveTemplate(kind, text, state) {
    if (!state) return;
    state.data.templates[kind] = String(text || '').slice(0, 4000);
    state.saveKey('templates');
    state.logActivity('Save template', kind);
  }
  function fillTemplate(kind, job, state, url) {
    const raw = getTemplate(kind, state);
    const meta = getMeta(job, state);
    const tools = [...(job.matched?.sas || []), ...(job.matched?.core_stack || [])].join(', ') || 'SAS, Python, SQL, and Advanced Excel';
    return raw
      .replaceAll('{title}', job.title || 'this role')
      .replaceAll('{company}', job.company || 'your company')
      .replaceAll('{location}', job.city || job.location || 'India')
      .replaceAll('{tools}', tools)
      .replaceAll('{recruiter}', meta.recruiter || 'Hiring Team')
      .replaceAll('{url}', url || job.apply_url || '');
  }

  // ---------------- F15: RFC-5545 .ics Calendar Export
  function buildIcs(job, dueDate, note, applyUrl) {
    const escIcs = s => String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
    const cleanDate = String(dueDate || new Date().toISOString().slice(0, 10)).replace(/-/g, '').slice(0, 8);
    const nextDay = (() => {
      const d = new Date(`${cleanDate.slice(0, 4)}-${cleanDate.slice(4, 6)}-${cleanDate.slice(6, 8)}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      return d.toISOString().slice(0, 10).replace(/-/g, '');
    })();
    const uid = `ad-${(job.id || Date.now())}-${cleanDate}@analytical-dashboard`;
    const dtstamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const summary = `Follow up: ${job.title} @ ${job.company}`;
    const desc = [note || '', applyUrl ? `Apply: ${applyUrl}` : '', `Location: ${job.location || job.city || ''}`].filter(Boolean).join('\n');
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Analytical Dashboard//Job Search//EN',
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART;VALUE=DATE:${cleanDate}`,
      `DTEND;VALUE=DATE:${nextDay}`,
      `SUMMARY:${escIcs(summary)}`,
      `DESCRIPTION:${escIcs(desc)}`,
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
  }
  function downloadIcs(job, dueDate, note, applyUrl) {
    const content = buildIcs(job, dueDate, note, applyUrl);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }));
    a.download = `followup-${String(job.company || 'role').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${String(dueDate || '').slice(0, 10)}.ics`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------------- F11: Application Pipeline Kanban Board
  const KANBAN_COLS = [
    { id: 'saved', label: 'Saved' },
    { id: 'applied', label: 'Applied' },
    { id: 'screening', label: 'Screening' },
    { id: 'interview', label: 'Interview' },
    { id: 'final', label: 'Final Round' },
    { id: 'offer', label: 'Offer' },
  ];
  function colOf(job, marks, state) {
    const stg = getStage(job, state)?.stage;
    if (stg && ['screening', 'interview', 'final', 'offer'].includes(stg)) return stg;
    if (stg === 'rejected' || stg === 'withdrawn') return 'closed';
    const mk = marks?.[job.id];
    if (mk === 'applied') return 'applied';
    if (mk === 'saved') return 'saved';
    return '';
  }
  function renderKanban(jobs, marks, state, liveFn, escFn, applyUrlFn) {
    const cols = KANBAN_COLS.map(c => ({ ...c, items: [] }));
    const colMap = new Map(cols.map(c => [c.id, c]));
    let closedCount = 0;
    (jobs || []).forEach(j => {
      const cid = colOf(j, marks, state);
      if (cid === 'closed') { closedCount++; return; }
      if (cid && colMap.has(cid)) colMap.get(cid).items.push(j);
    });
    const total = cols.reduce((s, c) => s + c.items.length, 0);
    return `<section class="view" data-testid="view-pipeline">
      <div class="head"><h2 class="h2">Application Pipeline</h2><span class="sub">${total} active tracked roles${closedCount ? ` · ${closedCount} rejected/withdrawn` : ''} · drag cards or use arrows to move stages</span></div>
      <div class="kanban" data-testid="kanban-board">
        ${cols.map((col, ci) => `<div class="kcol" data-kcol="${col.id}" data-testid="kcol-${col.id}">
          <div class="khead"><b>${escFn(col.label)}</b><span class="tag">${col.items.length}</span></div>
          <div class="kbody">
            ${col.items.length ? col.items.map(j => {
              const L = liveFn(j);
              const meta = getMeta(j, state);
              const rem = getReminder(j, state);
              const notes = getNotes(j, state);
              return `<div class="kcard" draggable="true" data-kcard="${escFn(j.id)}" data-testid="kcard-${escFn(j.id)}">
                <button class="t" data-open="${escFn(j.id)}">${escFn(j.title)}</button>
                <div class="sub">${escFn(j.company)} · <b>${L.total}</b></div>
                <div class="tags" style="margin-top:4px">
                  ${meta.ctcTarget ? `<span class="tag good">CTC ${escFn(meta.ctcTarget)}</span>` : ''}
                  ${meta.recruiter ? `<span class="tag info">${escFn(meta.recruiter)}</span>` : ''}
                  ${rem && !rem.done ? `<span class="tag warn">⏰ ${escFn(rem.due)}</span>` : ''}
                  ${notes.length ? `<span class="tag">📝 ${notes.length}</span>` : ''}
                </div>
                <div class="kactions">
                  ${ci > 0 ? `<button class="btn sm ghost" data-kmove="${escFn(j.id)}" data-kto="${KANBAN_COLS[ci - 1].id}" title="Move left" aria-label="Move to ${KANBAN_COLS[ci - 1].label}">←</button>` : ''}
                  ${ci < KANBAN_COLS.length - 1 ? `<button class="btn sm ghost" data-kmove="${escFn(j.id)}" data-kto="${KANBAN_COLS[ci + 1].id}" data-testid="kmove-right-${escFn(j.id)}" title="Move right" aria-label="Move to ${KANBAN_COLS[ci + 1].label}">→</button>` : ''}
                  <a class="btn sm ghost" href="${escFn(applyUrlFn(j))}" target="_blank" rel="noopener noreferrer">Open</a>
                </div>
              </div>`;
            }).join('') : '<div class="kempty sub">No roles</div>'}
          </div>
        </div>`).join('')}
      </div>
    </section>`;
  }

  // ---------------- F12: Side-by-Side Comparison Modal (Up to 4 Roles)
  function renderCompareModal(compareJobs, state, liveFn, escFn, applyUrlFn) {
    if (!compareJobs.length) {
      return `<div class="in" data-testid="modal-compare"><div class="dhead"><div><h2 class="h2">Compare roles</h2><p class="sub">Select up to 4 roles to compare side by side.</p></div><button class="btn ghost icon x" data-act="close-modal" aria-label="Close">×</button></div></div>`;
    }
    const rows = [
      ['Score / Band', j => { const L = liveFn(j); return `<b>${L.total}</b> (${escFn(L.band || 'OUT')})`; }],
      ['Seniority', j => escFn(j.score?.seniority_label || 'Not stated')],
      ['Experience', j => escFn(j.exp_years?.text || 'Not stated')],
      ['Employer Tier', j => escFn(j.tier || 'Non-target')],
      ['Location / Mode', j => escFn(`${(j.cities || [j.city]).join(', ')}${j.work_mode ? ' · ' + j.work_mode : ''}`)],
      ['Priority Stack', j => escFn([...(j.matched?.sas || []), ...(j.matched?.core_stack || [])].join(', ') || '—')],
      ['Penalties', j => escFn((j.penalized || []).length ? '−' + j.score?.penalty + ' (' + j.penalized.join(', ') + ')' : 'None')],
      ['Applicants', j => escFn(j.applicants_text || '—')],
      ['Platforms', j => escFn((j.platforms || []).join(', '))],
      ['Target CTC', j => escFn(getMeta(j, state).ctcTarget || '—')],
      ['Stage', j => escFn(stageLabel(getStage(j, state)?.stage || '') || '—')],
      ['Notes', j => escFn(String(getNotes(j, state).length))],
    ];
    return `<div class="in" data-testid="modal-compare">
      <div class="dhead"><div><h2 class="h2">Side-by-side comparison (${compareJobs.length}/4)</h2><p class="sub">Compare key criteria before applying.</p></div><div class="links"><button class="btn sm ghost" data-act="clear-compare">Clear</button><button class="btn ghost icon x" data-act="close-modal" aria-label="Close">×</button></div></div>
      <div class="tablewrap"><table class="cmp-table"><thead><tr><th>Metric</th>${compareJobs.map(j => `<th><b>${escFn(j.title)}</b><div class="sub">${escFn(j.company)}</div><button class="mini-x" data-cmp-remove="${escFn(j.id)}" aria-label="Remove from compare">Remove ×</button></th>`).join('')}</tr></thead>
      <tbody>${rows.map(([lbl, fn]) => `<tr><td><b>${escFn(lbl)}</b></td>${compareJobs.map(j => `<td>${fn(j)}</td>`).join('')}</tr>`).join('')}
      <tr><td><b>Apply</b></td>${compareJobs.map(j => `<td><a class="btn sm primary" href="${escFn(applyUrlFn(j))}" target="_blank" rel="noopener noreferrer">Apply</a></td>`).join('')}</tr></tbody></table></div>
    </div>`;
  }

  function renderDrawerSections(job, state, fmtIST, applyUrlVal) {
    if (!state) return '';
    const notes = getNotes(job, state);
    const tags = getTags(job, state);
    const stageObj = getStage(job, state);
    const rem = getReminder(job, state);
    const meta = getMeta(job, state);
    const snz = isSnoozed(job, state) ? state.data.snoozes[state.keyOf(job)] : null;
    const allTagNames = Object.keys(state.data.tagDefs || {}).filter(t => !tags.includes(t)).slice(0, 8);
    const tplKind = 'recruiter';
    const tplPreview = fillTemplate(tplKind, job, state, applyUrlVal || '');
    return `
    <div class="wf-section" data-testid="drawer-stage">
      <h3 class="h3">Pipeline stage &amp; snooze</h3>
      <div class="links" style="margin-top:8px">
        <select id="wf-stage-sel" data-wf-stage="${esc(job.id)}" data-testid="select-stage" aria-label="Pipeline stage">
          ${STAGES.map(s => `<option value="${s.id}"${(stageObj?.stage || '') === s.id ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}
        </select>
        ${snz ? `<button class="btn sm" data-unsnooze="${esc(state.keyOf(job))}" data-testid="button-unsnooze-drawer">Unsnooze</button>`
          : `<button class="btn sm" data-snooze="${esc(job.id)}" data-snooze-h="24" data-testid="button-snooze-24">Snooze 24h</button>
             <button class="btn sm" data-snooze="${esc(job.id)}" data-snooze-h="72">3d</button>
             <button class="btn sm" data-snooze="${esc(job.id)}" data-snooze-h="168">7d</button>`}
      </div>
      ${stageObj?.history?.length ? `<ul class="timeline">${stageObj.history.slice().reverse().map(h => `<li><b>${esc(stageLabel(h.stage))}</b> <span class="sub">${esc(fmtIST(h.ts))}</span>${h.note ? ` · ${esc(h.note)}` : ''}</li>`).join('')}</ul>` : ''}
    </div>

    <div class="wf-section" data-testid="drawer-meta">
      <h3 class="h3">Compensation &amp; recruiter tracker</h3>
      <div class="meta-grid">
        <label>Target CTC<input type="text" id="wf-meta-ctc-target" data-testid="input-meta-ctc" value="${esc(meta.ctcTarget || '')}" placeholder="e.g. 60 LPA"></label>
        <label>Quoted CTC<input type="text" id="wf-meta-ctc-quoted" value="${esc(meta.ctcQuoted || '')}" placeholder="e.g. 55-65 LPA"></label>
        <label>Notice fit<input type="text" id="wf-meta-notice" value="${esc(meta.noticeFit || '')}" placeholder="e.g. 60d OK"></label>
        <label>Recruiter<input type="text" id="wf-meta-recruiter" data-testid="input-meta-recruiter" value="${esc(meta.recruiter || '')}" placeholder="Name"></label>
        <label>Contact / LinkedIn<input type="text" id="wf-meta-contact" value="${esc(meta.contact || '')}" placeholder="Email or URL"></label>
        <label>App Ref ID<input type="text" id="wf-meta-ref" value="${esc(meta.refId || '')}" placeholder="Req / Ref #"></label>
      </div>
      <button class="btn sm primary" style="margin-top:8px" data-meta-save="${esc(job.id)}" data-testid="button-save-meta">Save details</button>
    </div>

    <div class="wf-section" data-testid="drawer-tags">
      <h3 class="h3">Tags</h3>
      <div class="tags" style="margin-top:8px">${tags.map(t => `<span class="tag ${tagCls(getTagColor(t, state))}">${esc(t)} <button class="mini-x" data-tag-del="${esc(job.id)}" data-tag-val="${esc(t)}" aria-label="Remove tag ${esc(t)}">×</button></span>`).join('') || '<span class="sub">No tags yet.</span>'}</div>
      <div class="row" style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
        <input type="text" id="wf-tag-input" data-testid="input-tag" placeholder="Add tag (e.g. Referral)" style="flex:1 1 140px;min-height:34px">
        <select id="wf-tag-color" aria-label="Tag color" style="min-height:34px">
          ${TAG_COLORS.map(c => `<option value="${c}">${c}</option>`).join('')}
        </select>
        <button class="btn sm primary" data-tag-add="${esc(job.id)}" data-testid="button-add-tag">Add</button>
      </div>
      ${allTagNames.length ? `<div class="tags" style="margin-top:6px">${allTagNames.map(t => `<button class="chip sm-chip" data-tag-quick="${esc(job.id)}" data-tag-val="${esc(t)}">+ ${esc(t)}</button>`).join('')}</div>` : ''}
    </div>

    <div class="wf-section" data-testid="drawer-reminder">
      <h3 class="h3">Follow-up reminder &amp; calendar</h3>
      <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center">
        <input type="date" id="wf-rem-date" data-testid="input-reminder-date" value="${esc(rem && !rem.done ? rem.due : '')}" style="min-height:34px">
        <input type="text" id="wf-rem-note" data-testid="input-reminder-note" value="${esc(rem && !rem.done ? rem.note : '')}" placeholder="Reminder note" style="flex:1 1 150px;min-height:34px">
        <button class="btn sm primary" data-rem-save="${esc(job.id)}" data-testid="button-save-reminder">Save</button>
        <button class="btn sm" data-ics-export="${esc(job.id)}" data-testid="button-export-ics">Export .ics</button>
        ${rem && !rem.done ? `<button class="btn sm ghost" data-rem-clear="${esc(job.id)}">Clear</button>` : ''}
      </div>
    </div>

    <div class="wf-section" data-testid="drawer-outreach">
      <h3 class="h3">Outreach &amp; cover-note generator</h3>
      <div class="links" style="margin-top:8px">
        <select id="wf-tpl-kind" data-tpl-job="${esc(job.id)}" data-testid="select-template" style="min-height:34px">
          <option value="recruiter">LinkedIn recruiter DM</option>
          <option value="referral">Referral request</option>
          <option value="cover">Cover note</option>
        </select>
        <button class="btn sm primary" data-tpl-copy="${esc(job.id)}" data-testid="button-copy-template">Copy text</button>
        <button class="btn sm ghost" data-tpl-save="${esc(job.id)}">Save as template</button>
      </div>
      <textarea id="wf-tpl-body" data-testid="textarea-template" rows="4" style="width:100%;margin-top:8px;padding:8px;border:1px solid var(--border-strong);border-radius:var(--r-md);background:var(--surface);color:var(--text);font:inherit;font-size:var(--text-xs)">${esc(tplPreview)}</textarea>
    </div>

    <div class="wf-section" data-testid="drawer-notes">
      <h3 class="h3">Notes (${notes.length})</h3>
      <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
        <textarea id="wf-note-input" data-testid="input-note" rows="2" placeholder="Add private note (searchable &amp; backed up locally)…" style="width:100%;padding:8px;border:1px solid var(--border-strong);border-radius:var(--r-md);background:var(--surface);color:var(--text);font:inherit;font-size:var(--text-sm)"></textarea>
        <button class="btn sm primary" data-note-add="${esc(job.id)}" data-testid="button-add-note">Add note</button>
      </div>
      ${notes.length ? `<div class="note-list">${notes.slice().reverse().map(n => `<div class="note-card"><div>${esc(n.text)}</div><div class="note-meta"><span class="sub">${esc(fmtIST(n.ts))}</span><button class="mini-x" data-note-del="${esc(job.id)}" data-note-id="${esc(n.id)}" aria-label="Delete note">×</button></div></div>`).join('')}</div>` : ''}
    </div>`;
  }

  window.ADWorkflow = {
    TAG_COLORS,
    STAGES,
    KANBAN_COLS,
    DEFAULT_TEMPLATES,
    getNotes, addNote, deleteNote,
    getTags, getTagColor, addTag, removeTag, tagCls,
    getReminder, setReminder, shiftReminder, completeReminder, clearReminder, dueReminders,
    getStage, setStage, stageLabel,
    isSnoozed, snoozeJob, unsnoozeKey, activeSnoozes,
    getMeta, saveMeta,
    getTemplate, saveTemplate, fillTemplate,
    buildIcs, downloadIcs,
    colOf, renderKanban,
    renderCompareModal,
    rowBadges,
    renderDueBanner,
    renderRemindersModal,
    renderDrawerSections,
  };
})();
