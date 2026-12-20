import { createIcons, icons } from 'https://cdn.jsdelivr.net/npm/lucide@latest/+esm';

const DEFAULT_AI = {
  name: 'Gemini 4 Hydrogen',
  apiUrl: 'https://api.thesys.dev/v1', // OpenUI Gateway base (OpenAI-compatible)
  model: 'google/gemini-4-hydrogen-free',
  apiKey: 'sk-th-dlKuM5rmeX3T7xGuqvZVt6ZePFacccZR5046bvDTXvWuoVFvk7pKN4mZbwr5nDlGgA6i6zfTyXk9TryqFnVLpgFYCnjvASj7SoIi',
};
const SETTINGS_KEY = 'argonchat:settings'; // old single-API format, migrated once
const APIS_KEY = 'argonchat:apis';         // saved API profiles + which one is ticked

function normProfile(p, fallbackId) {
  if (!p || typeof p !== 'object') return null;
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const apiUrl = str(p.apiUrl), model = str(p.model), apiKey = str(p.apiKey);
  if (!apiUrl && !model && !apiKey) return null;
  return {
    id: str(p.id) || fallbackId,
    name: str(p.name) || prettyModel(model) || 'API',
    apiUrl: apiUrl || DEFAULT_AI.apiUrl,
    model: model || DEFAULT_AI.model,
    apiKey,
  };
}

function loadApis() {
  try {
    const saved = JSON.parse(localStorage.getItem(APIS_KEY) || 'null');
    if (saved && Array.isArray(saved.list)) {
      const list = saved.list.map((p, i) => normProfile(p, 'api-' + i)).filter(Boolean);
      if (list.length) {
        const activeId = list.some((p) => p.id === saved.activeId) ? saved.activeId : list[0].id;
        let updatedAt = 0;
        if (typeof saved.updatedAt === 'number') updatedAt = saved.updatedAt > 0 ? saved.updatedAt : 0;
        else {
          // Saved before API sync existed: mark it as an edit so it is uploaded over the default list.
          updatedAt = Date.now();
          try { localStorage.setItem(APIS_KEY, JSON.stringify({ list, activeId, updatedAt })); } catch (e) { /* ignore */ }
        }
        return { list, activeId, updatedAt };
      }
    }
  } catch (e) { /* ignore */ }
  // First run after the update: turn the old single-API settings into a profile.
  const first = { ...DEFAULT_AI, id: 'default' };
  try {
    const old = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (old && typeof old === 'object') {
      if (typeof old.apiUrl === 'string' && old.apiUrl.trim()) first.apiUrl = old.apiUrl.trim();
      if (typeof old.model === 'string' && old.model.trim()) first.model = old.model.trim();
      if (typeof old.apiKey === 'string' && old.apiKey.trim()) first.apiKey = old.apiKey.trim();
      first.name = prettyModel(first.model);
    }
  } catch (e) { /* ignore */ }
  const custom = first.apiUrl !== DEFAULT_AI.apiUrl || first.model !== DEFAULT_AI.model || first.apiKey !== DEFAULT_AI.apiKey;
  const store = { list: [first], activeId: first.id, updatedAt: custom ? Date.now() : 0 };
  if (custom) { try { localStorage.setItem(APIS_KEY, JSON.stringify(store)); } catch (e) { /* ignore */ } }
  return store;
}
const apiStore = loadApis();
function persistApis() { try { localStorage.setItem(APIS_KEY, JSON.stringify(apiStore)); } catch (e) { console.warn(e); } }
function saveApis() { apiStore.updatedAt = Date.now(); persistApis(); scheduleSync(); }
const activeApi = () => apiStore.list.find((p) => p.id === apiStore.activeId) || apiStore.list[0];
const chatEndpoint = (cfg) => cfg.apiUrl.replace(/\/+$/, '') + '/chat/completions';
const CONV_PREFIX = 'argonchat:conv:'; // one localStorage entry per conversation
const ACTIVE_KEY = 'argonchat:active'; // last opened conversation
const TOMB_KEY = 'argonchat:tombstones'; // deleted chat ids -> deletion time
const SESSION_KEY = 'argonchat:session';

// Login: only the PBKDF2 verifier and salt are stored here — never the password.
const AUTH = {
  user: 'admin',
  salt: '037026fcfcc5526a4c948312c81ce235',
  iterations: 310000,
  check: 'd81c07f9885818756bc2fb982f7e8246e543c25a74260e330a4e85281b366cbb',
};

// Shared history lives (encrypted) at data/chats.json inside the GitHub repo.
const SYNC = {
  owner: 'reza1010101010',
  repo: 'argon-chat',
  branch: 'main',
  path: 'data/chats.json',
  token: '', // fine-grained GitHub token: Contents read/write on this repo only
};

const $ = (id) => document.getElementById(id);
const el = {
  app: $('app'), login: $('loginScreen'), loginForm: $('loginForm'), loginUser: $('loginUser'),
  loginPass: $('loginPass'), loginErr: $('loginErr'), loginBtn: $('loginBtn'),
  list: $('convList'), msgs: $('messages'), empty: $('empty'), scroller: $('scroller'),
  form: $('form'), input: $('input'), send: $('sendBtn'), stop: $('stopBtn'),
  newChat: $('newChatBtn'), sidebar: $('sidebar'), backdrop: $('backdrop'),
  openSidebar: $('openSidebar'), closeSidebar: $('closeSidebar'),
  saveState: $('saveState'),
  exportBtn: $('exportBtn'), importBtn: $('importBtn'), importFile: $('importFile'),
  settingsBtn: $('settingsBtn'), settings: $('settings'), setUrl: $('setUrl'), setModel: $('setModel'),
  setKey: $('setKey'), setStatus: $('setStatus'), setTest: $('setTest'), setSave: $('setSave'),
  setName: $('setName'), setList: $('setList'), setAdd: $('setAdd'), setEditor: $('setEditor'),
  setEditorTitle: $('setEditorTitle'), setEditorCancel: $('setEditorCancel'), setClose: $('setClose'),
  setSignOut: $('setSignOut'), setSync: $('setSync'),
  modelTitle: $('modelTitle'), modelSlug: $('modelSlug'),
  dlg: $('dialog'), dlgTitle: $('dlgTitle'), dlgText: $('dlgText'), dlgOk: $('dlgOk'), dlgCancel: $('dlgCancel'),
};

