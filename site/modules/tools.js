/* Analytical Dashboard v2.0 — Employer Profiles, Coverage CSV, Custom Links & Score Simulator (Batch 8). */
(() => {
  'use strict';

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------------- F37: Employer Profile Drawer
  function renderEmployerDrawer(e, cfg, status, allJobs, state, pnameFn, liveFn, applyUrlFn) {
    const id = e.same_as || e.id;
    const watched = !!(state && state.data.watchlist.includes(e.id));
    const noteObj = state?.data?.empNotes?.[e.id] || { text: '', updatedAt: '' };
    const ats = status?.ats?.[id] || null;
    const roles = (allJobs || []).filter(j => j.employer_id === id);
    const activeRoles = roles.filter(j => !j.closed);
    const archivedRoles = roles.filter(j => j.closed);
    return `<div class="in" data-testid="drawer-employer">
      <div class="dhead">
        <div>
          <h2>${esc(e.name)} ${watched ? '<span class="tag good">Watched</span>' : ''}</h2>
          <div class="sub">${esc(cfg.categories[e.category] || e.category)} · Tier ${esc(e.tier)} (${esc(cfg.tiers[e.tier] || '')})</div>
        </div>
        <div class="links" style="margin-left:auto;flex:none">
          <button class="btn sm" data-emp-watch="${esc(e.id)}" data-testid="button-emp-watch-drawer">${watched ? '★ Watching' : '☆ Watch'}</button>
          <button class="btn ghost icon x" data-act="close-drawer" aria-label="Close">×</button>
        </div>
      </div>
      <div class="wf-section">
        <dl class="kv">
          <dt>Focus</dt><dd>${esc(e.focus || '—')}${e.note ? ' · ' + esc(e.note) : ''}</dd>
          <dt>Career portal</dt><dd>${e.ats_type ? `${esc(pnameFn(e.ats_type))}${ats ? ` · ${esc(ats.state)} (${ats.returned ?? 0} relevant)` : ' · pending'}` : 'Manual (no public ATS feed)'}</dd>
          <dt>Roles tracked</dt><dd><b>${activeRoles.length}</b> active · ${archivedRoles.length} archived</dd>
        </dl>
        <div class="links" style="margin-top:8px">
          ${e.careers_url ? `<a class="btn sm primary" href="${esc(e.careers_url)}" target="_blank" rel="noopener noreferrer">Careers page</a>` : ''}
          ${e.linkedin_slug ? `<a class="btn sm" href="https://www.linkedin.com/company/${encodeURIComponent(e.linkedin_slug)}/jobs/" target="_blank" rel="noopener noreferrer">LinkedIn Jobs</a>` : ''}
        </div>
      </div>
      <div class="wf-section">
        <h3 class="h3">Employer notes</h3>
        <textarea id="emp-note-text" data-testid="textarea-emp-note" rows="3" style="width:100%;margin-top:6px" placeholder="Hiring manager intel, interview loop, referrals, office location…">${esc(noteObj.text)}</textarea>
        <div class="links" style="margin-top:6px">
          <button class="btn sm primary" data-emp-note-save="${esc(e.id)}" data-testid="button-emp-note-save">Save note</button>
          ${noteObj.updatedAt ? `<span class="sub">Saved ${esc(noteObj.updatedAt.slice(0, 10))}</span>` : ''}
        </div>
      </div>
      <div class="wf-section">
        <h3 class="h3">Active roles (${activeRoles.length})</h3>
        ${activeRoles.length ? `<div class="sim-list">${activeRoles.slice(0, 15).map(j => { const L = liveFn(j); return `<button class="sim-item" data-open="${esc(j.id)}"><b>${esc(j.title)}</b><span class="sub">${esc(j.city || '')} · Score <b>${L.total}</b> (${esc(L.band || 'OUT')})</span></button>`; }).join('')}</div>` : '<p class="sub">No active roles from this employer in the current archive.</p>'}
      </div>
      ${archivedRoles.length ? `<div class="wf-section"><h3 class="h3">Archived / closed (${archivedRoles.length})</h3><div class="sub">${archivedRoles.slice(0, 8).map(j => esc(j.title)).join(' · ')}</div></div>` : ''}
    </div>`;
  }

  // ---------------- F38: Export Coverage Gaps CSV
  function exportCoverageGapsCSV(status) {
    const rows = [];
    (status?.queries || []).forEach(q => {
      if (q.state !== 'ok' || q.capped) {
        rows.push(['LinkedIn Query', q.id, q.label, q.kind, q.state, q.capped ? 'yes' : 'no', q.returned ?? 0, q.location || '', q.keywords || '']);
      }
    });
    Object.entries(status?.ats || {}).forEach(([id, a]) => {
      if (a.state !== 'ok' && a.state !== 'not_due') {
        rows.push(['ATS Portal', id, a.name || id, a.type || '', a.state, 'no', a.returned ?? 0, '', a.error || a.coverage_limit || '']);
      }
    });
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['SourceType', 'ID', 'Name', 'KindOrATS', 'State', 'Capped', 'Returned', 'Location', 'Detail'];
    const lines = [head.join(',')].concat(rows.map(r => r.map(q).join(',')));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' }));
    a.download = `coverage-gaps-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    return rows.length;
  }

  // ---------------- F39: Custom Saved Search Links CRUD
  function renderCustomLinksPanel(state) {
    const list = state?.data?.customLinks || [];
    return `<div class="head"><h2 class="h2">Custom saved search links</h2><span class="sub">Personal job-board bookmarks stored in this browser</span></div>
      <div class="panel pad" data-testid="panel-custom-links">
        <div class="meta-grid" style="margin-top:0">
          <label>Name <input type="text" id="cl-name" data-testid="input-cl-name" placeholder="e.g. IIMJobs VP Analytics"></label>
          <label>URL <input type="url" id="cl-url" data-testid="input-cl-url" placeholder="https://..."></label>
          <label>Category <input type="text" id="cl-cat" data-testid="input-cl-cat" placeholder="e.g. Executive / Niche"></label>
          <label>Notes <input type="text" id="cl-notes" data-testid="input-cl-notes" placeholder="Optional cadence or filter note"></label>
        </div>
        <div class="links" style="margin-top:8px">
          <button class="btn sm primary" data-act="cl-add" data-testid="button-cl-add">Add custom link</button>
        </div>
        ${list.length ? `<div class="tablewrap" style="margin-top:12px"><table data-testid="table-custom-links"><thead><tr><th>Name</th><th>Category</th><th>Notes</th><th>Actions</th></tr></thead><tbody>
          ${list.map(l => `<tr><td><b>${esc(l.name)}</b></td><td><span class="tag">${esc(l.category || 'Custom')}</span></td><td class="sub">${esc(l.notes || '—')}</td>
            <td><div class="links"><a class="btn sm" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">Open</a><button class="btn sm ghost" data-cl-del="${esc(l.id)}" data-testid="button-cl-del-${esc(l.id)}">Delete</button></div></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="sub" style="margin-top:10px">No custom search links saved yet.</p>'}
      </div>`;
  }

  // ---------------- F40: Interactive Score Simulator ("What-If" Calculator)
  function computeSimulatedScore(cfg, sim) {
    const sc = cfg.scoring;
    const roleCfg = sc.role[sim.roleClass] || sc.role.core;
    const rolePts = Math.min(sc.weights.role, roleCfg.points || 0);
    let cap = roleCfg.cap || 100;

    let skillPts = 0;
    const hasSas = !!sim.sas;
    const coreCount = [sim.python, sim.sql, sim.excel].filter(Boolean).length;
    if (hasSas) skillPts += Math.min(sc.skills.sas?.cap ?? 10, sc.skills.sas?.each ?? 10);
    const coreEach = sc.skills.core_stack?.each ?? 5;
    const coreCap = sc.skills.core_stack?.cap ?? 15;
    skillPts += Math.min(coreCap, coreCount * coreEach);
    if (sim.biDomain) skillPts += sc.skills.bi_domain?.each ?? 2;
    skillPts = Math.min(sc.weights.skills, skillPts);

    const penCount = Math.max(0, Math.min(5, +sim.penCount || 0));
    const penPts = Math.min(sc.penalties?.cap ?? 20, penCount * (sc.penalties?.each ?? 6));

    const tierPts = sim.tier === 'NON_FIN' ? sc.employer.non_target_financial
      : sim.tier === 'OTHER' ? sc.employer.non_target_other
      : (sc.employer.tier_points[sim.tier] ?? 0);

    const senObj = sc.seniority.levels.find(l => l.label === sim.seniority) || sc.seniority.levels[0];
    const senPts = senObj ? Math.min(sc.weights.seniority, senObj.points) : 0;
    if (senObj?.cap) cap = Math.min(cap, senObj.cap);

    const locPts = sim.loc === 'primary' ? sc.location.primary.points
      : sim.loc === 'secondary' ? sc.location.secondary.points
      : sim.loc === 'remote' ? sc.location.remote.points
      : sc.location.other_india.points;

    const age = +sim.ageHours;
    const ageB = sc.freshness.age_points.find(b => age <= b.max_hours);
    const apps = +sim.applicants;
    const appB = sc.freshness.applicant_points.find(b => apps <= b.max);
    const freshPts = Math.min(sc.weights.freshness, (ageB ? ageB.points : 0) + (appB ? appB.points : 0));

    let excluded = '';
    const minYrs = sc.experience?.min_years ?? 8;
    const expVal = sim.expYears === '' ? null : +sim.expYears;
    if (expVal != null && expVal < minYrs) excluded = `Requires < ${minYrs} yrs experience`;
    else if (senObj?.require_min_exp && (expVal == null || expVal < minYrs)) excluded = `${senObj.label} requires ${minYrs}+ yrs stated`;

    const raw = Math.max(0, rolePts + skillPts - penPts + tierPts + senPts + locPts + freshPts);
    const total = Math.min(cap, raw);
    if (!excluded && total < sc.threshold) excluded = `Below threshold (${sc.threshold})`;
    const band = excluded ? null : (sc.bands.find(b => total >= b.min) || {}).label || null;
    return { rolePts, skillPts, penPts, tierPts, senPts, locPts, freshPts, cap, raw, total, band, excluded };
  }

  function renderScoreSimulator(cfg, sim) {
    const res = computeSimulatedScore(cfg, sim);
    const sc = cfg.scoring;
    return `<div class="panel pad" data-testid="panel-score-sim" style="margin-top:16px">
      <div class="head" style="margin-bottom:8px"><h2 class="h2">Interactive Score Simulator</h2><span class="sub">Test how role fit, tools, penalties, seniority &amp; freshness move the score</span></div>
      <div class="meta-grid">
        <label>Role class
          <select data-sim="roleClass" data-testid="sim-role">${['core', 'risk', 'strong', 'adjacent', 'weak'].filter(k => sc.role[k]).map(k => `<option value="${k}"${sim.roleClass === k ? ' selected' : ''}>${esc(sc.role[k].label)}</option>`).join('')}</select>
        </label>
        <label>Employer tier
          <select data-sim="tier" data-testid="sim-tier">${Object.keys(sc.employer.tier_points).map(t => `<option value="${t}"${sim.tier === t ? ' selected' : ''}>Tier ${t}</option>`).join('')}<option value="NON_FIN"${sim.tier === 'NON_FIN' ? ' selected' : ''}>Other financial</option><option value="OTHER"${sim.tier === 'OTHER' ? ' selected' : ''}>Other employer</option></select>
        </label>
        <label>Seniority
          <select data-sim="seniority" data-testid="sim-seniority">${sc.seniority.levels.map(l => `<option value="${esc(l.label)}"${sim.seniority === l.label ? ' selected' : ''}>${esc(l.label)}</option>`).join('')}</select>
        </label>
        <label>Stated min experience (yrs)
          <input type="number" min="0" max="25" data-sim="expYears" data-testid="sim-exp" value="${esc(sim.expYears)}" placeholder="blank = unstated">
        </label>
        <label>Location
          <select data-sim="loc" data-testid="sim-loc">
            <option value="primary"${sim.loc === 'primary' ? ' selected' : ''}>Primary hub</option>
            <option value="secondary"${sim.loc === 'secondary' ? ' selected' : ''}>Secondary hub</option>
            <option value="remote"${sim.loc === 'remote' ? ' selected' : ''}>Remote / Hybrid India</option>
            <option value="other"${sim.loc === 'other' ? ' selected' : ''}>Elsewhere in India</option>
          </select>
        </label>
        <label>Non-core coding languages count
          <input type="number" min="0" max="5" data-sim="penCount" data-testid="sim-pen" value="${esc(sim.penCount)}">
        </label>
        <label>Age (hours)
          <input type="number" min="0" max="720" data-sim="ageHours" data-testid="sim-age" value="${esc(sim.ageHours)}">
        </label>
        <label>Applicants
          <input type="number" min="0" max="1000" data-sim="applicants" data-testid="sim-apps" value="${esc(sim.applicants)}">
        </label>
      </div>
      <div class="chips" style="margin-top:10px">
        <label class="check"><input type="checkbox" data-sim-bool="sas" data-testid="sim-sas"${sim.sas ? ' checked' : ''}>SAS (+10)</label>
        <label class="check"><input type="checkbox" data-sim-bool="python" data-testid="sim-python"${sim.python ? ' checked' : ''}>Python (+5)</label>
        <label class="check"><input type="checkbox" data-sim-bool="sql" data-testid="sim-sql"${sim.sql ? ' checked' : ''}>SQL (+5)</label>
        <label class="check"><input type="checkbox" data-sim-bool="excel" data-testid="sim-excel"${sim.excel ? ' checked' : ''}>Advanced Excel (+5)</label>
        <label class="check"><input type="checkbox" data-sim-bool="biDomain" data-testid="sim-bi"${sim.biDomain ? ' checked' : ''}>BI / Domain (+2)</label>
      </div>
      <div class="note${res.excluded ? ' warn' : ''}" style="margin-top:12px" data-testid="sim-result">
        <span><b style="font-size:18px" data-testid="sim-total">${res.total}</b> / 100 ${res.band ? `<span class="tag good">${esc(res.band)}</span>` : `<span class="tag bad">Filtered out</span>`} ${res.excluded ? `· ${esc(res.excluded)}` : ''}<br>
        <span class="sub">Role ${res.rolePts} + Skills ${res.skillPts} − Penalty ${res.penPts} + Employer ${res.tierPts} + Seniority ${res.senPts} + Location ${res.locPts} + Freshness ${res.freshPts} = ${res.raw} (cap ${res.cap})</span></span>
      </div>
    </div>`;
  }

  window.ADTools = {
    renderEmployerDrawer,
    exportCoverageGapsCSV,
    renderCustomLinksPanel,
    computeSimulatedScore,
    renderScoreSimulator,
  };
})();
