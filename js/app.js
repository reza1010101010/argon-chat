import { createIcons, icons } from 'https://cdn.jsdelivr.net/npm/lucide@latest/+esm';

const DEFAULT_AI = {
  apiUrl: 'https://api.thesys.dev/v1', // OpenUI Gateway base (OpenAI-compatible)
  model: 'google/gemini-4-hydrogen-free',
  apiKey: 'sk-th-dlKuM5rmeX3T7xGuqvZVt6ZePFacccZR5046bvDTXvWuoVFvk7pKN4mZbwr5nDlGgA6i6zfTyXk9TryqFnVLpgFYCnjvASj7SoIi',
};
const SETTINGS_KEY = 'argonchat:settings';
function loadAiConfig() {
  const cfg = { ...DEFAULT_AI };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      for (const k of Object.keys(cfg)) if (typeof saved[k] === 'string' && saved[k].trim()) cfg[k] = saved[k].trim();
    }
  } catch (e) { /* ignore */ }
  return cfg;
}
const ai = loadAiConfig();
const chatEndpoint = () => ai.apiUrl.replace(/\/+$/, '') + '/chat/completions';
const CONV_PREFIX = 'argonchat:conv:'; // one localStorage entry per conversation
const ACTIVE_KEY = 'argonchat:active'; // last opened conversation

const $ = (id) => document.getElementById(id);
const el = {
  list: $('convList'), msgs: $('messages'), empty: $('empty'), scroller: $('scroller'),
  form: $('form'), input: $('input'), send: $('sendBtn'), stop: $('stopBtn'),
  newChat: $('newChatBtn'), sidebar: $('sidebar'), backdrop: $('backdrop'),
  openSidebar: $('openSidebar'), closeSidebar: $('closeSidebar'),
  saveState: $('saveState'),
  exportBtn: $('exportBtn'), importBtn: $('importBtn'), importFile: $('importFile'),
  settingsBtn: $('settingsBtn'), settings: $('settings'), setUrl: $('setUrl'), setModel: $('setModel'),
  setKey: $('setKey'), setStatus: $('setStatus'), setTest: $('setTest'), setSave: $('setSave'), setCancel: $('setCancel'),
  modelTitle: $('modelTitle'), modelSlug: $('modelSlug'),
  dlg: $('dialog'), dlgTitle: $('dlgTitle'), dlgText: $('dlgText'), dlgOk: $('dlgOk'), dlgCancel: $('dlgCancel'),
};

const state = {
  convs: [],        // [{id,title,createdAt,updatedAt,messages:[{role,content}]}]
  activeId: null,
  streaming: false,
  abort: false,
  renamingId: null,
  dirty: new Set(),   // conversation ids with unsaved changes
  pending: 0,         // saves in flight
  deleted: new Set(), // ids deleted this session (never re-saved)
  loading: false,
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
    '': ['', '', 'text-[#8e8e8e]'],
  };
  const [dot, label, cls] = map[kind] || map[''];
  el.saveState.className = 'ml-auto text-xs px-2 py-1 rounded-md flex items-center gap-1.5 ' + (cls.includes('cursor-pointer') ? cls : cls + ' cursor-default');
  el.saveState.dataset.status = kind;
  el.saveState.innerHTML = kind ? `<span class="inline-block w-2 h-2 rounded-full ${dot}"></span><span>${label}</span>` : '';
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
    if (state.pending === 0) setStatus(state.dirty.size ? 'failed' : 'saved');
    return ok;
  });
}