const state = {
  convs: [],        // [{id,title,createdAt,updatedAt,messages:[{role,content}]}]
  activeId: null,
  streaming: false,
  sending: false,
  abort: false,
  renamingId: null,
  dirty: new Set(),   // conversation ids with unsaved changes
  pending: 0,         // saves in flight
  deleted: new Set(), // ids deleted this session (never re-saved)
  loading: false,
  cryptoKey: null,    // AES-GCM key derived from the password (memory only)
  loggingIn: false,
  tombstones: {},     // id -> ms timestamp of deletion
  syncing: false,
  syncQueued: false,
  syncTimer: null,
  syncFailed: false,
  touched: false,
};
const queues = new Map(); // per-conversation save queue keeps writes in order
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const parseConv = (v) => {
  if (v == null) return null;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return null; } }
  if (!v || typeof v !== 'object' || !v.id || !Array.isArray(v.messages)) return null;
  const now = Date.now();
  return {
    id: String(v.id),
    title: typeof v.title === 'string' && v.title.trim() ? v.title : 'New chat',
    createdAt: v.createdAt || now,
    updatedAt: v.updatedAt || v.createdAt || now,
    messages: v.messages.filter((m) => m && typeof m.content === 'string' && (m.role === 'user' || m.role === 'assistant')),
  };
};

const icon = () => createIcons({ icons });
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const active = () => state.convs.find((c) => c.id === state.activeId) || null;
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- Save status indicator ---------- */
function setStatus(kind) {
  const map = {
    saving: ['bg-amber-400', 'Saving…', 'text-[#b4b4b4]'],
    saved: ['bg-emerald-400', 'Saved', 'text-[#8e8e8e]'],
    failed: ['bg-red-500', 'Save failed · Retry', 'text-red-400 hover:bg-[#2a2a2a] cursor-pointer'],
    unsynced: ['bg-red-500', 'Not synced · Retry', 'text-red-400 hover:bg-[#2a2a2a] cursor-pointer'],
    '': ['', '', 'text-[#8e8e8e]'],
  };
  const [dot, label, cls] = map[kind] || map[''];
  el.saveState.className = 'ml-auto text-xs px-2 py-1 rounded-md flex items-center gap-1.5 ' + (cls.includes('cursor-pointer') ? cls : cls + ' cursor-default');
  el.saveState.dataset.status = kind;
  el.saveState.innerHTML = kind ? `<span class="inline-block w-2 h-2 rounded-full ${dot}"></span><span>${label}</span>` : '';
}

function pickStatus() {
  if (state.pending) return 'saving';
  if (state.dirty.size) return 'failed';
  if (state.syncFailed) return 'unsynced';
  return state.touched ? 'saved' : '';
}

/* ---------- Local storage (this browser only) ---------- */
async function storeWrite(key, value) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { localStorage.setItem(key, value); return true; }
    catch (e) { console.warn('localStorage.setItem failed', key, e); await sleep(200 * (attempt + 1)); }
  }
  return false;
}

// Saves the latest snapshot of a conversation. Writes for the same chat run in order.
// A failed save keeps the chat in memory (marked dirty) so nothing is lost; it can be retried.
function saveConv(conv) {
  if (!conv || !conv.messages.length || state.deleted.has(conv.id)) return Promise.resolve(true);
  state.dirty.add(conv.id);
  state.pending++;
  state.touched = true;
  setStatus('saving');
  const prev = queues.get(conv.id) || Promise.resolve();
  const job = prev.then(async () => {
    if (state.deleted.has(conv.id)) { state.dirty.delete(conv.id); return true; }
    const ok = await storeWrite(CONV_PREFIX + conv.id, JSON.stringify(conv)); // snapshot taken at write time
    if (ok) state.dirty.delete(conv.id);
    return ok;
  }).catch(() => false);
  queues.set(conv.id, job);
  return job.then((ok) => {
    state.pending--;
    if (ok) scheduleSync();
    if (state.pending === 0) setStatus(pickStatus());
    return ok;
  });
}

async function retrySaves() {
  const ids = [...state.dirty];
  for (const id of ids) {
    const c = state.convs.find((x) => x.id === id);
    if (c) await saveConv(c); else state.dirty.delete(id);
  }
  if (state.syncFailed) await syncRemote();
  if (!state.pending) setStatus(pickStatus());
}

function saveActive() {
  // Remember the open conversation (best effort, never blocks the UI)
  try { localStorage.setItem(ACTIVE_KEY, state.activeId || ''); } catch (e) { console.warn(e); }
}

async function listConvs() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(CONV_PREFIX)) continue;
    let conv = null;
    try { conv = parseConv(localStorage.getItem(key)); } catch (e) { console.warn('Could not read', key, e); }
    if (conv) out.push(conv);
  }
  return out;
}

