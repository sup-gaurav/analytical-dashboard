/* Analytical Dashboard v2.0 — Advanced Search, Highlighting, Presets, Advanced Filters & Mutes (Batch 1). */
(() => {
  'use strict';

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const BUILTIN_PRESETS = [
    {
      id: 'builtin-sas-leadership',
      builtin: true,
      name: 'SAS Leadership',
      f: { window: 0, bands: [], skills: ['SAS'], seniority: '', remoteOnly: false, minScore: 0, minExp: 0, noPenalty: false, hideTitleOnly: false, atsOnly: false, multiCityOnly: false, q: '' },
      sort: { key: 'score', dir: -1 },
    },
    {
      id: 'builtin-remote-senior',
      builtin: true,
      name: 'Remote Senior',
      f: { window: 0, bands: [], skills: [], seniority: '', remoteOnly: true, minScore: 65, minExp: 8, noPenalty: false, hideTitleOnly: false, atsOnly: false, multiCityOnly: false, q: '' },
      sort: { key: 'score', dir: -1 },
    },
    {
      id: 'builtin-low-competition',
      builtin: true,
      name: 'Low Competition ≤25',
      f: { window: 0, bands: [], skills: [], seniority: '', remoteOnly: false, minScore: 0, minExp: 0, noPenalty: false, hideTitleOnly: false, atsOnly: false, multiCityOnly: false, maxApplicants: 25, q: '' },
      sort: { key: 'applicants', dir: -1 },
    },
  ];

  // Tokenize supporting quoted phrases, /regex/, field:val, score>=75, -negation, OR
  function tokenize(raw) {
    const out = [];
    const rx = /(-?\/(?:\\.|[^/])+\/i?)|(-?[a-z]+:(?:"[^"]*"|\S+))|(-?(?:score|exp)\s*(?:>=|<=|>|<|=)\s*\d+)|(-?"[^"]*")|(\S+)/gi;
    let m;
    while ((m = rx.exec(raw)) !== null) {
      out.push(m[0]);
    }
    return out;
  }

  function compileToken(tok) {
    if (!tok) return null;
    let neg = false;
    let t = tok;
    if (t.startsWith('-') && t.length > 1) { neg = true; t = t.slice(1); }

    // Regex token: /pattern/i
    const rxM = /^\/((?:\\.|[^/])+)\/(i?)$/.exec(t);
    if (rxM) {
      try {
        const re = new RegExp(rxM[1], rxM[2] || 'i');
        return { type: 'regex', neg, re, raw: rxM[1] };
      } catch (e) {
        return { type: 'invalid', neg: false, raw: t };
      }
    }

    // Numeric comparison: score>=75, exp>=10
    const cmpM = /^(score|exp)\s*(>=|<=|>|<|=)\s*(\d+)$/i.exec(t);
    if (cmpM) {
      return { type: 'cmp', neg, field: cmpM[1].toLowerCase(), op: cmpM[2], value: Number(cmpM[3]) };
    }

    // Field filter: company:, city:, skill:, tag:, has:, tier:, source:, mode:
    const fldM = /^([a-z]+):(?:"([^"]*)"|(\S+))$/i.exec(t);
    if (fldM) {
      return { type: 'field', neg, field: fldM[1].toLowerCase(), value: (fldM[2] ?? fldM[3] ?? '').toLowerCase() };
    }

    // Exact phrase or plain word
    const phrase = t.startsWith('"') && t.endsWith('"') && t.length >= 2;
    const val = (phrase ? t.slice(1, -1) : t).toLowerCase();
    if (!val) return null;
    return { type: phrase ? 'phrase' : 'term', neg, value: val };
  }

  function parseQuery(raw) {
    const text = String(raw || '').trim();
    if (!text) return { empty: true, clauses: [], highlightTerms: [] };
    const tokens = tokenize(text);
    // Split into OR-groups (any OR-group matching satisfies query)
    const groups = [[]];
    const highlightTerms = [];
    for (const tok of tokens) {
      if (tok.toUpperCase() === 'OR') {
        if (groups[groups.length - 1].length) groups.push([]);
        continue;
      }
      if (tok.toUpperCase() === 'AND') continue;
      const compiled = compileToken(tok);
      if (!compiled) continue;
      groups[groups.length - 1].push(compiled);
      if (!compiled.neg && (compiled.type === 'term' || compiled.type === 'phrase') && compiled.value.length >= 2) {
        highlightTerms.push(compiled.value);
      }
    }
    const clauses = groups.filter(g => g.length > 0);
    return { empty: clauses.length === 0, clauses, highlightTerms: [...new Set(highlightTerms)] };
  }

  function evalCmp(actual, op, target) {
    if (actual == null || Number.isNaN(actual)) return false;
    if (op === '>=') return actual >= target;
    if (op === '<=') return actual <= target;
    if (op === '>') return actual > target;
    if (op === '<') return actual < target;
    return actual === target;
  }

  function evalToken(tok, job, L, ctx) {
    const st = ctx?.state;
    const key = st ? st.keyOf(job) : (job.role_key || job.id);
    const notesList = st ? (st.data.notes[key] || []) : [];
    const userTags = st ? (st.data.tags[key] || []) : [];
    const stageObj = st ? st.data.stages[key] : null;
    const reminder = st ? st.data.reminders[key] : null;
    const allTools = Object.values(job.matched || {}).flat();
    const haystack = ctx.haystack;

    let hit = false;
    if (tok.type === 'invalid') {
      hit = false;
    } else if (tok.type === 'term' || tok.type === 'phrase') {
      hit = haystack.includes(tok.value);
    } else if (tok.type === 'regex') {
      hit = tok.re.test(haystack);
    } else if (tok.type === 'cmp') {
      if (tok.field === 'score') hit = evalCmp(L?.total ?? job.score?.total, tok.op, tok.value);
      else if (tok.field === 'exp') hit = evalCmp(job.exp_years?.min, tok.op, tok.value);
    } else if (tok.type === 'field') {
      const v = tok.value;
      if (tok.field === 'company' || tok.field === 'co') hit = (job.company || '').toLowerCase().includes(v);
      else if (tok.field === 'title') hit = (job.title || '').toLowerCase().includes(v);
      else if (tok.field === 'city' || tok.field === 'loc') hit = `${job.city || ''} ${job.location || ''} ${(job.cities || []).join(' ')} ${(job.locations || []).join(' ')}`.toLowerCase().includes(v);
      else if (tok.field === 'skill' || tok.field === 'tool') hit = allTools.some(t => t.toLowerCase().includes(v));
      else if (tok.field === 'tag') hit = userTags.some(t => t.toLowerCase().includes(v));
      else if (tok.field === 'tier' || tok.field === 'band') hit = `${job.tier || ''} ${L?.band || ''}`.toLowerCase().includes(v);
      else if (tok.field === 'source' || tok.field === 'platform') hit = (job.platforms || []).some(p => p.toLowerCase().includes(v));
      else if (tok.field === 'mode') hit = (ctx.workMode || '').toLowerCase().includes(v);
      else if (tok.field === 'stage') hit = (stageObj?.stage || '').toLowerCase().includes(v);
      else if (tok.field === 'has') {
        if (v === 'note' || v === 'notes') hit = notesList.length > 0;
        else if (v === 'tag' || v === 'tags') hit = userTags.length > 0;
        else if (v === 'reminder' || v === 'reminders') hit = !!(reminder && !reminder.done);
        else if (v === 'sas') hit = (job.matched?.sas || []).length > 0;
        else if (v === 'penalty') hit = (job.penalized || []).length > 0;
        else if (v === 'stage') hit = !!stageObj?.stage;
        else if (v === 'pin' || v === 'pinned') hit = !!(st && st.data.pins.includes(key));
      }
    }
    return tok.neg ? !hit : hit;
  }

  function buildHaystack(job, state, workMode) {
    const key = state ? state.keyOf(job) : (job.role_key || job.id);
    const notesTxt = state ? (state.data.notes[key] || []).map(n => n.text).join(' ') : '';
    const tagsTxt = state ? (state.data.tags[key] || []).join(' ') : '';
    return `${job.title || ''} ${job.company || ''} ${job.location || ''} ${(job.locations || []).join(' ')} ${(job.cities || []).join(' ')} ${Object.values(job.matched || {}).flat().join(' ')} ${(job.penalized || []).join(' ')} ${job.score?.seniority_label || ''} ${workMode || ''} ${job.excerpt || ''} ${notesTxt} ${tagsTxt}`.toLowerCase();
  }

  function matchesParsed(parsed, job, L, state, workMode) {
    if (!parsed || parsed.empty) return true;
    const ctx = { state, workMode, haystack: buildHaystack(job, state, workMode) };
    return parsed.clauses.some(group => group.every(tok => evalToken(tok, job, L, ctx)));
  }

  // XSS-safe highlight: escapes text first, then wraps matching plain terms in <mark>
  function highlight(text, terms) {
    const safe = esc(text);
    if (!terms || !terms.length || !safe) return safe;
    const valid = terms
      .filter(t => t && t.length >= 2)
      .sort((a, b) => b.length - a.length)
      .map(t => esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!valid.length) return safe;
    try {
      const rx = new RegExp(`(${valid.join('|')})`, 'gi');
      return safe.replace(rx, '<mark class="hl">$1</mark>');
    } catch (e) {
      return safe;
    }
  }

  // Company & title keyword mute check
  function isMuted(job, state) {
    const m = state?.data?.mutes;
    if (!m) return false;
    const co = (job.company || '').toLowerCase();
    const title = (job.title || '').toLowerCase();
    if ((m.companies || []).some(c => c && co.includes(c.toLowerCase()))) return true;
    if ((m.keywords || []).some(k => k && title.includes(k.toLowerCase()))) return true;
    return false;
  }

  function addMuteCompany(company, state) {
    const c = String(company || '').trim();
    if (!c || !state) return false;
    if (!state.data.mutes.companies.some(x => x.toLowerCase() === c.toLowerCase())) {
      state.data.mutes.companies.push(c);
      state.saveKey('mutes');
      state.logActivity('Mute company', c);
      return true;
    }
    return false;
  }

  function addMuteKeyword(kw, state) {
    const k = String(kw || '').trim();
    if (!k || !state) return false;
    if (!state.data.mutes.keywords.some(x => x.toLowerCase() === k.toLowerCase())) {
      state.data.mutes.keywords.push(k);
      state.saveKey('mutes');
      state.logActivity('Mute keyword', k);
      return true;
    }
    return false;
  }

  function removeMute(kind, value, state) {
    if (!state) return;
    const list = state.data.mutes[kind];
    if (!Array.isArray(list)) return;
    state.data.mutes[kind] = list.filter(x => x !== value);
    state.saveKey('mutes');
    state.logActivity('Unmute', `${kind}: ${value}`);
  }

  function allPresets(state) {
    return [...BUILTIN_PRESETS, ...((state && state.data.presets) || [])];
  }

  function savePreset(name, f, sort, state) {
    const clean = String(name || '').trim();
    if (!clean || !state) return null;
    const preset = {
      id: 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      name: clean.slice(0, 48),
      f: {
        ...f,
        bands: [...(f.bands || [])],
        skills: [...(f.skills || [])],
      },
      sort: { ...sort },
      createdAt: new Date().toISOString(),
    };
    state.data.presets.push(preset);
    state.saveKey('presets');
    state.logActivity('Save preset', preset.name);
    return preset;
  }

  function deletePreset(id, state) {
    if (!state) return;
    state.data.presets = (state.data.presets || []).filter(p => p.id !== id);
    state.saveKey('presets');
    state.logActivity('Delete preset', id);
  }

  function renamePreset(id, name, state) {
    const clean = String(name || '').trim();
    if (!clean || !state) return;
    const p = (state.data.presets || []).find(x => x.id === id);
    if (!p) return;
    p.name = clean.slice(0, 48);
    state.saveKey('presets');
    state.logActivity('Rename preset', p.name);
  }

  function activeAdvCount(f) {
    let n = 0;
    if ((f.minScore || 0) > 0) n++;
    if ((f.minExp || 0) > 0) n++;
    if (f.noPenalty) n++;
    if (f.excludeLang) n++;
    if (f.hideTitleOnly) n++;
    if (f.atsOnly) n++;
    if (f.multiCityOnly) n++;
    if (f.tagFilter) n++;
    if (f.maxApplicants > 0) n++;
    if (f.watchedOnly) n++;
    if (f.sinceLastVisit) n++;
    return n;
  }

  function renderSyntaxHelp() {
    return `<div class="help-pop" data-testid="popover-search-help">
      <div class="h3">Search syntax</div>
      <dl class="kv" style="margin-top:8px">
        <dt><code>"exact phrase"</code></dt><dd>Match exact words in order</dd>
        <dt><code>SAS OR Python</code></dt><dd>Match either branch</dd>
        <dt><code>-intern -java</code></dt><dd>Exclude terms</dd>
        <dt><code>company:citi</code></dt><dd>Filter by company, <code>city:</code>, <code>skill:</code>, <code>tag:</code>, <code>source:</code>, <code>mode:remote</code></dd>
        <dt><code>score&gt;=75</code></dt><dd>Score threshold (also <code>exp&gt;=10</code>)</dd>
        <dt><code>has:note</code></dt><dd>Roles with notes (<code>tag</code>, <code>reminder</code>, <code>sas</code>, <code>penalty</code>, <code>pin</code>)</dd>
        <dt><code>/vp.*analytics/i</code></dt><dd>Regular expression search</dd>
      </dl>
    </div>`;
  }

  function renderPresetBar(state, activePresetId) {
    const presets = allPresets(state);
    return `<div class="preset-bar" role="group" aria-label="Saved filter presets" data-testid="bar-presets">
      <span class="sub">Views:</span>
      ${presets.map(p => `<span class="preset-chip${activePresetId === p.id ? ' on' : ''}">
        <button class="chip" data-preset="${esc(p.id)}" data-testid="preset-${esc(p.id)}">${esc(p.name)}</button>
        ${p.builtin ? '' : `<button class="mini-x" data-preset-rename="${esc(p.id)}" title="Rename preset" aria-label="Rename ${esc(p.name)}">✎</button><button class="mini-x" data-preset-del="${esc(p.id)}" title="Delete preset" aria-label="Delete ${esc(p.name)}">×</button>`}
      </span>`).join('')}
      <button class="btn sm ghost" data-act="save-preset" data-testid="button-save-preset">+ Save view</button>
    </div>`;
  }

  function renderAdvFilters(f, state, penLangs) {
    const tags = Object.keys(state?.data?.tagDefs || {}).sort();
    const mutedTotal = (state?.data?.mutes?.companies?.length || 0) + (state?.data?.mutes?.keywords?.length || 0);
    return `<div class="adv-filters" data-testid="panel-adv-filters">
      <label class="adv-item"><span>Min score: <b id="adv-score-val">${f.minScore || 0}</b></span>
        <input type="range" min="0" max="95" step="5" value="${f.minScore || 0}" data-adv="minScore" data-testid="filter-min-score" aria-label="Minimum score">
      </label>
      <label class="adv-item"><span>Min experience</span>
        <select data-adv="minExp" data-testid="filter-min-exp" aria-label="Minimum experience">
          ${[[0, 'Any'], [8, '8+ yrs'], [10, '10+ yrs'], [12, '12+ yrs'], [15, '15+ yrs']].map(([v, l]) => `<option value="${v}"${(f.minExp || 0) === v ? ' selected' : ''}>${l}</option>`).join('')}
        </select>
      </label>
      <label class="adv-item"><span>Max applicants</span>
        <select data-adv="maxApplicants" data-testid="filter-max-applicants" aria-label="Maximum applicants">
          ${[[0, 'Any'], [25, '≤ 25'], [50, '≤ 50'], [100, '≤ 100'], [200, '≤ 200']].map(([v, l]) => `<option value="${v}"${(f.maxApplicants || 0) === v ? ' selected' : ''}>${l}</option>`).join('')}
        </select>
      </label>
      <label class="adv-item"><span>Exclude language</span>
        <select data-adv="excludeLang" data-testid="filter-exclude-lang" aria-label="Exclude penalized language">
          <option value="">None</option>
          ${(penLangs || []).map(l => `<option value="${esc(l)}"${f.excludeLang === l ? ' selected' : ''}>No ${esc(l)}</option>`).join('')}
        </select>
      </label>
      <label class="adv-item"><span>User tag</span>
        <select data-adv="tagFilter" data-testid="filter-tag" aria-label="Filter by user tag">
          <option value="">All tags</option>
          ${tags.map(t => `<option value="${esc(t)}"${f.tagFilter === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
      </label>
      <label class="check"><input type="checkbox" data-t="noPenalty" data-testid="toggle-no-penalty"${f.noPenalty ? ' checked' : ''}>Zero penalties</label>
      <label class="check"><input type="checkbox" data-t="hideTitleOnly" data-testid="toggle-hide-title-only"${f.hideTitleOnly ? ' checked' : ''}>Hide title-only</label>
      <label class="check"><input type="checkbox" data-t="atsOnly" data-testid="toggle-ats-only"${f.atsOnly ? ' checked' : ''}>ATS-only</label>
      <label class="check"><input type="checkbox" data-t="multiCityOnly" data-testid="toggle-multi-city"${f.multiCityOnly ? ' checked' : ''}>Multi-city only</label>
      <label class="check"><input type="checkbox" data-t="watchedOnly" data-testid="toggle-watched-only"${f.watchedOnly ? ' checked' : ''}>Watched employers</label>
      <button class="btn sm ghost" data-act="open-mutes" data-testid="button-open-mutes">Mutes (${mutedTotal})</button>
    </div>`;
  }

  function renderMutesModal(state) {
    const cos = state?.data?.mutes?.companies || [];
    const kws = state?.data?.mutes?.keywords || [];
    return `<div class="in" data-testid="modal-mutes">
      <div class="dhead"><div><h2 class="h2">Muted companies &amp; keywords</h2><p class="sub">Hidden from the shortlist without deleting or modifying scanner records.</p></div><button class="btn ghost icon x" data-act="close-modal" aria-label="Close">×</button></div>
      <div class="step">
        <h3>Mute a company</h3>
        <div class="row"><input type="text" id="mute-company-input" data-testid="input-mute-company" placeholder="e.g. Example Consulting"><button class="btn primary" data-act="add-mute-company" data-testid="button-add-mute-company">Mute</button></div>
        <div class="tags" style="margin-top:8px">${cos.length ? cos.map(c => `<span class="tag bad">${esc(c)} <button class="mini-x" data-unmute-kind="companies" data-unmute-val="${esc(c)}" aria-label="Unmute ${esc(c)}">×</button></span>`).join('') : '<span class="sub">No muted companies.</span>'}</div>
      </div>
      <div class="step">
        <h3>Mute a title keyword</h3>
        <div class="row"><input type="text" id="mute-keyword-input" data-testid="input-mute-keyword" placeholder="e.g. Intern, Contract"><button class="btn primary" data-act="add-mute-keyword" data-testid="button-add-mute-keyword">Mute</button></div>
        <div class="tags" style="margin-top:8px">${kws.length ? kws.map(k => `<span class="tag bad">${esc(k)} <button class="mini-x" data-unmute-kind="keywords" data-unmute-val="${esc(k)}" aria-label="Unmute ${esc(k)}">×</button></span>`).join('') : '<span class="sub">No muted keywords.</span>'}</div>
      </div>
    </div>`;
  }

  window.ADSearch = {
    BUILTIN_PRESETS,
    parseQuery,
    matchesParsed,
    highlight,
    isMuted,
    addMuteCompany,
    addMuteKeyword,
    removeMute,
    allPresets,
    savePreset,
    deletePreset,
    renamePreset,
    activeAdvCount,
    renderSyntaxHelp,
    renderPresetBar,
    renderAdvFilters,
    renderMutesModal,
  };
})();
