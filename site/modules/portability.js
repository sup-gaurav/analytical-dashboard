/* Analytical Dashboard v2.0 — Data Portability, Sync, Offline Cache & Preferences (Batches 9 & 10). */
(() => {
  'use strict';

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------------- F44: IndexedDB Offline Snapshot Cache
  const IDB_NAME = 'analytical_dashboard_cache_v1';
  const IDB_STORE = 'snapshots';

  function openIDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IDB open failed'));
    });
  }

  async function saveSnapshot(payload) {
    try {
      const db = await openIDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put({ ...payload, cachedAt: new Date().toISOString() }, 'latest');
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return true;
    } catch (e) {
      return false;
    }
  }

  async function loadSnapshot() {
    try {
      const db = await openIDB();
      const rec = await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get('latest');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return rec;
    } catch (e) {
      return null;
    }
  }

  async function saveMarksBackup(marks, markFps) {
    try {
      const db = await openIDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(
          { marks: marks || {}, markFps: markFps || {}, updatedAt: new Date().toISOString() },
          'marks_backup'
        );
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return true;
    } catch (e) {
      return false;
    }
  }

  async function loadMarksBackup() {
    try {
      const db = await openIDB();
      const rec = await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get('marks_backup');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return rec;
    } catch (e) {
      return null;
    }
  }

  function renderOfflineBanner(cachedAt) {
    return `<div class="note warn" data-testid="banner-offline"><span><b>Offline cache active.</b> Showing snapshot saved ${esc(cachedAt ? new Date(cachedAt).toLocaleString() : 'earlier')}.</span><button class="btn sm" data-act="reload" data-testid="button-offline-retry">Retry live</button></div>`;
  }

  function renderStaleBanner(finishedIso, maxHours = 12) {
    if (!finishedIso) return '';
    const hrs = (Date.now() - Date.parse(finishedIso)) / 3600e3;
    if (!(hrs > maxHours)) return '';
    return `<div class="note warn" data-testid="banner-stale"><span><b>Scan may be stale.</b> Last update was ${Math.round(hrs)}h ago (expected every 6 hours).</span><button class="btn sm" data-act="refresh" data-testid="button-stale-refresh">Refresh scan</button></div>`;
  }

  // ---------------- F43: Portable Base64 UTF-8 Sync Code
  function toBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function fromBase64Utf8(b64) {
    const bin = atob(String(b64 || '').trim());
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function makeSyncCode(state, legacy) {
    const payload = state.exportWorkspace(legacy);
    return 'AD2:' + toBase64Utf8(JSON.stringify(payload));
  }
  function parseSyncCode(code) {
    const raw = String(code || '').trim();
    if (!raw) throw new Error('Sync code is empty.');
    const body = raw.startsWith('AD2:') ? raw.slice(4) : raw;
    return JSON.parse(fromBase64Utf8(body));
  }

  // ---------------- F42: Multi-Format Export Helpers
  function downloadBlob(content, filename, mime) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type: mime }));
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function buildEnrichedRows(rows, state, marks, applyUrlFn, fmtISTFn, exLabelFn) {
    return rows.map(({ j, L }) => {
      const k = state?.keyOf(j) || j.id;
      const notes = (state?.data?.notes?.[k] || []).map(n => n.text).join(' | ');
      const tags = (state?.data?.tags?.[k] || []).join(', ');
      const stage = state?.data?.stages?.[k]?.stage || '';
      const meta = state?.data?.meta?.[k] || {};
      const tools = [...(j.matched?.sas || []), ...(j.matched?.core_stack || [])].join(', ');
      const pen = (j.penalized || []).join(', ');
      return {
        Score: L.total,
        Tier: L.band || '',
        Title: j.title,
        Company: j.company,
        Category: j.tier || '',
        City: j.city || '',
        Locations: (j.locations || []).join(' | '),
        Seniority: j.score?.seniority_label || '',
        Experience: j.exp_years?.text || '',
        Tools: tools,
        Penalties: pen,
        PostedIST: j.posted_at ? fmtISTFn(j.posted_at) : '',
        AgeHours: L.age == null ? '' : Number(L.age.toFixed(1)),
        Freshness: L.fs.label,
        Applicants: j.applicants_text || '',
        Platforms: (j.platforms || []).join(' '),
        Track: marks[j.id] || 'new',
        Stage: stage,
        Tags: tags,
        TargetCTC: meta.ctcTarget || '',
        QuotedCTC: meta.ctcQuoted || '',
        Recruiter: meta.recruiter || '',
        Notes: notes,
        ApplyURL: applyUrlFn(j),
        Excluded: L.excluded ? exLabelFn(L.excluded) : '',
      };
    });
  }

  function exportCSVPlus(enriched, filenamePrefix = 'analytical-roles-enriched') {
    if (!enriched.length) return false;
    const cols = Object.keys(enriched[0]);
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [cols.join(',')].concat(enriched.map(r => cols.map(c => q(r[c])).join(',')));
    downloadBlob('\ufeff' + lines.join('\r\n'), `${filenamePrefix}-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv');
    return true;
  }

  function exportJSON(enriched, filenamePrefix = 'analytical-roles') {
    downloadBlob(JSON.stringify({ exportedAt: new Date().toISOString(), count: enriched.length, roles: enriched }, null, 2), `${filenamePrefix}-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
    return true;
  }

  function buildMarkdownDigest(enriched) {
    const top = enriched.slice(0, 30);
    const lines = [
      `# Analytical Roles Digest (${new Date().toISOString().slice(0, 10)})`,
      ``,
      `Showing ${top.length} of ${enriched.length} matching roles.`,
      ``,
      `| # | Score | Role | Company | Location | Tools | Status |`,
      `|---:|---:|---|---|---|---|---|`,
      ...top.map((r, i) => `| ${i + 1} | ${r.Score} (${r.Tier || 'OUT'}) | [${r.Title.replace(/\|/g, '/')}](${r.ApplyURL}) | ${r.Company.replace(/\|/g, '/')} | ${r.City.replace(/\|/g, '/')} | ${r.Tools.replace(/\|/g, '/')} | ${r.Stage || r.Track} |`),
    ];
    return lines.join('\n');
  }

  function exportMarkdown(enriched) {
    downloadBlob(buildMarkdownDigest(enriched), `analytical-digest-${new Date().toISOString().slice(0, 10)}.md`, 'text/markdown');
    return true;
  }

  // ---------------- F41–F46: Unified Data, Sync, Storage, Audit & Preferences Modal
  function renderDataModal(state, legacy, opts = {}) {
    const rep = state.storageReport();
    const pct = Math.min(100, Math.round((rep.totalBytes / rep.quotaApprox) * 100));
    const kb = (rep.totalBytes / 1024).toFixed(1);
    const counts = state.workspaceCounts();
    const prefs = state.data.prefs || {};
    const activity = (state.data.activity || []).slice(0, 20);
    const activeTab = opts.section || 'backup';
    const tabBtn = (id, label) => `<button class="chip" aria-pressed="${activeTab === id}" data-data-tab="${id}" data-testid="data-tab-${id}">${label}</button>`;

    let body = '';
    if (activeTab === 'backup') {
      body = `
        <div class="wf-section">
          <h3 class="h3">Workspace backup &amp; restore</h3>
          <p class="sub">Includes notes (${counts.notes}), tags (${counts.tags}), stages (${counts.stages}), reminders (${counts.reminders}), snoozes (${counts.snoozes}), mutes (${counts.mutes}), presets (${counts.presets}), pins (${counts.pins}), watchlist (${counts.watchlist}), and tracking marks.</p>
          <div class="links" style="margin-top:8px">
            <button class="btn sm primary" data-act="backup-download" data-testid="button-backup-download">Download JSON Backup</button>
            <label class="btn sm" style="cursor:pointer">Load JSON File<input type="file" id="import-json-file" accept=".json,application/json" style="display:none"></label>
          </div>
          <label class="sub" style="display:block;margin-top:10px">Or paste backup JSON below:</label>
          <textarea id="import-json-text" data-testid="textarea-import-json" rows="4" style="width:100%;font-family:var(--mono);font-size:11px;margin-top:4px" placeholder='{"app":"analytical-dashboard","schema":2,...}'></textarea>
          <div class="links" style="margin-top:8px">
            <button class="btn sm primary" data-act="import-merge" data-testid="button-import-merge">Merge (Newest wins)</button>
            <button class="btn sm" data-act="import-replace" data-testid="button-import-replace">Replace workspace</button>
          </div>
        </div>
        <div class="wf-section">
          <h3 class="h3">Export filtered roles</h3>
          <div class="links" style="margin-top:8px;flex-wrap:wrap">
            <button class="btn sm" data-act="export-csv-plus" data-testid="button-export-csv-plus">CSV+ (Enriched)</button>
            <button class="btn sm" data-act="export-json" data-testid="button-export-json">JSON</button>
            <button class="btn sm" data-act="export-md" data-testid="button-export-md">Markdown Digest</button>
            <button class="btn sm" data-act="copy-md" data-testid="button-copy-md">Copy Markdown</button>
            <button class="btn sm" data-act="print-report" data-testid="button-print-report">Print / PDF</button>
          </div>
        </div>`;
    } else if (activeTab === 'sync') {
      const code = opts.syncCode || '';
      body = `
        <div class="wf-section">
          <h3 class="h3">Portable Sync Code</h3>
          <p class="sub">Copy this code to move your workspace state to another browser or device without needing a cloud server.</p>
          <div class="links" style="margin-top:8px">
            <button class="btn sm primary" data-act="gen-sync-code" data-testid="button-gen-sync">Generate Sync Code</button>
            ${code ? '<button class="btn sm" data-act="copy-sync-code" data-testid="button-copy-sync">Copy Code</button>' : ''}
          </div>
          <textarea id="sync-code-box" data-testid="textarea-sync-code" rows="5" style="width:100%;font-family:var(--mono);font-size:11px;margin-top:8px" placeholder="Click Generate Sync Code, or paste an AD2:... code to merge">${esc(code)}</textarea>
          <div class="links" style="margin-top:8px">
            <button class="btn sm primary" data-act="import-sync-code" data-testid="button-import-sync">Import &amp; Merge Code</button>
          </div>
        </div>`;
    } else if (activeTab === 'prefs') {
      body = `
        <div class="wf-section" data-testid="panel-prefs">
          <h3 class="h3">Workspace defaults &amp; ergonomics</h3>
          <div class="meta-grid" style="margin-top:8px">
            <label>Default tab
              <select data-pref-field="defaultTab" data-testid="pref-default-tab">
                ${[['shortlist', 'Shortlist'], ['pipeline', 'Pipeline'], ['insights', 'Insights'], ['employers', 'Employers'], ['launcher', 'Search launcher'], ['coverage', 'Coverage'], ['logic', 'Logic']].map(([v, l]) => `<option value="${v}"${prefs.defaultTab === v ? ' selected' : ''}>${l}</option>`).join('')}
              </select>
            </label>
            <label>Default posting window
              <select data-pref-field="defaultWindow" data-testid="pref-default-window">
                ${[[0, 'All active'], [24, '24h'], [30, '30h'], [72, '72h'], [168, '7 days'], [336, '14 days']].map(([v, l]) => `<option value="${v}"${+prefs.defaultWindow === v ? ' selected' : ''}>${l}</option>`).join('')}
              </select>
            </label>
            <label>Default sort
              <select data-pref-field="defaultSort" data-testid="pref-default-sort">
                ${[['posted', 'Newest first'], ['score', 'Highest score'], ['seniority', 'Seniority'], ['stack', 'Priority stack'], ['experience', 'Experience'], ['company', 'Company A-Z'], ['applicants', 'Fewest applicants']].map(([v, l]) => `<option value="${v}"${prefs.defaultSort === v ? ' selected' : ''}>${l}</option>`).join('')}
              </select>
            </label>
            <label>Default page size
              <select data-pref-field="defaultPageSize" data-testid="pref-default-pagesize">
                ${[[50, '50 / page'], [100, '100 / page'], [200, '200 / page'], [0, 'All rows']].map(([v, l]) => `<option value="${v}"${+prefs.defaultPageSize === v ? ' selected' : ''}>${l}</option>`).join('')}
              </select>
            </label>
            <label>Default layout
              <select data-pref-field="viewMode" data-testid="pref-view-mode">
                <option value="table"${prefs.viewMode !== 'cards' ? ' selected' : ''}>Table</option>
                <option value="cards"${prefs.viewMode === 'cards' ? ' selected' : ''}>Cards</option>
              </select>
            </label>
            <label>Row density
              <select data-pref-field="density" data-testid="pref-density">
                ${[['compact', 'Compact'], ['comfortable', 'Comfortable'], ['spacious', 'Spacious']].map(([v, l]) => `<option value="${v}"${prefs.density === v ? ' selected' : ''}>${l}</option>`).join('')}
              </select>
            </label>
            <label>Auto-refresh (minutes)
              <select data-pref-field="autoRefreshMins" data-testid="pref-autorefresh">
                ${[[0, 'Off'], [5, '5 min'], [15, '15 min'], [30, '30 min'], [60, '60 min']].map(([v, l]) => `<option value="${v}"${+prefs.autoRefreshMins === v ? ' selected' : ''}>${l}</option>`).join('')}
              </select>
            </label>
            <label class="check" style="align-self:end"><input type="checkbox" data-pref-bool="reducedMotion" data-testid="pref-reduced-motion"${prefs.reducedMotion ? ' checked' : ''}>Reduced motion</label>
          </div>
          <p class="sub" style="margin-top:8px">Preferences save immediately and apply automatically on reload (unless overridden by a URL hash link).</p>
        </div>`;
    } else if (activeTab === 'storage') {
      body = `
        <div class="wf-section" data-testid="panel-storage">
          <h3 class="h3">Storage quota monitor</h3>
          <div class="sub">${kb} KB used of ~5,120 KB browser quota (${pct}%) · ${rep.persistent ? 'Persistent localStorage' : 'Memory fallback'}</div>
          <div class="bar" style="margin:8px 0"><i style="width:${Math.max(2, pct)}%"></i></div>
          <div style="max-height:140px;overflow:auto">
            <table><tbody>${rep.rows.slice(0, 10).map(r => `<tr><td class="mono">${esc(r.key)}</td><td class="num">${(r.bytes / 1024).toFixed(2)} KB</td></tr>`).join('')}</tbody></table>
          </div>
        </div>
        <div class="wf-section">
          <h3 class="h3">Activity audit log (latest ${activity.length} of ${state.data.activity.length})</h3>
          <div style="max-height:160px;overflow:auto;margin-top:6px">
            ${activity.length ? `<ul class="timeline">${activity.map(a => `<li><b>${esc(a.action)}</b> ${esc(a.detail)} <span class="muted">(${esc((a.ts || '').slice(11, 19))} UTC)</span></li>`).join('')}</ul>` : '<p class="sub">No activity recorded yet.</p>'}
          </div>
        </div>
        <div class="wf-section">
          <h3 class="h3">Selective resets</h3>
          <div class="links" style="margin-top:8px;flex-wrap:wrap">
            <button class="btn sm" data-reset-sec="skips" data-testid="button-reset-skips">Clear Skips &amp; Marks</button>
            <button class="btn sm" data-reset-sec="notes" data-testid="button-reset-notes">Clear Notes &amp; Tags</button>
            <button class="btn sm" data-reset-sec="mutes" data-testid="button-reset-mutes">Clear Mutes</button>
            <button class="btn sm" style="color:var(--danger)" data-reset-sec="factory" data-testid="button-reset-factory">Factory Reset</button>
          </div>
        </div>`;
    }

    return `<div class="in" data-testid="modal-data">
      <div class="dhead"><div><h2 class="h2">Data, Sync &amp; Preferences</h2><p class="sub">Backup, multi-format exports, cross-device sync code, storage health, and defaults.</p></div><button class="btn ghost icon x" data-act="close-modal" aria-label="Close">×</button></div>
      <div class="chips" style="margin-bottom:12px">${tabBtn('backup', 'Backup & Export')}${tabBtn('sync', 'Sync Code')}${tabBtn('prefs', 'Preferences')}${tabBtn('storage', 'Storage & Audit')}</div>
      ${body}
    </div>`;
  }

  window.ADPortability = {
    saveSnapshot,
    loadSnapshot,
    saveMarksBackup,
    loadMarksBackup,
    renderOfflineBanner,
    renderStaleBanner,
    makeSyncCode,
    parseSyncCode,
    downloadBlob,
    buildEnrichedRows,
    exportCSVPlus,
    exportJSON,
    buildMarkdownDigest,
    exportMarkdown,
    renderDataModal,
  };
})();