// Throws on failure so the caller never treats an error as "no conversations".
async function loadAll() {
  const found = await listConvs();
  const byId = new Map();
  for (const c of found) {
    if ((state.tombstones[c.id] || 0) >= c.updatedAt) {
      try { localStorage.removeItem(CONV_PREFIX + c.id); } catch (e) { /* ignore */ }
      continue;
    }
    byId.set(c.id, c);
  }
  // keep anything still unsaved in memory (e.g. a save that failed before a reload of the list)
  for (const c of state.convs) if (state.dirty.has(c.id)) byId.set(c.id, c);
  state.convs = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

async function removeConv(id) {
  try { localStorage.removeItem(CONV_PREFIX + id); return true; }
  catch (e) { console.warn('localStorage.removeItem failed', e); return false; }
}

/* ---------- Login (PBKDF2 verifier + AES key; password never stored) ---------- */
const utf8 = new TextEncoder();
const b64enc = (bytes) => {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
};
const b64dec = (str) => {
  const bin = atob(str);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
};
const unhex = (s) => {
  const u = new Uint8Array(s.length / 2);
  for (let i = 0; i < u.length; i++) u[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return u;
};
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

// 512 bits from PBKDF2: the first half proves the password, the second half is the AES-256 key.
async function deriveLogin(password) {
  const base = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: unhex(AUTH.salt), iterations: AUTH.iterations, hash: 'SHA-256' }, base, 512);
  const all = new Uint8Array(bits);
  return { check: all.slice(0, 32), key: all.slice(32, 64) };
}
const importAesKey = (bytes) => crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);

async function encryptJson(payload) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, state.cryptoKey, utf8.encode(JSON.stringify(payload)));
  return { iv: b64enc(iv), ct: b64enc(new Uint8Array(ct)) };
}
async function decryptJson(blob) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64dec(blob.iv) }, state.cryptoKey, b64dec(blob.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}

function showLoginErr(msg) { el.loginErr.textContent = msg || ''; }

function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (s && typeof s.key === 'string') {
      const k = b64dec(s.key);
      if (k.length === 32) return k;
    }
  } catch (e) { /* ignore */ }
  return null;
}

async function doLogin(e) {
  e.preventDefault();
  if (state.loggingIn) return;
  const user = el.loginUser.value.trim();
  const pass = el.loginPass.value;
  if (!user || !pass) { showLoginErr('Enter your username and password.'); return; }
  state.loggingIn = true;
  el.loginBtn.disabled = true;
  el.loginBtn.textContent = 'Signing in…';
  showLoginErr('');
  try {
    const { check, key } = await deriveLogin(pass);
    if (user.toLowerCase() !== AUTH.user || !sameBytes(check, unhex(AUTH.check))) {
      showLoginErr('Wrong username or password.');
      el.loginPass.value = '';
      el.loginPass.focus();
      return;
    }
    state.cryptoKey = await importAesKey(key);
    try { localStorage.setItem(SESSION_KEY, JSON.stringify({ key: b64enc(key) })); } catch (err) { /* ignore */ }
    el.loginPass.value = '';
    await enterApp();
  } catch (err) {
    console.error('Login failed', err);
    showLoginErr('Sign in failed: ' + (err && err.message ? err.message : err));
  } finally {
    state.loggingIn = false;
    el.loginBtn.disabled = false;
    el.loginBtn.textContent = 'Sign in';
  }
}

async function enterApp() {
  el.login.classList.add('hidden');
  el.app.classList.remove('hidden');
  applyModelLabel();
  icon();
  await loadChats();
  el.input.focus();
}

function signOut() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
  clearTimeout(state.syncTimer); state.syncTimer = null;
  state.cryptoKey = null;
  state.convs = []; state.activeId = null;
  state.dirty.clear(); state.deleted.clear();
  state.tombstones = {};
  state.syncFailed = false; state.syncing = false; state.syncQueued = false;
  state.touched = false; state.loading = false; state.loadError = false; state.sending = false;
  el.settings.classList.add('hidden');
  el.app.classList.add('hidden');
  el.login.classList.remove('hidden');
  el.loginPass.value = '';
  showLoginErr('');
  el.saveState.innerHTML = ''; el.saveState.dataset.status = '';
  icon();
  el.loginUser.focus();
}

/* ---------- Cloud sync: encrypted chats file inside the GitHub repo ---------- */
const syncToken = () => { try { return localStorage.getItem('argonchat:sync-token') || SYNC.token; } catch (e) { return SYNC.token; } };
const syncApi = () => { try { return (localStorage.getItem('argonchat:sync-api') || 'https://api.github.com').replace(/\/+$/, ''); } catch (e) { return 'https://api.github.com'; } };
const syncEnabled = () => !!(state.cryptoKey && syncToken());

function loadTombstones() {
  try {
    const raw = JSON.parse(localStorage.getItem(TOMB_KEY) || '{}');
    const out = {};
    if (raw && typeof raw === 'object') for (const [k, v] of Object.entries(raw)) if (typeof v === 'number' && v > 0) out[k] = v;
    return out;
  } catch (e) { return {}; }
}
function saveTombstones() {
  try { localStorage.setItem(TOMB_KEY, JSON.stringify(state.tombstones)); } catch (e) { console.warn(e); }
}

const canonMsg = (m) => { const o = { role: m.role, content: m.content }; if (typeof m.ts === 'number') o.ts = m.ts; if (m.error) o.error = true; return o; };
const canonConv = (c) => ({ id: c.id, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, messages: c.messages.map(canonMsg) });
function sortTomb(t) {
  const out = {};
  for (const k of Object.keys(t).sort()) out[k] = t[k];
  return out;
}

// API profiles travel inside the same encrypted file; the newest saved list wins as a whole.
function parseApis(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.list)) return null;
  const list = raw.list.map((p, i) => normProfile(p, 'api-' + i)).filter(Boolean);
  if (!list.length) return null;
  return {
    list: list.map((p) => ({ id: p.id, name: p.name, apiUrl: p.apiUrl, model: p.model, apiKey: p.apiKey })),
    activeId: list.some((p) => p.id === raw.activeId) ? raw.activeId : list[0].id,
    updatedAt: typeof raw.updatedAt === 'number' && raw.updatedAt > 0 ? raw.updatedAt : 0,
  };
}
function pickApis(localApis, remoteApis) {
  const l = parseApis(localApis), r = parseApis(remoteApis);
  if (!r) return l;
  if (!l) return r;
  return r.updatedAt >= l.updatedAt ? r : l;
}

