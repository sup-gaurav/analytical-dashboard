/* Analytical Dashboard v2.0 — Versioned local workspace state (crjs.v2.*).
 * Keeps legacy crjs.marks / crjs.mark_fps / crjs.checks / crjs.theme / crjs.token 100% untouched.
 */
(() => {
  'use strict';

  const SCHEMA = 2;
  const PREFIX = 'crjs.v2.';
  const mem = {};
  let persistent = false;
  try {
    localStorage.setItem('crjs.v2.t', '1');
    localStorage.removeItem('crjs.v2.t');
    persistent = true;
  } catch (e) {
    persistent = false;
  }

  function rawGet(key, fallback) {
    try {
      const s = persistent ? localStorage.getItem(PREFIX + key) : mem[key];
      return s == null ? fallback : JSON.parse(s);
    } catch (e) {
      return fallback;
    }
  }
  function rawSet(key, value) {
    const s = JSON.stringify(value);
    if (persistent) {
      try {
        localStorage.setItem(PREFIX + key, s);
      } catch (e) {
        mem[key] = s;
      }
    } else {
      mem[key] = s;
    }
  }
  function rawDel(key) {
    if (persistent) {
      try { localStorage.removeItem(PREFIX + key); } catch (e) { /* ignore */ }
    }
    delete mem[key];
  }

  const DEFAULT_PREFS = {
    defaultTab: 'shortlist',
    defaultWindow: 0,
    defaultSort: 'posted',
    defaultPageSize: 50,
    viewMode: 'table',       // 'table' | 'cards'
    density: 'comfortable',  // 'compact' | 'comfortable' | 'spacious'
    columns: { location: true, posted: true, applicants: true, platforms: true, meta: true, track: true },
    reducedMotion: false,
    autoRefreshMins: 15,
  };

  const DEFAULT_DATA = () => ({
    schema: SCHEMA,
    updatedAt: null,
    notes: {},          // { [roleKeyOrId]: [{ id, text, ts }] }
    tags: {},           // { [roleKeyOrId]: string[] }
    tagDefs: {},        // { [tagName]: { color: string } }
    stages: {},         // { [roleKeyOrId]: { stage, updatedAt, history: [{ stage, ts, note }] } }
    meta: {},           // { [roleKeyOrId]: { ctcTarget, ctcQuoted, noticeFit, recruiter, contact, refId, updatedAt } }
    reminders: {},      // { [roleKeyOrId]: { due, note, done, createdAt, updatedAt } }
    snoozes: {},        // { [roleKeyOrId]: { until, reason, createdAt } }
    mutes: { companies: [], keywords: [] },
    pins: [],           // roleKeyOrId[]
    recent: [],         // [{ key, id, title, company, ts }]
    watchlist: [],      // employer_id[]
    empNotes: {},       // { [employer_id]: { text, updatedAt } }
    presets: [],        // [{ id, name, f, sort }]
    customLinks: [],    // [{ id, name, url, category, notes }]
    templates: {},      // { [templateKey]: string }
    prefs: { ...DEFAULT_PREFS, columns: { ...DEFAULT_PREFS.columns } },
    activity: [],       // [{ ts, action, detail }]
    lastVisitAt: null,
    prevVisitAt: null,
    deltaDismissedAt: null,
  });

  function loadAll() {
    const base = DEFAULT_DATA();
    const keys = Object.keys(base);
    keys.forEach(k => {
      const val = rawGet(k, undefined);
      if (val !== undefined && val !== null) base[k] = val;
    });
    if (!base.mutes || typeof base.mutes !== 'object') base.mutes = { companies: [], keywords: [] };
    if (!Array.isArray(base.mutes.companies)) base.mutes.companies = [];
    if (!Array.isArray(base.mutes.keywords)) base.mutes.keywords = [];
    base.prefs = {
      ...DEFAULT_PREFS,
      ...(base.prefs || {}),
      columns: { ...DEFAULT_PREFS.columns, ...((base.prefs && base.prefs.columns) || {}) },
    };
    return base;
  }

  let data = loadAll();
  const undoStack = [];
  const redoStack = [];
  const MAX_UNDO = 30;
  const MAX_ACTIVITY = 100;
  const listeners = new Set();

  function keyOf(job) {
    if (!job) return '';
    return job.role_key || job.id || '';
  }

  function saveKey(k) {
    data.updatedAt = new Date().toISOString();
    rawSet(k, data[k]);
    rawSet('updatedAt', data.updatedAt);
    rawSet('schema', SCHEMA);
  }

  function saveAll() {
    data.updatedAt = new Date().toISOString();
    Object.keys(DEFAULT_DATA()).forEach(k => rawSet(k, data[k]));
  }

  function logActivity(action, detail = '') {
    data.activity.unshift({ ts: new Date().toISOString(), action, detail: String(detail || '').slice(0, 140) });
    if (data.activity.length > MAX_ACTIVITY) data.activity.length = MAX_ACTIVITY;
    rawSet('activity', data.activity);
  }

  function emit(reason = '') {
    listeners.forEach(fn => { try { fn(reason); } catch (e) { /* ignore */ } });
  }

  function snapshot(legacyMarks, legacyFps) {
    return {
      data: JSON.parse(JSON.stringify(data)),
      marks: legacyMarks ? JSON.parse(JSON.stringify(legacyMarks)) : null,
      markFps: legacyFps ? JSON.parse(JSON.stringify(legacyFps)) : null,
    };
  }

  function pushUndo(label, legacyMarks, legacyFps) {
    undoStack.push({ label, snap: snapshot(legacyMarks, legacyFps), ts: new Date().toISOString() });
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack.length = 0;
  }

  function applySnapshot(snap, applyLegacy) {
    data = { ...DEFAULT_DATA(), ...JSON.parse(JSON.stringify(snap.data)) };
    data.prefs = { ...DEFAULT_PREFS, ...(data.prefs || {}), columns: { ...DEFAULT_PREFS.columns, ...((data.prefs && data.prefs.columns) || {}) } };
    saveAll();
    if (applyLegacy && snap.marks) applyLegacy(snap.marks, snap.markFps);
    emit('undo-redo');
  }

  function undo(getCurrentLegacy, applyLegacy) {
    const entry = undoStack.pop();
    if (!entry) return null;
    const cur = getCurrentLegacy ? getCurrentLegacy() : {};
    redoStack.push({ label: entry.label, snap: snapshot(cur.marks, cur.markFps), ts: new Date().toISOString() });
    applySnapshot(entry.snap, applyLegacy);
    logActivity('Undo', entry.label);
    return entry.label;
  }

  function redo(getCurrentLegacy, applyLegacy) {
    const entry = redoStack.pop();
    if (!entry) return null;
    const cur = getCurrentLegacy ? getCurrentLegacy() : {};
    undoStack.push({ label: entry.label, snap: snapshot(cur.marks, cur.markFps), ts: new Date().toISOString() });
    applySnapshot(entry.snap, applyLegacy);
    logActivity('Redo', entry.label);
    return entry.label;
  }

  // Record session visit boundary once per page load for "What's New" delta
  function initVisit() {
    const prev = data.lastVisitAt;
    const now = new Date().toISOString();
    // Only roll forward if previous visit was > 5 min ago (so quick refreshes keep the delta)
    if (!prev || (Date.now() - Date.parse(prev)) > 5 * 60e3) {
      data.prevVisitAt = prev;
      data.lastVisitAt = now;
      saveKey('prevVisitAt');
      saveKey('lastVisitAt');
    }
  }

  // Storage usage audit
  function storageReport() {
    const rows = [];
    let total = 0;
    if (persistent) {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith('crjs.')) continue;
        const v = localStorage.getItem(k) || '';
        const bytes = (k.length + v.length) * 2;
        total += bytes;
        rows.push({ key: k, bytes });
      }
    } else {
      Object.entries(mem).forEach(([k, v]) => {
        const bytes = (k.length + String(v).length) * 2;
        total += bytes;
        rows.push({ key: PREFIX + k, bytes });
      });
    }
    rows.sort((a, b) => b.bytes - a.bytes);
    return { persistent, totalBytes: total, quotaApprox: 5 * 1024 * 1024, rows };
  }

  // Backup / restore / merge (conflict-safe: newest wins)
  function exportWorkspace(legacy) {
    return {
      app: 'analytical-dashboard',
      schema: SCHEMA,
      exportedAt: new Date().toISOString(),
      legacy: {
        marks: legacy?.marks || {},
        markFps: legacy?.markFps || {},
        checks: legacy?.checks || {},
        theme: legacy?.theme || null,
      },
      v2: JSON.parse(JSON.stringify(data)),
    };
  }

  function mergeObjByKey(a, b, tsFn) {
    const out = { ...(a || {}) };
    Object.entries(b || {}).forEach(([k, v]) => {
      if (!(k in out)) { out[k] = v; return; }
      const ta = tsFn ? (tsFn(out[k]) || '') : '';
      const tb = tsFn ? (tsFn(v) || '') : '';
      if (tb >= ta) out[k] = v;
    });
    return out;
  }

  function importWorkspace(payload, mode, applyLegacy) {
    if (!payload || typeof payload !== 'object') throw new Error('Invalid backup JSON.');
    const incomingV2 = payload.v2 || (payload.schema === SCHEMA ? payload : null);
    if (!incomingV2 || typeof incomingV2 !== 'object') throw new Error('Backup is missing workspace data.');
    const base = DEFAULT_DATA();
    if (mode === 'replace') {
      data = { ...base, ...incomingV2 };
      data.mutes = { companies: [], keywords: [], ...(data.mutes || {}) };
      data.prefs = { ...DEFAULT_PREFS, ...(data.prefs || {}), columns: { ...DEFAULT_PREFS.columns, ...((data.prefs && data.prefs.columns) || {}) } };
      saveAll();
      if (applyLegacy && payload.legacy) applyLegacy(payload.legacy, 'replace');
      logActivity('Restore backup', 'Replace workspace');
      emit('import');
      return { mode: 'replace', counts: workspaceCounts() };
    }
    // Merge (newest wins)
    const cur = data;
    const mergedNotes = { ...(cur.notes || {}) };
    Object.entries(incomingV2.notes || {}).forEach(([k, list]) => {
      const seen = new Set((mergedNotes[k] || []).map(n => n.id));
      mergedNotes[k] = [...(mergedNotes[k] || [])];
      (Array.isArray(list) ? list : []).forEach(n => {
        if (n && n.id && !seen.has(n.id)) { mergedNotes[k].push(n); seen.add(n.id); }
      });
      mergedNotes[k].sort((a, b) => (a.ts || '').localeCompare(b.ts || ''));
    });
    const mergedTags = { ...(cur.tags || {}) };
    Object.entries(incomingV2.tags || {}).forEach(([k, arr]) => {
      mergedTags[k] = [...new Set([...(mergedTags[k] || []), ...(Array.isArray(arr) ? arr : [])])];
    });
    const presetMap = new Map((cur.presets || []).map(p => [p.id, p]));
    (incomingV2.presets || []).forEach(p => { if (p && p.id) presetMap.set(p.id, p); });
    const linkMap = new Map((cur.customLinks || []).map(l => [l.id, l]));
    (incomingV2.customLinks || []).forEach(l => { if (l && l.id) linkMap.set(l.id, l); });

    data = {
      ...base,
      ...cur,
      notes: mergedNotes,
      tags: mergedTags,
      tagDefs: { ...(cur.tagDefs || {}), ...(incomingV2.tagDefs || {}) },
      stages: mergeObjByKey(cur.stages, incomingV2.stages, x => x?.updatedAt),
      meta: mergeObjByKey(cur.meta, incomingV2.meta, x => x?.updatedAt),
      reminders: mergeObjByKey(cur.reminders, incomingV2.reminders, x => x?.updatedAt || x?.createdAt),
      snoozes: mergeObjByKey(cur.snoozes, incomingV2.snoozes, x => x?.createdAt),
      mutes: {
        companies: [...new Set([...(cur.mutes?.companies || []), ...(incomingV2.mutes?.companies || [])])],
        keywords: [...new Set([...(cur.mutes?.keywords || []), ...(incomingV2.mutes?.keywords || [])])],
      },
      pins: [...new Set([...(cur.pins || []), ...(incomingV2.pins || [])])],
      watchlist: [...new Set([...(cur.watchlist || []), ...(incomingV2.watchlist || [])])],
      empNotes: mergeObjByKey(cur.empNotes, incomingV2.empNotes, x => x?.updatedAt),
      presets: [...presetMap.values()],
      customLinks: [...linkMap.values()],
      templates: { ...(cur.templates || {}), ...(incomingV2.templates || {}) },
      prefs: { ...DEFAULT_PREFS, ...(cur.prefs || {}), ...(incomingV2.prefs || {}), columns: { ...DEFAULT_PREFS.columns, ...((cur.prefs && cur.prefs.columns) || {}), ...((incomingV2.prefs && incomingV2.prefs.columns) || {}) } },
    };
    saveAll();
    if (applyLegacy && payload.legacy) applyLegacy(payload.legacy, 'merge');
    logActivity('Import backup', 'Merged workspace');
    emit('import');
    return { mode: 'merge', counts: workspaceCounts() };
  }

  function workspaceCounts() {
    return {
      notes: Object.values(data.notes || {}).reduce((s, a) => s + (Array.isArray(a) ? a.length : 0), 0),
      tags: Object.keys(data.tags || {}).length,
      stages: Object.keys(data.stages || {}).length,
      reminders: Object.values(data.reminders || {}).filter(r => r && !r.done).length,
      snoozes: Object.keys(data.snoozes || {}).length,
      mutes: (data.mutes?.companies?.length || 0) + (data.mutes?.keywords?.length || 0),
      presets: data.presets?.length || 0,
      pins: data.pins?.length || 0,
      watchlist: data.watchlist?.length || 0,
    };
  }

  function resetSection(section, clearLegacy) {
    if (section === 'skips' && clearLegacy) {
      clearLegacy();
      logActivity('Reset', 'Cleared applied/skipped marks');
    } else if (section === 'notes') {
      data.notes = {}; data.tags = {}; data.tagDefs = {}; data.empNotes = {};
      saveKey('notes'); saveKey('tags'); saveKey('tagDefs'); saveKey('empNotes');
      logActivity('Reset', 'Cleared notes and tags');
    } else if (section === 'mutes') {
      data.mutes = { companies: [], keywords: [] };
      saveKey('mutes');
      logActivity('Reset', 'Cleared mutes');
    } else if (section === 'factory') {
      data = DEFAULT_DATA();
      saveAll();
      if (clearLegacy) clearLegacy();
      logActivity('Reset', 'Factory reset completed');
    }
    emit('reset');
  }

  function reloadFromStorage() {
    data = loadAll();
    emit('storage');
  }

  const api = {
    SCHEMA,
    DEFAULT_PREFS,
    get persistent() { return persistent; },
    get data() { return data; },
    get canUndo() { return undoStack.length > 0; },
    get canRedo() { return redoStack.length > 0; },
    get undoLabel() { return undoStack.length ? undoStack[undoStack.length - 1].label : ''; },
    get redoLabel() { return redoStack.length ? redoStack[redoStack.length - 1].label : ''; },
    keyOf,
    saveKey,
    saveAll,
    logActivity,
    pushUndo,
    undo,
    redo,
    initVisit,
    storageReport,
    exportWorkspace,
    importWorkspace,
    workspaceCounts,
    resetSection,
    reloadFromStorage,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };

  window.ADState = api;
})();