async function retrySaves() {
  const ids = [...state.dirty];
  for (const id of ids) {
    const c = state.convs.find((x) => x.id === id);
    if (c) await saveConv(c); else state.dirty.delete(id);
  }
  if (!state.pending) setStatus(state.dirty.size ? 'failed' : 'saved');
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
  for (const c of found) byId.set(c.id, c);
  // keep anything still unsaved in memory (e.g. a save that failed before a reload of the list)
  for (const c of state.convs) if (state.dirty.has(c.id)) byId.set(c.id, c);
  state.convs = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

async function removeConv(id) {
  try { localStorage.removeItem(CONV_PREFIX + id); return true; }
  catch (e) { console.warn('localStorage.removeItem failed', e); return false; }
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
  el.dlgText.textContent = `"${c.title}" will be permanently removed from this browser.`;
  el.dlg.classList.remove('hidden');
  const close = () => { el.dlg.classList.add('hidden'); el.dlgOk.onclick = el.dlgCancel.onclick = null; };
  el.dlgCancel.onclick = close;
  el.dlgOk.onclick = async () => {
    close();
    const idx = state.convs.findIndex((x) => x.id === id);
    const wasActive = state.activeId === id;
    state.deleted.add(id);
    state.dirty.delete(id);
    state.convs = state.convs.filter((x) => x.id !== id);
    if (wasActive) { state.activeId = null; saveActive(); }
    renderList(); renderMessages();
    setStatus('saving');
    const ok = await removeConv(id);
    if (ok) { setStatus(state.dirty.size ? 'failed' : 'saved'); return; }
    // Deletion failed: put the chat back rather than lose track of it.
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

// Chats live in this browser only, so moving to another browser or device
// (e.g. from the computer to the phone) needs an export + import.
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
  const res = await fetch(chatEndpoint(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ai.apiKey },
    body: JSON.stringify({ model: ai.model, messages: history, stream: true }),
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
  el.input.focus();
}

/* ---------- Settings (API URL / model / key) ---------- */
function prettyModel(id) {
  const name = String(id || '').split('/').pop().replace(/-(free|beta|preview)$/i, '');
  return name.split(/[-_]+/).filter(Boolean).map((w) => (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ') || 'AI';
}

function applyModelLabel() {
  el.modelTitle.textContent = prettyModel(ai.model);
  el.modelSlug.textContent = ai.model;
  el.input.placeholder = 'Message ' + prettyModel(ai.model);
}

function setSetStatus(kind, text) {
  const color = { ok: 'text-emerald-400', warn: 'text-amber-400', err: 'text-red-400' }[kind] || 'text-[#b4b4b4]';
  el.setStatus.className = 'text-xs ' + color + ' min-h-[1.25rem] break-words';
  el.setStatus.textContent = text;
}

function openSettings() {
  el.setUrl.value = ai.apiUrl;
  el.setModel.value = ai.model;
  el.setKey.value = ai.apiKey;
  setSetStatus('', '');
  el.settings.classList.remove('hidden');
}

function saveSettings() {
  ai.apiUrl = el.setUrl.value.trim() || DEFAULT_AI.apiUrl;
  ai.model = el.setModel.value.trim() || DEFAULT_AI.model;
  ai.apiKey = el.setKey.value.trim() || DEFAULT_AI.apiKey;
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(ai)); } catch (e) { /* ignore */ }
  applyModelLabel();
  el.settings.classList.add('hidden');
}

async function testConnection() {
  const url = (el.setUrl.value.trim() || DEFAULT_AI.apiUrl).replace(/\/+$/, '');
  const model = el.setModel.value.trim() || DEFAULT_AI.model;
  const key = el.setKey.value.trim() || DEFAULT_AI.apiKey;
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

el.saveState.addEventListener('click', () => { if (el.saveState.dataset.status === 'failed') retrySaves(); });
el.list.addEventListener('click', (e) => { if (e.target.id === 'retryLoad') loadChats(); });
window.addEventListener('beforeunload', (e) => { if (state.dirty.size || state.pending) { e.preventDefault(); e.returnValue = ''; } });
el.newChat.addEventListener('click', newChat);
el.settingsBtn.addEventListener('click', openSettings);
el.setCancel.addEventListener('click', () => el.settings.classList.add('hidden'));
el.setSave.addEventListener('click', saveSettings);
el.setTest.addEventListener('click', testConnection);
el.settings.addEventListener('click', (e) => { if (e.target === el.settings) el.settings.classList.add('hidden'); });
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
  renderList();
  try {
    await loadAll();
    state.loading = false;
    // Reopen the conversation that was open before the refresh
    let last = null;
    try { last = localStorage.getItem(ACTIVE_KEY); } catch (e) { /* ignore */ }
    if (!state.activeId) state.activeId = last && state.convs.some((c) => c.id === last) ? last : null;
    if (state.pending === 0) setStatus(state.dirty.size ? 'failed' : '');
  } catch (e) {
    console.error('Loading chats failed', e);
    state.loading = false; state.loadError = true; // existing data is untouched
    setStatus('failed');
  }
  renderList(); renderMessages();
  icon();
}

applyModelLabel();
icon();
loadChats();