// Newest copy of each chat wins; deletions (tombstones) win over older copies.
function mergeStates(local, remote) {
  const tombstones = { ...(remote.tombstones || {}) };
  for (const [id, ts] of Object.entries(local.tombstones || {})) tombstones[id] = Math.max(tombstones[id] || 0, ts);
  const byId = new Map();
  for (const c of remote.convs || []) byId.set(c.id, c);
  for (const c of local.convs || []) {
    const prev = byId.get(c.id);
    if (!prev || c.updatedAt > prev.updatedAt) byId.set(c.id, c);
  }
  const convs = [];
  for (const c of byId.values()) {
    if (!c.messages.length) continue;
    if ((tombstones[c.id] || 0) >= c.updatedAt) continue;
    convs.push(canonConv(c));
  }
  convs.sort((a, b) => b.updatedAt - a.updatedAt);
  return { convs, tombstones: sortTomb(tombstones), apis: pickApis(local.apis, remote.apis) };
}

const sigOf = (list) => list.map((c) => `${c.id}:${c.updatedAt}:${c.title}:${c.messages.length}`).join('|');

const ghHeaders = (token) => ({
  Authorization: 'Bearer ' + token,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
});

async function ghPull() {
  const url = `${syncApi()}/repos/${SYNC.owner}/${SYNC.repo}/contents/${SYNC.path}?ref=${encodeURIComponent(SYNC.branch)}&t=${Date.now()}`;
  const res = await fetch(url, { headers: ghHeaders(syncToken()), cache: 'no-store' });
  if (res.status === 404) return { data: null, sha: null };
  if (!res.ok) throw new Error('GitHub read failed (HTTP ' + res.status + ')');
  const j = await res.json();
  if (!j || typeof j.content !== 'string' || !j.sha) throw new Error('Unexpected answer from GitHub');
  let blob;
  try { blob = JSON.parse(new TextDecoder().decode(b64dec(j.content.replace(/\s+/g, '')))); }
  catch (e) { throw new Error('Remote chat file is not valid'); }
  if (!blob || blob.v !== 1 || typeof blob.iv !== 'string' || typeof blob.ct !== 'string') throw new Error('Remote chat file has an unknown format');
  const data = await decryptJson(blob);
  const convs = [];
  for (const item of (data && Array.isArray(data.convs) ? data.convs : [])) { const c = parseConv(item); if (c) convs.push(c); }
  const tombstones = {};
  if (data && data.tombstones && typeof data.tombstones === 'object') for (const [k, v] of Object.entries(data.tombstones)) if (typeof v === 'number' && v > 0) tombstones[k] = v;
  const apis = parseApis(data && data.apis);
  return { data: { convs, tombstones, apis }, sha: j.sha };
}

async function ghPush(data, sha) {
  const blob = { v: 1, ...(await encryptJson(data)) };
  const body = {
    message: 'Sync chats · ' + new Date().toISOString(),
    content: b64enc(utf8.encode(JSON.stringify(blob))),
    branch: SYNC.branch,
  };
  if (sha) body.sha = sha;
  const url = `${syncApi()}/repos/${SYNC.owner}/${SYNC.repo}/contents/${SYNC.path}`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: { ...ghHeaders(syncToken()), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 409 || res.status === 422) return { conflict: true, sha: null };
  if (!res.ok) {
    let detail = '';
    try { const j = await res.json(); if (j && j.message) detail = ': ' + j.message; } catch (e) { /* ignore */ }
    throw new Error('GitHub write failed (HTTP ' + res.status + ')' + detail);
  }
  const j = await res.json().catch(() => null);
  return { conflict: false, sha: (j && j.content && j.content.sha) || null };
}

function applyApis(next) {
  if (!next || JSON.stringify(parseApis(apiStore)) === JSON.stringify(next)) return;
  apiStore.list = next.list;
  apiStore.activeId = next.activeId;
  apiStore.updatedAt = next.updatedAt;
  persistApis();
  applyModelLabel();
  if (editingApiId && !apiStore.list.some((p) => p.id === editingApiId)) {
    editingApiId = null;
    el.setEditor.classList.add('hidden');
    setSetStatus('', '');
  }
  if (!el.settings.classList.contains('hidden')) renderApiList();
}

function applyMerged(merged) {
  applyApis(merged.apis);
  const next = new Set(merged.convs.map((c) => c.id));
  state.tombstones = merged.tombstones;
  saveTombstones();
  state.convs = merged.convs;
  // Keep the offline copy in localStorage in step with the merge.
  for (const id of Object.keys(merged.tombstones)) {
    if (next.has(id)) continue;
    state.dirty.delete(id);
    try { localStorage.removeItem(CONV_PREFIX + id); } catch (e) { /* ignore */ }
  }
  for (const c of merged.convs) {
    const text = JSON.stringify(c);
    let stored = null;
    try { stored = localStorage.getItem(CONV_PREFIX + c.id); } catch (e) { /* ignore */ }
    if (stored !== text) { try { localStorage.setItem(CONV_PREFIX + c.id, text); } catch (e) { /* ignore */ } }
  }
  if (state.activeId && !next.has(state.activeId)) { state.activeId = null; saveActive(); }
}

function scheduleSync(delay = 1200) {
  if (!syncEnabled()) return;
  clearTimeout(state.syncTimer);
  state.syncTimer = setTimeout(() => { state.syncTimer = null; syncRemote(); }, delay);
}

