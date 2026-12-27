/* Analytical Dashboard v2.0 — Visual Analytics & Insights tab (Batches 4 & 5: Features 16–25).
 * Pure zero-dependency inline SVG charts inheriting CSS custom properties for Light & Dark themes.
 */
(() => {
  'use strict';

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function median(nums) {
    if (!nums.length) return 0;
    const s = [...nums].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
  }

  function svgBarChart(items, { height = 210, maxLabel = 18, drillAttr = '', color = 'var(--accent)' } = {}) {
    if (!items.length) return '<p class="sub">No data available.</p>';
    const maxV = Math.max(1, ...items.map(i => i.value));
    const rowH = 26;
    const svgH = Math.max(height, items.length * rowH + 16);
    const labelW = 148;
    const barW = 240;
    const svgW = labelW + barW + 58;
    const rows = items.map((it, idx) => {
      const y = 8 + idx * rowH;
      const w = Math.max(2, Math.round((it.value / maxV) * barW));
      const lbl = it.label.length > maxLabel ? it.label.slice(0, maxLabel - 1) + '…' : it.label;
      const attrs = drillAttr && it.drill != null ? ` class="chart-bar-hit" ${drillAttr}="${esc(it.drill)}" tabindex="0"` : '';
      const fill = it.color || color;
      return `<g${attrs}>
        <title>${esc(it.title || `${it.label}: ${it.value}`)}</title>
        <text x="${labelW - 8}" y="${y + 16}" text-anchor="end" font-size="11" fill="var(--muted)">${esc(lbl)}</text>
        <rect x="${labelW}" y="${y + 4}" width="${barW}" height="16" rx="4" fill="var(--surface-2)"/>
        <rect x="${labelW}" y="${y + 4}" width="${w}" height="16" rx="4" fill="${fill}"/>
        <text x="${labelW + barW + 8}" y="${y + 16}" font-size="11" font-weight="700" fill="var(--text)">${esc(it.display ?? it.value)}</text>
      </g>`;
    }).join('');
    return `<svg class="chart-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="Bar chart">${rows}</svg>`;
  }

  // F17: Score Distribution Histogram (vertical SVG)
  function renderScoreHistogram(allRows) {
    const buckets = [
      { label: '<60', min: 0, max: 59, color: 'var(--faint)', q: 'score<60', count: 0 },
      { label: '60–69', min: 60, max: 69, color: 'var(--surface-3)', q: 'score>=60 score<=69', count: 0 },
      { label: '70–74', min: 70, max: 74, color: 'var(--info)', q: 'score>=70 score<=74', count: 0 },
      { label: '75–84', min: 75, max: 84, color: 'var(--accent)', q: 'score>=75 score<=84', count: 0 },
      { label: '85–89', min: 85, max: 89, color: 'var(--accent)', q: 'score>=85 score<=89', count: 0 },
      { label: '90+', min: 90, max: 100, color: 'var(--accent-hover)', q: 'score>=90', count: 0 },
    ];
    const scores = [];
    allRows.forEach(({ L }) => {
      scores.push(L.total);
      const b = buckets.find(x => L.total >= x.min && L.total <= x.max);
      if (b) b.count++;
    });
    const mean = scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : '0';
    const med = median(scores);
    const maxC = Math.max(1, ...buckets.map(b => b.count));
    const colW = 62, gap = 14, padL = 24, baseH = 140;
    const svgW = padL * 2 + buckets.length * (colW + gap) - gap;
    const bars = buckets.map((b, i) => {
      const x = padL + i * (colW + gap);
      const h = Math.round((b.count / maxC) * (baseH - 28));
      const y = baseH - h;
      return `<g class="chart-bar-hit" data-drill-q="${esc(b.q)}" tabindex="0">
        <title>${esc(b.label)}: ${b.count} roles</title>
        <rect x="${x}" y="${y}" width="${colW}" height="${Math.max(2, h)}" rx="4" fill="${b.color}"/>
        <text x="${x + colW / 2}" y="${y - 6}" text-anchor="middle" font-size="11" font-weight="700" fill="var(--text)">${b.count}</text>
        <text x="${x + colW / 2}" y="${baseH + 16}" text-anchor="middle" font-size="11" fill="var(--muted)">${esc(b.label)}</text>
      </g>`;
    }).join('');
    return `<div class="panel pad" data-testid="chart-score-hist">
      <div class="head"><h3 class="h3">Score distribution</h3><span class="sub">Mean <b>${mean}</b> · Median <b>${med}</b></span></div>
      <svg class="chart-svg" viewBox="0 0 ${svgW} ${baseH + 28}" role="img" aria-label="Score distribution">${bars}</svg>
    </div>`;
  }

  // F18: Skill Demand & Co-Occurrence Combo Matrix
  function renderSkillMatrix(qualRows) {
    const core = ['SAS', 'Python', 'SQL', 'Advanced Excel'];
    const counts = {}, penCounts = {}, combos = {};
    qualRows.forEach(({ j }) => {
      const matched = [...(j.matched?.sas || []), ...(j.matched?.core_stack || []), ...(j.matched?.bi_domain || [])];
      matched.forEach(s => { counts[s] = (counts[s] || 0) + 1; });
      (j.penalized || []).forEach(p => { penCounts[p] = (penCounts[p] || 0) + 1; });
      const pStack = core.filter(c => matched.includes(c));
      if (pStack.length) {
        const k = pStack.join(' + ');
        combos[k] = (combos[k] || 0) + 1;
      }
    });
    const skillItems = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10)
      .map(([label, value]) => ({ label, value, drill: core.includes(label) ? label : '', color: core.includes(label) ? 'var(--accent)' : 'var(--info)' }));
    const penItems = Object.entries(penCounts).sort((a, b) => b[1] - a[1]).slice(0, 6)
      .map(([label, value]) => ({ label: `−${label}`, value, color: 'var(--danger)' }));
    const comboItems = Object.entries(combos).sort((a, b) => b[1] - a[1]).slice(0, 6);
    return `<div class="panel pad" data-testid="chart-skills">
      <h3 class="h3">Skill demand &amp; penalties</h3>
      <div style="margin-top:8px">${svgBarChart(skillItems, { height: 180, drillAttr: 'data-drill-skill' })}</div>
      ${penItems.length ? `<div class="h3" style="margin-top:12px">Penalized languages</div><div style="margin-top:6px">${svgBarChart(penItems, { height: 90 })}</div>` : ''}
      ${comboItems.length ? `<div class="h3" style="margin-top:12px">Top priority-stack combos</div><div class="tags" style="margin-top:6px">${comboItems.map(([k, n]) => `<span class="tag good">${esc(k)} · <b>${n}</b></span>`).join('')}</div>` : ''}
    </div>`;
  }

  // F19: Employer Hiring Leaderboard & Category A–H Distribution
  function renderEmployerInsights(qualRows, cfg) {
    const byCo = {}, byCat = {};
    qualRows.forEach(({ j, L }) => {
      const c = j.company || 'Unknown';
      const entry = byCo[c] || (byCo[c] = { count: 0, sum: 0 });
      entry.count++; entry.sum += L.total;
      const cat = j.category || 'Other';
      const ce = byCat[cat] || (byCat[cat] = { count: 0, sum: 0 });
      ce.count++; ce.sum += L.total;
    });
    const topCos = Object.entries(byCo).sort((a, b) => b[1].count - a[1].count).slice(0, 12)
      .map(([label, e]) => ({ label, value: e.count, display: `${e.count} (avg ${Math.round(e.sum / e.count)})`, drill: label }));
    const cats = Object.entries(byCat).sort((a, b) => b[1].count - a[1].count)
      .map(([k, e]) => ({ label: k === 'Other' ? 'Non-target' : `${k} · ${(cfg?.categories?.[k] || '').slice(0, 16)}`, value: e.count, display: `${e.count}`, drill: k === 'Other' ? '' : k, color: k === 'Other' ? 'var(--faint)' : 'var(--accent)' }));
    return `<div class="panel pad" data-testid="chart-employers">
      <h3 class="h3">Top hiring employers (active qualified)</h3>
      <div style="margin-top:8px">${svgBarChart(topCos, { height: 220, drillAttr: 'data-drill-company', maxLabel: 20 })}</div>
      <div class="h3" style="margin-top:12px">Category A–H distribution</div>
      <div style="margin-top:6px">${svgBarChart(cats, { height: 150, drillAttr: 'data-drill-cat', maxLabel: 20 })}</div>
    </div>`;
  }

  // F20: Geographic Hub & Work-Mode Analytics
  function renderGeoWorkMode(qualRows, workModeFn) {
    const byCity = {}, byMode = { remote: 0, hybrid: 0, onsite: 0 };
    qualRows.forEach(({ j }) => {
      const city = j.city || 'Unspecified';
      byCity[city] = (byCity[city] || 0) + 1;
      const m = workModeFn(j) || 'onsite';
      byMode[m] = (byMode[m] || 0) + 1;
    });
    const cityItems = Object.entries(byCity).sort((a, b) => b[1] - a[1]).slice(0, 10)
      .map(([label, value]) => ({ label, value, drill: label }));
    const total = Math.max(1, qualRows.length);
    const modeItems = [
      { label: 'Onsite / Unspecified', value: byMode.onsite, display: `${byMode.onsite} (${Math.round(100 * byMode.onsite / total)}%)`, color: 'var(--surface-3)' },
      { label: 'Remote', value: byMode.remote, display: `${byMode.remote} (${Math.round(100 * byMode.remote / total)}%)`, color: 'var(--accent)', drill: 'remote' },
      { label: 'Hybrid', value: byMode.hybrid, display: `${byMode.hybrid} (${Math.round(100 * byMode.hybrid / total)}%)`, color: 'var(--info)', drill: 'remote' },
    ];
    return `<div class="panel pad" data-testid="chart-geo">
      <h3 class="h3">Geographic hubs</h3>
      <div style="margin-top:8px">${svgBarChart(cityItems, { height: 190, drillAttr: 'data-drill-city' })}</div>
      <div class="h3" style="margin-top:12px">Work mode breakdown</div>
      <div style="margin-top:6px">${svgBarChart(modeItems, { height: 86, drillAttr: 'data-drill-mode' })}</div>
    </div>`;
  }

  // ---- Batch 5 (Features 21–25) ----
  let extEnabled = true;
  function enableExtended(flag = true) { extEnabled = flag; }

  // F21: Scan Freshness & Application Conversion Funnel
  function renderFunnelChart(status, jobs, marks, state) {
    const fn = status?.funnel || {};
    const saved = jobs.filter(j => marks[j.id] === 'saved').length;
    const applied = jobs.filter(j => marks[j.id] === 'applied').length;
    const stages = state?.data?.stages || {};
    const interviews = Object.values(stages).filter(s => s && ['interview', 'final', 'offer'].includes(s.stage)).length;
    const offers = Object.values(stages).filter(s => s && s.stage === 'offer').length;
    const items = [
      { label: 'Archive (14d)', value: fn.roles_in_archive || jobs.length, color: 'var(--surface-3)' },
      { label: 'Published', value: fn.published || jobs.length, color: 'var(--info)' },
      { label: 'Qualified open', value: fn.qualified_total || jobs.filter(j => !j.excluded && !j.closed).length, color: 'var(--accent)' },
      { label: 'Saved', value: saved, color: 'var(--accent)' },
      { label: 'Applied', value: applied, color: 'var(--accent-hover)' },
      { label: 'Interview+', value: interviews, color: 'var(--warn)' },
      { label: 'Offer', value: offers, color: 'var(--accent)' },
    ];
    return `<div class="panel pad" data-testid="chart-funnel">
      <h3 class="h3">Discovery &amp; application funnel</h3>
      <div style="margin-top:8px">${svgBarChart(items, { height: 185 })}</div>
    </div>`;
  }

  // F22: Historical Scan Trend Chart (inline SVG line/area)
  function renderHistoryTrend(status) {
    const hist = (status?.history || []).slice(-14);
    if (hist.length < 2) {
      return `<div class="panel pad" data-testid="chart-history"><h3 class="h3">Historical scan trend</h3><p class="sub" style="margin-top:8px">${hist.length} scan recorded so far — trends appear after 2+ scans.</p></div>`;
    }
    const W = 460, H = 170, padL = 34, padR = 16, padT = 16, padB = 28;
    const iw = W - padL - padR, ih = H - padT - padB;
    const maxV = Math.max(10, ...hist.map(h => Math.max(h.qualified_secondary || 0, h.qualified_primary || 0)));
    const xOf = i => padL + (i / (hist.length - 1)) * iw;
    const yOf = v => padT + ih - (v / maxV) * ih;
    const poly = key => hist.map((h, i) => `${xOf(i).toFixed(1)},${yOf(h[key] || 0).toFixed(1)}`).join(' ');
    const labels = [0, Math.floor((hist.length - 1) / 2), hist.length - 1].map(i => {
      const d = (hist[i].started || '').slice(5, 10);
      return `<text x="${xOf(i)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="var(--muted)">${esc(d)}</text>`;
    }).join('');
    return `<div class="panel pad" data-testid="chart-history">
      <div class="head"><h3 class="h3">Historical scan trend</h3><span class="sub"><span style="color:var(--accent)">● 72h</span> · <span style="color:var(--info)">● 30h</span></span></div>
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Historical trend">
        <line x1="${padL}" y1="${padT + ih}" x2="${W - padR}" y2="${padT + ih}" stroke="var(--border-strong)"/>
        <polyline fill="none" stroke="var(--accent)" stroke-width="2.5" points="${poly('qualified_secondary')}"/>
        <polyline fill="none" stroke="var(--info)" stroke-width="2" points="${poly('qualified_primary')}"/>
        ${labels}
        <text x="${padL - 4}" y="${padT + 4}" text-anchor="end" font-size="10" fill="var(--muted)">${maxV}</text>
        <text x="${padL - 4}" y="${padT + ih}" text-anchor="end" font-size="10" fill="var(--muted)">0</text>
      </svg>
    </div>`;
  }

  // F23: Opportunity Matrix (Score vs. Applicants Scatter Plot)
  function renderOpportunityMatrix(qualRows) {
    const pts = qualRows.filter(x => x.j.applicants_n != null);
    if (!pts.length) {
      return `<div class="panel pad" data-testid="chart-scatter"><h3 class="h3">Opportunity matrix (Score vs Applicants)</h3><p class="sub" style="margin-top:8px">No applicant counts available in current filter.</p></div>`;
    }
    const W = 460, H = 200, padL = 36, padR = 16, padT = 18, padB = 30;
    const iw = W - padL - padR, ih = H - padT - padB;
    const maxApp = Math.max(50, Math.min(250, Math.max(...pts.map(x => x.j.applicants_n))));
    const minSc = 55, maxSc = 100;
    const xOf = a => padL + (Math.min(a, maxApp) / maxApp) * iw;
    const yOf = s => padT + ih - ((Math.max(minSc, Math.min(s, maxSc)) - minSc) / (maxSc - minSc)) * ih;
    const dots = pts.slice(0, 120).map(({ j, L }) => {
      const sweet = L.total >= 72 && j.applicants_n <= 50;
      return `<circle class="chart-bar-hit" cx="${xOf(j.applicants_n).toFixed(1)}" cy="${yOf(L.total).toFixed(1)}" r="${sweet ? 5.5 : 3.8}" fill="${sweet ? 'var(--accent)' : 'var(--info)'}" fill-opacity="0.78" data-open="${esc(j.id)}"><title>${esc(j.company)} — ${esc(j.title)} | Score ${L.total} | ${j.applicants_n} applicants</title></circle>`;
    }).join('');
    return `<div class="panel pad" data-testid="chart-scatter">
      <div class="head"><h3 class="h3">Opportunity matrix (Score vs Applicants)</h3><span class="sub">Top-left = Sweet Spot</span></div>
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Score vs applicants scatter plot">
        <rect x="${padL}" y="${padT}" width="${(50 / maxApp * iw).toFixed(1)}" height="${(yOf(72) - padT).toFixed(1)}" fill="var(--accent-soft)" opacity="0.5"/>
        <line x1="${padL}" y1="${padT + ih}" x2="${W - padR}" y2="${padT + ih}" stroke="var(--border-strong)"/>
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + ih}" stroke="var(--border-strong)"/>
        ${dots}
        <text x="${padL + iw / 2}" y="${H - 6}" text-anchor="middle" font-size="10" fill="var(--muted)">Applicants (0 → ${maxApp}+)</text>
        <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" font-size="10" fill="var(--muted)">100</text>
        <text x="${padL - 6}" y="${padT + ih}" text-anchor="end" font-size="10" fill="var(--muted)">55</text>
      </svg>
    </div>`;
  }

  // F24: Seniority & Required Experience Breakdown
  function renderSeniorityExp(qualRows) {
    const bySen = {}, byExp = { '8–9 yrs': 0, '10–11 yrs': 0, '12–14 yrs': 0, '15+ yrs': 0, 'Not stated': 0 };
    qualRows.forEach(({ j }) => {
      const s = j.score?.seniority_label || 'Not stated';
      bySen[s] = (bySen[s] || 0) + 1;
      const mn = j.exp_years?.min;
      if (mn == null) byExp['Not stated']++;
      else if (mn <= 9) byExp['8–9 yrs']++;
      else if (mn <= 11) byExp['10–11 yrs']++;
      else if (mn <= 14) byExp['12–14 yrs']++;
      else byExp['15+ yrs']++;
    });
    const senItems = Object.entries(bySen).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value, drill: label }));
    const expItems = Object.entries(byExp).map(([label, value]) => ({ label, value, color: label === 'Not stated' ? 'var(--faint)' : 'var(--accent)' }));
    return `<div class="panel pad" data-testid="chart-seniority">
      <h3 class="h3">Seniority bands</h3>
      <div style="margin-top:8px">${svgBarChart(senItems, { height: 150, drillAttr: 'data-drill-seniority', maxLabel: 22 })}</div>
      <div class="h3" style="margin-top:12px">Required experience</div>
      <div style="margin-top:6px">${svgBarChart(expItems, { height: 130 })}</div>
    </div>`;
  }

  // F25: Source & Platform Effectiveness Matrix
  function renderPlatformMatrix(qualRows, pnameFn) {
    const byPlat = {};
    qualRows.forEach(({ j, L }) => {
      const plats = j.platforms || [];
      const exclusive = plats.length === 1;
      plats.forEach(p => {
        const e = byPlat[p] || (byPlat[p] = { total: 0, excl: 0, scoreSum: 0, ageSum: 0, ageN: 0 });
        e.total++;
        if (exclusive) e.excl++;
        e.scoreSum += L.total;
        if (L.age != null) { e.ageSum += L.age; e.ageN++; }
      });
    });
    const rows = Object.entries(byPlat).sort((a, b) => b[1].total - a[1].total);
    return `<div class="panel pad" data-testid="chart-platforms">
      <h3 class="h3">Source &amp; platform effectiveness</h3>
      <div class="tablewrap" style="margin-top:10px"><table><thead><tr><th>Platform</th><th class="num">Roles</th><th class="num">Exclusive</th><th class="num">Avg score</th><th class="num">Avg age</th></tr></thead>
      <tbody>${rows.map(([p, e]) => `<tr><td><button class="chip sm-chip" data-drill-platform="${esc(p)}">${esc(pnameFn(p))}</button></td><td class="num"><b>${e.total}</b></td><td class="num">${e.excl}</td><td class="num">${Math.round(e.scoreSum / e.total)}</td><td class="num">${e.ageN ? Math.round(e.ageSum / e.ageN) + 'h' : '—'}</td></tr>`).join('')}</tbody></table></div>
    </div>`;
  }

  // F16: Dedicated Insights Tab
  function renderInsights(allRows, status, cfg, marks, state, workModeFn, pnameFn) {
    const qualRows = allRows.filter(x => !x.L.excluded);
    const avgScore = qualRows.length ? Math.round(qualRows.reduce((s, x) => s + x.L.total, 0) / qualRows.length) : 0;
    const sasCnt = qualRows.filter(x => (x.j.matched?.sas || []).length > 0).length;
    const remCnt = qualRows.filter(x => !!workModeFn(x.j)).length;
    const lowComp = qualRows.filter(x => x.j.applicants_n != null && x.j.applicants_n <= 25).length;
    return `<section class="view" data-testid="view-insights">
      <div class="head"><h2 class="h2">Analytics &amp; Insights</h2><span class="sub">Click any chart bar or dot to drill into the Shortlist</span></div>
      <div class="kpis">
        <div class="kpi lead"><div class="v">${qualRows.length}</div><div class="l">Active qualified</div><div class="d">${allRows.length} published open</div></div>
        <div class="kpi"><div class="v">${avgScore}</div><div class="l">Average score</div><div class="d">Out of 100</div></div>
        <div class="kpi"><div class="v">${sasCnt}</div><div class="l">SAS priority roles</div><div class="d">${Math.round(100 * sasCnt / Math.max(1, qualRows.length))}% of qualified</div></div>
        <div class="kpi"><div class="v">${remCnt}</div><div class="l">Remote / Hybrid</div><div class="d">India &amp; global eligible</div></div>
        <div class="kpi"><div class="v">${lowComp}</div><div class="l">Low competition</div><div class="d">≤ 25 applicants</div></div>
        <div class="kpi"><div class="v">${status?.sources?.ats?.read_24h ?? status?.sources?.ats?.ok ?? 0}/${status?.sources?.ats?.configured ?? 0}</div><div class="l">Portals read in 24h</div><div class="d">Direct ATS + remote feeds</div></div>
      </div>
      <div class="grid2">
        ${renderScoreHistogram(allRows)}
        ${renderSkillMatrix(qualRows)}
        ${renderEmployerInsights(qualRows, cfg)}
        ${renderGeoWorkMode(qualRows, workModeFn)}
        ${extEnabled ? renderFunnelChart(status, allRows.map(x => x.j), marks, state) : ''}
        ${extEnabled ? renderHistoryTrend(status) : ''}
        ${extEnabled ? renderOpportunityMatrix(qualRows) : ''}
        ${extEnabled ? renderSeniorityExp(qualRows) : ''}
      </div>
      ${extEnabled ? renderPlatformMatrix(qualRows, pnameFn) : ''}
    </section>`;
  }

  window.ADInsights = {
    enableExtended,
    renderInsights,
    renderScoreHistogram,
    renderSkillMatrix,
    renderEmployerInsights,
    renderGeoWorkMode,
    renderFunnelChart,
    renderHistoryTrend,
    renderOpportunityMatrix,
    renderSeniorityExp,
    renderPlatformMatrix,
  };
})();
