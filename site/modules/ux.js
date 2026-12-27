/* Analytical Dashboard v2.0 — Power-User UX, Views, Deep-Linking & Mobile (Batches 6, 7 & 10). */
(() => {
  'use strict';

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------------- F26: Command Palette (Ctrl+K / Cmd+K)
  function buildPaletteItems(ctx) {
    const items = [
      { group: 'Navigation', label: 'Go to Shortlist', hint: 'Tab', act: 'tab:shortlist' },
      { group: 'Navigation', label: 'Go to Pipeline (Kanban)', hint: 'Tab', act: 'tab:pipeline' },
      { group: 'Navigation', label: 'Go to Insights (Charts)', hint: 'Tab', act: 'tab:insights' },
      { group: 'Navigation', label: 'Go to Employers', hint: 'Tab', act: 'tab:employers' },
      { group: 'Navigation', label: 'Go to Search Launcher', hint: 'Tab', act: 'tab:launcher' },
      { group: 'Navigation', label: 'Go to Coverage', hint: 'Tab', act: 'tab:coverage' },
      { group: 'Navigation', label: 'Go to Logic / Score Simulator', hint: 'Tab', act: 'tab:logic' },
      { group: 'Actions', label: 'Start Speed-Triage Focus Mode', hint: 'Focus', act: 'triage' },
      { group: 'Actions', label: 'Open Reminders & Snoozed Roles', hint: 'Modal', act: 'reminders' },
      { group: 'Actions', label: 'Open Muted Companies & Keywords', hint: 'Modal', act: 'mutes' },
      { group: 'Actions', label: 'Open Side-by-Side Comparison', hint: 'Modal', act: 'compare' },
      { group: 'Actions', label: 'Keyboard Shortcuts Cheatsheet', hint: '?', act: 'shortcuts' },
      { group: 'Actions', label: 'Toggle Light / Dark Theme', hint: 'Theme', act: 'theme' },
      { group: 'Actions', label: 'Undo Last Action', hint: 'Ctrl+Z', act: 'undo' },
      { group: 'Actions', label: 'Redo Action', hint: 'Ctrl+Shift+Z', act: 'redo' },
      { group: 'Actions', label: 'Copy Shareable View Link', hint: 'Hash', act: 'copy-link' },
      { group: 'Actions', label: 'Open Data, Backup & Sync', hint: 'Modal', act: 'data-sync' },
      { group: 'Actions', label: 'Print / Save PDF Report', hint: 'Print', act: 'print' },
    ];
    if (ctx.presets) {
      ctx.presets.forEach(p => items.push({ group: 'Saved Views', label: `Apply View: ${p.name}`, hint: 'Preset', act: `preset:${p.id}` }));
    }
    (ctx.jobs || []).slice(0, 120).forEach(j => {
      items.push({ group: 'Roles', label: `${j.title} — ${j.company}`, hint: `${j.score?.total ?? ''}`, act: `open:${j.id}` });
    });
    (ctx.employers || []).slice(0, 100).forEach(e => {
      items.push({ group: 'Employers', label: e.name, hint: e.tier || '', act: `emp:${e.id}` });
    });
    return items;
  }

  function renderPaletteModal(items, query = '') {
    const q = String(query || '').trim().toLowerCase();
    const filtered = q ? items.filter(i => i.label.toLowerCase().includes(q) || i.group.toLowerCase().includes(q)) : items;
    const shown = filtered.slice(0, 30);
    return `<div class="in palette-in" data-testid="modal-palette">
      <div class="row" style="display:flex;gap:8px;align-items:center">
        <input type="search" id="palette-q" data-testid="input-palette" placeholder="Type a command, tab, view, role, or employer…" value="${esc(query)}" autofocus style="flex:1 1 auto">
        <button class="btn ghost icon" data-act="close-palette" aria-label="Close">×</button>
      </div>
      <div class="palette-list" id="palette-list">
        ${shown.length ? shown.map((it, idx) => `<button class="palette-item${idx === 0 ? ' active' : ''}" data-palette-act="${esc(it.act)}" data-testid="palette-item-${idx}">
          <span><b>${esc(it.label)}</b> <small class="muted">${esc(it.group)}</small></span>
          <span class="tag">${esc(it.hint)}</span>
        </button>`).join('') : '<p class="sub" style="padding:12px">No matching commands.</p>'}
      </div>
    </div>`;
  }

  // ---------------- F27: Keyboard Shortcuts Cheatsheet Modal
  function renderShortcutsModal() {
    const rows = [
      ['Ctrl/Cmd + K', 'Open Command Palette'],
      ['j / k', 'Move focus down / up across roles'],
      ['Enter / o', 'Open focused role drawer'],
      ['← / →', 'Step previous / next role inside drawer'],
      ['s', 'Save focused role'],
      ['a', 'Mark focused role Applied'],
      ['x', 'Skip focused role'],
      ['p', 'Pin / unpin focused role'],
      ['c', 'Add / remove focused role from Compare'],
      ['/', 'Focus search input'],
      ['Ctrl + Z', 'Undo last action'],
      ['Ctrl + Shift + Z', 'Redo action'],
      ['?', 'Open this shortcuts cheatsheet'],
      ['Esc', 'Close active drawer or modal'],
    ];
    return `<div class="in" data-testid="modal-shortcuts">
      <div class="dhead"><div><h2 class="h2">Keyboard shortcuts</h2><p class="sub">Navigate and triage roles without touching the mouse.</p></div><button class="btn ghost icon x" data-act="close-modal" aria-label="Close">×</button></div>
      <table style="width:100%"><tbody>${rows.map(([k, d]) => `<tr><td><kbd class="kbd">${esc(k)}</kbd></td><td>${esc(d)}</td></tr>`).join('')}</tbody></table>
    </div>`;
  }

  // ---------------- F29: Similar Roles (inside Drawer)
  function findSimilarRoles(job, allJobs) {
    if (!job || !allJobs) return [];
    const targetTools = new Set([...(job.matched?.sas || []), ...(job.matched?.core_stack || [])]);
    const targetSen = job.score?.seniority_label || '';
    return allJobs
      .filter(o => o.id !== job.id && !o.excluded && !o.closed)
      .map(o => {
        let sim = 0;
        if (o.category && o.category === job.category) sim += 2;
        if (o.city && o.city === job.city) sim += 2;
        if ((o.score?.seniority_label || '') === targetSen) sim += 3;
        const oTools = [...(o.matched?.sas || []), ...(o.matched?.core_stack || [])];
        oTools.forEach(t => { if (targetTools.has(t)) sim += 2; });
        return { job: o, sim };
      })
      .filter(x => x.sim >= 4)
      .sort((a, b) => b.sim - a.sim || (b.job.score?.total || 0) - (a.job.score?.total || 0))
      .slice(0, 4)
      .map(x => x.job);
  }

  function renderSimilarSection(job, allJobs) {
    const sims = findSimilarRoles(job, allJobs);
    if (!sims.length) return '';
    return `<div class="wf-section" data-testid="drawer-similar">
      <h3 class="h3">Similar roles</h3>
      <div class="sim-list">${sims.map(s => `<button class="sim-item" data-open="${esc(s.id)}"><b>${esc(s.title)}</b><span class="sub">${esc(s.company)} · ${esc(s.city || '')} · <b>${s.score?.total ?? ''}</b></span></button>`).join('')}</div>
    </div>`;
  }

  // ---------------- F30: Speed-Triage Focus Mode
  function renderTriageModal(job, idx, total, liveFn, applyUrlFn) {
    if (!job) {
      return `<div class="in" data-testid="modal-triage"><div class="dhead"><div><h2 class="h2">All caught up!</h2><p class="sub">No untriaged roles left in the current filtered queue.</p></div><button class="btn ghost icon x" data-act="close-modal" aria-label="Close">×</button></div></div>`;
    }
    const L = liveFn(job);
    const pct = total ? Math.round(((idx + 1) / total) * 100) : 0;
    const tools = [...(job.matched?.sas || []), ...(job.matched?.core_stack || [])];
    return `<div class="in" data-testid="modal-triage">
      <div class="dhead">
        <div><h2 class="h2">Speed-Triage Focus Mode</h2><p class="sub" data-testid="triage-progress">Role ${idx + 1} of ${total}</p></div>
        <button class="btn ghost icon x" data-act="close-modal" aria-label="Close">×</button>
      </div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <div class="triage-card">
        <div class="tags"><span class="tag info">${L.total} (${esc(L.band || 'OUT')})</span><span class="tag">${esc(job.score?.seniority_label || '')}</span>${job.exp_years?.text ? `<span class="tag">${esc(job.exp_years.text)}</span>` : ''}${tools.map(t => `<span class="tag good">${esc(t)}</span>`).join('')}</div>
        <h3 style="margin-top:10px;font-size:var(--text-lg)">${esc(job.title)}</h3>
        <div class="sub"><b>${esc(job.company)}</b> · ${esc(job.location || job.city || '')}${job.applicants_text ? ' · ' + esc(job.applicants_text) : ''}</div>
        ${job.excerpt ? `<p class="excerpt" style="margin-top:10px;max-height:180px;overflow:auto">${esc(job.excerpt)}</p>` : ''}
      </div>
      <div class="links" style="justify-content:space-between;flex-wrap:wrap">
        <div class="links">
          <button class="btn sm" data-triage-act="skip" data-triage-id="${esc(job.id)}" data-testid="triage-skip">Skip (x)</button>
          <button class="btn sm" data-triage-act="snooze" data-triage-id="${esc(job.id)}">Snooze 3d</button>
          <button class="btn sm" data-triage-act="save" data-triage-id="${esc(job.id)}" data-testid="triage-save">Save (s)</button>
          <button class="btn sm primary" data-triage-act="applied" data-triage-id="${esc(job.id)}" data-testid="triage-applied">Applied (a)</button>
        </div>
        <div class="links">
          <a class="btn sm" href="${esc(applyUrlFn(job))}" target="_blank" rel="noopener noreferrer">Open Listing</a>
          <button class="btn sm ghost" data-triage-act="next" data-testid="triage-next">Next →</button>
        </div>
      </div>
    </div>`;
  }

  // ---------------- F34: Pinned Roles & Recently Viewed
  function isPinned(job, state) {
    return !!(state && job && state.data.pins.includes(state.keyOf(job)));
  }
  function togglePin(job, state) {
    if (!state || !job) return false;
    const key = state.keyOf(job);
    const idx = state.data.pins.indexOf(key);
    if (idx >= 0) { state.data.pins.splice(idx, 1); state.saveKey('pins'); state.logActivity('Unpin role', job.company); return false; }
    state.data.pins.unshift(key);
    state.saveKey('pins'); state.logActivity('Pin role', `${job.company} · ${job.title}`);
    return true;
  }
  function recordRecent(job, state) {
    if (!state || !job) return;
    const key = state.keyOf(job);
    const list = (state.data.recent || []).filter(r => r.key !== key);
    list.unshift({ key, id: job.id, title: job.title, company: job.company, ts: new Date().toISOString() });
    state.data.recent = list.slice(0, 10);
    state.saveKey('recent');
  }
  function renderQuickDock(jobs, state) {
    if (!state) return '';
    const byKey = new Map((jobs || []).map(j => [state.keyOf(j), j]));
    const pinned = (state.data.pins || []).map(k => byKey.get(k)).filter(Boolean);
    if (!pinned.length) return '';
    return `<div class="quick-dock" data-testid="panel-quick-dock">
      <span class="sub"><b>Pinned (${pinned.length}):</b></span>
      ${pinned.slice(0, 8).map(j => `<span class="preset-chip"><button class="chip sm-chip" data-open="${esc(j.id)}">★ ${esc(j.company)} · ${esc(j.title.slice(0, 24))}</button><button class="mini-x" data-pin-toggle="${esc(j.id)}" aria-label="Unpin">×</button></span>`).join('')}
    </div>`;
  }
  function renderRecentModal(state) {
    const list = state?.data?.recent || [];
    return `<div class="in" data-testid="modal-recent">
      <div class="dhead"><div><h2 class="h2">Recently viewed (${list.length})</h2><p class="sub">Last 10 roles opened in the drawer.</p></div><button class="btn ghost icon x" data-act="close-modal" aria-label="Close">×</button></div>
      ${list.length ? list.map(r => `<div class="rem-row"><button class="btn sm ghost" data-open="${esc(r.id)}" data-close-modal="1"><b>${esc(r.title)}</b> — ${esc(r.company)}</button><span class="sub">${esc((r.ts || '').slice(11, 16))} UTC</span></div>`).join('') : '<p class="sub">No recently viewed roles yet.</p>'}
    </div>`;
  }

  // ---------------- F35: Shareable URL Hash Deep-Linking
  function encodeHash(tab, f, sort) {
    const params = new URLSearchParams();
    if (tab && tab !== 'shortlist') params.set('tab', tab);
    if (f.window) params.set('w', String(f.window));
    if (f.q) params.set('q', f.q);
    if (f.city) params.set('city', f.city);
    if (f.platform) params.set('plat', f.platform);
    if (f.category) params.set('cat', f.category);
    if (f.seniority) params.set('sen', f.seniority);
    if (f.remoteOnly) params.set('rem', '1');
    if (f.bands && f.bands.size) params.set('bands', [...f.bands].join(','));
    if (f.skills && f.skills.size) params.set('skills', [...f.skills].join(','));
    if (f.minScore) params.set('ms', String(f.minScore));
    if (f.minExp) params.set('me', String(f.minExp));
    if (sort && sort.key && sort.key !== 'posted') params.set('sort', sort.key);
    return params.toString() ? '#' + params.toString() : '';
  }
  function decodeHash(hashStr) {
    const raw = String(hashStr || '').replace(/^#/, '');
    if (!raw || raw === 'main') return null;
    const p = new URLSearchParams(raw);
    if (![...p.keys()].length) return null;
    return {
      tab: p.get('tab') || '',
      f: {
        window: p.has('w') ? +p.get('w') : undefined,
        q: p.get('q') ?? undefined,
        city: p.get('city') ?? undefined,
        platform: p.get('plat') ?? undefined,
        category: p.get('cat') ?? undefined,
        seniority: p.get('sen') ?? undefined,
        remoteOnly: p.has('rem') ? p.get('rem') === '1' : undefined,
        bands: p.get('bands') ? p.get('bands').split(',').filter(Boolean) : undefined,
        skills: p.get('skills') ? p.get('skills').split(',').filter(Boolean) : undefined,
        minScore: p.has('ms') ? +p.get('ms') : undefined,
        minExp: p.has('me') ? +p.get('me') : undefined,
      },
      sort: p.get('sort') || '',
    };
  }

  // ---------------- F31/F32/F33: View Options (Table/Cards, Density, Columns)
  function renderViewMenu(prefs) {
    const cols = prefs?.columns || {};
    const colLabels = [['location', 'Location'], ['posted', 'Posted'], ['applicants', 'Applicants'], ['platforms', 'Found on'], ['track', 'Track']];
    return `<div class="view-menu" data-testid="panel-view-menu">
      <div class="adv-item"><span>Layout</span>
        <div class="seg"><button aria-pressed="${prefs.viewMode !== 'cards'}" data-pref-view="table" data-testid="view-mode-table">Table</button><button aria-pressed="${prefs.viewMode === 'cards'}" data-pref-view="cards" data-testid="view-mode-cards">Cards</button></div>
      </div>
      <div class="adv-item"><span>Density</span>
        <select data-pref-density="1" data-testid="select-density">
          ${[['compact', 'Compact'], ['comfortable', 'Comfortable'], ['spacious', 'Spacious']].map(([v, l]) => `<option value="${v}"${prefs.density === v ? ' selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
      <div class="adv-item" style="flex-wrap:wrap"><span>Columns:</span>
        ${colLabels.map(([k, l]) => `<label class="check" style="min-height:28px;font-size:12px"><input type="checkbox" data-pref-col="${k}" data-testid="col-toggle-${k}"${cols[k] !== false ? ' checked' : ''}>${l}</label>`).join('')}
        <button class="btn sm ghost" data-act="reset-cols">Reset</button>
      </div>
    </div>`;
  }

  window.ADUX = {
    buildPaletteItems,
    renderPaletteModal,
    renderShortcutsModal,
    findSimilarRoles,
    renderSimilarSection,
    renderTriageModal,
    isPinned,
    togglePin,
    recordRecent,
    renderQuickDock,
    renderRecentModal,
    encodeHash,
    decodeHash,
    renderViewMenu,
  };
})();