async function syncRemote() {
  if (!syncEnabled()) return;
  if (state.sending || state.streaming) { scheduleSync(4000); return; }
  if (state.syncing) { state.syncQueued = true; return; }
  state.syncing = true;
  clearTimeout(state.syncTimer); state.syncTimer = null;
  let uiChanged = false;
  try {
    let done = false;
    for (let attempt = 0; attempt < 3 && !done; attempt++) {
      const remote = await ghPull();
      const before = sigOf(state.convs);
      const merged = mergeStates({ convs: state.convs, tombstones: state.tombstones, apis: apiStore }, remote.data || { convs: [], tombstones: {} });
      applyMerged(merged);
      if (sigOf(state.convs) !== before) uiChanged = true;
      const remoteCanon = mergeStates({ convs: [], tombstones: {} }, remote.data || { convs: [], tombstones: {} });
      if (remote.data && JSON.stringify(merged) === JSON.stringify(remoteCanon)) { done = true; break; }
      const r = await ghPush(merged, remote.sha);
      if (r.conflict) continue; // another device wrote first: pull again and merge
      done = true;
    }
    if (!done) throw new Error('conflict');
    state.syncFailed = false;
  } catch (e) {
    console.warn('Sync failed', e);
    state.syncFailed = true;
  } finally {
    state.syncing = false;
    if (uiChanged) { renderList(); renderMessages(); }
    if (state.syncQueued) { state.syncQueued = false; scheduleSync(400); }
    if (!state.pending) setStatus(pickStatus());
  }
}

/* ---------- Rendering ---------- */
function renderList() {
  el.list.innerHTML = '';
  if (state.loadError) {
    el.list.innerHTML = '<div class="px-3 py-4 text-sm text-red-400">Could not load your chats. Your saved data is safe.<button id="retryLoad" class="block mt-2 px-3 py-1.5 rounded-md bg-[#2f2f2f] text-[#ececec] hover:bg-[#3a3a3a]">Try again</button></div>';
    return;
  }
  if (state.loading) {
    el.list.innerHTML = '<div class="px-3 py-4 text-sm text-[#8e8e8e]">Loading chats…</div>';
    return;
  }
  if (!state.convs.length) {
    el.list.innerHTML = '<div class="px-3 py-4 text-sm text-[#8e8e8e]">No conversations yet.</div>';
    return;
  }
  for (const c of state.convs) {
    const row = document.createElement('div');
    row.className = 'conv group flex items-center rounded-lg cursor-pointer ' + (c.id === state.activeId ? 'active bg-[#2f2f2f]' : 'hover:bg-[#242424]');
    row.dataset.id = c.id;
    if (state.renamingId === c.id) {
      row.innerHTML = `<input class="rename flex-1 min-w-0 mx-1 my-1 bg-[#212121] border border-[#5a5a5a] rounded-md px-2 py-1.5 text-sm outline-none" maxlength="80" value="${esc(c.title)}">`;
      el.list.appendChild(row);
      const inp = row.querySelector('input');
      setTimeout(() => { inp.focus(); inp.select(); }, 0);
      let done = false;
      const finish = (commit) => {
        if (done) return; done = true;
        state.renamingId = null;
        const v = inp.value.trim();
        if (commit && v && v !== c.title) { c.title = v; c.updatedAt = Date.now(); saveConv(c); }
        renderList();
      };
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      });
      inp.addEventListener('blur', () => finish(true));
      continue;
    }
    row.innerHTML = `
      <div class="title flex-1 min-w-0 truncate px-3 py-2.5 text-sm">${esc(c.title)}</div>
      <div class="actions items-center pr-1 gap-0.5">
        <button data-act="rename" title="Rename" class="p-1.5 rounded-md hover:bg-[#3a3a3a] text-[#b4b4b4]"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
        <button data-act="delete" title="Delete" class="p-1.5 rounded-md hover:bg-[#3a3a3a] text-[#b4b4b4]"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
      </div>`;
    el.list.appendChild(row);
  }
  icon();
}

function bubble(role, content, streaming = false) {
  const wrap = document.createElement('div');
  if (role === 'user') {
    wrap.className = 'flex justify-end';
    wrap.innerHTML = `<div class="max-w-[85%] bg-[#2f2f2f] rounded-3xl px-5 py-2.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed"></div>`;
    wrap.firstChild.textContent = content;
  } else {
    wrap.className = 'flex gap-3';
    wrap.innerHTML = `<div class="w-7 h-7 shrink-0 rounded-full border border-[#3a3a3a] flex items-center justify-center mt-0.5"><i data-lucide="sparkles" class="w-3.5 h-3.5"></i></div>
      <div class="md flex-1 min-w-0 text-[15px] ${streaming ? 'cursor' : ''}"></div>`;
    setAssistant(wrap.lastElementChild, content);
  }
  return wrap;
}

