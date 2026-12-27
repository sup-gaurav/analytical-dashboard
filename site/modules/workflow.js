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

  function renderDrawerSections(job, state, fmtIST) {
    if (!state) return '';
    const notes = getNotes(job, state);
    const tags = getTags(job, state);
    const stageObj = getStage(job, state);
    const rem = getReminder(job, state);
    const snz = isSnoozed(job, state) ? state.data.snoozes[state.keyOf(job)] : null;
    const allTagNames = Object.keys(state.data.tagDefs || {}).filter(t => !tags.includes(t)).slice(0, 8);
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
      <h3 class="h3">Follow-up reminder</h3>
      <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center">
        <input type="date" id="wf-rem-date" data-testid="input-reminder-date" value="${esc(rem && !rem.done ? rem.due : '')}" style="min-height:34px">
        <input type="text" id="wf-rem-note" data-testid="input-reminder-note" value="${esc(rem && !rem.done ? rem.note : '')}" placeholder="Reminder note" style="flex:1 1 150px;min-height:34px">
        <button class="btn sm primary" data-rem-save="${esc(job.id)}" data-testid="button-save-reminder">Save</button>
        ${rem && !rem.done ? `<button class="btn sm ghost" data-rem-clear="${esc(job.id)}">Clear</button>` : ''}
      </div>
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
    getNotes, addNote, deleteNote,
    getTags, getTagColor, addTag, removeTag, tagCls,
    getReminder, setReminder, shiftReminder, completeReminder, clearReminder, dueReminders,
    getStage, setStage, stageLabel,
    isSnoozed, snoozeJob, unsnoozeKey, activeSnoozes,
    rowBadges,
    renderDueBanner,
    renderRemindersModal,
    renderDrawerSections,
  };
})();
