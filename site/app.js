/* Analytical Dashboard v2.0 — dashboard. Static: reads data/*.json published by the scanner. */
(() => {
'use strict';
const meta = n => document.querySelector(`meta[name="${n}"]`)?.content || '';
const OWNER = meta('crjs-owner'), REPO = meta('crjs-repo');
const PAGES = `https://${OWNER}.github.io/${REPO}/`;
const GH = `https://github.com/${OWNER}/${REPO}`;
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;
const LOCAL = location.protocol !== 'file:' && (/(^|\.)github\.io$|^localhost$|^127\.0\.0\.1$|^0\.0\.0\.0$|^\[?::1\]?$/.test(location.hostname) || !location.hostname.includes('.'));
const DATA = LOCAL ? 'data/' : PAGES + 'data/';
const WORKFLOW = 'scan.yml';
const $ = (s, r = document) => r.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '';
const ext = (url, label, cls = '', tid = '') => safeUrl(url) ? `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer"${tid ? ` data-testid="${tid}"` : ''}>${label}</a>` : '';

const ICONS = {
  refresh: '<path d="M3 12a9 9 0 0 1 15.5-6.3L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.3L3 16"/><path d="M3 21v-5h5"/>',
  out: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  down: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
};
const ico = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;

/* localStorage is unavailable in sandboxed previews; fall back to memory without reading stale data. */
const store = (() => {
  const mem = {};
  const memFallback = new Set();
  let ok = false;
  try { localStorage.setItem('crjs.t', '1'); localStorage.removeItem('crjs.t'); ok = true; } catch (e) { ok = false; }
  return {
    persistent: ok,
    get(k, d) {
      try {
        const v = (!ok || memFallback.has(k)) ? mem[k] : localStorage.getItem('crjs.' + k);
        return v == null ? d : JSON.parse(v);
      } catch (e) { return d; }
    },
    set(k, v) {
      const s = JSON.stringify(v);
      if (ok) {
        try {
          localStorage.setItem('crjs.' + k, s);
          memFallback.delete(k);
          delete mem[k];
          return;
        } catch (e) {
          // Free space from non-critical history keys and retry once before falling back to memory.
          try {
            localStorage.removeItem('crjs.v2.activity');
            localStorage.removeItem('crjs.v2.recent');
            localStorage.setItem('crjs.' + k, s);
            memFallback.delete(k);
            delete mem[k];
            return;
          } catch (e2) {
            mem[k] = s;
            memFallback.add(k);
            return;
          }
        }
      }
      mem[k] = s;
    },
    del(k) {
      if (ok) { try { localStorage.removeItem('crjs.' + k); } catch (e) { /* ignore */ } }
      memFallback.delete(k);
      delete mem[k];
    },
  };
})();

const ST = () => window.ADState || null;
const SR = () => window.ADSearch || null;
const WF = () => window.ADWorkflow || null;
const IN = () => window.ADInsights || null;
const UX = () => window.ADUX || null;
const TL = () => window.ADTools || null;
const PT = () => window.ADPortability || null;

const VALID_TABS = new Set(['shortlist', 'pipeline', 'insights', 'employers', 'launcher', 'coverage', 'logic']);
const DEFAULT_FILTERS = () => ({
  window: 0, bands: new Set(), skills: new Set(), seniority: '', category: '', city: '', platform: '',
  remoteOnly: false, target: false, verified: false, onlyNew: false, hideReposts: true, hideDone: true, excluded: false, q: '',
  minScore: 0, minExp: 0, maxApplicants: 0, noPenalty: false, excludeLang: '', hideTitleOnly: false, atsOnly: false, multiCityOnly: false, tagFilter: '', watchedOnly: false, sinceLastVisit: false,
});

const S = {
  tab: 'shortlist', jobs: [], status: null, cfg: null, loadError: null, loaded: false, run: null,
  f: DEFAULT_FILTERS(),
  sort: {key: 'posted', dir: -1}, limit: 50, page: 1, pageSize: 50,
  ui: { showAdv: false, showSearchHelp: false, showViewMenu: false, activePresetId: '', compareIds: [], kbdIdx: -1, drawerId: null, triageQueue: [], triageIdx: 0, dataTab: 'backup', syncCode: '', mobileFiltersOpen: false },
  offlineCachedAt: null,
  marks: store.get('marks', {}), markFps: store.get('mark_fps', {}), sharedUrls: new Set(), checks: store.get('checks', {}),
  selected: new Set(),
  empF: {category: '', hiring: false, q: '', ats: '', watched: false},
  covF: {q: '', state: '', ats: ''},
  sim: {roleClass: 'core', tier: 'A', seniority: 'VP / Director / Head', expYears: '10', loc: 'primary', penCount: 0, ageHours: 12, applicants: 15, sas: true, python: true, sql: true, excel: true, biDomain: false},
  _viewRestored: false,
};

function serializeViewState() {
  return {
    tab: S.tab,
    f: { ...S.f, bands: [...S.f.bands], skills: [...S.f.skills] },
    sort: { ...S.sort },
    pageSize: S.pageSize,
    activePresetId: S.ui.activePresetId || '',
    showAdv: !!S.ui.showAdv,
    empF: { ...S.empF },
    covF: { ...S.covF },
  };
}
function saveViewState() {
  store.set('view_state', serializeViewState());
}
function restoreViewState() {
  const saved = store.get('view_state', null);
  if (!saved || typeof saved !== 'object') return false;
  if (saved.tab && VALID_TABS.has(saved.tab)) S.tab = saved.tab;
  if (saved.f && typeof saved.f === 'object') {
    const base = DEFAULT_FILTERS();
    const sf = saved.f;
    S.f = {
      ...base,
      ...sf,
      window: sf.window !== undefined && Number.isFinite(+sf.window) ? +sf.window : base.window,
      bands: new Set(Array.isArray(sf.bands) ? sf.bands : []),
      skills: new Set(Array.isArray(sf.skills) ? sf.skills : []),
      minScore: Number.isFinite(+sf.minScore) ? +sf.minScore : 0,
      minExp: Number.isFinite(+sf.minExp) ? +sf.minExp : 0,
      maxApplicants: Number.isFinite(+sf.maxApplicants) ? +sf.maxApplicants : 0,
      hideDone: true, // Always hide applied/skipped jobs on reload so skipped jobs never reappear
    };
  }
  if (saved.sort && typeof saved.sort === 'object' && saved.sort.key) {
    S.sort = { key: saved.sort.key, dir: saved.sort.dir === 1 ? 1 : -1 };
  }
  if (saved.pageSize !== undefined && Number.isFinite(+saved.pageSize)) {
    S.pageSize = +saved.pageSize;
    S.limit = S.pageSize || 50;
  }
  if (saved.activePresetId !== undefined) S.ui.activePresetId = String(saved.activePresetId || '');
  if (saved.showAdv !== undefined) S.ui.showAdv = !!saved.showAdv;
  if (saved.empF && typeof saved.empF === 'object') S.empF = { ...S.empF, ...saved.empF };
  if (saved.covF && typeof saved.covF === 'object') S.covF = { ...S.covF, ...saved.covF };
  S._viewRestored = true;
  return true;
}
restoreViewState();
if (ST()) ST().initVisit();

/* ---------------------------------------------------------------- cross-scan mark fingerprints */
const TRACKING_PARAMS = new Set(['trk', 'refid', 'trackingid', 'position', 'pagenum', 'currentpage', 'source']);
function linkedinJobId(u) {
  if (!u || !String(u).trim()) return '';
  try {
    const p = new URL(String(u).trim());
    if (!/(^|\.)linkedin\.com$/i.test(p.hostname)) return '';
    const m = /\/jobs\/view\/(?:[^/?#]*-)?(\d{6,})(?:[/?#]|$)/i.exec(p.pathname);
    return m ? m[1] : '';
  } catch (e) { return ''; }
}
function normUrl(u) {
  if (!u || !String(u).trim()) return '';
  try {
    const p = new URL(String(u).trim());
    if (!/^https?:$/i.test(p.protocol)) return '';
    let host = p.host.toLowerCase();
    if (/(^|\.)linkedin\.com$/i.test(p.hostname)) host = 'www.linkedin.com';
    const path = p.pathname.replace(/\/+$/, '') || '/';
    let query = '';
    if (!(host === 'www.linkedin.com' && path.toLowerCase().includes('/jobs/view/'))) {
      const kept = [];
      p.searchParams.forEach((v, k) => {
        const kl = k.toLowerCase();
        if (!kl.startsWith('utm_') && !TRACKING_PARAMS.has(kl) && v !== '') kept.push([k, v]);
      });
      kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
      query = kept.length ? '?' + new URLSearchParams(kept).toString() : '';
    }
    return `${p.protocol.toLowerCase()}//${host}${path}${query}`;
  } catch (e) { return ''; }
}
function jobRawUrls(j) {
  return [j.apply_url, ...(j.sources || []).map(s => s.url)].filter(Boolean);
}
function jobUrls(j) {
  return [...new Set(jobRawUrls(j).map(normUrl).filter(Boolean))];
}
function jobLinkedInIds(j) {
  return [...new Set(jobRawUrls(j).map(linkedinJobId).filter(Boolean))];
}
const BARE_GRADE_WORDS = new Set([
  'analyst', 'associate', 'assistant', 'deputy', 'senior', 'sr', 'snr', 'junior', 'jr',
  'lead', 'leader', 'team', 'manager', 'mgr', 'director', 'vp', 'avp', 'svp', 'evp', 'dvp',
  'vice', 'president', 'head', 'chief', 'principal', 'partner', 'specialist', 'expert',
  'consultant', 'advisor', 'officer', 'executive', 'staff', 'managing', 'general',
  'gm', 'dgm', 'agm', 'md', 'group', 'i', 'ii', 'iii', 'iv', 'v', 'l', 'grade', 'level', 'band', 'role',
]);
const CO_SUFFIX_RX = /\b(private|pvt|limited|ltd|llp|llc|inc|incorporated|corp|corporation|plc|co|company|group|india|services|service|technologies|technology|solutions|global)\b/g;
function normCoTitle(j) {
  if (!j) return '';
  const coBase = String(j.company || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9+ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const co = coBase.replace(CO_SUFFIX_RX, ' ').replace(/\s+/g, ' ').trim() || coBase;
  let ti = String(j.title || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9+ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  ti = ti.replace(/\b(sr|snr)\b/g, 'senior').replace(/\bmodelling\b/g, 'modeling').replace(/\bvice president\b/g, 'vp').replace(/\bassistant vp\b|\bassociate vp\b/g, 'avp');
  const words = ti.replace(/[^a-z ]+/g, ' ').split(/\s+/).filter(Boolean);
  if (!co || !ti || !words.length || (words.length <= 5 && words.every(w => BARE_GRADE_WORDS.has(w)))) return '';
  return `${co}|${ti}`;
}
function atsReqKeys(j) {
  const keys = new Set();
  jobRawUrls(j).forEach(u => {
    try {
      const p = new URL(String(u).trim());
      if (!/^https?:$/i.test(p.protocol)) return;
      const host = p.hostname.toLowerCase();
      if (/(^|\.)linkedin\.com$/i.test(host)) return;
      const path = p.pathname.replace(/\/+$/, '');
      const m = /_(JR\d{4,}|R-?\d{4,}|REQ-?\d{4,}|[A-Z]{0,3}\d{5,})$/i.exec(path);
      if (m) keys.add(`req:${host}:${m[1].toLowerCase()}`);
    } catch (e) { /* ignore */ }
  });
  return [...keys];
}
function computeSharedUrls(jobs) {
  const counts = new Map();
  const bump = k => counts.set(k, (counts.get(k) || 0) + 1);
  jobs.forEach(j => {
    jobUrls(j).forEach(bump);
    jobLinkedInIds(j).forEach(lid => bump(`li:${lid}`));
    atsReqKeys(j).forEach(bump);
    const ct = normCoTitle(j);
    if (ct) bump(`ct:${ct}`);
  });
  const shared = new Set();
  counts.forEach((n, u) => { if (n > 1) shared.add(u); });
  return shared;
}
function jobFingerprints(j) {
  const fps = new Set([`id:${j.id}`]);
  (j.alt_ids || []).forEach(aid => { if (aid) fps.add(`id:${aid}`); });
  if (j.role_key) fps.add(`role:${j.role_key}`);
  jobUrls(j).forEach(u => { if (!S.sharedUrls.has(u)) fps.add(`url:${u}`); });
  jobLinkedInIds(j).forEach(lid => { const k = `li:${lid}`; if (!S.sharedUrls.has(k)) fps.add(k); });
  atsReqKeys(j).forEach(k => { if (!S.sharedUrls.has(k)) fps.add(k); });
  const ct = normCoTitle(j);
  if (ct && !S.sharedUrls.has(`ct:${ct}`)) fps.add(`ct:${ct}`);
  return [...fps];
}
function markOf(j) {
  if (!j) return '';
  if (S.marks[j.id]) return S.marks[j.id];
  const altHit = (j.alt_ids || []).find(a => S.marks[a]);
  if (altHit) return S.marks[altHit];
  const fpHit = jobFingerprints(j).find(fp => S.markFps[fp]);
  return fpHit ? S.markFps[fpHit] : '';
}
function persistMarks() {
  store.set('marks', S.marks);
  store.set('mark_fps', S.markFps);
  if (PT()?.saveMarksBackup) PT().saveMarksBackup(S.marks, S.markFps);
}
function syncMarks(reloadFromStore = false) {
  if (reloadFromStore) {
    S.marks = store.get('marks', {});
    S.markFps = store.get('mark_fps', {});
  }
  S.sharedUrls = computeSharedUrls(S.jobs);
  let dirty = false;
  S.jobs.forEach(j => {
    const fps = jobFingerprints(j);
    let mark = S.marks[j.id];
    if (!mark) {
      const altHit = (j.alt_ids || []).find(a => S.marks[a]);
      if (altHit) mark = S.marks[altHit];
    }
    if (!mark) {
      const fpHit = fps.find(fp => S.markFps[fp]);
      if (fpHit) mark = S.markFps[fpHit];
    }
    if (mark) {
      if (S.marks[j.id] !== mark) { S.marks[j.id] = mark; dirty = true; }
      fps.forEach(fp => { if (S.markFps[fp] !== mark) { S.markFps[fp] = mark; dirty = true; } });
    }
  });
  if (dirty) persistMarks();
}
function setJobMark(id, value, skipPersist = false) {
  if (!skipPersist && ST()) ST().pushUndo(`Mark ${value || 'New'}`, S.marks, S.markFps);
  const j = S.jobs.find(x => x.id === id);
  const fps = j ? jobFingerprints(j) : [`id:${id}`];
  if (value) {
    S.marks[id] = value;
    fps.forEach(fp => { S.markFps[fp] = value; });
    if (value === 'skip') {
      S.ui.compareIds = S.ui.compareIds.filter(x => x !== id);
      if (j && ST()) {
        const key = ST().keyOf(j);
        const pIdx = ST().data.pins.indexOf(key);
        if (pIdx >= 0) { ST().data.pins.splice(pIdx, 1); ST().saveKey('pins'); }
        const rLen = (ST().data.recent || []).length;
        ST().data.recent = (ST().data.recent || []).filter(r => r.key !== key && r.id !== id);
        if (ST().data.recent.length !== rLen) ST().saveKey('recent');
        if (ST().data.stages?.[key]) { delete ST().data.stages[key]; ST().saveKey('stages'); }
        if (ST().data.reminders?.[key] && !ST().data.reminders[key].done) {
          ST().data.reminders[key].done = true;
          ST().data.reminders[key].updatedAt = new Date().toISOString();
          ST().saveKey('reminders');
        }
      }
    }
  } else {
    delete S.marks[id];
    (j?.alt_ids || []).forEach(aid => { delete S.marks[aid]; });
    fps.forEach(fp => { delete S.markFps[fp]; });
  }
  if (!skipPersist) { syncMarks(false); persistMarks(); if (ST()) ST().logActivity(`Mark ${value || 'New'}`, j ? `${j.company} · ${j.title}` : id); }
}
const isDone = j => ['applied', 'skip'].includes(markOf(j));

/* ---------------------------------------------------------------- time + scoring (mirrors scanner/scoring.py) */
const HOUR = 3600e3;
const ageOf = j => j.posted_at ? Math.max(0, (Date.now() - Date.parse(j.posted_at)) / HOUR) : null;
// Listings that only say "1 day ago" are shown in days, the way the source states them, not as an invented hour count.
// Which searches returned a listing, by name, e.g. "found by Barclays company scan, IFRS 9 search".
const viaText = via => {
  if (!via || !via.length) return '';
  const label = {};
  (S.status?.queries || []).forEach(q => { label[q.id] = q.kind === 'company' ? `${q.label} company scan` : `${q.label} search`; });
  const names = [...new Set(via.map(v => label[v] || (v.startsWith('ats:') ? 'employer career portal' : v === 'naukri' ? 'Naukri search' : v)))];
  return `found by ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}`;
};
const fmtAge = (h, precision) => h == null ? 'Date unknown' : h < 1 ? 'Under 1h ago' : (precision === 'day' && h >= 20) || h >= 48 ? `${Math.max(1, Math.floor(h / 24))}d ago` : `${Math.round(h)}h ago`;
const IST = new Intl.DateTimeFormat('en-IN', {timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false});
const fmtIST = iso => iso ? IST.format(new Date(iso)) + ' IST' : '—';
const rel = iso => { if (!iso) return 'never'; const h = (Date.now() - Date.parse(iso)) / HOUR; return h < 1 ? `${Math.max(1, Math.round(h * 60))}m ago` : h < 48 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)}d ago`; };

function live(j) {
  const sc = S.cfg.scoring, w = sc.windows, age = ageOf(j);
  const fr = sc.freshness;
  let pts = fr.unknown_age_points;
  if (age != null) { const b = fr.age_points.find(b => age <= b.max_hours); pts = b ? b.points : 0; }
  let bonus = fr.unknown_applicant_points;
  if (j.applicants_n != null) { const b = fr.applicant_points.find(b => j.applicants_n <= b.max); bonus = b ? b.points : 0; }
  const fresh = Math.min(sc.weights.freshness, pts + bonus);
  const total = Math.min(j.score.cap, j.score.base + fresh);
  let excluded = j.excluded;
  if (excluded === 'below_threshold' && total >= sc.threshold) excluded = null;
  if (!excluded && total < sc.threshold) excluded = 'below_threshold';
  const band = excluded ? null : (sc.bands.find(b => total >= b.min) || {}).label || null;
  let fs;
  if (age == null) fs = {k: 'unknown', label: 'Date unknown', cls: 'warn', icon: 'alert', why: 'No source gave a usable posting time.'};
  else if (age <= w.primary_hours) {
    if (j.ats_only) fs = {k: 'portal', label: 'Portal date · verify', cls: 'warn', icon: 'alert', why: 'Seen on the employer portal only. Portal dates are often stale; confirm on LinkedIn or Naukri.'};
    else if (j.platforms.length >= 2) fs = {k: 'verified', label: 'Verified fresh', cls: 'good', icon: 'check', why: `Posted within ${w.primary_hours}h and found on ${j.platforms.length} platforms.`};
    else if (age < w.verified_single_platform_hours) fs = {k: 'verified', label: 'Verified fresh', cls: 'good', icon: 'check', why: `Single platform, timestamp under ${w.verified_single_platform_hours}h.`};
    else fs = {k: 'fresh', label: 'Fresh · one source', cls: 'info', icon: 'clock', why: `Within ${w.primary_hours}h on one platform only; not independently confirmed.`};
  } else if (age <= w.secondary_hours) fs = {k: 'recent', label: 'Recent', cls: '', icon: 'clock', why: `Between ${w.primary_hours}h and ${w.secondary_hours}h old.`};
  else fs = {k: 'older', label: 'Older', cls: '', icon: 'clock', why: `More than ${w.secondary_hours}h old.`};
  return {age, fresh, total, excluded, band, fs};
}
const bandCls = b => b === 'Tier 1' ? 't1' : b === 'Tier 2' ? 't2' : b === 'Tier 3' ? 't3' : 'x';
const scoreBox = (j, L) => `<span class="score ${bandCls(L.band)}" title="${esc(L.band || 'Filtered out')}">${L.total}<small>${L.band ? L.band.replace('Tier ', 'T') : 'OUT'}</small></span>`;
const applyUrl = j => safeUrl(j.apply_url) || safeUrl(((j.sources || []).find(s => s.platform === 'linkedin') || (j.sources || [])[0] || {}).url);
const PLATFORM = {linkedin: 'LinkedIn', naukri: 'Naukri', workday: 'Workday', greenhouse: 'Greenhouse', lever: 'Lever', smartrecruiters: 'SmartRecruiters', oracle: 'Oracle HCM', ashby: 'Ashby', eightfold: 'Eightfold', phenom: 'Phenom', successfactors: 'SuccessFactors', amazon: 'Amazon Jobs', avature: 'Avature', talentbrew: 'TalentBrew', workable: 'Workable', atlassian: 'Atlassian', career_portal: 'Career Portal', himalayas: 'Himalayas', remotive: 'Remotive', jobicy: 'Jobicy', weworkremotely: 'We Work Remotely', remoteok: 'Remote OK', workingnomads: 'Working Nomads'};
const pname = p => PLATFORM[p] || p;
const exLabel = id => id === 'irrelevant' ? 'Not relevant' : ((S.cfg.scoring.exclusions.find(x => x.id === id) || {}).label || id);
const emp = id => S.cfg.employers.find(e => e.id === id);

/* ---------------------------------------------------------------- deep links (Section 3.2) */
const liUrl = (keywords, seconds = 86400, location = 'India', levels = '4,5', ids = null) =>
  'https://www.linkedin.com/jobs/search/?' + new URLSearchParams({keywords, location, ...(ids && ids.length ? {f_C: ids.join(',')} : {}), f_TPR: 'r' + seconds, sortBy: 'DD', ...(levels ? {f_E: levels} : {})}).toString();
const liCompanyJobs = slug => `https://www.linkedin.com/company/${encodeURIComponent(slug)}/jobs/`;
function nkUrl({k, l, experience, ctc}) {
  let slug = k.toLowerCase().replace(/&/g, 'and').replace(/'/g, '').trim().split(/\s+/).join('-') + '-jobs';
  if (l) slug += '-in-' + l.toLowerCase().trim().split(/\s+/).join('-');
  let u = `https://www.naukri.com/${encodeURIComponent(slug)}?k=${encodeURIComponent(k)}`;
  if (l) u += `&l=${encodeURIComponent(l)}`;
  if (experience != null) u += `&experience=${experience}`;
  (ctc || []).forEach(c => { u += `&ctcFilter=${c}`; });
  return u + '&jobAge=1';
}

/* ---------------------------------------------------------------- data */
async function getJSON(name) {
  const r = await fetch(`${DATA}${name}?t=${Date.now()}`, {cache: 'no-store'});
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r.json();
}
async function load(quiet) {
  try {
    const [cfg, status, jobs] = await Promise.all([getJSON('config.json'), getJSON('status.json'), getJSON('jobs.json')]);
    const changed = !S.status || S.status.finished !== status.finished || S.status.rescored_at !== status.rescored_at;
    S.cfg = cfg; S.status = status; S.jobs = jobs.jobs || []; S.loadError = null; S.offlineCachedAt = null; S.loaded = true;
    if (!Object.keys(store.get('marks', {})).length && !Object.keys(store.get('mark_fps', {})).length && PT()?.loadMarksBackup) {
      const bak = await Promise.race([
        PT().loadMarksBackup(),
        new Promise(res => setTimeout(() => res(null), 1500)),
      ]);
      if (bak && (Object.keys(bak.marks || {}).length || Object.keys(bak.markFps || {}).length)) {
        store.set('marks', bak.marks || {});
        store.set('mark_fps', bak.markFps || {});
      }
    }
    syncMarks(true);
    if (PT()) PT().saveSnapshot({ cfg, status, jobs });
    if (!quiet && !S._hashApplied) {
      S._hashApplied = true;
      const hadHash = applyHashState();
      if (!hadHash && !S._viewRestored) applyStartupPrefs();
      else applyErgonomicPrefs();
    }
    if (!quiet && S.status.secondary_window_used && !S._windowSet && !S._viewRestored && S.f.window === 30) { S.f.window = 72; }
    S._windowSet = true;
    return changed;
  } catch (e) {
    if (PT()) {
      const snap = await PT().loadSnapshot();
      if (snap && snap.cfg && snap.status && snap.jobs) {
        S.cfg = snap.cfg; S.status = snap.status; S.jobs = snap.jobs.jobs || []; S.offlineCachedAt = snap.cachedAt || new Date().toISOString(); S.loadError = null; S.loaded = true;
        syncMarks(true);
        return false;
      }
    }
    S.loadError = e.message; S.loaded = true; return false;
  }
}
async function checkRun() {
  try {
    const r = await fetch(`${API}/actions/workflows/${WORKFLOW}/runs?per_page=1`, {headers: {Accept: 'application/vnd.github+json'}});
    if (!r.ok) return;
    const run = (await r.json()).workflow_runs?.[0];
    const was = S.run && S.run.status !== 'completed';
    S.run = run || null;
    renderScanState();
    if (run && run.status !== 'completed') { clearTimeout(S._poll); S._poll = setTimeout(checkRun, 60000); }
    else if (was) { const changed = await load(true); render(); toast(changed ? 'Scan finished. Results updated.' : 'Scan finished. Publishing results…'); if (!changed) setTimeout(async () => { await load(true); render(); }, 90000); }
  } catch (e) { /* rate limited or offline: the page still works */ }
}

/* ---------------------------------------------------------------- header */
function nextRun() {
  const s = S.cfg?.search?.schedule; if (!s) return null;
  const match = /^(\d+) (?:\*\/(\d+)|(\d+(?:,\d+)*)) \* \* \*$/.exec(s.cron_utc);
  if (!match) return null;
  const now = new Date(), d = new Date(now);
  d.setUTCMinutes(Number(match[1]), 0, 0);
  for (let i = 0; i <= 24; i++, d.setUTCHours(d.getUTCHours() + 1)) {
    if (d > now && (match[2] ? d.getUTCHours() % Number(match[2]) === 0 : match[3].split(',').map(Number).includes(d.getUTCHours()))) return d;
  }
  return null;
}
function renderScanState() {
  const el = $('#scan-state'), st = S.status, run = S.run;
  let cls = '', html = '';
  if (run && run.status !== 'completed') {
    const mins = Math.max(0, Math.round((Date.now() - Date.parse(run.run_started_at || run.created_at)) / 60000));
    cls = 'run'; html = `Scan running · ${mins}m · ${ext(run.html_url, 'view', '', 'link-run')}`;
  } else if (!st) html = 'Loading…';
  else if (st.state === 'never_run') { cls = 'warn'; html = 'No scan yet'; }
  else {
    const li = st.sources?.linkedin || {}, gaps = li.state !== 'ok' || (run && run.conclusion === 'failure');
    cls = gaps ? 'warn' : 'ok';
    const nx = nextRun();
    html = `<span title="${esc(fmtIST(st.finished))}">Updated ${esc(rel(st.finished))}</span><span class="hide-sm"> · next ${esc(nx ? fmtIST(nx.toISOString()) : '—')}</span>${run && run.conclusion === 'failure' ? ' · ' + ext(run.html_url, 'last run failed') : ''}`;
  }
  el.className = 'scan-state ' + cls;
  el.innerHTML = `<span class="dot"></span><span>${html}</span>`;
  const b = $('#btn-refresh'), running = run && run.status !== 'completed';
  b.classList.toggle('spin', !!running);
  b.lastElementChild.textContent = running ? 'Scanning' : 'Refresh';
}
const isHiddenFromFront = j => isDone(j) || !!(SR() && SR().isMuted(j, ST())) || !!(WF() && WF().isSnoozed(j, ST()));
function renderTabs() {
  const fresh = S.loaded && S.cfg ? shortlistBase().filter(x => x.L.age != null && x.L.age <= S.cfg.scoring.windows.primary_hours && !x.L.excluded && !isHiddenFromFront(x.j) && (!S.f.hideReposts || !x.j.reposted)).length : null;
  const pipeCount = (WF() && ST()) ? S.jobs.filter(j => WF().colOf(j, S.marks, ST()) && WF().colOf(j, S.marks, ST()) !== 'closed').length : null;
  const tabs = [['shortlist', 'Shortlist', fresh], ...(WF() ? [['pipeline', 'Pipeline', pipeCount]] : []), ...(IN() ? [['insights', 'Insights']] : []), ['employers', 'Employers', S.cfg ? S.cfg.employers.length : null], ['launcher', 'Search launcher'], ['coverage', 'Coverage'], ['logic', 'Logic']];
  $('#tabs').innerHTML = tabs.map(([id, label, n]) => `<button class="tab" role="tab" aria-selected="${S.tab === id}" data-tab="${id}" data-testid="tab-${id}">${label}${n != null ? `<span class="n">${n}</span>` : ''}</button>`).join('');
  const bell = $('#btn-reminders');
  if (bell && WF() && ST()) {
    const dueN = WF().dueReminders(S.jobs, ST()).length;
    const snzN = WF().activeSnoozes(S.jobs, ST()).length;
    bell.style.display = 'inline-flex';
    bell.innerHTML = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>${dueN ? `<span class="bell-badge" data-testid="badge-bell">${dueN}</span>` : ''}`;
    bell.title = `${dueN} due reminders · ${snzN} snoozed`;
  }
  const pal = $('#btn-palette');
  if (pal && UX()) pal.style.display = 'inline-flex';
  const dbBtn = $('#btn-data');
  if (dbBtn && PT() && ST()) dbBtn.style.display = 'inline-flex';
}

/* ---------------------------------------------------------------- shortlist */
const firstSeenAge = j => j.first_seen ? Math.max(0, (Date.now() - Date.parse(j.first_seen)) / HOUR) : null;
const isNew24h = j => !j.reposted && firstSeenAge(j) != null && firstSeenAge(j) <= 24;
const newTag = j => isNew24h(j) ? `<span class="tag good" data-testid="badge-new" title="First seen ${esc(fmtIST(j.first_seen))}">New</span>` : '';
const repostTag = j => j.reposted ? `<span class="tag warn" data-testid="badge-repost" title="${esc(j.original_posted_at ? 'Originally posted ' + fmtIST(j.original_posted_at) : 'Reposted listing')}">Repost</span>` : '';
const workModeOf = j => {
  if (j.work_mode === 'remote' || j.work_mode === 'hybrid') return j.work_mode;
  const hay = `${j.title || ''} ${j.location || ''} ${(j.locations || []).join(' ')}`.toLowerCase();
  if (/\b(remote|work from home|wfh|anywhere)\b/.test(hay)) return 'remote';
  if (/\bhybrid\b/.test(hay)) return 'hybrid';
  return '';
};
const workModeTag = j => {
  const wm = workModeOf(j);
  if (wm === 'remote') return `<span class="tag good" data-testid="badge-workmode">Remote</span>`;
  if (wm === 'hybrid') return `<span class="tag info" data-testid="badge-workmode">Hybrid</span>`;
  return '';
};
const PRIORITY_SKILLS = ['SAS', 'Python', 'SQL', 'Advanced Excel'];
const matchedTools = j => [...(j.matched?.sas || []), ...(j.matched?.core_stack || [])];
const stackRank = j => {
  const sas = (j.matched?.sas || []).length ? 10 : 0;
  const core = (j.matched?.core_stack || []).length * 3;
  return sas + core - (j.penalized?.length || 0) * 2;
};
const SENIORITY_RANK = {
  'VP / Director / Head': 6,
  'AVP / Associate Director': 5,
  'Senior Manager / Lead': 4,
  'Manager / Senior Consultant': 3,
  'Senior Analyst / Consultant': 2,
  'Analyst / Associate': 1,
  'Not stated': 0,
};
const SORT_OPTIONS = [
  ['posted', 'Newest first (Posted ↓)'],
  ['score', 'Highest score'],
  ['seniority', 'Seniority (VP / Director first)'],
  ['stack', 'Priority stack (SAS + Python/SQL/Excel)'],
  ['experience', 'Experience required (Years ↓)'],
  ['company', 'Company (A → Z)'],
  ['applicants', 'Fewest applicants'],
];
function cityBadge(j) {
  const primary = j.city || j.location || 'Unspecified';
  const cs = (j.cities && j.cities.length > 1) ? j.cities : ((j.locations && j.locations.length > 1) ? j.locations : [primary].filter(Boolean));
  if (cs.length <= 1) return esc(primary);
  const tip = (j.locations && j.locations.length > 1 ? j.locations : cs).join(' · ');
  return `${esc(primary)} <span class="tag" data-testid="badge-multicity" title="${esc(tip)}">+${cs.length - 1}</span>`;
}
function shortlistBase() { return S.jobs.filter(j => !j.closed).map(j => ({j, L: live(j)})); }
function filtered(opts = {}) {
  const f = S.f, sr = SR(), st = ST();
  const parsedQ = sr ? sr.parseQuery(f.q) : null;
  const qPlain = f.q.trim().toLowerCase();
  let rows = shortlistBase().filter(({j, L}) => {
    if (!f.excluded && L.excluded) return false;
    if (f.window && (L.age == null || L.age > f.window)) return false;
    if (f.bands.size && !f.bands.has(L.band)) return false;
    if (f.skills.size) {
      const tools = new Set(matchedTools(j));
      for (const sk of f.skills) if (!tools.has(sk)) return false;
    }
    if (f.seniority && (j.score?.seniority_label || 'Not stated') !== f.seniority) return false;
    if (f.category && j.category !== f.category) return false;
    if (f.city && !(j.cities || []).includes(f.city) && j.city !== f.city) return false;
    if (f.platform && !(j.platforms || []).includes(f.platform)) return false;
    if (f.remoteOnly && !workModeOf(j)) return false;
    if (f.target && !j.employer_id) return false;
    if (f.verified && L.fs.k !== 'verified') return false;
    if (f.onlyNew && !isNew24h(j)) return false;
    if (f.hideReposts && j.reposted) return false;
    if (!opts.ignoreHideDone && f.hideDone && isDone(j)) return false;
    if (!opts.ignoreMutes && sr && sr.isMuted(j, st)) return false;
    if (!opts.ignoreSnooze && WF() && WF().isSnoozed(j, st)) return false;
    if ((f.minScore || 0) > 0 && L.total < f.minScore) return false;
    if ((f.minExp || 0) > 0 && ((j.exp_years?.min ?? 0) < f.minExp)) return false;
    if ((f.maxApplicants || 0) > 0 && (j.applicants_n == null || j.applicants_n > f.maxApplicants)) return false;
    if (f.noPenalty && (j.penalized?.length || 0) > 0) return false;
    if (f.excludeLang && (j.penalized || []).includes(f.excludeLang)) return false;
    if (f.hideTitleOnly && j.score?.title_only) return false;
    if (f.atsOnly && !j.ats_only) return false;
    if (f.multiCityOnly && !((j.cities && j.cities.length > 1) || (j.locations && j.locations.length > 1))) return false;
    if (f.tagFilter && st && !(st.data.tags[st.keyOf(j)] || []).includes(f.tagFilter)) return false;
    if (f.watchedOnly && st && !(j.employer_id && st.data.watchlist.includes(j.employer_id))) return false;
    if (f.sinceLastVisit && st?.data?.prevVisitAt) {
      const pv = Date.parse(st.data.prevVisitAt);
      if (!(j.first_seen && Date.parse(j.first_seen) > pv)) return false;
    }
    if (sr && parsedQ) {
      if (!sr.matchesParsed(parsedQ, j, L, st, workModeOf(j))) return false;
    } else if (qPlain && !(`${j.title || ''} ${j.company || ''} ${j.location || ''} ${(j.locations || []).join(' ')} ${(j.cities || []).join(' ')} ${Object.values(j.matched || {}).flat().join(' ')} ${(j.penalized || []).join(' ')} ${j.score?.seniority_label || ''} ${workModeOf(j)}`.toLowerCase().includes(qPlain))) return false;
    return true;
  });
  const {key, dir} = S.sort;
  const val = {
    score: r => r.L.total,
    posted: r => -(r.L.age ?? 1e9),
    company: r => (r.j.company || '').toLowerCase(),
    applicants: r => -(r.j.applicants_n ?? 1e9),
    seniority: r => SENIORITY_RANK[r.j.score?.seniority_label || 'Not stated'] ?? 0,
    stack: r => stackRank(r.j),
    experience: r => r.j.exp_years?.min ?? -1,
  }[key] || (r => -(r.L.age ?? 1e9));
  rows.sort((a, b) => (a.L.excluded ? 1 : 0) - (b.L.excluded ? 1 : 0) || (val(a) < val(b) ? -1 : val(a) > val(b) ? 1 : 0) * dir || (key === 'posted' ? b.L.total - a.L.total : (a.L.age ?? 1e9) - (b.L.age ?? 1e9)));
  return rows;
}
const freshTag = L => `<span class="tag ${L.fs.cls}" title="${esc(L.fs.why)}">${ico(L.fs.icon)}${esc(L.fs.label)}</span>`;
const srcTags = j => j.platforms.map(p => `<span class="tag">${esc(pname(p))}</span>`).join('');
const senExpTags = j => {
  const label = j.score?.seniority_label || '';
  const isHigh = label === 'VP / Director / Head' || label === 'AVP / Associate Director';
  const exp = j.exp_years?.text;
  return (label && label !== 'Not stated' ? `<span class="tag${isHigh ? ' info' : ''}">${esc(label)}</span>` : '')
    + (exp ? `<span class="tag">${esc(exp)}</span>` : '');
};
const toolTags = j => {
  const tools = [...(j.matched?.sas || []), ...(j.matched?.core_stack || [])];
  const pen = j.penalized || [];
  return tools.map(t => `<span class="tag good">${esc(t)}</span>`).join('')
    + pen.map(l => `<span class="tag bad" title="Penalized coding language">−${esc(l)}</span>`).join('');
};
const markSel = j => `<select class="mark" data-mark="${esc(j.id)}" data-testid="select-mark-${esc(j.id)}" aria-label="Tracking status for ${esc(j.title)}">${[['', 'New'], ['saved', 'Saved'], ['applied', 'Applied'], ['skip', 'Skip']].map(([v, l]) => `<option value="${v}"${(markOf(j) || '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`;

function syncSelection() {
  const ids = new Set(filtered().map(({j}) => j.id));
  S.selected = new Set([...S.selected].filter(id => ids.has(id)));
  const all = $('#select-all-jobs');
  if (all) {
    all.checked = ids.size > 0 && S.selected.size === ids.size;
    all.indeterminate = S.selected.size > 0 && S.selected.size < ids.size;
    all.disabled = !ids.size;
  }
  const count = $('#selection-count');
  if (count) count.textContent = `${S.selected.size} of ${ids.size} matching jobs selected`;
  document.querySelectorAll('[data-select-job]').forEach(input => {
    input.checked = S.selected.has(input.dataset.selectJob);
    const host = input.closest('tr, .rcard');
    if (host) host.classList.toggle('selected', input.checked);
  });
  document.querySelectorAll('[data-bulk-mark],[data-bulk-action],[data-act="clear-selection"]').forEach(button => { button.disabled = !S.selected.size; });
}

function bulkMark(value) {
  if (!['', 'saved', 'applied', 'skip'].includes(value)) return;
  // Take a snapshot before hideDone removes marked jobs from the current results.
  const ids = filtered().map(({j}) => j.id).filter(id => S.selected.has(id));
  if (!ids.length) return;
  ids.forEach(id => setJobMark(id, value, true));
  syncMarks(false);
  persistMarks();
  S.selected.clear();
  render();
  toast(`${ids.length} job${ids.length === 1 ? '' : 's'} marked ${value === 'skip' ? 'Skip' : value === 'applied' ? 'Applied' : value === 'saved' ? 'Saved' : 'New'}.`);
}

function viewShortlist() {
  const st = S.status, sc = S.cfg.scoring, w = sc.windows;
  if (st.state === 'never_run') {
    return `<section class="view"><div class="panel empty" data-testid="empty-never-run"><h3>No scan has run yet</h3><p>The first scan runs at 9:00 AM IST, or start one now. It takes about 15 to 40 minutes.</p><button class="btn primary" data-act="refresh" data-testid="button-first-scan">${ico('refresh')} Run first scan</button></div></section>`;
  }
  const f = S.f;
  const base = shortlistBase().filter(x => !x.L.excluded && !isHiddenFromFront(x.j) && (!f.hideReposts || !x.j.reposted));
  const in30 = base.filter(x => x.L.age != null && x.L.age <= w.primary_hours);
  const in7d = base.filter(x => x.L.age != null && x.L.age <= 168);
  const remoteCount = base.filter(x => workModeOf(x.j) === 'remote').length;
  const hybridCount = base.filter(x => workModeOf(x.j) === 'hybrid').length;
  const li = st.sources?.linkedin || {}, at = st.sources?.ats || {};
  const kpis = [
    ['lead', in30.length, `Fresh roles, last ${w.primary_hours}h`, `${in7d.length} in 7d · ${base.length} active`],
    ['', in30.filter(x => x.L.fs.k === 'verified').length, 'Verified fresh', '2+ platforms or under 12h'],
    ['', remoteCount + hybridCount, 'Remote / Hybrid', `${remoteCount} remote · ${hybridCount} hybrid`],
    ['', base.filter(x => x.L.band === 'Tier 1').length, 'Tier 1 (active)', `${base.filter(x => x.L.band === 'Tier 2').length} Tier 2 (75–89)`],
    ['', new Set(base.map(x => x.j.employer_id).filter(Boolean)).size, 'Target employers hiring', `of ${S.cfg.employers.filter(e => !e.same_as).length} tracked (active)`],
    ['', `${li.ok ?? 0}/${li.queries ?? 0}`, 'LinkedIn queries answered', `${at.read_24h ?? at.ok ?? 0}/${at.configured ?? 0} career portals read in 24h`],
  ];
  const rows = filtered();
  const hiddenDone = f.hideDone ? Math.max(0, filtered({ignoreHideDone: true}).length - rows.length) : 0;
  const hiddenMuted = SR() ? Math.max(0, filtered({ignoreMutes: true}).length - rows.length) : 0;
  const hiddenSnoozed = WF() ? Math.max(0, filtered({ignoreSnooze: true}).length - rows.length) : 0;
  const hlTerms = SR() ? SR().parseQuery(f.q).highlightTerms : [];
  const hl = txt => SR() ? SR().highlight(txt, hlTerms) : esc(txt);
  const advCount = SR() ? SR().activeAdvCount(f) : 0;
  const penLangs = Object.keys(sc.penalties?.languages || {}).sort();
  const win = f.window || 1e9;
  const topCandidates = shortlistBase().filter(x => !x.L.excluded && (win >= 1e9 || (x.L.age != null && x.L.age <= win)) && !isHiddenFromFront(x.j) && (!f.hideReposts || !x.j.reposted))
    .sort((a, b) => (a.j.reposted ? 1 : 0) - (b.j.reposted ? 1 : 0) || b.L.total - a.L.total || (a.L.age ?? 1e9) - (b.L.age ?? 1e9));
  const top = [], seenTopRoles = new Set();
  for (const x of topCandidates) {
    const rk = x.j.role_key || x.j.id;
    if (seenTopRoles.has(rk)) continue;
    seenTopRoles.add(rk);
    top.push(x);
    if (top.length >= 10) break;
  }
  const notes = [];
  if (st.secondary_window_used) notes.push(`<div class="note" data-testid="note-secondary">${ico('info')}<span>Fewer than ${w.secondary_trigger_below} roles cleared the threshold in ${w.primary_hours}h, so the scan added the ${w.secondary_hours}h window.</span></div>`);
  if (li.state && li.state !== 'ok') notes.push(`<div class="note warn" data-testid="note-coverage">${ico('alert')}<span>LinkedIn answered ${li.ok ?? 0} of ${li.queries ?? 0} queries${li.aborted ? ' before rate limiting stopped the scan' : ''}. Missing queries are gaps, not zero vacancies. <a href="#main" data-goto="coverage">See coverage</a></span></div>`);
  const cities = [...new Set(S.jobs.flatMap(j => j.cities?.length ? j.cities : [j.city]))].filter(Boolean).sort();
  const plats = [...new Set(S.jobs.flatMap(j => j.platforms || []))].sort();
  const senOptions = [...new Set(S.jobs.map(j => j.score?.seniority_label || 'Not stated'))].sort((a, b) => (SENIORITY_RANK[b] ?? 0) - (SENIORITY_RANK[a] ?? 0));
  const sortBtn = (k, label) => `<button data-sort="${k}" data-testid="sort-${k}">${label}${S.sort.key === k ? (S.sort.dir < 0 ? ' ↓' : ' ↑') : ''}</button>`;
  const winLabel = f.window ? (f.window >= 168 ? `Last ${Math.round(f.window / 24)} days` : `Last ${f.window}h`) : 'All active roles';
  const effSize = S.pageSize === 0 ? Math.max(rows.length, 1) : S.limit;
  const totalPages = S.pageSize === 0 ? 1 : Math.max(1, Math.ceil(rows.length / S.pageSize));
  if (S.page > totalPages) S.page = totalPages;
  const usePaged = S.page > 1;
  const pageStart = usePaged ? (S.page - 1) * S.pageSize : 0;
  const shown = S.pageSize === 0 ? rows : rows.slice(pageStart, usePaged ? pageStart + S.pageSize : effSize);
  const showingRange = rows.length ? `${pageStart + 1}–${Math.min(rows.length, pageStart + shown.length)} of ${rows.length}` : '0';
  const prefs = ST()?.data?.prefs || { viewMode: 'table', density: 'comfortable', columns: {} };
  const cols = prefs.columns || {};
  const showCol = k => cols[k] !== false;
  const densityCls = prefs.density === 'compact' ? 'density-compact' : prefs.density === 'spacious' ? 'density-spacious' : '';
  const isCards = prefs.viewMode === 'cards';
  const pinBtn = j => (UX() && ST()) ? `<button class="mini-x" data-pin-toggle="${esc(j.id)}" data-testid="button-pin-${esc(j.id)}" title="${UX().isPinned(j, ST()) ? 'Unpin role' : 'Pin role'}" aria-label="${UX().isPinned(j, ST()) ? 'Unpin role' : 'Pin role'}">${UX().isPinned(j, ST()) ? '★' : '☆'}</button>` : '';
  const prevVisit = ST()?.data?.prevVisitAt || '';
  const deltaDismissed = ST()?.data?.deltaDismissedAt || '';
  const newSinceVisit = (prevVisit && deltaDismissed !== prevVisit)
    ? shortlistBase().filter(x => !x.L.excluded && !isDone(x.j) && x.j.first_seen && Date.parse(x.j.first_seen) > Date.parse(prevVisit)).length
    : 0;
  const deltaBanner = newSinceVisit > 0
    ? `<div class="note" data-testid="banner-delta"><span><b>${newSinceVisit} new role${newSinceVisit === 1 ? '' : 's'}</b> since your last visit (${esc(rel(prevVisit))}).</span><div class="links" style="margin-left:auto"><button class="btn sm primary" data-act="toggle-delta" data-testid="button-toggle-delta">${f.sinceLastVisit ? 'Showing new only' : 'Show new'}</button><button class="btn sm ghost" data-act="dismiss-delta" data-testid="button-dismiss-delta">Dismiss</button></div></div>`
    : '';
  const needChunk = !isCards && S.pageSize === 0 && rows.length > 150;
  const initialShown = needChunk ? shown.slice(0, 80) : shown;
  const rowTrHtml = ({j, L}) => `<tr class="rowlink${L.excluded ? ' dim' : ''}" tabindex="0" data-open="${esc(j.id)}" data-testid="row-role-${esc(j.id)}">
      <td class="job-selection"><input type="checkbox" data-select-job="${esc(j.id)}" data-testid="select-job-${esc(j.id)}" aria-label="Select ${esc(j.title)} at ${esc(j.company)}"></td>
      <td>${scoreBox(j, L)}</td>
      <td class="role"><div class="t">${pinBtn(j)} ${hl(j.title)}</div><div class="c">${hl(j.company)}${j.tier ? ` <span class="tag">${esc(j.tier)}</span>` : ''}${L.excluded ? ` <span class="tag bad">${esc(exLabel(L.excluded))}</span>` : ''}${j.score.title_only ? ' <span class="tag" title="Description not read; skills estimated from the title">Title only</span>' : ''}</div><div class="tags" style="margin-top:4px">${workModeTag(j)}${senExpTags(j)}${toolTags(j)}${WF() ? WF().rowBadges(j, ST()) : ''}</div></td>
      ${showCol('location') ? `<td>${cityBadge(j)}</td>` : ''}
      ${showCol('posted') ? `<td class="nowrap">${esc(fmtAge(L.age, j.precision))}<div class="tags" style="margin-top:4px">${newTag(j)}${repostTag(j)}${freshTag(L)}</div></td>` : ''}
      ${showCol('applicants') ? `<td class="muted">${esc(j.applicants_text || j.badge || '—')}</td>` : ''}
      ${showCol('platforms') ? `<td><div class="tags">${srcTags(j)}</div></td>` : ''}
      ${showCol('track') ? `<td>${markSel(j)}</td>` : ''}
      <td>${ext(applyUrl(j), 'Apply ' + ico('out'), 'btn sm', `link-apply-${esc(j.id)}`)}</td></tr>`;
  S._pendingChunk = needChunk ? { rows: shown.slice(80).map(rowTrHtml) } : null;
  const listHtml = isCards
    ? `<div class="card-grid ${densityCls}" data-testid="grid-roles">${shown.map(({j, L}) => `<article class="rcard${L.excluded ? ' dim' : ''}" data-open="${esc(j.id)}" data-testid="card-role-${esc(j.id)}">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
          <div style="display:flex;align-items:center;gap:8px"><input type="checkbox" data-select-job="${esc(j.id)}" data-testid="select-job-${esc(j.id)}" aria-label="Select ${esc(j.title)} at ${esc(j.company)}">${scoreBox(j, L)}</div>
          <div class="links" style="gap:4px">${pinBtn(j)}${markSel(j)}</div>
        </div>
        <div><div class="t" style="font-weight:700">${hl(j.title)}</div><div class="c sub">${hl(j.company)}${j.tier ? ` <span class="tag">${esc(j.tier)}</span>` : ''}${L.excluded ? ` <span class="tag bad">${esc(exLabel(L.excluded))}</span>` : ''}</div></div>
        <div class="tags">${workModeTag(j)}${senExpTags(j)}${toolTags(j)}${WF() ? WF().rowBadges(j, ST()) : ''}</div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px" class="sub">
          <span>${showCol('location') ? cityBadge(j) : ''}${showCol('posted') ? ` · ${esc(fmtAge(L.age, j.precision))}` : ''}${showCol('applicants') && (j.applicants_text || j.badge) ? ` · ${esc(j.applicants_text || j.badge)}` : ''}</span>
          ${ext(applyUrl(j), 'Apply ' + ico('out'), 'btn sm', `link-apply-${esc(j.id)}`)}
        </div>
      </article>`).join('')}</div>`
    : `<div class="tablewrap"><table class="${densityCls}" data-testid="table-roles"><thead><tr><th><span class="sr">Select jobs</span></th><th>${sortBtn('score', 'Score')}</th><th>${sortBtn('company', 'Role / Company')}</th>${showCol('location') ? '<th>Location</th>' : ''}${showCol('posted') ? `<th>${sortBtn('posted', 'Posted')}</th>` : ''}${showCol('applicants') ? `<th>${sortBtn('applicants', 'Applicants')}</th>` : ''}${showCol('platforms') ? '<th>Found on</th>' : ''}${showCol('track') ? '<th>Track</th>' : ''}<th><span class="sr">Apply</span></th></tr></thead><tbody id="roles-tbody">
    ${initialShown.map(rowTrHtml).join('')}
    </tbody></table></div>`;
  return `<section class="view">
  <div class="kpis">${kpis.map(([c, v, l, d], i) => `<div class="kpi ${c}" data-testid="kpi-${i}"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div><div class="d">${esc(d)}</div></div>`).join('')}</div>
  ${PT() && S.offlineCachedAt ? PT().renderOfflineBanner(S.offlineCachedAt) : ''}
  ${PT() && !S.offlineCachedAt ? PT().renderStaleBanner(st.finished, 12) : ''}
  ${deltaBanner}
  ${WF() ? WF().renderDueBanner(S.jobs, ST()) : ''}
  ${notes.join('')}
  <div class="head"><h2 class="h2">Top ${top.length || 10} to apply</h2><span class="sub">${esc(winLabel)}, ranked by score then freshness${f.hideReposts ? ' · reposts hidden' : ''}</span></div>
  ${top.length ? `<ol class="top10">${top.map(({j, L}, i) => `<li class="pick" data-testid="pick-${i + 1}">
      <span class="rank">${i + 1}</span>
      <div><button class="t" data-open="${esc(j.id)}" data-testid="button-open-pick-${i + 1}">${esc(j.title)}</button><div class="m"><b>${esc(j.company)}</b> · ${cityBadge(j)} · ${esc(fmtAge(L.age, j.precision))}${j.applicants_text ? ' · ' + esc(j.applicants_text) : ''}</div><div class="tags" style="margin-top:6px">${newTag(j)}${repostTag(j)}${workModeTag(j)}${freshTag(L)}${j.tier ? `<span class="tag">${esc(j.tier)}</span>` : ''}${senExpTags(j)}${toolTags(j)}</div></div>
      <div class="side">${scoreBox(j, L)}<button class="btn sm ghost" data-quick-skip="${esc(j.id)}" data-testid="button-skip-pick-${i + 1}" title="Skip this role">Skip</button>${ext(applyUrl(j), 'Apply ' + ico('out'), 'btn sm primary', `link-apply-pick-${i + 1}`)}</div></li>`).join('')}</ol>`
    : `<div class="panel empty" data-testid="empty-top"><h3>Nothing cleared the threshold in this window</h3><p>Widen the window, or check coverage before treating this as a quiet day.</p></div>`}
  <div class="head"><h2 class="h2">All roles</h2><div class="links"><span class="sub" data-testid="text-count">${rows.length} shown${hiddenDone ? ` · <span data-testid="text-hidden-done">${hiddenDone} skipped/applied hidden</span>` : ''}${hiddenMuted ? ` · <span data-testid="text-hidden-muted">${hiddenMuted} muted</span>` : ''}${hiddenSnoozed ? ` · <button class="mini-x" data-act="open-reminders" data-testid="text-hidden-snoozed">${hiddenSnoozed} snoozed</button>` : ''}</span><button class="btn sm mobile-filter-toggle" data-act="toggle-mobile-filters" data-testid="button-mobile-filters">${S.ui.mobileFiltersOpen ? 'Hide filters' : 'Filters'}</button>${UX() ? `<button class="btn sm" data-act="toggle-view-menu" data-testid="button-view-menu">View</button><button class="btn sm ghost" data-act="open-recent" data-testid="button-recent">Recent</button><button class="btn sm ghost" data-act="copy-link" data-testid="button-copy-link" title="Copy shareable view URL">Link</button><button class="btn sm" data-act="start-triage" data-testid="button-start-triage">Focus Triage</button><button class="btn sm ghost" data-act="open-shortcuts" data-testid="button-shortcuts" title="Keyboard shortcuts (?)">?</button>` : ''}<button class="btn sm ghost" data-act="print-report" data-testid="button-print" title="Print / Save PDF">Print</button><button class="btn sm" data-act="csv" data-testid="button-csv">${ico('down')} CSV</button></div></div>
  ${UX() && S.ui.showViewMenu ? UX().renderViewMenu(prefs) : ''}
  ${UX() ? UX().renderQuickDock(S.jobs.filter(j => !isDone(j)), ST()) : ''}
  ${SR() ? SR().renderPresetBar(ST(), S.ui.activePresetId) : ''}
  <div class="filters${S.ui.mobileFiltersOpen ? '' : ' mob-collapsed'}" role="group" aria-label="Filters">
    <div class="seg" role="group" aria-label="Posting window">${[[24, '24h'], [30, '30h'], [72, '72h'], [168, '7d'], [336, '14d'], [0, 'All']].map(([v, l]) => `<button aria-pressed="${f.window === v}" data-window="${v}" data-testid="filter-window-${v}">${l}</button>`).join('')}</div>
    <div class="chips" role="group" aria-label="Tier">${sc.bands.map(b => `<button class="chip" aria-pressed="${f.bands.has(b.label)}" data-band="${esc(b.label)}" data-testid="filter-${b.label.replace(' ', '').toLowerCase()}">${esc(b.label)}</button>`).join('')}</div>
    <div class="chips" role="group" aria-label="Priority tools">${PRIORITY_SKILLS.map(sk => `<button class="chip" aria-pressed="${f.skills.has(sk)}" data-skill="${esc(sk)}" data-testid="filter-skill-${sk.toLowerCase().replace(/\s+/g, '-')}">${esc(sk)}</button>`).join('')}</div>
    <select data-f="seniority" data-testid="filter-seniority" aria-label="Seniority"><option value="">All seniority</option>${senOptions.map(s => `<option value="${esc(s)}"${f.seniority === s ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select>
    <select data-f="category" data-testid="filter-category" aria-label="Employer category"><option value="">All categories</option>${Object.entries(S.cfg.categories).map(([k, v]) => `<option value="${k}"${f.category === k ? ' selected' : ''}>${k} · ${esc(v)}</option>`).join('')}</select>
    <select data-f="city" data-testid="filter-city" aria-label="City"><option value="">All cities</option>${cities.map(c => `<option${f.city === c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>
    <select data-f="platform" data-testid="filter-platform" aria-label="Platform"><option value="">All platforms</option>${plats.map(p => `<option value="${esc(p)}"${f.platform === p ? ' selected' : ''}>${esc(pname(p))}</option>`).join('')}</select>
    <select data-sort-select="1" data-testid="select-sort" aria-label="Sort by">${SORT_OPTIONS.map(([k, l]) => `<option value="${k}"${S.sort.key === k ? ' selected' : ''}>Sort: ${esc(l)}</option>`).join('')}</select>
    <div class="grow search-wrap"><label class="sr" for="q">Search roles</label><input type="search" id="q" data-testid="input-search" placeholder="Search title, company, skill, -exclude, score>=75, /regex/" value="${esc(f.q)}">${SR() ? `<button class="btn sm ghost" data-act="toggle-search-help" data-testid="button-search-help" title="Search syntax help" aria-label="Search syntax help">?</button>` : ''}</div>
    <label class="check"><input type="checkbox" data-t="remoteOnly" data-testid="toggle-remote"${f.remoteOnly ? ' checked' : ''}>Remote / Hybrid</label>
    <label class="check"><input type="checkbox" data-t="target" data-testid="toggle-target"${f.target ? ' checked' : ''}>Target employers</label>
    <label class="check"><input type="checkbox" data-t="verified" data-testid="toggle-verified"${f.verified ? ' checked' : ''}>Verified fresh</label>
    <label class="check"><input type="checkbox" data-t="onlyNew" data-testid="toggle-only-new"${f.onlyNew ? ' checked' : ''}>New in 24h</label>
    <label class="check"><input type="checkbox" data-t="hideReposts" data-testid="toggle-hide-reposts"${f.hideReposts ? ' checked' : ''}>Hide reposts</label>
    <label class="check"><input type="checkbox" data-t="hideDone" data-testid="toggle-hide-done"${f.hideDone ? ' checked' : ''}>Hide applied and skipped</label>
    <label class="check"><input type="checkbox" data-t="excluded" data-testid="toggle-excluded"${f.excluded ? ' checked' : ''}>Show filtered-out</label>
    ${SR() ? `<button class="btn sm" data-act="toggle-adv" data-testid="button-toggle-adv">${S.ui.showAdv ? 'Hide' : 'More'} filters${advCount ? ` (${advCount})` : ''}</button>` : ''}
  </div>
  ${SR() && S.ui.showSearchHelp ? SR().renderSyntaxHelp() : ''}
  ${SR() && S.ui.showAdv ? SR().renderAdvFilters(f, ST(), penLangs) : ''}
  <div class="bulk-actions" role="group" aria-label="Bulk job tracking">
    <label class="check"><input type="checkbox" id="select-all-jobs" data-testid="select-all-jobs">Select all matching jobs</label>
    <span id="selection-count" class="sub" role="status" aria-live="polite"></span>
    <button class="btn sm" data-bulk-mark="applied" data-testid="bulk-applied" disabled>Mark Applied</button>
    <button class="btn sm" data-bulk-mark="skip" data-testid="bulk-skip" disabled>Mark Skip</button>
    <button class="btn sm" data-bulk-mark="saved" data-testid="bulk-saved" disabled>Mark Saved</button>
    <button class="btn sm" data-bulk-mark="" data-testid="bulk-new" disabled>Reset to New</button>
    ${WF() ? `<button class="btn sm" data-bulk-action="tag" data-testid="bulk-tag" disabled>Bulk Tag</button><button class="btn sm" data-bulk-action="snooze" data-testid="bulk-snooze" disabled>Snooze 3d</button>` : ''}
    ${PT() ? `<button class="btn sm" data-bulk-action="csv" data-testid="bulk-csv" disabled>Export Selected</button>` : ''}
    <button class="btn sm ghost" data-act="clear-selection" disabled>Clear selection</button>
    ${WF() ? `<button class="btn sm" data-act="open-compare" data-testid="button-open-compare">Compare (${S.ui.compareIds.length}/4)</button>` : ''}
    <span class="sub bulk-scope">Select all includes matching jobs across all pages, not jobs outside your filters.</span>
  </div>
  ${rows.length ? `${listHtml}
    <div class="more pager" role="navigation" aria-label="Pagination">
      <span class="sub" data-testid="text-showing">Showing ${showingRange}</span>
      <select data-pagesize="1" data-testid="select-pagesize" aria-label="Rows per page">${[[50, '50 / page'], [100, '100 / page'], [200, '200 / page'], [0, 'All rows']].map(([v, l]) => `<option value="${v}"${S.pageSize === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
      ${S.pageSize > 0 && rows.length > S.pageSize ? `<button class="btn sm" data-act="page-prev" data-testid="button-page-prev"${S.page <= 1 ? ' disabled' : ''}>Prev</button><span class="sub" data-testid="text-page">Page ${S.page} of ${totalPages}</span><button class="btn sm" data-act="page-next" data-testid="button-page-next"${S.page >= totalPages ? ' disabled' : ''}>Next</button>` : ''}
      ${!usePaged && rows.length > shown.length ? `<button class="btn sm" data-act="more" data-testid="button-more">Show ${Math.min(S.pageSize || 50, rows.length - shown.length)} more</button><button class="btn sm primary" data-act="show-all" data-testid="button-show-all">Show all ${rows.length}</button>` : ''}
    </div>`
    : `<div class="panel empty" data-testid="empty-roles"><h3>No roles match these filters</h3><p>Try a wider window or clear a filter.</p><button class="btn" data-act="clear" data-testid="button-clear">Clear filters</button></div>`}
  </section>`;
}

function openDrawer(id) {
  const j = S.jobs.find(x => x.id === id); if (!j) return;
  S.ui.drawerId = id;
  if (UX() && ST()) UX().recordRecent(j, ST());
  const curList = filtered().map(x => x.j.id);
  const curPos = curList.indexOf(id);
  const prevId = curPos > 0 ? curList[curPos - 1] : null;
  const nextId = curPos >= 0 && curPos < curList.length - 1 ? curList[curPos + 1] : null;
  const L = live(j), w = S.cfg.scoring.weights, s = j.score, e = j.employer_id && emp(j.employer_id);
  const allLocs = j.locations && j.locations.length > 1 ? j.locations : (j.cities && j.cities.length > 1 ? j.cities : []);
  const locNote = j.cities && j.cities.length > 1 ? j.cities.join(', ') : j.city;
  const parts = [['Role fit', s.role, w.role, s.role_class], ['Skills match', s.skills, w.skills, s.title_only ? 'Estimated from title; description not read' : ''], ['Employer', s.employer, w.employer, e ? `${S.cfg.categories[e.category]} · ${S.cfg.tiers[e.tier]}` : 'Outside the target list'], ['Seniority', s.seniority, w.seniority, s.seniority_label + (j.exp_years?.text ? ` · ${j.exp_years.text} required` : '')], ['Location', s.location, w.location, locNote], ['Freshness', L.fresh, w.freshness, `${fmtAge(L.age, j.precision)}${j.applicants_text ? ', ' + j.applicants_text : ''}`]];
  const kw = [...(j.matched?.sas || []), ...(j.matched?.core_stack || []), ...(j.matched?.bi_domain || [])];
  const pen = j.penalized || [];
  const d = $('#drawer');
  d.innerHTML = `<div class="in" data-testid="drawer-role">
    <div class="dhead">${scoreBox(j, L)}<div><h2>${esc(j.title)}</h2><div class="sub">${esc(j.company)}${j.company_raw ? ` (${esc(j.company_raw)})` : ''} · ${esc(j.location || j.city)}${allLocs.length > 1 ? ` <span class="tag" data-testid="badge-drawer-multicity">+${allLocs.length - 1}</span>` : ''}</div></div><div class="links" style="margin-left:auto;flex:none">${prevId ? `<button class="btn sm ghost" data-open="${esc(prevId)}" data-testid="drawer-prev" title="Previous role (←)">←</button>` : ''}${nextId ? `<button class="btn sm ghost" data-open="${esc(nextId)}" data-testid="drawer-next" title="Next role (→)">→</button>` : ''}<button class="btn ghost icon x" data-act="close-drawer" data-testid="button-close-drawer" aria-label="Close">${ico('x')}</button></div></div>
    <div class="links">${ext(applyUrl(j), 'Apply ' + ico('out'), 'btn primary', 'link-apply-drawer')}${j.sources.map(x => ext(x.url, esc(pname(x.platform)) + ' listing ' + ico('out'), 'btn')).join('')}${markSel(j)}<button class="btn sm" data-copy-summary="${esc(j.id)}" data-testid="button-copy-summary">Copy summary</button>${UX() && ST() ? `<button class="btn sm" data-pin-toggle="${esc(j.id)}" data-testid="button-pin-drawer">${UX().isPinned(j, ST()) ? '★ Pinned' : '☆ Pin'}</button>` : ''}${WF() ? `<button class="btn sm" data-cmp-toggle="${esc(j.id)}" data-testid="button-cmp-drawer">${S.ui.compareIds.includes(j.id) ? 'In compare' : '+ Compare'}</button>` : ''}${SR() ? `<button class="btn sm ghost" data-mute-company="${esc(j.company)}" data-testid="button-mute-company" title="Hide all jobs from this company">Mute co.</button>` : ''}</div>
    ${L.excluded ? `<div class="note warn">${ico('alert')}<span>Filtered out: ${esc(exLabel(L.excluded))}.</span></div>` : ''}
    ${s.penalty ? `<div class="note warn">${ico('alert')}<span>Language penalty: −${s.penalty} points (${esc(pen.join(', '))}).</span></div>` : ''}
    <div><h3 class="h3">Score ${L.total} of 100${s.base + L.fresh > s.cap ? ` · capped at ${s.cap}` : ''}</h3>
      <div class="bars" style="margin-top:12px">${parts.map(([n, v, m, note]) => `<span>${n}</span><div><div class="bar"><i style="width:${Math.round(100 * v / m)}%"></i></div>${note ? `<div class="sub" style="font-size:12px;margin-top:2px">${esc(note)}</div>` : ''}</div><span class="nowrap"><b>${v}</b> / ${m}</span>`).join('')}</div></div>
    <div><h3 class="h3">Freshness evidence</h3><dl class="kv" style="margin-top:12px">
      <dt>Status</dt><dd>${newTag(j)}${repostTag(j)}${workModeTag(j)}${freshTag(L)} <span class="sub">${esc(L.fs.why)}</span></dd>
      <dt>Posted</dt><dd>${j.posted_at ? `${esc(fmtIST(j.posted_at))} <span class="sub">(${j.precision === 'hour' ? 'to the hour' : j.precision === 'day' ? 'day-level estimate' : 'coarse estimate'}, from ${esc(pname(j.posted_source))}: “${esc(j.posted_text || '')}”)</span>` : 'Unknown'}</dd>
      ${j.original_posted_at && j.original_posted_at !== j.posted_at ? `<dt>Original posted</dt><dd>${esc(fmtIST(j.original_posted_at))}</dd>` : ''}
      <dt>First seen</dt><dd>${esc(fmtIST(j.first_seen))} by this scanner${j.in_latest_scan ? '' : ' · not returned by the latest scan'}</dd>
      ${allLocs.length > 1 ? `<dt>All locations</dt><dd data-testid="drawer-locations">${esc(allLocs.join(' · '))}</dd>` : ''}
      ${j.reposted ? `<dt>Repost</dt><dd>The listing shows a repost or a newer date than first recorded${j.original_posted_at ? ` (earliest seen ${esc(fmtIST(j.original_posted_at))})` : ''}.</dd>` : ''}
      <dt>Sources</dt><dd>${j.sources.map(x => `${esc(pname(x.platform))} “${esc(x.posted_text || '—')}” <span class="sub">${esc(viaText(x.via))}</span>`).join('<br>')}</dd>
      ${j.seniority_level ? `<dt>LinkedIn level</dt><dd>${esc(j.seniority_level)}${j.employment_type ? ' · ' + esc(j.employment_type) : ''}</dd>` : ''}
    </dl></div>
    ${(kw.length || pen.length) ? `<div><h3 class="h3">Matched in the posting</h3><div class="tags" style="margin-top:12px">${kw.map(k => `<span class="tag good">${esc(k)}</span>`).join('')}${pen.map(p => `<span class="tag bad">${esc(p)} (downgraded)</span>`).join('')}</div></div>` : ''}
    ${j.excerpt ? `<div><h3 class="h3">Description excerpt</h3><p class="excerpt" style="margin-top:12px">${esc(j.excerpt)}${j.desc_chars > j.excerpt.length ? '…' : ''}</p></div>` : ''}
    ${WF() ? WF().renderDrawerSections(j, ST(), fmtIST, applyUrl(j)) : ''}
    ${UX() ? UX().renderSimilarSection(j, S.jobs.filter(x => !isDone(x))) : ''}
  </div>`;
  if (!d.open) d.showModal();
}

/* ---------------------------------------------------------------- employers */
function openEmployerDrawer(empId) {
  if (!TL()) return;
  const e = S.cfg.employers.find(x => x.id === empId);
  if (!e) return;
  const d = $('#drawer');
  d.innerHTML = TL().renderEmployerDrawer(e, S.cfg, S.status, S.jobs.filter(j => markOf(j) !== 'skip'), ST(), pname, live, applyUrl);
  if (!d.open) d.showModal();
}
function toggleEmpWatch(empId) {
  if (!ST()) return false;
  const wl = ST().data.watchlist;
  const idx = wl.indexOf(empId);
  if (idx >= 0) { wl.splice(idx, 1); ST().saveKey('watchlist'); ST().logActivity('Unwatch employer', empId); return false; }
  wl.push(empId); ST().saveKey('watchlist'); ST().logActivity('Watch employer', empId); return true;
}
function viewEmployers() {
  const w = S.cfg.scoring.windows, base = shortlistBase().filter(x => !x.L.excluded && x.L.age != null);
  const count = (id, h) => base.filter(x => x.j.employer_id === id && x.L.age <= h).length;
  const ats = S.status.ats || {}, f = S.empF;
  const never = S.status.state === 'never_run';
  const wl = new Set(ST()?.data?.watchlist || []);
  const qEmp = (f.q || '').trim().toLowerCase();
  const atsTypes = [...new Set(S.cfg.employers.map(e => e.ats_type).filter(Boolean))].sort();
  const portal = e => {
    if (!e.ats_type) return '<span class="tag" title="No public job feed configured; use the careers link">Manual</span>';
    const a = ats[e.id];
    if (!a) return `<span class="tag">${esc(pname(e.ats_type))} · pending</span>`;
    if (a.state === 'not_due' || a.state === 'waiting') return `<span class="tag" title="${esc(a.coverage_limit || '')}">${esc(pname(e.ats_type))} · ${a.state === 'waiting' ? 'waiting for its turn' : 'read earlier'}</span>`;
    return a.state === 'ok' ? `<span class="tag good" title="${esc(pname(e.ats_type))} feed answered">${ico('check')}${a.returned} relevant</span>` : `<span class="tag warn" title="${esc(a.error || a.state)}">${ico('alert')}No answer</span>`;
  };
  let body = '';
  for (const [cat, catName] of Object.entries(S.cfg.categories)) {
    if (f.category && f.category !== cat) continue;
    const list = S.cfg.employers.filter(e => {
      if (e.category !== cat) return false;
      if (f.hiring && count(e.same_as || e.id, w.secondary_hours) <= 0) return false;
      if (f.watched && !wl.has(e.id)) return false;
      if (f.ats === 'manual' && e.ats_type) return false;
      if (f.ats && f.ats !== 'manual' && e.ats_type !== f.ats) return false;
      if (qEmp && !`${e.name} ${e.focus || ''} ${e.note || ''} ${e.ats_type || ''}`.toLowerCase().includes(qEmp)) return false;
      return true;
    });
    if (!list.length) continue;
    body += `<tr class="grouphead"><td colspan="7">${cat} · ${esc(catName)}<span>${list.length} employers</span></td></tr>`;
    body += list.map(e => {
      const id = e.same_as || e.id, a = count(id, w.primary_hours), b = count(id, w.secondary_hours);
      const isW = wl.has(e.id);
      return `<tr data-testid="row-employer-${esc(e.id)}"><td class="muted num">${e.n}</td>
        <td class="role"><div class="t"><button class="mini-x" data-emp-watch="${esc(e.id)}" data-testid="button-emp-watch-${esc(e.id)}" title="${isW ? 'Unwatch' : 'Watch employer'}">${isW ? '★' : '☆'}</button> <button class="t" style="all:unset;cursor:pointer;font-weight:700" data-emp-open="${esc(e.id)}" data-testid="button-emp-open-${esc(e.id)}">${esc(e.name)}</button>${e.conditional ? ' <span class="tag" title="Listed in the master prompt as conditional on India presence or hiring">Conditional</span>' : ''}</div><div class="c">${esc(e.focus)}${e.note ? ' · ' + esc(e.note) : ''}</div></td>
        <td><span class="tag" title="${esc(S.cfg.tiers[e.tier])}">${esc(e.tier)}</span></td>
        <td class="num">${never ? '—' : a ? `<b>${a}</b>` : '<span class="muted">0</span>'}</td><td class="num">${never ? '—' : b ? `<b>${b}</b>` : '<span class="muted">0</span>'}</td>
        <td>${e.same_as ? '<span class="muted">See Citi</span>' : portal(e)}</td>
        <td><div class="links">${ext(liUrl(e.linkedin_keywords, 86400, 'India', '4,5', e.linkedin_ids), 'LinkedIn 24h', 'btn sm', `link-li-${esc(e.id)}`)}${e.linkedin_slug ? ext(liCompanyJobs(e.linkedin_slug), 'Company jobs', 'btn sm') : ''}${ext(nkUrl({k: `${e.query} analytics`, experience: 8}), 'Naukri today', 'btn sm', `link-nk-${esc(e.id)}`)}${ext(e.careers_url, 'Careers', 'btn sm')}</div></td></tr>`;
    }).join('');
  }
  return `<section class="view">
    <div class="head"><h2 class="h2">Target employer universe</h2><span class="sub">${S.cfg.employers.length} entries across ${Object.keys(S.cfg.categories).length} categories${wl.size ? ` · ${wl.size} watched` : ''}</span></div>
    <div class="filters"><div class="chips" role="group" aria-label="Category"><button class="chip" aria-pressed="${!f.category}" data-ecat="">All</button>${Object.keys(S.cfg.categories).map(k => `<button class="chip" aria-pressed="${f.category === k}" data-ecat="${k}" data-testid="filter-ecat-${k}" title="${esc(S.cfg.categories[k])}">${k}</button>`).join('')}</div>
      <div class="grow"><label class="sr" for="emp-q">Search employers</label><input type="search" id="emp-q" data-testid="input-emp-search" placeholder="Search employer, focus, or ATS…" value="${esc(f.q || '')}"></div>
      <select data-ef="ats" data-testid="filter-emp-ats" aria-label="ATS type"><option value="">All portals</option><option value="manual"${f.ats === 'manual' ? ' selected' : ''}>Manual only</option>${atsTypes.map(a => `<option value="${esc(a)}"${f.ats === a ? ' selected' : ''}>${esc(pname(a))}</option>`).join('')}</select>
      <label class="check"><input type="checkbox" data-et="watched" data-testid="toggle-emp-watched"${f.watched ? ' checked' : ''}>Watched (${wl.size})</label>
      <label class="check"><input type="checkbox" data-et="hiring" data-testid="toggle-hiring"${f.hiring ? ' checked' : ''}>With roles in ${w.secondary_hours}h</label></div>
    <div class="tablewrap"><table data-testid="table-employers"><thead><tr><th class="num">#</th><th>Employer</th><th>Tier</th><th class="num">${w.primary_hours}h</th><th class="num">${w.secondary_hours}h</th><th>Career portal</th><th>Open a fresh search</th></tr></thead><tbody>${body || '<tr><td colspan="7" class="empty">No employers match.</td></tr>'}</tbody></table></div>
  </section>`;
}

/* ---------------------------------------------------------------- launcher */
function viewLauncher() {
  const se = S.cfg.search, qs = S.status.queries || [];
  const res = id => { const hit = qs.filter(q => q.id === id || q.id.startsWith(id)); if (!hit.length) return '<span class="muted">—</span>'; const n = Math.max(...hit.map(q => q.returned || 0)); const bad = hit.some(q => q.state !== 'ok'); return bad ? `<span class="tag warn">${ico('alert')}Gap</span>` : `${n}${hit.some(q => q.capped) ? '+' : ''}`; };
  const nk = S.status.sources?.naukri;
  const due = p => { const last = S.checks[p.id]; if (!last) return '<span class="tag warn">Due</span>'; const days = (Date.now() - Date.parse(last)) / 864e5; return days >= p.cadence_days ? `<span class="tag warn">Due · last ${esc(rel(last))}</span>` : `<span class="tag good">${ico('check')}Checked ${esc(rel(last))}</span>`; };
  return `<section class="view">
    <div class="head"><h2 class="h2">LinkedIn skill searches</h2><span class="sub">Method B · run automatically each scan</span></div>
    <div class="tablewrap"><table data-testid="table-skill-queries"><thead><tr><th>ID</th><th>Search</th><th>Query</th><th class="num">Last scan</th><th>Open on LinkedIn</th></tr></thead><tbody>
      ${se.linkedin.skill_queries.map(q => `<tr><td class="muted">${q.id}</td><td><b>${esc(q.label)}</b><div class="sub">${esc(q.set)}${q.locations ? ' · ' + q.locations.map(l => esc(l.split(',')[0])).join(', ') : ''}</div></td><td class="mono">${esc(q.keywords)}</td><td class="num">${res(q.id)}</td>
        <td><div class="links">${(q.locations || ['India']).map(l => ext(liUrl(q.keywords, 86400, l), q.locations ? esc(l.split(',')[0]) + ' 24h' : 'Past 24h', 'btn sm', `link-skill-${q.id}`)).join('')}${ext(liUrl(q.keywords, 108000, 'India', ''), '30h, all levels', 'btn sm')}</div></td></tr>`).join('')}
    </tbody></table></div>
    <div class="head"><h2 class="h2">Naukri.com searches</h2><span class="sub">Posted today · opens in a new tab</span></div>
    <div class="note${nk && nk.state === 'ok' ? '' : ' warn'}" data-testid="note-naukri">${ico(nk && nk.state === 'ok' ? 'info' : 'alert')}<span>${nk && nk.state === 'ok' ? `Naukri answered the last scan with ${nk.returned} listings.` : 'Naukri asks automated clients for an interactive check, so the scanner does not read it. These links run each search for you with the freshness filter applied. Each employer row has its own Naukri link too.'}</span></div>
    <div class="tablewrap"><table data-testid="table-naukri"><thead><tr><th>Search</th><th>Keywords</th><th>Open</th></tr></thead><tbody>
      ${se.naukri.skill_searches.map((q, i) => `<tr><td><b>${esc(q.label)}</b></td><td class="mono">${esc(q.k)}${q.l ? ' · ' + esc(q.l) : ''}${q.experience != null ? ` · ${q.experience}+ yrs` : ''}</td><td>${ext(nkUrl(q), 'Posted today', 'btn sm', `link-naukri-${i}`)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="head"><h2 class="h2">Weekly and monthly platforms</h2><span class="sub">Manual checks${store.persistent ? '' : ' · tracking resets when this page closes'}</span></div>
    <div class="tablewrap"><table data-testid="table-manual"><thead><tr><th>Platform</th><th>Cadence</th><th>Search</th><th>Status</th><th>Open</th></tr></thead><tbody>
      ${se.manual_platforms.map(p => `<tr><td><b>${esc(p.name)}</b><div class="sub">${esc(p.why)}</div></td><td class="nowrap">${esc(p.cadence)}</td><td class="sub">${esc(p.params)}</td><td>${due(p)}</td>
        <td><div class="links">${p.links.map(l => ext(l.url, esc(l.label), 'btn sm')).join('')}<button class="btn sm" data-check="${esc(p.id)}" data-testid="button-check-${esc(p.id)}">Mark checked</button></div></td></tr>`).join('')}
    </tbody></table></div>
    ${TL() ? TL().renderCustomLinksPanel(ST()) : ''}
  </section>`;
}

/* ---------------------------------------------------------------- coverage */
const stateTag = s => { const good = s === 'ok', warn = ['partial', 'manual', 'running', 'budget_exhausted', 'skipped_budget', 'not_due', 'waiting'].includes(s); return `<span class="tag ${good ? 'good' : warn ? 'warn' : 'bad'}">${ico(good ? 'check' : 'alert')}${esc(String(s).replace(/_/g, ' '))}</span>`; };
function viewCoverage() {
  const st = S.status;
  if (st.state === 'never_run') return `<section class="view"><div class="panel empty"><h3>No scan has run yet</h3><p>Coverage appears after the first scan.</p></div></section>`;
  const li = st.sources?.linkedin || {}, at = st.sources?.ats || {}, nk = st.sources?.naukri || {}, d = li.details || {}, fn = st.funnel || {};
  const phaseDetail = p => { const skip = new Set(['id', 'name', 'state', 'started', 'seconds']); return Object.entries(p).filter(([k]) => !skip.has(k)).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'object' ? Object.entries(v).map(([a, b]) => `${a} ${b}`).join(', ') : v}`).join(' · '); };
  const qs = st.queries || [];
  const cf = S.covF || { q: '', state: '', ats: '' };
  const cqText = (cf.q || '').trim().toLowerCase();
  const matchCovState = (state, capped) => {
    if (!cf.state) return true;
    if (cf.state === 'ok') return state === 'ok';
    if (cf.state === 'gap') return state !== 'ok' && state !== 'not_due';
    if (cf.state === 'capped') return !!capped;
    if (cf.state === 'throttled') return /rate|throttl|429/i.test(String(state || ''));
    return true;
  };
  const qTable = list => `<div class="tablewrap"><table><thead><tr><th>ID</th><th>Query</th><th>Window</th><th>State</th><th class="num">Returned</th><th class="num">Pages</th></tr></thead><tbody>${list.map(q => `<tr><td class="muted">${esc(q.id)}</td><td><b>${esc(q.label)}</b>${q.mode === 'keyword' ? ' <span class="tag warn" title="LinkedIn did not return a company id, so the employer name is matched as a keyword and other employers can appear">Keyword match</span>' : ''}<div class="mono">${q.company_names ? 'company: ' + esc(q.company_names.join(', ')) + ' · ' : ''}${esc(q.keywords)} · ${esc(q.location)}</div></td><td>${q.window_hours}h</td><td>${stateTag(q.state)}</td><td class="num">${q.returned ?? 0}${q.capped ? '+' : ''}</td><td class="num">${q.pages ?? 0}</td></tr>`).join('')}</tbody></table></div>`;
  const cq = qs.filter(q => q.kind === 'company' && matchCovState(q.state, q.capped) && (!cqText || `${q.label} ${q.keywords} ${q.id}`.toLowerCase().includes(cqText)));
  const sq = qs.filter(q => q.kind === 'skill' && matchCovState(q.state, q.capped) && (!cqText || `${q.label} ${q.keywords} ${q.id}`.toLowerCase().includes(cqText)));
  const atsEntries = Object.entries(st.ats || {});
  const covAtsTypes = [...new Set(atsEntries.map(([, a]) => a.type).filter(Boolean))].sort();
  const atsFiltered = atsEntries.filter(([id, a]) => matchCovState(a.state, false) && (!cf.ats || a.type === cf.ats) && (!cqText || `${a.name || ''} ${id} ${a.type || ''} ${a.error || ''}`.toLowerCase().includes(cqText)));
  const gaps = l => l.filter(q => q.state !== 'ok').length;
  const capN = l => l.filter(q => q.capped).length;
  const hist = (st.history || []).slice(-14).reverse();
  return `<section class="view">
    <div class="head"><h2 class="h2">Last scan</h2><div class="links"><span class="sub">${esc(fmtIST(st.started))} · ${Math.round((st.duration_seconds || 0) / 60)} min · trigger: ${esc(st.trigger || '—')}${st.run_url ? ' · ' + ext(st.run_url, 'run log') : ''}</span>${TL() ? `<button class="btn sm" data-act="export-gaps-csv" data-testid="button-export-gaps">${ico('down')} Export gaps CSV</button>` : ''}</div></div>
    <div class="kpis">
      <div class="kpi"><div class="v">${li.ok ?? 0}/${li.queries ?? 0}</div><div class="l">LinkedIn queries</div><div class="d">${li.throttle_events || 0} rate-limit event${li.throttle_events === 1 ? '' : 's'}${li.aborted ? ', stopped early' : ''}</div></div>
      <div class="kpi"><div class="v">${d.read ?? 0}</div><div class="l">Descriptions read</div><div class="d">${d.unread ?? 0} promising roles unread</div></div>
      <div class="kpi"><div class="v">${at.read_24h ?? at.ok ?? 0}/${at.configured ?? 0}</div><div class="l">Career portals read in 24h</div><div class="d">This scan: ${at.ok ?? 0} answered${at.tried != null ? ` of ${at.tried} contacted · ${at.not_due ?? 0} already up to date` : ''}</div></div>
      <div class="kpi"><div class="v">${nk.state === 'ok' ? nk.returned : 'Manual'}</div><div class="l">Naukri.com</div><div class="d">${nk.state === 'ok' ? 'Listings read' : 'Interactive check required'}</div></div>
      <div class="kpi"><div class="v">${fn.observations ?? 0}</div><div class="l">Listings seen</div><div class="d">Before deduplication</div></div>
      <div class="kpi"><div class="v">${fn.qualified_primary ?? 0}</div><div class="l">Cleared threshold, ${S.cfg.scoring.windows.primary_hours}h</div><div class="d">${fn.qualified_secondary ?? 0} within ${S.cfg.scoring.windows.secondary_hours}h</div></div>
    </div>
    <div class="filters" data-testid="filters-coverage">
      <div class="grow"><label class="sr" for="cov-q">Filter coverage</label><input type="search" id="cov-q" data-testid="input-cov-search" placeholder="Search query, employer, or ATS error…" value="${esc(cf.q || '')}"></div>
      <select data-cf="state" data-testid="filter-cov-state" aria-label="Coverage state"><option value="">All states</option><option value="ok"${cf.state === 'ok' ? ' selected' : ''}>OK</option><option value="gap"${cf.state === 'gap' ? ' selected' : ''}>Gaps only</option><option value="capped"${cf.state === 'capped' ? ' selected' : ''}>Capped</option><option value="throttled"${cf.state === 'throttled' ? ' selected' : ''}>Throttled</option></select>
      <select data-cf="ats" data-testid="filter-cov-ats" aria-label="ATS system"><option value="">All ATS systems</option>${covAtsTypes.map(a => `<option value="${esc(a)}"${cf.ats === a ? ' selected' : ''}>${esc(pname(a))}</option>`).join('')}</select>
    </div>
    <div class="note">${ico('info')}<span>${esc(st.coverage_note || '')}</span></div>
    <div class="grid2">
      <div class="panel pad"><h3 class="h3">Phases</h3>${(st.phases || []).map(p => `<div class="phase"><span class="n">${esc(p.id)}</span><div><b>${esc(p.name)}</b><div class="d">${esc(phaseDetail(p))}</div></div><div class="nowrap">${stateTag(p.state)} <span class="muted">${p.seconds != null ? Math.round(p.seconds) + 's' : ''}</span></div></div>`).join('')}</div>
      <div class="panel pad"><h3 class="h3">Run history</h3>${hist.length ? `<div class="scrollx"><table style="margin-top:8px"><thead><tr><th>Scan</th><th class="num">${S.cfg.scoring.windows.primary_hours}h</th><th class="num">${S.cfg.scoring.windows.secondary_hours}h</th><th class="num">LinkedIn</th><th class="num">Portals</th><th class="num">Min</th></tr></thead><tbody>${hist.map(h => `<tr><td>${esc(fmtIST(h.started))}<div class="sub">${esc(h.trigger)}</div></td><td class="num">${h.qualified_primary}</td><td class="num">${h.qualified_secondary}</td><td class="num">${h.linkedin_ok}/${h.linkedin_queries}</td><td class="num">${h.ats_ok}</td><td class="num">${Math.round(h.duration_seconds / 60)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="sub">No history yet.</p>'}</div>
    </div>
    <details class="fold" data-testid="fold-funnel"><summary>Funnel &amp; exclusions breakdown <span>${fn.published ?? 0} published · ${fn.qualified_total ?? 0} qualified · ${capN(qs)} capped LinkedIn queries</span></summary><div class="tablewrap"><table><thead><tr><th>Bucket</th><th class="num">Count</th><th>Notes</th></tr></thead><tbody>${(() => {
      const jobs = S.jobs || [];
      const counts = {};
      for (const j of jobs) { const k = j.excluded || 'qualified'; counts[k] = (counts[k] || 0) + 1; }
      const noDesc = jobs.filter(j => (j.desc_chars || 0) < 200).length;
      const noDescAnalyst = jobs.filter(j => j.excluded === 'analyst_level' && (j.desc_chars || 0) < 200).length;
      const rows = [
        ['Qualified (active)', counts.qualified || 0, `${fn.qualified_primary ?? 0} in ${S.cfg.scoring.windows.primary_hours}h · ${fn.qualified_secondary ?? 0} in ${S.cfg.scoring.windows.secondary_hours}h`],
        ['Excluded: low experience', counts.low_experience || 0, `Below ${S.cfg.scoring.experience?.min_years || 8}+ yrs bar (ranges spanning ${S.cfg.scoring.experience?.min_years || 8}+ yrs with floor ${S.cfg.scoring.experience?.min_range_floor || 6}+ are approved)`],
        ['Excluded: analyst / ungraded', counts.analyst_level || 0, `${noDescAnalyst} missing full description (< 200 chars)`],
        ['Excluded: below threshold', counts.below_threshold || 0, `Score < ${S.cfg.scoring.threshold}`],
        ['Excluded: junior / intern', counts.junior || 0, ''],
        ['Unread descriptions (all)', noDesc, `${jobs.length} total published`],
        ['Capped LinkedIn queries', capN(qs), 'Reached max_pages limit'],
      ];
      return rows.map(([k, c, n]) => `<tr><td><b>${esc(k)}</b></td><td class="num">${c}</td><td class="sub">${esc(n)}</td></tr>`).join('');
    })()}</tbody></table></div></details>
    <details class="fold" data-testid="fold-company-queries"><summary>LinkedIn company queries <span>${cq.length} shown, ${gaps(cq)} with gaps${capN(cq) ? `, ${capN(cq)} reached the page limit` : ''}</span></summary>${qTable(cq)}</details>
    <details class="fold" data-testid="fold-skill-queries"><summary>LinkedIn skill queries <span>${sq.length} shown, ${gaps(sq)} with gaps${capN(sq) ? `, ${capN(sq)} reached the page limit` : ''}</span></summary>${qTable(sq)}</details>
    <details class="fold" data-testid="fold-portals"><summary>Career portal feeds <span>${atsFiltered.length} shown · ${at.ok ?? 0} of ${at.configured ?? 0} answering</span></summary><div class="tablewrap"><table><thead><tr><th>Employer</th><th>System</th><th>State</th><th class="num">Relevant India roles read</th><th>Detail</th></tr></thead><tbody>${atsFiltered.map(([id, a]) => `<tr><td><b>${esc(a.name || emp(id)?.name || id)}</b></td><td>${esc(pname(a.type))}</td><td>${stateTag(a.state)}</td><td class="num">${a.listings_read === false ? '—' : a.returned ?? '—'}</td><td class="sub">${esc([a.error, a.coverage_limit, a.india_observed != null ? `${a.india_observed} India locations observed in index` : '', a.qualified_primary != null ? `${a.qualified_primary} passed in ${S.cfg.scoring.windows.primary_hours}h` : ''].filter(Boolean).join(' · '))}</td></tr>`).join('')}</tbody></table></div></details>
  </section>`;
}

/* ---------------------------------------------------------------- logic */
function viewLogic() {
  const sc = S.cfg.scoring, w = sc.weights, win = sc.windows, se = S.cfg.search;
  const pat = p => esc(p.replace(/\\b/g, '').replace(/\\/g, '').replace(/ \?/g, ' '));
  const roleRows = ['core', 'risk', 'strong', 'adjacent', 'weak'].filter(k => sc.role[k]).map(k => { const r = sc.role[k]; return `<tr><td><b>${esc(r.label)}</b></td><td class="num">${r.points}${r.boost_points ? ` → ${r.boost_points}` : ''}</td><td class="num">${r.boost_cap ? `${r.cap} → ${r.boost_cap}` : r.cap}</td><td class="sub">${r.patterns.slice(0, 14).map(pat).join(', ')}${r.patterns.length > 14 ? `, +${r.patterns.length - 14} more` : ''}</td></tr>`; }).join('');
  const skillRows = Object.entries(sc.skills).filter(([, g]) => g && g.terms).map(([k, g]) => `<tr><td><b>${esc(k[0].toUpperCase() + k.slice(1))}</b></td><td class="num">${g.each}</td><td class="num">${g.cap}</td><td class="sub">${Object.keys(g.terms).map(esc).join(', ')}</td></tr>`).join('');
  const senRows = sc.seniority.levels.map(l => `<tr><td><b>${esc(l.label)}</b></td><td class="num">${l.points}${l.tier1_points ? ` (${l.tier1_points} at tier-1 banks)` : ''}${l.top_tier_points ? ` (${l.top_tier_points} at GS, JPM, MS, MBB)` : ''}</td><td class="num">${l.cap}${l.tier1_cap ? ` (${l.tier1_cap})` : ''}</td><td class="sub">${l.require_min_exp ? `Requires ${sc.experience?.min_years || 8}+ yrs stated` : l.junior ? 'Filtered out below the top-tier firms' : ''}</td></tr>`).join('');
  const tierPts = Object.entries(sc.employer.tier_points).map(([t, p]) => `<tr><td><b>${t}</b></td><td>${esc(S.cfg.tiers[t])}</td><td class="num">${p}</td></tr>`).join('');
  return `<section class="view"><div class="grid2">
  <div class="doc">
    <h2 class="h2">How the search runs</h2>
    <p>Automatic scan: <b>${esc(se.schedule.label)}</b> on GitHub Actions. Each successful scan publishes updated results. Use Refresh to request an additional scan.</p>
    <ol>
      <li><b>LinkedIn company scans.</b> One query per employer, restricted to that employer with LinkedIn’s company filter, for any of ${se.linkedin.company_terms.map(t => `“${esc(t)}”`).join(', ')}. Location India, most recent first, up to ${se.linkedin.max_pages_company} pages. An employer LinkedIn cannot identify falls back to a keyword match and is flagged under Coverage.</li>
      <li><b>LinkedIn skill searches.</b> ${se.linkedin.skill_queries.length} aggregated queries in ${new Set(se.linkedin.skill_queries.map(q => q.set)).size} sets, up to ${se.linkedin.max_pages_skill} pages each.</li>
      <li><b>Naukri.com.</b> One probe per scan. Naukri requires an interactive check, so its searches open from the Search launcher instead.</li>
      <li><b>Career portals.</b> Public job feeds on Workday, Oracle HCM, Greenhouse, Lever, SmartRecruiters, Ashby, Eightfold, Phenom, SuccessFactors and Amazon Jobs for employers that expose one, searched for ${se.ats.search_terms.map(t => `“${esc(t)}”`).join(', ')}.</li>
      <li><b>Deduplication and enrichment.</b> Listings merge by source ID, normalised URL, and canonical role key (employer and normalised title, or description fingerprint for generic grade titles). All city locations merge into one row. The earliest LinkedIn posting date is kept so reposts do not reset age.</li>
      <li><b>Scoring and digest.</b> Every role is scored, the top 10 are written to a digest and the dashboard is republished.</li>
    </ol>
    <h3>Time windows</h3>
    <ul>
      <li><b>Primary: last ${win.primary_hours} hours.</b> Both LinkedIn phases run with this window first.</li>
      <li><b>Secondary: last ${win.secondary_hours} hours.</b> Added only when fewer than ${win.secondary_trigger_below} roles clear the threshold in the primary window.</li>
      <li><b>Verified fresh</b> means inside ${win.primary_hours}h and either found on two or more platforms, or a single-platform timestamp under ${win.verified_single_platform_hours}h.</li>
      <li><b>Portal dates are not trusted alone.</b> A role seen only on an employer portal is marked “Portal date · verify”.</li>
      <li>LinkedIn shows “1 day ago” for anything from 24 to 48 hours. A listing returned by the ${win.primary_hours}h filter is placed between 24h and ${win.primary_hours}h.</li>
      <li>Freshness is recalculated in your browser each time the page opens, so scores drift down as a listing ages. Roles stay for ${win.retain_days} days after they were last seen.</li>
    </ul>
    <h3>What gets filtered out</h3>
    <ul>${sc.exclusions.map(x => `<li><b>${esc(x.label)}.</b>${x.kept_when ? ' ' + esc(x.kept_when) : ''}</li>`).join('')}</ul>
    <h3>Refresh</h3>
    <ul><li>The schedule and the Refresh button start the same GitHub Actions workflow. Nothing runs on a paid service.</li><li>GitHub may start scheduled runs late at busy times.</li><li>Tracking marks (Saved, Applied, Skip) stay in this browser and persist across scans via canonical ID, alternate IDs, role key, and unique listing URL fingerprints.</li></ul>
    <h3>Limits</h3>
    <ul><li>Sources are read logged-out. LinkedIn may rate limit; missing queries show as gaps under Coverage.</li><li>Scores are rule-based points, not a résumé match. Read the posting before applying.</li><li>${esc(sc.note)}</li></ul>
  </div>
  <div class="doc" style="max-width:none">
    <h2 class="h2">Scoring</h2>
    <div class="formula" data-testid="text-formula">FINAL_SCORE = min( cap,
    role fit        (0–${w.role})
  + skills match    (0–${w.skills})
  + employer tier   (0–${w.employer})
  + seniority       (0–${w.seniority})
  + location        (0–${w.location})
  + freshness       (0–${w.freshness})
  − coding penalty  (0–${sc.penalties?.cap || 0}) )</div>
    <div class="tablewrap"><table><thead><tr><th>Band</th><th>Score</th><th>Meaning</th></tr></thead><tbody>${sc.bands.map(b => `<tr><td><span class="score ${bandCls(b.label)}" style="width:auto;height:auto;padding:4px 8px;display:inline-block">${esc(b.label)}</span></td><td>${esc(b.range)}</td><td>${esc(b.meaning)}</td></tr>`).join('')}<tr><td class="muted">Below</td><td>Under ${sc.threshold}</td><td>Filtered out</td></tr></tbody></table></div>
    <h3>Role fit, from the title</h3>
    <div class="tablewrap"><table><thead><tr><th>Class</th><th class="num">Points</th><th class="num">Cap</th><th>Matches</th></tr></thead><tbody>${roleRows}</tbody></table></div>
    <p>An adjacent title rises to ${sc.role.adjacent.boost_points} points when the description names ${sc.role.adjacent.boost_core_hits} or more priority stack tools. A bare grade title from a target employer’s analytical search scores ${sc.role.generic.points} when its description names at least ${sc.role.generic.min_core_hits} priority tools.</p>
    <h3>Skills match &amp; coding language penalties</h3>
    <div class="tablewrap"><table><thead><tr><th>Group</th><th class="num">Each</th><th class="num">Max</th><th>Terms</th></tr></thead><tbody>${skillRows}</tbody></table></div>
    <p><b>SAS</b> carries the single highest tool weight (+10), followed by the core stack (<b>Python</b>, <b>SQL</b>, <b>Advanced Excel</b> at +5 each). Non-core coding languages (${Object.keys(sc.penalties?.languages || {}).map(esc).join(', ')}) deduct <b>${sc.penalties?.each || 0}</b> points each (up to −${sc.penalties?.cap || 0}).</p>
    <p>When a description has not been read, skills are estimated at ${Math.round(sc.skills.title_only_scale * 100)}% of the role-fit share and the role is tagged “Title only”.</p>
    <h3>Seniority &amp; Experience (min ${sc.experience?.min_years || 8}+ years)</h3>
    <div class="tablewrap"><table><thead><tr><th>Grade</th><th class="num">Points</th><th class="num">Cap</th><th>Rule</th></tr></thead><tbody>${senRows}</tbody></table></div>
    <p>Only <b>VP / Director / Head</b> and <b>AVP / Associate Director</b> designations can reach <b>Tier 1 (90–100)</b>. Any role requiring fewer than <b>${sc.experience?.min_years || 8} years</b> of experience is filtered out, and Analyst / Senior Analyst / Associate / ungraded titles must explicitly state <b>${sc.experience?.min_years || 8}+ years</b> to be approved.</p>
    <h3>Employer</h3>
    <div class="tablewrap"><table><thead><tr><th>Tier</th><th>Group</th><th class="num">Points</th></tr></thead><tbody>${tierPts}<tr><td class="muted">—</td><td>Other financial-sector employer</td><td class="num">${sc.employer.non_target_financial}</td></tr><tr><td class="muted">—</td><td>Any other employer</td><td class="num">${sc.employer.non_target_other}</td></tr></tbody></table></div>
    <h3>Location and freshness</h3>
    <div class="tablewrap"><table><thead><tr><th>Rule</th><th class="num">Points</th></tr></thead><tbody>
      <tr><td>${Object.keys(sc.location.primary.cities).map(esc).join(', ')}</td><td class="num">${sc.location.primary.points}</td></tr>
      <tr><td>${Object.keys(sc.location.secondary.cities).map(esc).join(', ')}</td><td class="num">${sc.location.secondary.points}</td></tr>
      <tr><td>Remote or hybrid in India</td><td class="num">${sc.location.remote.points}</td></tr><tr><td>Elsewhere in India</td><td class="num">${sc.location.other_india.points}</td></tr>
      ${sc.freshness.age_points.map(a => `<tr><td>Posted within ${a.max_hours >= 168 ? '7 days' : a.max_hours + 'h'}</td><td class="num">${a.points}</td></tr>`).join('')}
      ${sc.freshness.applicant_points.map(a => `<tr><td>Up to ${a.max} applicants</td><td class="num">+${a.points}</td></tr>`).join('')}
    </tbody></table></div>
  </div></div>${TL() ? TL().renderScoreSimulator(S.cfg, S.sim) : ''}</section>`;
}

/* ---------------------------------------------------------------- refresh */
function issueUrl() { return `${GH}/issues/new?` + new URLSearchParams({title: '[SCAN] Refresh requested from dashboard', body: 'Opened from the dashboard Refresh button. Submitting this issue starts a scan; the workflow closes it when the scan ends.'}).toString(); }
function openRefresh() {
  const running = S.run && S.run.status !== 'completed', token = store.get('token', '');
  const m = $('#modal');
  m.innerHTML = `<div class="in" data-testid="modal-refresh">
    <div class="dhead"><div><h2 class="h2">Refresh the scan</h2><p class="sub">A scan takes 15 to 40 minutes on GitHub Actions. This page updates itself when it finishes.</p></div><button class="btn ghost icon x" data-act="close-modal" data-testid="button-close-modal" aria-label="Close">${ico('x')}</button></div>
    ${running ? `<div class="note">${ico('info')}<span>A scan is already running. ${ext(S.run.html_url, 'Watch it on GitHub')}</span></div>` : ''}
    <div class="steps">
      ${token ? `<div class="step"><h3>Start now</h3><p>Uses the access token saved in this browser.</p><div class="row"><button class="btn primary" data-act="dispatch" data-testid="button-dispatch"${running ? ' disabled' : ''}>${ico('refresh')} Start scan</button><button class="btn" data-act="forget-token" data-testid="button-forget-token">Forget token</button></div></div>` : ''}
      <div class="step"><h3>${token ? 'Or start on GitHub' : 'Start on GitHub'}</h3><p>Opens a pre-filled scan request. Press “Create” on GitHub and the scan starts. Only the repository owner can trigger it.</p><div class="row">${ext(issueUrl(), 'Open scan request ' + ico('out'), 'btn' + (token ? '' : ' primary'), 'link-issue')}${ext(`${GH}/actions/workflows/${WORKFLOW}`, 'Run workflow page ' + ico('out'), 'btn', 'link-workflow')}</div></div>
      ${token ? '' : `<div class="step"><h3>One-click refresh</h3><p>Paste a fine-grained GitHub token limited to this repository with Actions read and write. It is stored only in this browser${store.persistent ? '' : ' tab'}.</p><div class="row"><label class="sr" for="tok">GitHub token</label><input type="password" id="tok" data-testid="input-token" placeholder="github_pat_…" autocomplete="off"><button class="btn" data-act="save-token" data-testid="button-save-token">Save and start</button></div><p>${ext('https://github.com/settings/personal-access-tokens/new', 'Create a token')}</p></div>`}
      <div class="step"><h3>Reload results</h3><p>Fetch the latest published data without starting a scan.</p><div class="row"><button class="btn" data-act="reload" data-testid="button-reload">Reload data</button></div></div>
    </div></div>`;
  if (!m.open) m.showModal();
}
async function dispatch(token) {
  try {
    const r = await fetch(`${API}/actions/workflows/${WORKFLOW}/dispatches`, {method: 'POST', headers: {Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'}, body: JSON.stringify({ref: 'main'})});
    if (r.status === 204) { $('#modal').close(); toast('Scan started. This page updates when it finishes.'); S.run = {status: 'queued', created_at: new Date().toISOString(), html_url: `${GH}/actions/workflows/${WORKFLOW}`}; renderScanState(); clearTimeout(S._poll); S._poll = setTimeout(checkRun, 20000); return true; }
    toast(r.status === 401 || r.status === 403 ? 'GitHub rejected the token. Check its repository and Actions permission.' : `GitHub answered ${r.status}. Use the scan request link instead.`);
  } catch (e) { toast('Could not reach GitHub. Use the scan request link instead.'); }
  return false;
}
function toast(msg, showUndo = false) {
  const t = $('#toast');
  t.innerHTML = esc(msg) + (showUndo && ST()?.canUndo ? ' <button class="toast-btn" data-act="undo" data-testid="button-toast-undo">Undo</button>' : '');
  t.classList.add('on'); clearTimeout(S._toast); S._toast = setTimeout(() => t.classList.remove('on'), 5000);
}
function csv() {
  const rows = filtered(), q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['Score', 'Tier', 'Title', 'Company', 'Category', 'City', 'Posted (IST)', 'Age hours', 'Freshness', 'Applicants', 'Platforms', 'Apply URL', 'Filtered out'];
  const lines = [head.join(',')].concat(rows.map(({j, L}) => [L.total, L.band || '', j.title, j.company, j.tier || '', j.city, j.posted_at ? fmtIST(j.posted_at) : '', L.age == null ? '' : L.age.toFixed(1), L.fs.label, j.applicants_text || '', j.platforms.join(' '), applyUrl(j), L.excluded ? exLabel(L.excluded) : ''].map(q).join(',')));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], {type: 'text/csv'}));
  a.download = `analytical-roles-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------------------------------------------------------------- render + events */
function render(keepFocus) {
  const main = $('#main');
  renderScanState(); renderTabs();
  if (!S.loaded) { main.innerHTML = `<section class="view"><div class="kpis">${'<div class="kpi"><div class="skeleton" style="height:28px;width:60%"></div><div class="skeleton" style="height:14px;width:80%;margin-top:10px"></div></div>'.repeat(6)}</div><div class="skeleton" style="height:320px"></div></section>`; return; }
  if (S.loadError || !S.cfg) {
    const fileTip = location.protocol === 'file:' ? ' Open this folder over a local web server (run <code>python -m http.server --directory site</code> and open <code>http://localhost:8000</code>) because browsers block JSON loading from <code>file://</code>.' : '';
    main.innerHTML = `<section class="view"><div class="panel empty" data-testid="error-load"><h3>Could not load the published data</h3><p>${esc(S.loadError || 'Unknown error')}${fileTip}</p><button class="btn primary" data-act="reload">Try again</button></div></section>`;
    return;
  }
  const focusId = keepFocus && document.activeElement?.id, pos = (focusId === 'q' || focusId === 'emp-q' || focusId === 'cov-q') ? document.activeElement.selectionStart : null;
  main.innerHTML = ({shortlist: viewShortlist, pipeline: () => WF() ? WF().renderKanban(S.jobs, S.marks, ST(), live, esc, applyUrl) : viewShortlist(), insights: () => IN() ? IN().renderInsights(shortlistBase().filter(x => markOf(x.j) !== 'skip'), S.status, S.cfg, S.marks, ST(), workModeOf, pname) : viewShortlist(), employers: viewEmployers, launcher: viewLauncher, coverage: viewCoverage, logic: viewLogic}[S.tab] || viewShortlist)();
  if (S.tab === 'shortlist') {
    syncSelection();
    if (S._pendingChunk && S._pendingChunk.rows.length) {
      const pending = S._pendingChunk.rows;
      S._pendingChunk = null;
      const pump = () => {
        const tb = $('#roles-tbody');
        if (!tb || !pending.length) return;
        tb.insertAdjacentHTML('beforeend', pending.splice(0, 60).join(''));
        if (pending.length) requestAnimationFrame(pump);
        else syncSelection();
      };
      requestAnimationFrame(pump);
    }
  }
  if (focusId === 'q' || focusId === 'emp-q' || focusId === 'cov-q') { const el = $('#' + focusId); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch { /* ignore */ } } }
}
function setTheme(t) { document.documentElement.dataset.theme = t; store.set('theme', t); $('#btn-theme').innerHTML = ico(t === 'dark' ? 'sun' : 'moon'); }

function applyPresetObj(p) {
  if (!p) return;
  const pf = p.f || {};
  S.f = {
    window: pf.window ?? 0,
    bands: new Set(pf.bands || []),
    skills: new Set(pf.skills || []),
    seniority: pf.seniority || '',
    category: pf.category || '',
    city: pf.city || '',
    platform: pf.platform || '',
    remoteOnly: !!pf.remoteOnly,
    target: !!pf.target,
    verified: !!pf.verified,
    onlyNew: !!pf.onlyNew,
    hideReposts: pf.hideReposts !== undefined ? !!pf.hideReposts : true,
    hideDone: true,
    excluded: !!pf.excluded,
    q: pf.q || '',
    minScore: pf.minScore || 0,
    minExp: pf.minExp || 0,
    maxApplicants: pf.maxApplicants || 0,
    noPenalty: !!pf.noPenalty,
    excludeLang: pf.excludeLang || '',
    hideTitleOnly: !!pf.hideTitleOnly,
    atsOnly: !!pf.atsOnly,
    multiCityOnly: !!pf.multiCityOnly,
    tagFilter: pf.tagFilter || '',
    watchedOnly: !!pf.watchedOnly,
    sinceLastVisit: !!pf.sinceLastVisit,
  };
  if (p.sort) S.sort = { ...p.sort };
  S.ui.activePresetId = p.id || '';
  S.page = 1;
  S.limit = S.pageSize || 50;
  saveViewState();
  render();
}
function openMutesModal() {
  if (!SR() || !ST()) return;
  const m = $('#modal');
  m.innerHTML = SR().renderMutesModal(ST());
  if (!m.open) m.showModal();
}
function openRemindersModal() {
  if (!WF() || !ST()) return;
  const m = $('#modal');
  m.innerHTML = WF().renderRemindersModal(S.jobs, ST());
  if (!m.open) m.showModal();
}

function openCompareModal() {
  if (!WF()) return;
  const list = S.ui.compareIds.map(id => S.jobs.find(j => j.id === id)).filter(Boolean);
  const m = $('#modal');
  m.classList.add('cmp-modal');
  m.innerHTML = WF().renderCompareModal(list, ST(), live, esc, applyUrl);
  if (!m.open) m.showModal();
}
function moveKanbanJob(jobId, targetCol) {
  if (!WF() || !ST()) return;
  const j = S.jobs.find(x => x.id === jobId);
  if (!j) return;
  if (targetCol === 'saved') { setJobMark(j.id, 'saved'); WF().setStage(j, '', '', ST()); }
  else if (targetCol === 'applied') { setJobMark(j.id, 'applied'); WF().setStage(j, '', '', ST()); }
  else { if (!['applied', 'saved'].includes(S.marks[j.id])) setJobMark(j.id, 'applied'); WF().setStage(j, targetCol, '', ST()); }
  render();
  toast(`Moved to ${targetCol}.`);
}

function openPalette(query = '') {
  if (!UX()) return;
  const p = $('#palette');
  if (!p) return;
  const items = UX().buildPaletteItems({ jobs: S.jobs.filter(j => !isDone(j)), employers: S.cfg?.employers || [], presets: SR() ? SR().allPresets(ST()) : [] });
  S._paletteItems = items;
  p.innerHTML = UX().renderPaletteModal(items, query);
  if (!p.open) p.showModal();
  setTimeout(() => $('#palette-q')?.focus(), 10);
}
function runPaletteAct(act) {
  $('#palette')?.close();
  if (!act) return;
  if (act.startsWith('tab:')) { S.tab = act.slice(4); saveViewState(); render(); window.scrollTo(0, 0); return; }
  if (act.startsWith('preset:') && SR()) { const pr = SR().allPresets(ST()).find(x => x.id === act.slice(7)); if (pr) applyPresetObj(pr); return; }
  if (act.startsWith('open:')) return openDrawer(act.slice(5));
  if (act.startsWith('emp:')) { S.tab = 'employers'; S.empF.q = (S.cfg?.employers.find(e => e.id === act.slice(4)) || {}).name || ''; saveViewState(); render(); return; }
  switch (act) {
    case 'triage': return startTriage();
    case 'reminders': return openRemindersModal();
    case 'mutes': return openMutesModal();
    case 'compare': return openCompareModal();
    case 'shortcuts': return openShortcutsModal();
    case 'theme': return setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    case 'undo': return doUndo();
    case 'redo': return doRedo();
    case 'copy-link': return copyViewLink();
    case 'data-sync': return window.ADPortability ? openDataModal() : toast('Data module loading.');
    case 'print': return window.print();
  }
}
function openShortcutsModal() {
  if (!UX()) return;
  const m = $('#modal'); m.classList.remove('cmp-modal');
  m.innerHTML = UX().renderShortcutsModal();
  if (!m.open) m.showModal();
}
function startTriage() {
  if (!UX()) return;
  S.ui.triageQueue = filtered().filter(x => !markOf(x.j)).map(x => x.j.id);
  S.ui.triageIdx = 0;
  renderTriage();
}
function renderTriage() {
  if (!UX()) return;
  const q = S.ui.triageQueue;
  const j = q[S.ui.triageIdx] ? S.jobs.find(x => x.id === q[S.ui.triageIdx]) : null;
  const m = $('#modal'); m.classList.remove('cmp-modal');
  m.innerHTML = UX().renderTriageModal(j, S.ui.triageIdx, q.length, live, applyUrl);
  if (!m.open) m.showModal();
}
function applyLegacySnap(marks, fps) {
  if (marks) S.marks = marks;
  if (fps) S.markFps = fps;
  persistMarks();
}
function doUndo() {
  if (!ST()) return;
  const lbl = ST().undo(() => ({ marks: S.marks, markFps: S.markFps }), applyLegacySnap);
  if (lbl) { render(); toast(`Undid: ${lbl}`); } else toast('Nothing to undo.');
}
function doRedo() {
  if (!ST()) return;
  const lbl = ST().redo(() => ({ marks: S.marks, markFps: S.markFps }), applyLegacySnap);
  if (lbl) { render(); toast(`Redid: ${lbl}`); } else toast('Nothing to redo.');
}
function openRecentModal() {
  if (!UX() || !ST()) return;
  const m = $('#modal'); m.classList.remove('cmp-modal');
  m.innerHTML = UX().renderRecentModal(ST());
  if (!m.open) m.showModal();
}
function applyHashState() {
  if (!UX()) return false;
  const dec = UX().decodeHash(location.hash);
  if (!dec) return false;
  if (dec.tab && ['shortlist', 'pipeline', 'insights', 'employers', 'launcher', 'coverage', 'logic'].includes(dec.tab)) S.tab = dec.tab;
  const df = dec.f || {};
  if (df.window !== undefined) S.f.window = df.window;
  if (df.q !== undefined) S.f.q = df.q;
  if (df.city !== undefined) S.f.city = df.city;
  if (df.platform !== undefined) S.f.platform = df.platform;
  if (df.category !== undefined) S.f.category = df.category;
  if (df.seniority !== undefined) S.f.seniority = df.seniority;
  if (df.remoteOnly !== undefined) S.f.remoteOnly = df.remoteOnly;
  if (df.bands) S.f.bands = new Set(df.bands);
  if (df.skills) S.f.skills = new Set(df.skills);
  if (df.minScore !== undefined) S.f.minScore = df.minScore;
  if (df.minExp !== undefined) S.f.minExp = df.minExp;
  if (dec.sort) S.sort = { key: dec.sort, dir: dec.sort === 'company' ? 1 : -1 };
  return true;
}
function getLegacyState() {
  return { marks: S.marks, markFps: S.markFps, checks: S.checks, theme: store.get('theme', null) };
}
function applyLegacyImport(legacy, mode) {
  if (!legacy) return;
  if (mode === 'replace') {
    S.marks = legacy.marks || {};
    S.markFps = legacy.markFps || {};
    S.checks = legacy.checks || {};
  } else {
    S.marks = { ...S.marks, ...(legacy.marks || {}) };
    S.markFps = { ...S.markFps, ...(legacy.markFps || {}) };
    S.checks = { ...S.checks, ...(legacy.checks || {}) };
  }
  persistMarks();
  store.set('checks', S.checks);
  if (legacy.theme) setTheme(legacy.theme);
}
function openDataModal(section = null) {
  if (!PT() || !ST()) return;
  if (section) S.ui.dataTab = section;
  const m = $('#modal'); m.classList.add('cmp-modal');
  m.innerHTML = PT().renderDataModal(ST(), getLegacyState(), { section: S.ui.dataTab, syncCode: S.ui.syncCode });
  if (!m.open) m.showModal();
}
function applyErgonomicPrefs() {
  if (!ST()) return;
  const p = ST().data.prefs || {};
  document.documentElement.classList.toggle('reduced-motion', !!p.reducedMotion);
  restartAutoRefresh();
}
function applyStartupPrefs() {
  if (!ST()) return;
  const p = ST().data.prefs || {};
  if (p.defaultTab && VALID_TABS.has(p.defaultTab)) S.tab = p.defaultTab;
  if (p.defaultWindow !== undefined) S.f.window = +p.defaultWindow;
  if (p.defaultSort) S.sort = { key: p.defaultSort, dir: p.defaultSort === 'company' ? 1 : -1 };
  if (p.defaultPageSize !== undefined) { S.pageSize = +p.defaultPageSize; S.limit = S.pageSize || 50; }
  applyErgonomicPrefs();
}
function restartAutoRefresh() {
  if (S._refreshTimer) { clearInterval(S._refreshTimer); S._refreshTimer = null; }
  const mins = ST()?.data?.prefs?.autoRefreshMins ?? 15;
  if (mins > 0) {
    S._refreshTimer = setInterval(async () => { if (document.visibilityState === 'visible') { if (await load(true)) render(); checkRun(); } }, mins * 60000);
  }
}
function buildJobSummary(j) {
  const L = live(j);
  const tools = [...(j.matched?.sas || []), ...(j.matched?.core_stack || [])].join(', ') || 'None stated';
  const pen = (j.penalized || []).join(', ');
  const k = ST()?.keyOf(j) || j.id;
  const notes = (ST()?.data?.notes?.[k] || []).map(n => n.text).join(' | ');
  return [
    `${j.title} — ${j.company}`,
    `Score: ${L.total}/100 (${L.band || 'OUT'}) · ${j.score?.seniority_label || ''}${j.exp_years?.text ? ' · ' + j.exp_years.text : ''}`,
    `Location: ${j.location || j.city || 'Unspecified'} · Posted: ${fmtAge(L.age, j.precision)}`,
    `Priority tools: ${tools}${pen ? ' · Penalties: ' + pen : ''}`,
    `Apply: ${applyUrl(j)}`,
    notes ? `Notes: ${notes}` : '',
  ].filter(Boolean).join('\n');
}
function copyViewLink() {
  if (!UX()) return;
  const h = UX().encodeHash(S.tab, S.f, S.sort);
  const full = location.href.split('#')[0] + h;
  try { history.replaceState(null, '', full); } catch { /* ignore */ }
  navigator.clipboard?.writeText(full).catch(() => {});
  toast('Shareable view link copied.');
}

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-tab],[data-act],[data-bulk-mark],[data-bulk-action],[data-quick-skip],[data-copy-summary],[data-open],[data-window],[data-band],[data-skill],[data-sort],[data-ecat],[data-check],[data-goto],[data-preset],[data-preset-del],[data-preset-rename],[data-mute-company],[data-unmute-kind],[data-note-add],[data-note-del],[data-tag-add],[data-tag-del],[data-tag-quick],[data-rem-save],[data-rem-clear],[data-rem-shift],[data-rem-done],[data-snooze],[data-unsnooze],[data-meta-save],[data-ics-export],[data-tpl-copy],[data-tpl-save],[data-cmp-toggle],[data-cmp-remove],[data-kmove],[data-drill-q],[data-drill-skill],[data-drill-company],[data-drill-cat],[data-drill-city],[data-drill-mode],[data-drill-seniority],[data-drill-platform],[data-palette-act],[data-triage-act],[data-pin-toggle],[data-pref-view],[data-emp-watch],[data-emp-open],[data-emp-note-save],[data-cl-del],[data-data-tab],[data-reset-sec],#btn-refresh,#btn-theme,#btn-reminders,#btn-palette,#btn-data,#btn-top');
  if (!t) return;
  if (e.target.closest('a[href]') && !t.dataset.goto) return;
  if (e.target.closest('select,input,textarea,label')) return;
  const d = t.dataset;
  if (t.id === 'btn-top') { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  if (d.copySummary) {
    const j = S.jobs.find(x => x.id === d.copySummary);
    if (j) {
      const txt = buildJobSummary(j);
      S._lastSummary = txt;
      try { await navigator.clipboard.writeText(txt); } catch { /* ignore */ }
      toast('Role summary copied.');
    }
    return;
  }
  if (d.bulkAction) {
    const picked = filtered().filter(({j}) => S.selected.has(j.id));
    if (!picked.length) return;
    if (d.bulkAction === 'tag' && WF() && ST()) {
      const tag = prompt(`Add tag to ${picked.length} selected role(s):`);
      if (tag && tag.trim()) { picked.forEach(({j}) => WF().addTag(j, tag.trim(), null, ST())); render(); toast(`Tagged ${picked.length} roles “${tag.trim()}”.`); }
    } else if (d.bulkAction === 'snooze' && WF() && ST()) {
      picked.forEach(({j}) => WF().snoozeJob(j, 72, ST()));
      S.selected.clear(); render(); toast(`Snoozed ${picked.length} roles for 3d.`);
    } else if (d.bulkAction === 'csv' && PT()) {
      const en = PT().buildEnrichedRows(picked, ST(), S.marks, applyUrl, fmtIST, exLabel);
      PT().exportCSVPlus(en, 'analytical-selected');
      toast(`Exported ${en.length} selected role(s).`);
    }
    return;
  }
  if (d.dataTab) return openDataModal(d.dataTab);
  if (d.resetSec && ST()) {
    ST().resetSection(d.resetSec, () => { S.marks = {}; S.markFps = {}; persistMarks(); if (d.resetSec === 'factory') store.del('view_state'); });
    render(); openDataModal('storage');
    toast(`Reset completed: ${d.resetSec}.`);
    return;
  }
  if (d.empWatch) { const on = toggleEmpWatch(d.empWatch); render(); if ($('#drawer').open) openEmployerDrawer(d.empWatch); toast(on ? 'Employer watched.' : 'Employer unwatched.'); return; }
  if (d.empOpen) return openEmployerDrawer(d.empOpen);
  if (d.empNoteSave && ST()) {
    ST().data.empNotes[d.empNoteSave] = { text: $('#emp-note-text')?.value || '', updatedAt: new Date().toISOString() };
    ST().saveKey('empNotes');
    ST().logActivity('Employer note', d.empNoteSave);
    openEmployerDrawer(d.empNoteSave);
    toast('Employer note saved.');
    return;
  }
  if (d.clDel && ST()) {
    ST().data.customLinks = (ST().data.customLinks || []).filter(l => l.id !== d.clDel);
    ST().saveKey('customLinks');
    render();
    toast('Custom link removed.');
    return;
  }
  if (d.pinToggle && UX() && ST()) {
    const j = S.jobs.find(x => x.id === d.pinToggle);
    if (j) {
      const on = UX().togglePin(j, ST());
      render();
      if ($('#drawer').open) openDrawer(j.id);
      toast(on ? 'Role pinned.' : 'Role unpinned.');
    }
    return;
  }
  if (d.prefView && ST()) {
    ST().data.prefs.viewMode = d.prefView;
    ST().saveKey('prefs');
    render();
    return;
  }
  if (d.closeModal) $('#modal')?.close();
  if (d.paletteAct) return runPaletteAct(d.paletteAct);
  if (d.triageAct && UX()) {
    const id = d.triageId;
    if (d.triageAct === 'skip' && id) setJobMark(id, 'skip');
    else if (d.triageAct === 'save' && id) setJobMark(id, 'saved');
    else if (d.triageAct === 'applied' && id) setJobMark(id, 'applied');
    else if (d.triageAct === 'snooze' && id && WF()) WF().snoozeJob(S.jobs.find(x => x.id === id), 72, ST());
    S.ui.triageIdx++;
    render();
    renderTriage();
    return;
  }
  if (d.drillQ || d.drillSkill || d.drillCompany || d.drillCat || d.drillCity || d.drillMode || d.drillSeniority || d.drillPlatform) {
    S.f.window = 0; S.f.bands = new Set(); S.f.skills = new Set(); S.f.q = ''; S.f.category = ''; S.f.city = ''; S.f.platform = ''; S.f.seniority = ''; S.f.remoteOnly = false; S.f.excluded = false;
    if (d.drillQ) { S.f.q = d.drillQ; if (d.drillQ.includes('<60')) S.f.excluded = true; }
    if (d.drillSkill) S.f.skills.add(d.drillSkill);
    if (d.drillCompany) S.f.q = `company:"${d.drillCompany}"`;
    if (d.drillCat) S.f.category = d.drillCat;
    if (d.drillCity) S.f.city = d.drillCity;
    if (d.drillMode === 'remote') S.f.remoteOnly = true;
    if (d.drillSeniority) S.f.seniority = d.drillSeniority;
    if (d.drillPlatform) S.f.platform = d.drillPlatform;
    S.tab = 'shortlist'; S.page = 1; S.limit = S.pageSize || 50; saveViewState(); render(); window.scrollTo(0, 0); return;
  }
  if (d.bulkMark != null) return bulkMark(d.bulkMark);
  if (d.quickSkip) { setJobMark(d.quickSkip, 'skip'); S.selected.delete(d.quickSkip); render(); toast('Role skipped.', true); return; }
  if (d.kmove && WF()) return moveKanbanJob(d.kmove, d.kto);
  if (d.cmpToggle && WF()) {
    const idx = S.ui.compareIds.indexOf(d.cmpToggle);
    if (idx >= 0) S.ui.compareIds.splice(idx, 1);
    else if (S.ui.compareIds.length < 4) S.ui.compareIds.push(d.cmpToggle);
    else return toast('Maximum 4 roles can be compared.');
    render(); if ($('#drawer').open) openDrawer(d.cmpToggle);
    toast(idx >= 0 ? 'Removed from compare.' : `Added to compare (${S.ui.compareIds.length}/4).`);
    return;
  }
  if (d.cmpRemove && WF()) { S.ui.compareIds = S.ui.compareIds.filter(x => x !== d.cmpRemove); openCompareModal(); render(); return; }
  if (d.metaSave && WF()) {
    const j = S.jobs.find(x => x.id === d.metaSave);
    if (j) {
      WF().saveMeta(j, {
        ctcTarget: $('#wf-meta-ctc-target')?.value.trim() || '',
        ctcQuoted: $('#wf-meta-ctc-quoted')?.value.trim() || '',
        noticeFit: $('#wf-meta-notice')?.value.trim() || '',
        recruiter: $('#wf-meta-recruiter')?.value.trim() || '',
        contact: $('#wf-meta-contact')?.value.trim() || '',
        refId: $('#wf-meta-ref')?.value.trim() || '',
      }, ST());
      render(); openDrawer(j.id); toast('CTC & recruiter details saved.');
    }
    return;
  }
  if (d.icsExport && WF()) {
    const j = S.jobs.find(x => x.id === d.icsExport);
    if (j) {
      const dt = $('#wf-rem-date')?.value || new Date(Date.now() + 864e5).toISOString().slice(0, 10);
      const nt = $('#wf-rem-note')?.value || '';
      WF().downloadIcs(j, dt, nt, applyUrl(j));
      toast('Calendar .ics downloaded.');
    }
    return;
  }
  if (d.tplCopy && WF()) {
    const txt = $('#wf-tpl-body')?.value || '';
    try { await navigator.clipboard.writeText(txt); toast('Outreach text copied.'); } catch { toast('Ready — press Ctrl+C to copy.'); }
    return;
  }
  if (d.tplSave && WF()) {
    const kind = $('#wf-tpl-kind')?.value || 'recruiter';
    WF().saveTemplate(kind, $('#wf-tpl-body')?.value || '', ST());
    toast('Template saved.');
    return;
  }
  if (d.preset && SR()) { const p = SR().allPresets(ST()).find(x => x.id === d.preset); if (p) { applyPresetObj(p); toast(`View: ${p.name}`); } return; }
  if (d.presetDel && SR()) { SR().deletePreset(d.presetDel, ST()); if (S.ui.activePresetId === d.presetDel) S.ui.activePresetId = ''; render(); return; }
  if (d.presetRename && SR()) { const cur = (ST()?.data.presets || []).find(x => x.id === d.presetRename); const nm = prompt('Rename view:', cur?.name || ''); if (nm) { SR().renamePreset(d.presetRename, nm, ST()); render(); } return; }
  if (d.muteCompany && SR()) { SR().addMuteCompany(d.muteCompany, ST()); $('#drawer').open && $('#drawer').close(); render(); toast(`Muted ${d.muteCompany}.`); return; }
  if (d.unmuteKind && SR()) { SR().removeMute(d.unmuteKind, d.unmuteVal, ST()); openMutesModal(); render(); return; }
  if (d.noteAdd && WF()) { const j = S.jobs.find(x => x.id === d.noteAdd); const v = $('#wf-note-input')?.value.trim(); if (j && v) { WF().addNote(j, v, ST()); render(); openDrawer(j.id); toast('Note saved.'); } return; }
  if (d.noteDel && WF()) { const j = S.jobs.find(x => x.id === d.noteDel); if (j) { WF().deleteNote(j, d.noteId, ST()); render(); openDrawer(j.id); } return; }
  if (d.tagAdd && WF()) { const j = S.jobs.find(x => x.id === d.tagAdd); const v = $('#wf-tag-input')?.value.trim(); const c = $('#wf-tag-color')?.value; if (j && v) { WF().addTag(j, v, c, ST()); render(); openDrawer(j.id); } return; }
  if (d.tagQuick && WF()) { const j = S.jobs.find(x => x.id === d.tagQuick); if (j) { WF().addTag(j, d.tagVal, null, ST()); render(); openDrawer(j.id); } return; }
  if (d.tagDel && WF()) { const j = S.jobs.find(x => x.id === d.tagDel); if (j) { WF().removeTag(j, d.tagVal, ST()); render(); openDrawer(j.id); } return; }
  if (d.remSave && WF()) { const j = S.jobs.find(x => x.id === d.remSave); const dt = $('#wf-rem-date')?.value; const nt = $('#wf-rem-note')?.value; if (j && dt) { WF().setReminder(j, dt, nt, ST()); render(); openDrawer(j.id); toast(`Reminder set for ${dt}.`); } return; }
  if (d.remClear && WF()) { const j = S.jobs.find(x => x.id === d.remClear); if (j) { WF().clearReminder(j, ST()); render(); openDrawer(j.id); } return; }
  if (d.remShift && WF()) { WF().shiftReminder(d.remShift, +d.remDays, ST()); if ($('#modal').open) openRemindersModal(); render(); toast(`Reminder shifted +${d.remDays}d.`); return; }
  if (d.remDone && WF()) { WF().completeReminder(d.remDone, ST()); if ($('#modal').open) openRemindersModal(); render(); toast('Reminder completed.'); return; }
  if (d.snooze && WF()) { const j = S.jobs.find(x => x.id === d.snooze); if (j) { WF().snoozeJob(j, +d.snoozeH, ST()); $('#drawer').open && $('#drawer').close(); render(); toast(`Snoozed ${+d.snoozeH >= 24 ? (+d.snoozeH / 24) + 'd' : d.snoozeH + 'h'}.`); } return; }
  if (d.unsnooze && WF()) { WF().unsnoozeKey(d.unsnooze, ST()); if ($('#modal').open) openRemindersModal(); render(); if ($('#drawer').open) { const j = S.jobs.find(x => ST()?.keyOf(x) === d.unsnooze); if (j) openDrawer(j.id); } toast('Role restored.'); return; }
  if (t.id === 'btn-refresh') return openRefresh();
  if (t.id === 'btn-palette') return openPalette();
  if (t.id === 'btn-data') return openDataModal();
  if (t.id === 'btn-reminders') return openRemindersModal();
  if (t.id === 'btn-theme') return setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  if (d.tab) { S.tab = d.tab; saveViewState(); render(); window.scrollTo(0, 0); return; }
  if (d.goto) { e.preventDefault(); S.tab = d.goto; saveViewState(); render(); window.scrollTo(0, 0); return; }
  if (d.open) return openDrawer(d.open);
  if (d.window != null) { S.f.window = +d.window; S.ui.activePresetId = ''; S.page = 1; S.limit = S.pageSize || 50; saveViewState(); return render(); }
  if (d.band) { S.f.bands.has(d.band) ? S.f.bands.delete(d.band) : S.f.bands.add(d.band); S.ui.activePresetId = ''; S.page = 1; S.limit = S.pageSize || 50; saveViewState(); return render(); }
  if (d.skill) { S.f.skills.has(d.skill) ? S.f.skills.delete(d.skill) : S.f.skills.add(d.skill); S.ui.activePresetId = ''; S.page = 1; S.limit = S.pageSize || 50; saveViewState(); return render(); }
  if (d.sort) { S.sort = S.sort.key === d.sort ? {key: d.sort, dir: -S.sort.dir} : {key: d.sort, dir: d.sort === 'company' ? 1 : -1}; S.page = 1; saveViewState(); return render(); }
  if (d.ecat != null) { S.empF.category = d.ecat; saveViewState(); return render(); }
  if (d.check) { S.checks[d.check] = new Date().toISOString(); store.set('checks', S.checks); return render(); }
  switch (d.act) {
    case 'refresh': return openRefresh();
    case 'close-palette': return $('#palette')?.close();
    case 'open-shortcuts': return openShortcutsModal();
    case 'start-triage': return startTriage();
    case 'undo': return doUndo();
    case 'redo': return doRedo();
    case 'toggle-mobile-filters': S.ui.mobileFiltersOpen = !S.ui.mobileFiltersOpen; return render();
    case 'toggle-delta': S.f.sinceLastVisit = !S.f.sinceLastVisit; S.page = 1; saveViewState(); return render();
    case 'dismiss-delta': if (ST()) { ST().data.deltaDismissedAt = ST().data.prevVisitAt; ST().saveKey('deltaDismissedAt'); S.f.sinceLastVisit = false; saveViewState(); render(); } return;
    case 'toggle-view-menu': S.ui.showViewMenu = !S.ui.showViewMenu; return render();
    case 'open-recent': return openRecentModal();
    case 'reset-cols': if (ST()) { ST().data.prefs.columns = { ...ST().DEFAULT_PREFS.columns }; ST().saveKey('prefs'); render(); } return;
    case 'copy-link': return copyViewLink();
    case 'backup-download': if (PT() && ST()) { PT().downloadBlob(JSON.stringify(ST().exportWorkspace(getLegacyState()), null, 2), `analytical-workspace-${new Date().toISOString().slice(0, 10)}.json`, 'application/json'); ST().logActivity('Backup downloaded', ''); toast('JSON backup downloaded.'); } return;
    case 'import-merge':
    case 'import-replace': {
      if (!ST()) return;
      try {
        const raw = $('#import-json-text')?.value.trim();
        if (!raw) return toast('Paste backup JSON or load a file first.');
        const res = ST().importWorkspace(JSON.parse(raw), d.act === 'import-replace' ? 'replace' : 'merge', applyLegacyImport);
        render(); openDataModal('backup');
        toast(`Workspace ${res.mode === 'replace' ? 'restored' : 'merged'} (${res.counts.notes} notes, ${res.counts.presets} views).`);
      } catch (err) { toast('Invalid JSON: ' + err.message); }
      return;
    }
    case 'export-csv-plus': if (PT()) { const en = PT().buildEnrichedRows(filtered(), ST(), S.marks, applyUrl, fmtIST, exLabel); if (PT().exportCSVPlus(en)) toast(`Exported ${en.length} enriched CSV rows.`); } return;
    case 'export-json': if (PT()) { const en = PT().buildEnrichedRows(filtered(), ST(), S.marks, applyUrl, fmtIST, exLabel); PT().exportJSON(en); toast(`Exported ${en.length} JSON roles.`); } return;
    case 'export-md': if (PT()) { const en = PT().buildEnrichedRows(filtered(), ST(), S.marks, applyUrl, fmtIST, exLabel); PT().exportMarkdown(en); toast('Markdown digest downloaded.'); } return;
    case 'copy-md': if (PT()) { const en = PT().buildEnrichedRows(filtered(), ST(), S.marks, applyUrl, fmtIST, exLabel); const md = PT().buildMarkdownDigest(en); try { await navigator.clipboard.writeText(md); } catch { /* ignore */ } toast('Markdown digest copied.'); } return;
    case 'print-report': $('#modal')?.close(); setTimeout(() => window.print(), 100); return;
    case 'gen-sync-code': if (PT() && ST()) { S.ui.syncCode = PT().makeSyncCode(ST(), getLegacyState()); openDataModal('sync'); toast('Sync code generated.'); } return;
    case 'copy-sync-code': { const c = $('#sync-code-box')?.value || ''; try { await navigator.clipboard.writeText(c); } catch { /* ignore */ } toast('Sync code copied.'); return; }
    case 'import-sync-code': {
      if (!PT() || !ST()) return;
      try {
        const parsed = PT().parseSyncCode($('#sync-code-box')?.value || '');
        ST().importWorkspace(parsed, 'merge', applyLegacyImport);
        render(); openDataModal('sync'); toast('Sync code merged into workspace.');
      } catch (err) { toast('Invalid sync code: ' + err.message); }
      return;
    }
    case 'export-gaps-csv': if (TL()) { const n = TL().exportCoverageGapsCSV(S.status); toast(`Exported ${n} coverage gap row${n === 1 ? '' : 's'}.`); } return;
    case 'cl-add': {
      if (!ST()) return;
      const name = $('#cl-name')?.value.trim(), url = $('#cl-url')?.value.trim();
      if (!name || !safeUrl(url)) return toast('Enter a name and valid http(s) URL.');
      ST().data.customLinks.unshift({ id: 'cl-' + Date.now(), name, url, category: $('#cl-cat')?.value.trim() || 'Custom', notes: $('#cl-notes')?.value.trim() || '' });
      ST().saveKey('customLinks');
      ST().logActivity('Add custom link', name);
      render();
      toast('Custom link saved.');
      return;
    }
    case 'toggle-adv': S.ui.showAdv = !S.ui.showAdv; saveViewState(); return render();
    case 'toggle-search-help': S.ui.showSearchHelp = !S.ui.showSearchHelp; return render();
    case 'save-preset': { const nm = prompt('Name this saved view:'); if (nm && SR()) { const p = SR().savePreset(nm, S.f, S.sort, ST()); if (p) { S.ui.activePresetId = p.id; render(); toast(`Saved view “${p.name}”.`); } } return; }
    case 'open-mutes': return openMutesModal();
    case 'open-reminders': return openRemindersModal();
    case 'open-compare': {
      if (S.selected.size && !S.ui.compareIds.length) S.ui.compareIds = [...S.selected].slice(0, 4);
      return openCompareModal();
    }
    case 'clear-compare': S.ui.compareIds = []; openCompareModal(); render(); return;
    case 'add-mute-company': { const v = $('#mute-company-input')?.value.trim(); if (v && SR()) { SR().addMuteCompany(v, ST()); openMutesModal(); render(); toast(`Muted ${v}.`); } return; }
    case 'add-mute-keyword': { const v = $('#mute-keyword-input')?.value.trim(); if (v && SR()) { SR().addMuteKeyword(v, ST()); openMutesModal(); render(); toast(`Muted keyword “${v}”.`); } return; }
    case 'more': S.limit += (S.pageSize || 50); S.page = 1; return render();
    case 'show-all': S.pageSize = 0; S.page = 1; saveViewState(); return render();
    case 'page-prev': if (S.page > 1) { S.page -= 1; render(); window.scrollTo(0, 0); } return;
    case 'page-next': S.page += 1; render(); window.scrollTo(0, 0); return;
    case 'clear-selection': S.selected.clear(); return syncSelection();
    case 'clear': S.f = { ...DEFAULT_FILTERS(), hideReposts: false, hideDone: true }; S.ui.activePresetId = ''; S.page = 1; S.limit = S.pageSize || 50; saveViewState(); return render();
    case 'csv': return csv();
    case 'close-drawer': return $('#drawer').close();
    case 'close-modal': $('#modal').classList.remove('cmp-modal'); return $('#modal').close();
    case 'reload': { $('#modal').open && $('#modal').close(); S.loaded = !!S.cfg; const ch = await load(true); render(); toast(S.loadError ? 'Could not load data.' : ch ? 'Results updated.' : 'Already showing the latest results.'); checkRun(); return; }
    case 'dispatch': return dispatch(store.get('token', ''));
    case 'save-token': { const v = $('#tok').value.trim(); if (!v) return toast('Paste a token first.'); if (await dispatch(v)) store.set('token', v); return; }
    case 'forget-token': store.del('token'); toast('Token removed from this browser.'); return openRefresh();
  }
});
document.addEventListener('change', e => {
  const t = e.target, d = t.dataset;
  if (t.id === 'select-all-jobs') { S.selected = t.checked ? new Set(filtered().map(({j}) => j.id)) : new Set(); syncSelection(); }
  else if (d.selectJob != null) { t.checked ? S.selected.add(d.selectJob) : S.selected.delete(d.selectJob); syncSelection(); }
  else if (d.sortSelect) { S.sort = {key: t.value, dir: t.value === 'company' ? 1 : -1}; S.page = 1; saveViewState(); render(); }
  else if (d.pagesize) { S.pageSize = +t.value; S.page = 1; S.limit = S.pageSize || 50; saveViewState(); render(); }
  else if (t.id === 'import-json-file' && t.files?.[0]) {
    const reader = new FileReader();
    reader.onload = () => { const ta = $('#import-json-text'); if (ta) ta.value = String(reader.result || ''); toast('JSON file loaded into preview.'); };
    reader.readAsText(t.files[0]);
  }
  else if (d.prefField && ST()) {
    const k = d.prefField;
    ST().data.prefs[k] = (k === 'defaultWindow' || k === 'defaultPageSize' || k === 'autoRefreshMins') ? +t.value : t.value;
    ST().saveKey('prefs');
    if (k === 'autoRefreshMins') restartAutoRefresh();
    render();
    toast('Preference saved.');
  }
  else if (d.prefBool && ST()) {
    ST().data.prefs[d.prefBool] = t.checked;
    ST().saveKey('prefs');
    if (d.prefBool === 'reducedMotion') document.documentElement.classList.toggle('reduced-motion', t.checked);
    toast('Preference saved.');
  }
  else if (d.prefDensity && ST()) { ST().data.prefs.density = t.value; ST().saveKey('prefs'); render(); }
  else if (d.prefCol && ST()) { ST().data.prefs.columns = ST().data.prefs.columns || {}; ST().data.prefs.columns[d.prefCol] = t.checked; ST().saveKey('prefs'); render(); }
  else if (d.adv) { const k = d.adv; S.f[k] = (k === 'minScore' || k === 'minExp' || k === 'maxApplicants') ? +t.value : t.value; S.ui.activePresetId = ''; S.page = 1; S.limit = S.pageSize || 50; saveViewState(); render(); }
  else if (d.f) { S.f[d.f] = t.value; S.ui.activePresetId = ''; S.page = 1; S.limit = S.pageSize || 50; saveViewState(); render(); }
  else if (d.t) { S.f[d.t] = t.checked; S.ui.activePresetId = ''; S.page = 1; S.limit = S.pageSize || 50; saveViewState(); render(); }
  else if (d.et) { S.empF[d.et] = t.checked; saveViewState(); render(); }
  else if (d.ef) { S.empF[d.ef] = t.value; saveViewState(); render(); }
  else if (d.cf) { S.covF[d.cf] = t.value; saveViewState(); render(); }
  else if (d.sim) { S.sim[d.sim] = t.value; render(); }
  else if (d.simBool) { S.sim[d.simBool] = t.checked; render(); }
  else if (d.tplJob && WF()) {
    const j = S.jobs.find(x => x.id === d.tplJob);
    const body = $('#wf-tpl-body');
    if (j && body) body.value = WF().fillTemplate(t.value, j, ST(), applyUrl(j));
  }
  else if (d.wfStage && WF()) { const j = S.jobs.find(x => x.id === d.wfStage); if (j) { WF().setStage(j, t.value, '', ST()); render(); if ($('#drawer').open) openDrawer(j.id); toast(`Stage: ${WF().stageLabel(t.value) || 'Cleared'}`); } }
  else if (d.mark) { setJobMark(d.mark, t.value); const inDrawer = !!t.closest('#drawer'); if (inDrawer && t.value === 'skip') $('#drawer').close(); render(); if (inDrawer && t.value !== 'skip') openDrawer(d.mark); toast(`Marked ${t.value || 'New'}.`, true); }
});
window.addEventListener('storage', e => {
  if (e.key === 'crjs.marks' || e.key === 'crjs.mark_fps') {
    syncMarks(true);
    render();
  } else if (e.key === 'crjs.view_state') {
    restoreViewState();
    render();
  }
});
window.addEventListener('hashchange', () => { if (applyHashState()) render(); });
document.addEventListener('input', e => {
  if (e.target.id === 'q') { S.f.q = e.target.value; S.ui.activePresetId = ''; S.page = 1; S.limit = S.pageSize || 50; saveViewState(); clearTimeout(S._q); S._q = setTimeout(() => render(true), 120); }
  else if (e.target.id === 'emp-q') { S.empF.q = e.target.value; saveViewState(); clearTimeout(S._eq); S._eq = setTimeout(() => render(true), 120); }
  else if (e.target.id === 'cov-q') { S.covF.q = e.target.value; saveViewState(); clearTimeout(S._cq); S._cq = setTimeout(() => render(true), 120); }
  else if (e.target.id === 'palette-q' && UX()) {
    const items = S._paletteItems || [];
    const listEl = $('#palette-list');
    if (listEl) {
      const q = e.target.value.trim().toLowerCase();
      const filteredItems = (q ? items.filter(i => i.label.toLowerCase().includes(q) || i.group.toLowerCase().includes(q)) : items).slice(0, 30);
      listEl.innerHTML = filteredItems.length ? filteredItems.map((it, idx) => `<button class="palette-item${idx === 0 ? ' active' : ''}" data-palette-act="${esc(it.act)}" data-testid="palette-item-${idx}"><span><b>${esc(it.label)}</b> <small class="muted">${esc(it.group)}</small></span><span class="tag">${esc(it.hint)}</span></button>`).join('') : '<p class="sub" style="padding:12px">No matching commands.</p>';
    }
  }
  else if (e.target.dataset?.adv === 'minScore') { const lbl = $('#adv-score-val'); if (lbl) lbl.textContent = e.target.value; }
});
document.addEventListener('keydown', e => {
  const r = e.target.closest?.('tr[data-open]');
  if (r && e.target === r && e.key === 'Enter') return openDrawer(r.dataset.open);
  if (!UX()) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); return openPalette(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && !e.target.closest?.('input,textarea')) { e.preventDefault(); return doUndo(); }
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z' && !e.target.closest?.('input,textarea')) { e.preventDefault(); return doRedo(); }
  if ($('#palette')?.open && e.key === 'Enter' && e.target.id === 'palette-q') {
    const first = $('#palette-list .palette-item'); if (first) { e.preventDefault(); runPaletteAct(first.dataset.paletteAct); } return;
  }
  if ($('#drawer')?.open && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.target.closest?.('input,textarea,select')) {
    const btn = $(e.key === 'ArrowLeft' ? '[data-testid="drawer-prev"]' : '[data-testid="drawer-next"]');
    if (btn) { e.preventDefault(); openDrawer(btn.dataset.open); } return;
  }
  if (e.target.closest?.('input,textarea,select') || $('#modal')?.open || $('#palette')?.open || $('#drawer')?.open) return;
  const rows = [...document.querySelectorAll('tbody tr[data-open]')];
  if (e.key === '/') { e.preventDefault(); $('#q')?.focus(); }
  else if (e.key === '?') { e.preventDefault(); openShortcutsModal(); }
  else if (e.key === 'j' && rows.length) { S.ui.kbdIdx = Math.min(rows.length - 1, S.ui.kbdIdx + 1); rows.forEach((tr, i) => tr.classList.toggle('kbd-focus', i === S.ui.kbdIdx)); rows[S.ui.kbdIdx].scrollIntoView({ block: 'nearest' }); }
  else if (e.key === 'k' && rows.length) { S.ui.kbdIdx = Math.max(0, S.ui.kbdIdx - 1); rows.forEach((tr, i) => tr.classList.toggle('kbd-focus', i === S.ui.kbdIdx)); rows[S.ui.kbdIdx].scrollIntoView({ block: 'nearest' }); }
  else if (S.ui.kbdIdx >= 0 && rows[S.ui.kbdIdx]) {
    const id = rows[S.ui.kbdIdx].dataset.open;
    if (e.key === 'Enter' || e.key === 'o') openDrawer(id);
    else if (e.key === 's') { setJobMark(id, 'saved'); render(); toast('Saved.', true); }
    else if (e.key === 'a') { setJobMark(id, 'applied'); render(); toast('Marked Applied.', true); }
    else if (e.key === 'x') { setJobMark(id, 'skip'); render(); toast('Skipped.', true); }
    else if (e.key === 'p' && UX() && ST()) { const j = S.jobs.find(x => x.id === id); if (j) { const on = UX().togglePin(j, ST()); render(); toast(on ? 'Pinned.' : 'Unpinned.'); } }
    else if (e.key === 'c' && WF()) { const idx = S.ui.compareIds.indexOf(id); if (idx >= 0) S.ui.compareIds.splice(idx, 1); else if (S.ui.compareIds.length < 4) S.ui.compareIds.push(id); render(); toast(`Compare (${S.ui.compareIds.length}/4)`); }
  }
});
for (const id of ['drawer', 'modal']) $('#' + id).addEventListener('click', e => { if (e.target === e.currentTarget) { e.currentTarget.classList.remove('cmp-modal'); e.currentTarget.close(); } });
// Kanban drag & drop
document.addEventListener('dragstart', e => { const c = e.target.closest?.('[data-kcard]'); if (c) e.dataTransfer.setData('text/plain', c.dataset.kcard); });
document.addEventListener('dragover', e => { const col = e.target.closest?.('[data-kcol]'); if (col) { e.preventDefault(); col.classList.add('drag-over'); } });
document.addEventListener('dragleave', e => { const col = e.target.closest?.('[data-kcol]'); if (col) col.classList.remove('drag-over'); });
document.addEventListener('drop', e => { const col = e.target.closest?.('[data-kcol]'); if (col) { e.preventDefault(); col.classList.remove('drag-over'); const id = e.dataTransfer.getData('text/plain'); if (id) moveKanbanJob(id, col.dataset.kcol); } });
$('#skip-link').addEventListener('click', e => { e.preventDefault(); $('#main').focus(); });

document.querySelectorAll('[data-ico]').forEach(n => { n.innerHTML = ico(n.dataset.ico); });
setTheme(store.get('theme', null) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
render();
load().then(() => { render(); checkRun(); });
setInterval(() => { if (document.visibilityState === 'visible' && S.loaded && !S.loadError) { renderScanState(); } }, 60000);
window.addEventListener('scroll', () => { $('#btn-top')?.classList.toggle('on', window.scrollY > 400); }, { passive: true });
restartAutoRefresh();
})();