function setAssistant(node, text) {
  const html = window.marked ? marked.parse(text || '') : esc(text || '');
  node.innerHTML = window.DOMPurify ? DOMPurify.sanitize(html) : html;
  node.querySelectorAll('a').forEach((a) => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
}

function renderMessages() {
  const c = active();
  el.msgs.innerHTML = '';
  const has = c && c.messages.length;
  el.empty.classList.toggle('hidden', !!has);
  el.msgs.classList.toggle('hidden', !has);
  if (!has) return;
  for (const m of c.messages) el.msgs.appendChild(bubble(m.role, m.content));
  icon();
  scrollDown(true);
}

function scrollDown(force) {
  const s = el.scroller;
  if (force || s.scrollHeight - s.scrollTop - s.clientHeight < 160) s.scrollTop = s.scrollHeight;
}

function setStreaming(on) {
  state.streaming = on;
  el.send.classList.toggle('hidden', on);
  el.stop.classList.toggle('hidden', !on);
  el.stop.classList.toggle('flex', on);
  el.input.disabled = false;
}

/* ---------- Conversation actions ---------- */
function newChat() {
  if (state.streaming) return;
  state.activeId = null;
  saveActive();
  renderList(); renderMessages();
  closeSide();
  el.input.focus();
}

function openConv(id) {
  if (state.streaming || state.activeId === id) { closeSide(); return; }
  state.activeId = id;
  saveActive();
  renderList(); renderMessages();
  closeSide();
}

function confirmDelete(id) {
  const c = state.convs.find((x) => x.id === id);
  if (!c) return;
  el.dlgTitle.textContent = 'Delete chat?';
  el.dlgText.textContent = `"${c.title}" will be permanently deleted from your chats.`;
  el.dlg.classList.remove('hidden');
  const close = () => { el.dlg.classList.add('hidden'); el.dlgOk.onclick = el.dlgCancel.onclick = null; };
  el.dlgCancel.onclick = close;
  el.dlgOk.onclick = async () => {
    close();
    const idx = state.convs.findIndex((x) => x.id === id);
    const wasActive = state.activeId === id;
    const prevTomb = state.tombstones[id];
    state.deleted.add(id);
    state.dirty.delete(id);
    state.tombstones[id] = Date.now();
    state.touched = true;
    state.convs = state.convs.filter((x) => x.id !== id);
    if (wasActive) { state.activeId = null; saveActive(); }
    renderList(); renderMessages();
    setStatus('saving');
    const ok = await removeConv(id);
    if (ok) { saveTombstones(); scheduleSync(); setStatus(pickStatus()); return; }
    // Deletion failed: put the chat back rather than lose track of it.
    if (prevTomb == null) delete state.tombstones[id]; else state.tombstones[id] = prevTomb;
    state.deleted.delete(id);
    state.convs.splice(Math.min(idx, state.convs.length), 0, c);
    renderList();
    setStatus('failed');
    alert('Could not delete this chat. Please try again.');
  };
}

function makeTitle(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 48 ? t.slice(0, 48).trimEnd() + '…' : t || 'New chat';
}

// A JSON backup file; handy for keeping a manual copy of all chats.
function exportChats() {
  const data = { app: 'argon-chat', version: 1, exportedAt: new Date().toISOString(), conversations: state.convs };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `argon-chat-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function importChats(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { alert('Could not read this file. It is not a valid backup.'); return; }
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.conversations) ? data.conversations : null);
  if (!list) { alert('Could not read this file. It is not an Argon Chat backup.'); return; }
  const have = new Set(state.convs.map((c) => c.id));
  let added = 0;
  for (const item of list) {
    const conv = parseConv(item);
    if (!conv || !conv.messages.length || have.has(conv.id) || state.deleted.has(conv.id)) continue;
    state.convs.push(conv);
    have.add(conv.id);
    added++;
    saveConv(conv);
  }
  if (!added) { alert('Nothing new to import.'); return; }
  state.convs.sort((a, b) => b.updatedAt - a.updatedAt);
  renderList();
  alert(`Imported ${added} chat${added === 1 ? '' : 's'}.`);
}

async function* streamChat(history) {
  const cfg = activeApi();
  const res = await fetch(chatEndpoint(cfg), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
    body: JSON.stringify({ model: cfg.model, messages: history, stream: true }),
  });
  if (!res.ok) {
    let msg = `AI request failed (${res.status})`;
    try {
      const raw = await res.text();
      try {
        const j = JSON.parse(raw);
        const err = j.error || j;
        msg = err.message || (typeof err === 'string' ? err : msg);
      } catch (e) { if (raw && raw.length < 300) msg += ': ' + raw; }
    } catch (e) { /* ignore */ }
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let j;
        try { j = JSON.parse(data); } catch (e) { continue; }
        const choice = j.choices && j.choices[0];
        const text = choice && choice.delta && choice.delta.content;
        if (text) yield text;
      }
    }
  } finally {
    try { reader.cancel(); } catch (e) { /* ignore */ }
  }
}

async function sendMessage(text) {
  if (state.streaming) return;
  state.sending = true;
  let c = active();
  if (!c) {
    c = { id: uid(), title: makeTitle(text), createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
    state.convs.unshift(c);
    state.activeId = c.id;
  }
  const now = Date.now();
  c.messages.push({ role: 'user', content: text, ts: now });
  c.updatedAt = now;
  state.convs.sort((a, b) => b.updatedAt - a.updatedAt);
  renderList(); renderMessages();
  saveActive();

  // Save the user's message right away, before the AI request starts.
  await saveConv(c);

  // Full history is sent every time so the model keeps context (failed replies are skipped).
  const history = c.messages.filter((m) => !m.error).map((m) => ({ role: m.role, content: m.content }));

  const row = bubble('assistant', '', true);
  el.msgs.appendChild(row);
  icon();
  const body = row.lastElementChild;
  scrollDown(true);

  setStreaming(true);
  state.abort = false;
  let answer = '';
  let failed = false;
  try {
    for await (const part of streamChat(history)) {
      if (state.abort) break;
      if (part) {
        answer += part;
        setAssistant(body, answer);
        body.classList.add('cursor');
        scrollDown();
      }
    }
    if (!answer.trim()) answer = state.abort ? '_(stopped)_' : '_No response received._';
  } catch (e) {
    console.error(e);
    const msg = (e && (e.message || (e.error && e.error.message))) || 'Something went wrong.';
    answer = (answer ? answer + '\n\n' : '') + `**Error:** ${msg}`;
    failed = true;
  }
  body.classList.remove('cursor');
  setAssistant(body, answer);
  const reply = { role: 'assistant', content: answer, ts: Date.now() };
  if (failed) reply.error = true;
  c.messages.push(reply);
  c.updatedAt = reply.ts;
  state.convs.sort((a, b) => b.updatedAt - a.updatedAt);
  setStreaming(false);
  renderList();
  await saveConv(c);
  state.sending = false;
  scheduleSync();
  el.input.focus();
}

/* ---------- Settings (API profiles: name / URL / model / key) ---------- */
function prettyModel(id) {
  const name = String(id || '').split('/').pop().replace(/-(free|beta|preview)$/i, '');
  return name.split(/[-_]+/).filter(Boolean).map((w) => (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ') || 'AI';
}

function applyModelLabel() {
  const cfg = activeApi();
  el.modelTitle.textContent = prettyModel(cfg.model);
  el.modelSlug.textContent = cfg.model;
  el.input.placeholder = 'Message ' + prettyModel(cfg.model);
}

function setSetStatus(kind, text) {
  const color = { ok: 'text-emerald-400', warn: 'text-amber-400', err: 'text-red-400' }[kind] || 'text-[#b4b4b4]';
  el.setStatus.className = 'text-xs ' + color + ' min-h-[1.25rem] break-words';
  el.setStatus.textContent = text;
}

let editingApiId = null;
const apiHost = (u) => { try { return new URL(u).host; } catch (e) { return u; } };

function renderApiList() {
  el.setList.innerHTML = '';
  for (const p of apiStore.list) {
    const row = document.createElement('div');
    row.className = 'flex items-center gap-2 bg-[#212121] rounded-lg px-3 py-2 border ' + (p.id === editingApiId ? 'border-[#5a5a5a]' : 'border-transparent');
    row.dataset.id = p.id;
    row.innerHTML = `
      <input type="checkbox" data-act="use" aria-label="Use ${esc(p.name)}" class="accent-white w-4 h-4 shrink-0 cursor-pointer" ${p.id === apiStore.activeId ? 'checked' : ''}>
      <div class="flex-1 min-w-0 cursor-pointer" data-act="toggle">
        <div class="text-sm truncate">${esc(p.name)}</div>
        <div class="text-[11px] text-[#8e8e8e] truncate">${esc(p.model)} · ${esc(apiHost(p.apiUrl))}</div>
      </div>
      <button type="button" data-act="edit" title="Edit" aria-label="Edit" class="p-1.5 rounded-md hover:bg-[#3a3a3a] text-[#b4b4b4]"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
      <button type="button" data-act="delete" title="Delete" aria-label="Delete" class="p-1.5 rounded-md hover:bg-[#3a3a3a] text-[#b4b4b4]"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>`;
    el.setList.appendChild(row);
  }
  icon();
}

function setActiveApi(id) {
  if (!apiStore.list.some((p) => p.id === id)) return;
  apiStore.activeId = id;
  saveApis();
  applyModelLabel();
  renderApiList();
}

function openApiEditor(id) {
  editingApiId = id || null;
  const p = id ? apiStore.list.find((x) => x.id === id) : null;
  el.setEditorTitle.textContent = p ? 'Edit API' : 'New API';
  el.setName.value = p ? p.name : '';
  el.setUrl.value = p ? p.apiUrl : '';
  el.setModel.value = p ? p.model : '';
  el.setKey.value = p ? p.apiKey : '';
  setSetStatus('', '');
  el.setEditor.classList.remove('hidden');
  renderApiList();
  el.setName.focus();
}

function closeApiEditor() {
  editingApiId = null;
  el.setEditor.classList.add('hidden');
  setSetStatus('', '');
  renderApiList();
}

function saveApiFromEditor() {
  const name = el.setName.value.trim();
  const apiUrl = el.setUrl.value.trim();
  const model = el.setModel.value.trim();
  const apiKey = el.setKey.value.trim();
  if (!apiUrl || !model || !apiKey) { setSetStatus('err', 'API URL, Model and API Key are required.'); return; }
  if (editingApiId) {
    const p = apiStore.list.find((x) => x.id === editingApiId);
    if (p) Object.assign(p, { name: name || prettyModel(model), apiUrl, model, apiKey });
  } else {
    const p = { id: uid(), name: name || prettyModel(model), apiUrl, model, apiKey };
    apiStore.list.push(p);
    apiStore.activeId = p.id; // the newly added API is ticked for the chat
  }
  saveApis();
  applyModelLabel();
  closeApiEditor();
}

function deleteApi(id) {
  const p = apiStore.list.find((x) => x.id === id);
  if (!p) return;
  if (apiStore.list.length === 1) { alert('At least one API is needed.'); return; }
  if (!confirm(`Delete the API "${p.name}"?`)) return;
  apiStore.list = apiStore.list.filter((x) => x.id !== id);
  if (apiStore.activeId === id) apiStore.activeId = apiStore.list[0].id;
  if (editingApiId === id) { editingApiId = null; el.setEditor.classList.add('hidden'); setSetStatus('', ''); }
  saveApis();
  applyModelLabel();
  renderApiList();
}

function openSettings() {
  editingApiId = null;
  el.setEditor.classList.add('hidden');
  setSetStatus('', '');
  el.setSync.textContent = syncEnabled() ? 'Cloud sync: on' : 'Cloud sync: off (saved in this browser only)';
  renderApiList();
  el.settings.classList.remove('hidden');
}

function closeSettings() {
  el.settings.classList.add('hidden');
  closeApiEditor();
}

async function testConnection() {
  const url = el.setUrl.value.trim().replace(/\/+$/, '');
  const model = el.setModel.value.trim();
  const key = el.setKey.value.trim();
  if (!url || !model || !key) { setSetStatus('err', 'Fill API URL, Model and API Key first.'); return; }
  setSetStatus('', 'Testing…');
  const t0 = performance.now();
  try {
    // A real (tiny) completion: /models is public, only chat validates the key.
    const res = await fetch(url + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false }),
    });
    const ms = Math.round(performance.now() - t0);
    const j = await res.json().catch(() => null);
    if (!res.ok) {
      const err = j && j.error;
      const msg = (err && (err.message || err)) || (j && j.message) || '';
      setSetStatus('err', `✗ HTTP ${res.status}${msg ? ': ' + msg : ''}`);
      return;
    }
    const served = (j && j.model) || model;
    setSetStatus('ok', `✓ Connected — key is valid and "${served}" responded (${ms} ms).`);
  } catch (e) {
    setSetStatus('err', '✗ Network error: ' + (e && e.message ? e.message : e));
  }
}

/* ---------- Sidebar (mobile) ---------- */
function openSide() { el.sidebar.classList.remove('-translate-x-full'); el.backdrop.classList.remove('hidden'); }
function closeSide() { el.sidebar.classList.add('-translate-x-full'); el.backdrop.classList.add('hidden'); }

/* ---------- Events ---------- */
el.list.addEventListener('click', (e) => {
  const row = e.target.closest('.conv');
  if (!row || e.target.closest('input')) return;
  const id = row.dataset.id;
  const act = e.target.closest('button')?.dataset.act;
  if (act === 'rename') { state.renamingId = id; renderList(); return; }
  if (act === 'delete') { confirmDelete(id); return; }
  openConv(id);
});
el.list.addEventListener('dblclick', (e) => {
  const row = e.target.closest('.conv');
  if (row && !e.target.closest('input')) { state.renamingId = row.dataset.id; renderList(); }
});

el.saveState.addEventListener('click', () => {
  const st = el.saveState.dataset.status;
  if (st === 'failed' || st === 'unsynced') retrySaves();
});
el.loginForm.addEventListener('submit', doLogin);
el.setSignOut.addEventListener('click', signOut);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.cryptoKey) syncRemote();
});
setInterval(() => { if (document.visibilityState === 'visible' && state.cryptoKey) syncRemote(); }, 45000);
el.list.addEventListener('click', (e) => { if (e.target.id === 'retryLoad') loadChats(); });
window.addEventListener('beforeunload', (e) => { if (state.dirty.size || state.pending) { e.preventDefault(); e.returnValue = ''; } });
el.newChat.addEventListener('click', newChat);
el.settingsBtn.addEventListener('click', openSettings);
el.setClose.addEventListener('click', closeSettings);
el.setAdd.addEventListener('click', () => openApiEditor(null));
el.setEditorCancel.addEventListener('click', closeApiEditor);
el.setSave.addEventListener('click', saveApiFromEditor);
el.setTest.addEventListener('click', testConnection);
el.setList.addEventListener('change', (e) => {
  if (!e.target.closest('input[data-act="use"]')) return;
  const row = e.target.closest('[data-id]');
  if (row) setActiveApi(row.dataset.id);
});
el.setList.addEventListener('click', (e) => {
  const row = e.target.closest('[data-id]');
  if (!row) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'edit') openApiEditor(row.dataset.id);
  else if (act === 'delete') deleteApi(row.dataset.id);
  else if (act === 'toggle') setActiveApi(row.dataset.id);
});
el.settings.addEventListener('click', (e) => { if (e.target === el.settings) closeSettings(); });
el.exportBtn.addEventListener('click', exportChats);
el.importBtn.addEventListener('click', () => el.importFile.click());
el.importFile.addEventListener('change', () => {
  const f = el.importFile.files && el.importFile.files[0];
  el.importFile.value = '';
  if (f) importChats(f);
});
el.openSidebar.addEventListener('click', openSide);
el.closeSidebar.addEventListener('click', closeSide);
el.backdrop.addEventListener('click', closeSide);
el.stop.addEventListener('click', () => { state.abort = true; });
el.dlg.addEventListener('click', (e) => { if (e.target === el.dlg) el.dlgCancel.click(); });

function autoGrow() { el.input.style.height = 'auto'; el.input.style.height = Math.min(el.input.scrollHeight, 208) + 'px'; }
const touchPrimary = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
el.input.addEventListener('input', autoGrow);
el.input.addEventListener('keydown', (e) => {
  // On phones Enter inserts a new line; only the send button sends the message.
  if (touchPrimary) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); el.form.requestSubmit(); }
});
el.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = el.input.value.trim();
  if (!text || state.streaming) return;
  el.input.value = ''; autoGrow();
  sendMessage(text);
});

/* ---------- Boot ---------- */
async function loadChats() {
  state.loading = true; state.loadError = false;
  state.tombstones = loadTombstones();
  renderList();
  try {
    await loadAll();
    state.loading = false;
    // Reopen the conversation that was open before the refresh
    let last = null;
    try { last = localStorage.getItem(ACTIVE_KEY); } catch (e) { /* ignore */ }
    if (!state.activeId) state.activeId = last && state.convs.some((c) => c.id === last) ? last : null;
    if (state.pending === 0) setStatus(pickStatus());
    scheduleSync(300);
  } catch (e) {
    console.error('Loading chats failed', e);
    state.loading = false; state.loadError = true; // existing data is untouched
    setStatus('failed');
  }
  renderList(); renderMessages();
  icon();
}

async function boot() {
  applyModelLabel();
  icon();
  const key = loadSession();
  if (key) {
    try {
      state.cryptoKey = await importAesKey(key);
      await enterApp();
      return;
    } catch (e) {
      console.warn('Could not restore the session', e);
      state.cryptoKey = null;
    }
  }
  el.app.classList.add('hidden');
  el.login.classList.remove('hidden');
  icon();
  el.loginUser.focus();
}
boot();
