'use strict';
/* Gut Log — shared family symptom diary. Plain JS, no build step.
   Every entry is saved to a local outbox first (so nothing is lost offline),
   then synced to Supabase. */

const CFG = window.GUTLOG_CONFIG || {};
const DEMO = !(CFG.supabaseUrl && CFG.supabaseKey);
const sb = DEMO ? null : window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true },
});

/* ============================ helpers ============================ */

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toLocalInput = (d) => `${dayKey(d)}T${fmtTime(d)}`;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function isoLocal(d) {
  const off = -d.getTimezoneOffset(), s = off >= 0 ? '+' : '-', a = Math.abs(off);
  return `${dayKey(d)}T${fmtTime(d)}:${pad(d.getSeconds())}${s}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}
function dayStart(key) { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); }
function addDays(key, n) { const d = dayStart(key); d.setDate(d.getDate() + n); return dayKey(d); }
function prettyDay(key) {
  const today = dayKey(new Date());
  if (key === today) return 'Today';
  if (key === addDays(today, -1)) return 'Yesterday';
  const d = dayStart(key);
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })}`;
}
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() :
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16);
  }));

let toastTimer;
function toast(msg, kind = '') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, 2200);
}

function clean(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v == null || v === '' || v === false) continue;
    if (Array.isArray(v) && !v.length) continue;
    out[k] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

/* ============================ IndexedDB (outbox + demo photos) ============================ */

const idb = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('gutlog', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  async function tx(mode, fn) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('kv', mode);
      const req = fn(t.objectStore('kv'));
      t.oncomplete = () => res(req ? req.result : undefined);
      t.onerror = () => rej(t.error);
    });
  }
  return {
    get: (k) => tx('readonly', (s) => s.get(k)),
    set: (k, v) => tx('readwrite', (s) => s.put(v, k)),
    del: (k) => tx('readwrite', (s) => s.delete(k)),
    keys: () => tx('readonly', (s) => s.getAllKeys()),
  };
})();

/* ============================ what we log ============================ */

const FOOD_TAGS = ['Normal milk/dairy', 'Lactose-free dairy', 'Cheese', 'Yoghurt', 'Butter/cream',
  'Wheat/gluten', 'Rice/potato', 'Fruit', 'Fruit juice', 'Dried fruit', 'Vegetables', 'Onion/garlic',
  'Beans/lentils/peas', 'Meat/fish', 'Eggs', 'Sweets/chocolate', 'Sugar-free/sweetener',
  'Fried/fatty', 'Processed snack', 'Fizzy drink', 'New food'];

const FACES = [
  { v: 5, e: '😄', l: 'Great' }, { v: 4, e: '🙂', l: 'Good' }, { v: 3, e: '😐', l: 'OK' },
  { v: 2, e: '😟', l: 'A bit sore' }, { v: 1, e: '😣', l: 'Very sore' },
];

const BRISTOL = [
  [1, 'Separate hard lumps'], [2, 'Lumpy sausage'], [3, 'Sausage with cracks'],
  [4, 'Smooth, soft sausage'], [5, 'Soft blobs, clear edges'], [6, 'Mushy, porridge-like, ragged edges'],
  [7, 'Watery liquid, holds no shape at all'],
];

const PHASES = ['1 Baseline', '2 Christmas (just log)', '3 Low fructose', '4 Low fructose + normal milk', '5 Fructose back', 'Other'];

// Kindergarten days: shared setting, cached on this phone.
function kgMode() { return state.kgMode || localStorage.getItem('gutlog_kg') || 'weekdays'; }
function defaultWhere(d = new Date()) {
  if (kgMode() === 'holiday') return 'Home';
  const wd = d.getDay(), m = d.getHours() * 60 + d.getMinutes();
  if (wd >= 1 && wd <= 5 && m >= 8 * 60 && m < 15 * 60 + 30) return undefined; // make them choose
  return 'Home';
}
const DRINK_ML = { 'Sips': 20, '~100 ml': 100, '~200 ml': 200, '~300 ml': 300, '~300 ml+': 300, '~500 ml': 500 };

function defaultMeal(d = new Date()) {
  const m = d.getHours() * 60 + d.getMinutes();
  if (m < 10 * 60 + 30) return 'Breakfast';
  if (m >= 11 * 60 + 30 && m < 14 * 60 + 30) return 'Lunch';
  if (m >= 17 * 60 && m < 20 * 60 + 30) return 'Dinner';
  return 'Snack';
}
function defaultSleep(d = new Date()) {
  const hr = d.getHours();
  if (hr >= 18) return 'Fell asleep';
  if (hr < 5) return 'Night waking';
  if (hr < 10) return 'Woke up (morning)';
  return 'Nap start';
}

const TYPES = {
  food: { label: 'Food', icon: '🍽️', tint: '#e8a33d', photo: true, fields: [
    { k: 'meal', label: 'Meal', kind: 'one', options: ['Breakfast', 'Lunch', 'Dinner', 'Snack'], def: () => defaultMeal() },
    { k: 'eaten', label: 'How much did he eat?', kind: 'one', options: ['All', 'Most', 'Half', 'A little', 'None'] },
    { k: 'what', label: 'What did he have?', kind: 'text', placeholder: 'e.g. pasta, tomato sauce, cheese', recent: true },
    { k: 'tags', label: 'Contains', kind: 'many', options: FOOD_TAGS },
    { k: 'where', label: 'Where', kind: 'one', options: ['Home', 'Kindergarten', 'Family/friends', 'Out'], def: () => defaultWhere() },
  ] },
  drink: { label: 'Drink', icon: '🥛', tint: '#4a90c2', fields: [
    { k: 'what', label: 'Drink', kind: 'one', options: ['Water', 'Lactose-free milk', 'Normal milk', 'Juice', 'Squash/cordial', 'Fruit tea', 'Hot chocolate', 'Fizzy', 'Other'] },
    { k: 'amount', label: 'Amount', kind: 'one', options: ['Sips', '~100 ml', '~200 ml', '~300 ml', '~500 ml'] },
  ] },
  stool: { label: 'Poo', icon: '💩', tint: '#8a5a3b', photo: true, fields: [
    { k: 'bristol', label: 'Type (Bristol scale)', kind: 'bristol' },
    { k: 'gas', label: 'Gas while passing (rough count of toots)', kind: 'one', options: ['None', '1–3', '4–9', '10+'] },
    { k: 'urgency', label: 'Urgency', kind: 'one', options: ['Could wait', 'Had to rush', 'Accident'] },
    { k: 'amount', label: 'Amount', kind: 'one', options: ['Small', 'Medium', 'Large'] },
    { k: 'colour', label: 'Colour', kind: 'one', options: ['Brown', 'Yellow', 'Pale/clay', 'Green', 'Black', 'Red'] },
    { k: 'smell', label: 'Smell', kind: 'one', options: ['Normal', 'Strong', 'Very bad'] },
    { k: 'features', label: 'Anything else?', kind: 'many', options: ['Splattery/explosive', 'Red/sore bottom after', 'Undigested food', 'Floats', 'Mucus', 'Greasy/oily', 'Pain or straining', 'Hard then loose', 'Hard to wipe'] },
    { k: 'blood', label: 'Blood visible', kind: 'flag' },
    { k: 'before', label: 'In the hour before, he was…', kind: 'many', options: ['Normal', 'Irritable', 'Clingy', 'Tired', 'Hyper', 'Tummy pain', 'Quiet'] },
  ] },
  symptom: { label: 'Gas / tummy', icon: '💨', tint: '#7d8f3a', fields: [
    { k: 'kinds', label: 'What', kind: 'many', options: ['Gas/farting', 'Bloated tummy', 'Tummy pain', 'Burping', 'Nausea', 'Gurgling'] },
    { k: 'severity', label: 'How bad', kind: 'one', options: ['Mild', 'Moderate', 'Strong'] },
    { k: 'doing', label: 'He was…', kind: 'one', options: ['Resting', 'Playing', 'Eating', 'Just eaten', 'In bed', 'Out'] },
  ] },
  behaviour: { label: 'Behaviour', icon: '🌦️', tint: '#a05a9c', fields: [
    { k: 'tags', label: 'What did you notice?', kind: 'many', options: ['Happy/settled', 'Irritable', 'Meltdown', 'Clingy', 'Tired/flat', 'Hyper', 'Withdrawn', 'Tearful', 'Defiant', "Can't focus", 'Said tummy hurts'] },
    { k: 'intensity', label: 'How strong', kind: 'one', options: ['Mild', 'Moderate', 'Strong'] },
    { k: 'trigger', label: 'Obvious trigger?', kind: 'text', placeholder: 'optional, e.g. tired, told no, hungry' },
  ] },
  tummy: { label: 'Tummy check', icon: '🙂', tint: '#d9734e', hint: 'He taps a face', fields: [
    { k: 'score', label: 'How does your tummy feel?', kind: 'faces' },
  ] },
  sleep: { label: 'Sleep', icon: '😴', tint: '#5b63b7', fields: [
    { k: 'kind', label: 'What', kind: 'one', options: ['Fell asleep', 'Woke up (morning)', 'Night waking', 'Nap start', 'Nap end'], def: () => defaultSleep() },
    { k: 'quality', label: 'How was it?', kind: 'one', options: ['Settled', 'Restless', 'Upset'] },
  ] },
  meds: { label: 'Meds', icon: '💊', tint: '#3f8f8a', fields: [
    { k: 'what', label: 'What', kind: 'text', placeholder: 'e.g. probiotic', recent: true },
    { k: 'dose', label: 'Dose', kind: 'text', placeholder: 'e.g. 1 sachet, 5 ml' },
  ] },
  challenge: { label: 'Food test', icon: '🧪', tint: '#c0392b', photo: true, fields: [
    { k: 'what', label: 'Test food', kind: 'text', placeholder: 'e.g. normal milk 1.5%', recent: true },
    { k: 'amount', label: 'Amount', kind: 'text', placeholder: 'e.g. 200 ml' },
    { k: 'tags', label: 'Contains', kind: 'many', options: FOOD_TAGS },
  ] },
  weight: { label: 'Weight', icon: '⚖️', tint: '#6b7672', fields: [
    { k: 'kg', label: 'Weight (kg)', kind: 'number', step: '0.1' },
    { k: 'clothes', label: 'Wearing', kind: 'one', options: ['Underwear only', 'Light clothes', 'Full clothes'] },
  ] },
  note: { label: 'Note', icon: '📝', tint: '#6b7672', photo: true, fields: [] },
  sibling: { label: "Brother's poo", icon: '👦', tint: '#4f7cac', fields: [
    { k: 'consistency', label: 'What was it like?', kind: 'one', options: ['Hard (1–2)', 'Normal (3–5)', 'Loose (6–7)'] },
    { k: 'gas', label: 'Gas while passing', kind: 'one', options: ['None', 'Some', 'Lots'] },
  ] },
  phase: { label: 'Experiment phase', icon: '🧭', tint: '#2f6f62', fields: [
    { k: 'phase', label: 'Phase', kind: 'one', options: PHASES },
  ] },
};
const PRIMARY = ['food', 'drink', 'stool', 'symptom', 'behaviour', 'tummy', 'sleep', 'meds'];
const SECONDARY = ['sibling', 'challenge', 'weight', 'note'];

const MOODS = ['1 Awful', '2 Poor', '3 OK', '4 Good', '5 Great'];
const REVIEW_FIELDS = [
  { k: 'mood_am', label: 'Overall mood: morning', kind: 'one', options: MOODS },
  { k: 'mood_pm', label: 'Overall mood: afternoon & evening', kind: 'one', options: MOODS },
  { k: 'energy', label: 'Energy', kind: 'one', options: ['Low', 'Normal', 'High'] },
  { k: 'activity', label: 'Physical activity', kind: 'one', options: ['Quiet day', 'Normal', 'Very active'] },
  { k: 'fluids', label: 'Drinking overall', kind: 'one', options: ['Drank little', 'Normal', 'Drank a lot'] },
  { k: 'context', label: 'Anything unusual today?', kind: 'many', options: ['Kindergarten day', 'Visitors', 'Party/celebration', 'Travel', 'Late night', 'Unwell', 'Upset/stressful day', 'Lots of sweets', 'New foods', 'Lots of screen time', 'Ate out'] },
  { k: 'illness', label: 'Illness or other symptoms', kind: 'text', placeholder: 'e.g. runny nose, temperature' },
  { k: 'complete', label: "How complete is today's log?", kind: 'one', options: ['Everything logged', 'Probably missed some', 'Missed a lot'] },
];

/* ============================ storage backends ============================ */

const photoUrlCache = new Map();
const pendingBlobs = new Map(); // path -> blob, for photos not yet uploaded

const Remote = {
  async listRange(from, to) {
    const { data, error } = await sb.from('events').select('*')
      .gte('occurred_at', from.toISOString()).lt('occurred_at', to.toISOString())
      .is('deleted_at', null).order('occurred_at');
    if (error) throw error;
    return data;
  },
  async recent(type) {
    const { data, error } = await sb.from('events').select('data,occurred_at')
      .eq('type', type).is('deleted_at', null)
      .order('occurred_at', { ascending: false }).limit(200);
    if (error) throw error;
    return data;
  },
  async getDaily(day) {
    const { data, error } = await sb.from('daily').select('*').eq('day', day).maybeSingle();
    if (error) throw error;
    return data;
  },
  async dailyRange(fromDay, toDay) {
    const { data, error } = await sb.from('daily').select('*').gte('day', fromDay).lte('day', toDay);
    if (error) throw error;
    return data;
  },
  async allRows(table, order) {
    const out = [];
    for (let i = 0; ; i += 1000) {
      const { data, error } = await sb.from(table).select('*').order(order).range(i, i + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  },
  allEvents() { return this.allRows('events', 'occurred_at'); },
  allDaily() { return this.allRows('daily', 'day'); },
  async getSetting(key) {
    const { data, error } = await sb.from('settings').select('value').eq('key', key).maybeSingle();
    if (error) throw error;
    return data ? data.value : '';
  },
  async push(item) {
    for (const p of item.photos || []) {
      const { error } = await sb.storage.from('photos').upload(p.path, p.blob, { upsert: true, contentType: p.blob.type || 'image/jpeg' });
      if (error) throw error;
    }
    const table = { event: 'events', daily: 'daily', setting: 'settings' }[item.kind];
    const { error } = await sb.from(table).upsert(item.row);
    if (error) throw error;
  },
  async photoUrl(path) {
    if (photoUrlCache.has(path)) return photoUrlCache.get(path);
    const { data, error } = await sb.storage.from('photos').createSignedUrl(path, 3600);
    if (error) throw error;
    photoUrlCache.set(path, data.signedUrl);
    return data.signedUrl;
  },
  async photoBlob(path) {
    const { data, error } = await sb.storage.from('photos').download(path);
    if (error) throw error;
    return data;
  },
};

const Demo = {
  load(k) { try { return JSON.parse(localStorage.getItem('demo_' + k)) || {}; } catch { return {}; } },
  save(k, v) { localStorage.setItem('demo_' + k, JSON.stringify(v)); },
  async listRange(from, to) {
    return Object.values(this.load('events'))
      .filter((e) => !e.deleted_at && new Date(e.occurred_at) >= from && new Date(e.occurred_at) < to)
      .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  },
  async recent(type) {
    return Object.values(this.load('events')).filter((e) => e.type === type && !e.deleted_at)
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)).slice(0, 200);
  },
  async getDaily(day) { return this.load('daily')[day] || null; },
  async dailyRange(a, b) { return Object.values(this.load('daily')).filter((d) => d.day >= a && d.day <= b); },
  async allEvents() { return Object.values(this.load('events')).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)); },
  async allDaily() { return Object.values(this.load('daily')).sort((a, b) => a.day.localeCompare(b.day)); },
  async getSetting(key) { return this.load('settings')[key] || ''; },
  async push(item) {
    for (const p of item.photos || []) await idb.set('photo:' + p.path, p.blob);
    if (item.kind === 'event') {
      const all = this.load('events');
      all[item.row.id] = { created_at: new Date().toISOString(), ...all[item.row.id], ...item.row };
      this.save('events', all);
    } else if (item.kind === 'daily') {
      const all = this.load('daily'); all[item.row.day] = item.row; this.save('daily', all);
    } else {
      const all = this.load('settings'); all[item.row.key] = item.row.value; this.save('settings', all);
    }
  },
  async photoUrl(path) {
    if (photoUrlCache.has(path)) return photoUrlCache.get(path);
    const blob = await idb.get('photo:' + path);
    if (!blob) return null;
    const u = URL.createObjectURL(blob); photoUrlCache.set(path, u); return u;
  },
  async photoBlob(path) { return idb.get('photo:' + path); },
};

const Store = DEMO ? Demo : Remote;

/* ============================ outbox / sync ============================ */

async function pendingItems() {
  const keys = (await idb.keys()).filter((k) => String(k).startsWith('outbox:')).sort();
  const items = [];
  for (const k of keys) { const it = await idb.get(k); if (it) items.push(it); }
  for (const it of items) for (const p of it.photos || []) pendingBlobs.set(p.path, p.blob);
  return items;
}

async function enqueue(item) {
  const key = 'outbox:' + item.kind + ':' + item.id;
  await idb.set(key, item);
  flush();
}

let flushing = false, syncError = '';
async function flush() {
  if (flushing) return;
  flushing = true;
  let pushed = 0;
  try {
    const keys = (await idb.keys()).filter((k) => String(k).startsWith('outbox:')).sort();
    for (const k of keys) {
      const item = await idb.get(k);
      if (!item) continue;
      try {
        await Store.push(item);
        // only remove if it wasn't replaced by a newer edit while uploading
        const now = await idb.get(k);
        if (now && now.savedAt === item.savedAt) await idb.del(k);
        for (const p of item.photos || []) pendingBlobs.delete(p.path);
        pushed++;
        syncError = '';
      } catch (e) {
        syncError = (e && (e.message || e.error)) || 'offline';
        console.warn('sync failed', e);
        break;
      }
    }
  } finally {
    flushing = false;
    updateSyncBadge();
  }
  if (pushed && state.view === 'home') refreshDay();
}

async function updateSyncBadge() {
  const el = document.getElementById('sync');
  if (!el) return;
  const n = (await idb.keys()).filter((k) => String(k).startsWith('outbox:')).length;
  if (DEMO) { el.textContent = 'Demo mode'; el.className = 'sync warn'; return; }
  if (!n) { el.textContent = '✓ Synced'; el.className = 'sync'; return; }
  el.textContent = navigator.onLine ? `⏳ ${n} to sync` : `Offline · ${n} saved`;
  el.className = syncError && navigator.onLine ? 'sync bad' : 'sync warn';
}

/* ============================ app state ============================ */

const state = {
  view: 'loading',
  user: null,
  name: localStorage.getItem('gutlog_name') || '',
  day: dayKey(new Date()),
  todayAtLoad: dayKey(new Date()),
  events: [],
  daily: null,
  form: null,
  kgMode: localStorage.getItem('gutlog_kg') || '',
  phase: localStorage.getItem('gutlog_phase') || '',
  bgMissing: false,
};

// Shared settings (both phones): kindergarten mode, current phase, background note.
async function loadSharedSettings() {
  try {
    const [kg, phase, bg] = await Promise.all([Store.getSetting('kg_mode'), Store.getSetting('phase'), Store.getSetting('background')]);
    if (kg) { state.kgMode = kg; localStorage.setItem('gutlog_kg', kg); }
    if (phase) { state.phase = phase; localStorage.setItem('gutlog_phase', phase); }
    state.bgMissing = !(bg && bg.trim());
    if (state.view === 'home') render();
  } catch { /* offline: keep cached values */ }
}
async function saveSetting(key, value) {
  await enqueue({ kind: 'setting', id: key, row: { key, value, updated_at: new Date().toISOString() }, savedAt: Date.now() + Math.random() });
}

function go(view, extra = {}) {
  Object.assign(state, extra, { view });
  history.pushState({ v: view }, '');
  render();
  window.scrollTo(0, 0);
}
function goHome() {
  if (history.state && history.state.v && history.state.v !== 'home') history.back();
  else { state.view = 'home'; render(); }
}
window.addEventListener('popstate', () => {
  if (['form', 'review', 'settings', 'summary'].includes(state.view)) {
    state.view = 'home'; render(); refreshDay();
  }
});

function render() {
  const app = document.getElementById('app');
  const views = { login: viewLogin, name: viewName, home: viewHome, form: viewForm, review: viewReview, settings: viewSettings, summary: viewSummary };
  const fn = views[state.view];
  app.replaceChildren(fn ? fn() : h('div', { class: 'screen' }, h('p', { class: 'muted' }, 'Loading…')));
  updateSyncBadge();
}

function mergePending(rows, pending, from, to) {
  const map = new Map(rows.map((r) => [r.id, r]));
  for (const it of pending) {
    if (it.kind !== 'event') continue;
    const r = it.row, t = new Date(r.occurred_at);
    if (r.deleted_at || t < from || t >= to) { map.delete(r.id); continue; }
    map.set(r.id, { ...map.get(r.id), ...r, _pending: true });
  }
  return [...map.values()].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
}

let refreshSeq = 0;
async function refreshDay() {
  const seq = ++refreshSeq, day = state.day;
  const from = dayStart(day), to = dayStart(addDays(day, 1));
  let rows = null, daily = null;
  try { rows = await Store.listRange(from, to); localStorage.setItem('cache:' + day, JSON.stringify(rows)); }
  catch (e) { try { rows = JSON.parse(localStorage.getItem('cache:' + day)); } catch { rows = null; } }
  try { daily = await Store.getDaily(day); } catch { daily = state.daily && state.daily.day === day ? state.daily : null; }
  const pending = await pendingItems();
  if (seq !== refreshSeq) return;
  state.events = mergePending(rows || [], pending, from, to);
  const pd = pending.find((p) => p.kind === 'daily' && p.row.day === day);
  state.daily = pd ? pd.row : daily;
  if (state.view === 'home') render();
}

let realtimeOn = false;
function subscribeRealtime() {
  if (DEMO || realtimeOn) return;
  realtimeOn = true;
  let t;
  const later = () => { clearTimeout(t); t = setTimeout(() => { if (state.view === 'home') refreshDay(); }, 400); };
  sb.channel('gutlog')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, later)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'daily' }, later)
    .subscribe();
}

/* ============================ views: sign-in ============================ */

function viewLogin() {
  const email = h('input', { class: 'input', type: 'email', autocomplete: 'username', placeholder: 'Email' });
  const pw = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Password' });
  const err = h('div', { class: 'err' });
  const btn = h('button', { class: 'btn wide', type: 'submit' }, 'Sign in');
  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault();
    btn.disabled = true; err.textContent = '';
    const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pw.value });
    btn.disabled = false;
    if (error) err.textContent = error.message;
  } }, email, pw, btn, err);
  return h('div', { class: 'screen center-screen' },
    h('h1', {}, '💩 Gut Log'),
    h('p', { class: 'muted' }, 'Sign in once on this phone. It stays signed in.'),
    form);
}

function viewName() {
  const inp = h('input', { class: 'input', placeholder: 'e.g. Dad', value: state.name });
  const saveName = (n) => {
    n = (n || '').trim(); if (!n) return;
    state.name = n; localStorage.setItem('gutlog_name', n);
    boot();
  };
  return h('div', { class: 'screen center-screen stack' },
    h('h1', {}, 'Who logs on this phone?'),
    h('p', { class: 'muted' }, 'Shown next to each entry so you can tell who logged what.'),
    h('div', { class: 'chips' }, ['Dad', 'Mum'].map((n) => h('button', { class: 'chip', type: 'button', onclick: () => saveName(n) }, n))),
    inp,
    h('button', { class: 'btn wide', onclick: () => saveName(inp.value) }, 'Continue'));
}

/* ============================ views: home ============================ */

function gapsFor(day, events, daily) {
  const now = new Date(), today = dayKey(now);
  if (day > today) return [];
  const isToday = day === today, hr = now.getHours();
  const due = (hh) => !isToday || hr >= hh;
  const meals = new Set(events.filter((e) => e.type === 'food').map((e) => e.data && e.data.meal));
  const sleepKinds = new Set(events.filter((e) => e.type === 'sleep').map((e) => e.data && e.data.kind));
  const out = [];
  if (due(9) && !sleepKinds.has('Woke up (morning)')) out.push('wake-up time');
  if (due(10) && !meals.has('Breakfast')) out.push('breakfast');
  if (due(14) && !meals.has('Lunch')) out.push('lunch');
  if (due(19) && !meals.has('Dinner')) out.push('dinner');
  if (due(12) && !events.some((e) => e.type === 'drink')) out.push('drinks');
  if (due(20) && !events.some((e) => e.type === 'stool')) out.push('no poo logged (correct?)');
  if (due(21) && !sleepKinds.has('Fell asleep')) out.push('bedtime');
  const noAmount = events.filter((e) => e.type === 'food' && !(e.data && e.data.eaten)).length;
  if (noAmount) out.push(`how much he ate (${noAmount} meal${noAmount > 1 ? 's' : ''})`);
  if (due(18) && !events.some((e) => e.type === 'behaviour')) out.push('behaviour/mood note');
  if (due(18) && !events.some((e) => e.type === 'tummy')) out.push('his tummy check');
  if (due(18) && !(daily && daily.data && daily.data.complete)) out.push('evening review');
  return out;
}

function summarize(ev) {
  const d = ev.data || {}, j = (a) => (a || []).join(', '), lc = (s) => s && s.toLowerCase();
  switch (ev.type) {
    case 'food': return [d.meal, d.what || (ev.photo_paths && ev.photo_paths.length ? '(photo)' : ''), d.eaten && `ate ${lc(d.eaten)}`].filter(Boolean).join(' · ') || 'Food';
    case 'drink': return [d.what, d.amount].filter(Boolean).join(' · ') || 'Drink';
    case 'stool': return [d.bristol ? `Type ${d.bristol}` : 'Poo', d.gas && `gas: ${lc(d.gas)}`, d.urgency && d.urgency !== 'Could wait' && lc(d.urgency)].filter(Boolean).join(' · ');
    case 'symptom': return [j(d.kinds) || 'Gas / tummy', lc(d.severity)].filter(Boolean).join(' · ');
    case 'behaviour': return [j(d.tags) || 'Behaviour', lc(d.intensity)].filter(Boolean).join(' · ');
    case 'tummy': { const f = FACES.find((x) => x.v === d.score); return f ? `${f.e} Tummy: ${f.l}` : 'Tummy check'; }
    case 'sleep': return [d.kind || 'Sleep', lc(d.quality)].filter(Boolean).join(' · ');
    case 'meds': return [d.what || 'Meds', d.dose].filter(Boolean).join(' · ');
    case 'challenge': return 'FOOD TEST: ' + ([d.what, d.amount].filter(Boolean).join(' ') || '?');
    case 'weight': return d.kg ? `${d.kg} kg` : 'Weight';
    case 'note': return ev.note || 'Note';
    case 'sibling': return ['Brother: ' + (d.consistency || 'poo'), d.gas && d.gas !== 'None' && `gas: ${lc(d.gas)}`].filter(Boolean).join(' · ');
    case 'phase': return '▶ New phase: ' + (d.phase || '?') + (ev.note ? ` (${ev.note})` : '');
  }
  return ev.type;
}

function eventRow(ev) {
  const t = TYPES[ev.type] || { icon: '•', label: ev.type, tint: '#888888' };
  const d = new Date(ev.occurred_at);
  const meta = [t.label, ev.logged_by_name, ev.photo_paths && ev.photo_paths.length ? `📷 ${ev.photo_paths.length}` : null,
    ev.note && ev.type !== 'note' ? '📝' : null, ev._pending ? '⏳ not synced yet' : null].filter(Boolean).join(' · ');
  return h('button', { class: 'ev', onclick: () => openForm(ev.type, ev) },
    h('span', { class: 'ev-time' }, fmtTime(d)),
    h('span', { class: 'ev-icon', style: `background:${t.tint}2e` }, t.icon),
    h('span', { class: 'ev-main' }, h('span', { class: 'ev-title' }, summarize(ev)), h('span', { class: 'ev-meta' }, meta)),
    ev.data && ev.data.blood ? h('span', { class: 'flag' }, 'BLOOD') : null);
}

function bigBtn(type, small) {
  const t = TYPES[type];
  return h('button', { class: 'big', onclick: () => openForm(type) },
    h('span', { class: 'ic', style: `background:${t.tint}2e` }, t.icon),
    h('span', { class: 'lb' }, t.label, !small && t.hint ? h('span', { class: 'hint' }, t.hint) : null));
}

function viewHome() {
  const today = dayKey(new Date());
  const gaps = gapsFor(state.day, state.events, state.daily);
  const reviewDone = state.daily && state.daily.data && state.daily.data.complete;
  return h('div', { class: 'screen' },
    h('div', { class: 'top' },
      h('h1', {}, 'Gut Log', h('span', { class: 'sub' }, `Logging as ${state.name}` + (state.phase ? ` · ${state.phase}` : ''))),
      h('span', { id: 'sync', class: 'sync' }, ''),
      h('button', { class: 'iconbtn', 'aria-label': 'Summary', onclick: () => go('summary') }, '📊'),
      h('button', { class: 'iconbtn', 'aria-label': 'Settings and export', onclick: () => go('settings') }, '⚙️')),
    DEMO ? h('div', { class: 'banner' }, 'Demo mode: entries stay on this device only. Add your Supabase details to config.js to share.') : null,
    state.bgMissing ? h('button', { class: 'banner', style: 'width:100%;text-align:left;border:0', onclick: () => go('settings') },
      '⚠️ The background for the AI is empty. Tap to add his history (tests, treatments, milk test, brother comparison).') : null,
    h('div', { class: 'grid' }, PRIMARY.map((t) => bigBtn(t))),
    h('div', { class: 'grid small' }, SECONDARY.map((t) => bigBtn(t, true))),
    h('div', { class: 'daynav' },
      h('button', { class: 'iconbtn', 'aria-label': 'Previous day', onclick: () => { state.day = addDays(state.day, -1); state.events = []; state.daily = null; render(); refreshDay(); } }, '‹'),
      h('h2', {}, prettyDay(state.day)),
      h('button', { class: 'iconbtn', 'aria-label': 'Next day', disabled: state.day >= today, onclick: () => { state.day = addDays(state.day, 1); state.events = []; state.daily = null; render(); refreshDay(); } }, '›')),
    gaps.length ? h('div', { class: 'gaps' }, h('b', {}, 'Not logged yet'), gaps.join(' · ')) : null,
    h('button', { class: 'btn review-btn ' + (reviewDone ? 'secondary' : ''), onclick: () => go('review', { reviewDay: state.day }) },
      reviewDone ? `✓ Evening review done (${state.daily.data.complete.toLowerCase()})` : '🌙 Evening review for ' + prettyDay(state.day).toLowerCase()),
    h('div', { class: 'list' },
      state.events.length ? [...state.events].reverse().map(eventRow) : h('div', { class: 'empty' }, 'Nothing logged for this day yet.')));
}

/* ============================ form fields ============================ */

function chipsOne(field, vals) {
  const btns = field.options.map((opt) => h('button', { type: 'button', class: 'chip' + (vals[field.k] === opt ? ' on' : ''),
    onclick: () => {
      if (vals[field.k] === opt) delete vals[field.k]; else vals[field.k] = opt;
      btns.forEach((b, i) => b.classList.toggle('on', vals[field.k] === field.options[i]));
    } }, opt));
  return h('div', { class: 'chips' }, btns);
}

function chipsMany(field, vals) {
  const btns = field.options.map((opt) => h('button', { type: 'button', class: 'chip' + ((vals[field.k] || []).includes(opt) ? ' on' : ''),
    onclick: () => {
      const set = new Set(vals[field.k] || []);
      if (set.has(opt)) set.delete(opt); else set.add(opt);
      const arr = field.options.filter((o) => set.has(o));
      if (arr.length) vals[field.k] = arr; else delete vals[field.k];
      btns.forEach((b, i) => b.classList.toggle('on', set.has(field.options[i])));
    } }, opt));
  return h('div', { class: 'chips' }, btns);
}

function textField(field, vals, type, onRecent) {
  const inp = h('input', { type: 'text', class: 'input', placeholder: field.placeholder || '', value: vals[field.k] || '',
    oninput: (e) => { const v = e.target.value; if (v.trim()) vals[field.k] = v; else delete vals[field.k]; } });
  const box = h('div', {}, inp);
  if (field.recent) {
    const rec = h('div', { class: 'chips recent' });
    box.append(rec);
    Store.recent(type).then((rows) => {
      const seen = new Set();
      for (const r of rows) {
        const w = ((r.data && r.data[field.k]) || '').trim();
        if (!w || seen.has(w.toLowerCase())) continue;
        seen.add(w.toLowerCase());
        rec.append(h('button', { type: 'button', class: 'chip ghost', onclick: () => {
          inp.value = w; vals[field.k] = w; if (onRecent) onRecent(r);
        } }, '↺ ' + w));
        if (seen.size >= 8) break;
      }
    }).catch(() => {});
  }
  return box;
}

function bristolSvg(n) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 80 32'); svg.setAttribute('class', 'bsvg'); svg.setAttribute('aria-hidden', 'true');
  const add = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); svg.append(e); };
  const f = { fill: 'currentColor' };
  switch (n) {
    case 1: [[12, 16, 6], [28, 12, 5], [42, 19, 6], [57, 13, 5], [70, 18, 5]].forEach(([cx, cy, r]) => add('circle', { cx, cy, r, ...f })); break;
    case 2: [14, 24, 34, 44, 54, 64].forEach((cx, i) => add('circle', { cx, cy: i % 2 ? 18 : 14, r: 8, ...f })); break;
    case 3: add('rect', { x: 6, y: 8, width: 68, height: 16, rx: 8, ...f });
      [22, 38, 54].forEach((x) => add('path', { d: `M${x} 8 l3 6`, style: 'stroke:var(--bg);stroke-width:2.5' })); break;
    case 4: add('rect', { x: 6, y: 9, width: 68, height: 14, rx: 7, ...f }); break;
    case 5: [[16, 16, 10, 7], [40, 14, 9, 7], [63, 18, 10, 7]].forEach(([cx, cy, rx, ry]) => add('ellipse', { cx, cy, rx, ry, ...f })); break;
    case 6: add('path', { d: 'M6 20 q6-12 14-6 q5-9 13-2 q7-8 13 1 q8-7 13 2 q8-3 11 6 q-4 7-12 5 q-6 5-14 1 q-7 5-14 0 q-8 4-14-1 q-8 2-10-6z', ...f }); break;
    case 7: add('path', { d: 'M4 20 q10-8 20-2 t20 0 t20 0 t12 0 v6 h-72z', ...f, opacity: '.7' }); break;
  }
  return svg;
}

function bristolField(field, vals) {
  const cards = BRISTOL.map(([n, desc]) => h('button', { type: 'button', class: 'bcard' + (vals[field.k] === n ? ' on' : ''),
    onclick: () => {
      if (vals[field.k] === n) delete vals[field.k]; else vals[field.k] = n;
      cards.forEach((c, i) => c.classList.toggle('on', vals[field.k] === BRISTOL[i][0]));
    } }, h('span', { class: 'n' }, n), bristolSvg(n), h('span', { class: 'd' }, desc)));
  return h('div', { class: 'bristol' }, cards);
}

function facesField(field, vals) {
  const btns = FACES.map((f) => h('button', { type: 'button', class: 'face' + (vals[field.k] === f.v ? ' on' : ''),
    onclick: () => { vals[field.k] = f.v; btns.forEach((b, i) => b.classList.toggle('on', FACES[i].v === f.v)); } },
    h('span', { class: 'e' }, f.e), h('span', { class: 'l' }, f.l)));
  return h('div', { class: 'faces' }, btns);
}

function flagField(field, vals) {
  const b = h('button', { type: 'button', class: 'flagbtn' + (vals[field.k] ? ' on' : ''),
    onclick: () => { if (vals[field.k]) delete vals[field.k]; else vals[field.k] = true; b.classList.toggle('on', !!vals[field.k]); b.textContent = (vals[field.k] ? '🩸 YES: ' : '') + field.label; } },
    (vals[field.k] ? '🩸 YES: ' : '') + field.label);
  return b;
}

function renderField(field, vals, type, onRecent) {
  let control;
  switch (field.kind) {
    case 'one': control = chipsOne(field, vals); break;
    case 'many': control = chipsMany(field, vals); break;
    case 'text': control = textField(field, vals, type, onRecent); break;
    case 'number': control = h('input', { class: 'input', type: 'number', inputmode: 'decimal', step: field.step || 'any', value: vals[field.k] ?? '',
      oninput: (e) => { const v = parseFloat(e.target.value); if (isNaN(v)) delete vals[field.k]; else vals[field.k] = v; } }); break;
    case 'bristol': control = bristolField(field, vals); break;
    case 'faces': control = facesField(field, vals); break;
    case 'flag': return h('div', { class: 'field' }, flagField(field, vals));
  }
  return h('div', { class: 'field' }, h('div', { class: 'flabel' }, field.label), control);
}

function timePicker(ctx) {
  const label = h('div', { class: 'when-label' });
  const input = h('input', { type: 'datetime-local', class: 'input', value: toLocalInput(ctx.when),
    onchange: (e) => { if (e.target.value) { ctx.when = new Date(e.target.value); upd(); } } });
  const upd = () => {
    const diff = Math.round((Date.now() - ctx.when) / 60000);
    const ago = Math.abs(diff) < 2 ? ' · now' : diff > 0 ? ` · ${diff < 90 ? diff + ' min' : (diff / 60).toFixed(1) + ' h'} ago` : ' · in the future?';
    label.textContent = `${prettyDay(dayKey(ctx.when))} ${fmtTime(ctx.when)}${ago}`;
  };
  const chips = [['Now', 0], ['−5m', 5], ['−15m', 15], ['−30m', 30], ['−1h', 60], ['−2h', 120]].map(([l, m]) =>
    h('button', { type: 'button', class: 'chip small', onclick: () => { ctx.when = new Date(Date.now() - m * 60000); input.value = toLocalInput(ctx.when); upd(); } }, l));
  upd();
  return h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'When'), label, h('div', { class: 'chips' }, chips),
    h('details', { class: 'custom-time' }, h('summary', {}, 'Pick another date/time'), input));
}

async function compressImage(file, max = 1600, quality = 0.8) {
  try {
    const bmp = await createImageBitmap(file);
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
    return blob || file;
  } catch { return file; }
}

async function photoSrc(p) {
  if (p.blob) { p.url = p.url || URL.createObjectURL(p.blob); return p.url; }
  if (pendingBlobs.has(p.path)) return URL.createObjectURL(pendingBlobs.get(p.path));
  try { return await Store.photoUrl(p.path); } catch { return null; }
}

function photoField(ctx) {
  const strip = h('div', { class: 'photos' });
  const draw = () => strip.replaceChildren(...ctx.photos.map((p, i) => {
    const img = h('img', { alt: 'photo' });
    photoSrc(p).then((u) => { if (u) img.src = u; });
    return h('div', { class: 'thumb' }, img,
      h('button', { type: 'button', class: 'x', 'aria-label': 'Remove photo', onclick: () => { ctx.photos.splice(i, 1); draw(); } }, '×'));
  }));
  const pick = (camera) => {
    const inp = h('input', { type: 'file', accept: 'image/*', capture: camera ? 'environment' : null, style: 'display:none',
      onchange: async (e) => {
        const f = e.target.files && e.target.files[0];
        inp.remove();
        if (!f) return;
        ctx.photos.push({ blob: await compressImage(f), path: null });
        draw();
      } });
    document.body.append(inp);
    inp.click();
  };
  draw();
  return h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'Photo ', h('span', { class: 'opt' }, '(optional)')),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn secondary', onclick: () => pick(true) }, '📷 Camera'),
      h('button', { type: 'button', class: 'btn secondary', onclick: () => pick(false) }, '🖼️ Gallery')),
    strip);
}

/* ============================ views: log form ============================ */

function openForm(type, existing) { go('form', { form: { type, existing: existing || null } }); }

function viewForm() {
  const { type, existing } = state.form;
  const def = TYPES[type];
  const vals = existing ? JSON.parse(JSON.stringify(existing.data || {})) : {};
  if (!existing) for (const f of def.fields) if (f.def) vals[f.k] = f.def();
  const ctx = {
    when: existing ? new Date(existing.occurred_at) : new Date(),
    photos: existing ? (existing.photo_paths || []).map((p) => ({ path: p, blob: pendingBlobs.get(p) || null })) : [],
  };
  const note = h('textarea', { class: 'input', placeholder: type === 'note' ? 'What happened?' : 'Anything else worth noting (optional)' }, existing && existing.note || '');

  const fieldsBox = h('div');
  const drawFields = () => fieldsBox.replaceChildren(...def.fields.map((f) => renderField(f, vals, type, (r) => {
    // picking a recent food copies its tags too
    if (r.data && r.data.tags && def.fields.some((x) => x.k === 'tags')) { vals.tags = [...r.data.tags]; drawFields(); }
  })));
  drawFields();

  const saveBtn = h('button', { class: 'btn', onclick: async () => {
    saveBtn.disabled = true;
    try {
      const id = existing ? existing.id : uuid();
      const day = dayKey(ctx.when);
      const newPhotos = [], paths = [];
      ctx.photos.forEach((p, i) => {
        if (p.blob && !p.path) p.path = `${day}/${id}-${Date.now()}-${i}.jpg`;
        if (p.blob) newPhotos.push({ path: p.path, blob: p.blob });
        paths.push(p.path);
      });
      const row = {
        id, type,
        occurred_at: ctx.when.toISOString(),
        data: clean(vals),
        note: note.value.trim() || null,
        photo_paths: paths,
        logged_by_name: existing ? existing.logged_by_name : state.name,
        updated_at: new Date().toISOString(),
        deleted_at: null,
      };
      if (existing && existing.logged_by_name !== state.name) row.edited_by_name = state.name;
      await saveEventRow(row, newPhotos);
      toast(existing ? 'Updated ✓' : `${def.label} saved ✓`);
      goHome();
    } catch (e) {
      console.error(e); toast('Could not save: ' + e.message, 'err'); saveBtn.disabled = false;
    }
  } }, existing ? 'Save changes' : 'Save');

  return h('div', { class: 'screen' },
    h('div', { class: 'formhead' },
      h('button', { class: 'iconbtn', 'aria-label': 'Back', onclick: goHome }, '‹'),
      h('h1', {}, `${def.icon} ${existing ? 'Edit ' : ''}${def.label}`)),
    timePicker(ctx),
    fieldsBox,
    def.photo ? photoField(ctx) : null,
    h('div', { class: 'field' }, h('div', { class: 'flabel' }, type === 'note' ? 'Note' : 'Note ', type === 'note' ? null : h('span', { class: 'opt' }, '(optional)')), note),
    existing ? h('button', { class: 'btn danger wide', onclick: async () => {
      if (!confirm('Delete this entry?')) return;
      await saveEventRow({ ...stripLocal(existing), deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() }, []);
      toast('Deleted'); goHome();
    } }, 'Delete entry') : null,
    h('div', { class: 'savebar' }, h('div', { class: 'inner' },
      h('button', { class: 'btn secondary', onclick: goHome }, 'Cancel'), saveBtn)));
}

function stripLocal(ev) {
  const r = { ...ev };
  delete r._pending; delete r.created_at; delete r.logged_by;
  return r;
}

async function saveEventRow(row, newPhotos) {
  // If an earlier version of this entry is still waiting to sync, keep its photos.
  const prev = await idb.get('outbox:event:' + row.id);
  const photos = [...newPhotos];
  if (prev) for (const p of prev.photos || []) {
    if (row.photo_paths.includes(p.path) && !photos.some((x) => x.path === p.path)) photos.push(p);
  }
  for (const p of photos) pendingBlobs.set(p.path, p.blob);
  await enqueue({ kind: 'event', id: row.id, row, photos, savedAt: Date.now() + Math.random() });
}

/* ============================ views: evening review ============================ */

function viewReview() {
  const day = state.reviewDay || state.day;
  const isCurrent = day === state.day;
  const existing = isCurrent ? state.daily : null;
  const vals = existing ? JSON.parse(JSON.stringify(existing.data || {})) : {};
  const notes = h('textarea', { class: 'input', placeholder: 'Anything else about today: how he seemed, what was different…' }, vals.notes || '');
  const gaps = isCurrent ? gapsFor(day, state.events, state.daily).filter((g) => g !== 'evening review') : [];
  const stools = isCurrent ? state.events.filter((e) => e.type === 'stool') : [];
  const drinkMl = isCurrent ? state.events.filter((e) => e.type === 'drink').reduce((s, e) => s + (DRINK_ML[e.data && e.data.amount] || 0), 0) : 0;
  const porridgeMilk = isCurrent && state.events.some((e) => e.type === 'food' && /porridge/i.test((e.data && e.data.what) || '')) ? ' (+ milk in porridge)' : '';

  const saveBtn = h('button', { class: 'btn', onclick: async () => {
    saveBtn.disabled = true;
    vals.notes = notes.value;
    if (state.phase && !vals.phase) vals.phase = state.phase;
    const row = { day, data: clean(vals), updated_by_name: state.name, updated_at: new Date().toISOString() };
    await enqueue({ kind: 'daily', id: day, row, savedAt: Date.now() + Math.random() });
    state.daily = row;
    toast('Review saved ✓');
    goHome();
  } }, 'Save review');

  return h('div', { class: 'screen' },
    h('div', { class: 'formhead' },
      h('button', { class: 'iconbtn', 'aria-label': 'Back', onclick: goHome }, '‹'),
      h('h1', {}, `🌙 Review: ${prettyDay(day)}`)),
    h('div', { class: 'card' },
      h('h2', {}, 'Quick check'),
      h('p', { class: 'muted' }, `${state.events.length} entries today · ${stools.length} poo${stools.length === 1 ? '' : 's'}` +
        (stools.length ? ` (types ${stools.map((s) => s.data.bristol || '?').join(', ')})` : '')),
      h('p', { class: 'muted' }, `Drinks logged: about ${drinkMl} ml${porridgeMilk}`),
      gaps.length ? h('div', { class: 'gaps' }, h('b', {}, 'Possibly missing'), gaps.join(' · '), h('div', {}, 'Go back and add anything you remember. Rough times are fine.')) : h('p', { class: 'muted' }, 'Nothing obviously missing 👍')),
    REVIEW_FIELDS.map((f) => renderField(f, vals, 'daily')),
    h('div', { class: 'field' }, h('div', { class: 'flabel' }, 'Notes ', h('span', { class: 'opt' }, '(optional)')), notes),
    h('div', { class: 'savebar' }, h('div', { class: 'inner' },
      h('button', { class: 'btn secondary', onclick: goHome }, 'Cancel'), saveBtn)));
}

/* ============================ views: summary ============================ */

function viewSummary() {
  const box = h('div', { class: 'sumwrap' }, h('p', { class: 'muted' }, 'Loading…'));
  (async () => {
    const today = dayKey(new Date()), first = addDays(today, -13);
    try {
      const [rows, dailies, pending] = await Promise.all([
        Store.listRange(dayStart(first), dayStart(addDays(today, 1))), Store.dailyRange(first, today), pendingItems()]);
      const evs = mergePending(rows, pending, dayStart(first), dayStart(addDays(today, 1)));
      const dmap = new Map(dailies.map((d) => [d.day, d]));
      const trs = [];
      for (let k = today; k >= first; k = addDays(k, -1)) {
        const de = evs.filter((e) => dayKey(new Date(e.occurred_at)) === k);
        const st = de.filter((e) => e.type === 'stool');
        const loose = st.filter((e) => e.data.bristol >= 6).length;
        const gassy = st.filter((e) => e.data.gas === 'Lots' || e.data.gas === '10+').length;
        const bro = de.filter((e) => e.type === 'sibling').map((e) => ((e.data.consistency || '?')[0]));
        const beh = de.filter((e) => e.type === 'behaviour' && !(e.data.tags || []).every((t) => t === 'Happy/settled')).length;
        const tum = de.filter((e) => e.type === 'tummy').map((e) => e.data.score);
        const dl = dmap.get(k);
        trs.push(h('tr', {},
          h('td', { style: 'white-space:nowrap' }, `${WEEKDAYS[dayStart(k).getDay()]} ${dayStart(k).getDate()}`),
          h('td', {}, st.length || '–'),
          h('td', {}, st.map((s) => s.data.bristol || '?').join(',') || '–'),
          h('td', {}, loose || '–'),
          h('td', {}, gassy || '–'),
          h('td', {}, beh || '–'),
          h('td', {}, tum.length ? (tum.reduce((a, b) => a + b, 0) / tum.length).toFixed(1) : '–'),
          h('td', {}, bro.join(',') || '–'),
          h('td', {}, dl && dl.data && dl.data.complete ? (dl.data.complete === 'Everything logged' ? '✓' : '~') : '–')));
      }
      box.replaceChildren(h('table', { class: 'sum' },
        h('thead', {}, h('tr', {}, ['Day', 'Poos', 'Types', 'Loose (6–7)', 'Very gassy', 'Behaviour', 'Tummy', 'Brother', 'Review'].map((t) => h('th', {}, t)))),
        h('tbody', {}, trs)));
    } catch (e) {
      box.replaceChildren(h('p', { class: 'err' }, 'Could not load: ' + e.message));
    }
  })();
  return h('div', { class: 'screen' },
    h('div', { class: 'formhead' },
      h('button', { class: 'iconbtn', 'aria-label': 'Back', onclick: goHome }, '‹'),
      h('h1', {}, '📊 Last 14 days')),
    h('div', { class: 'card' }, box,
      h('p', { class: 'muted' }, 'Very gassy = "10+" (or "Lots" before 18 Dec). Behaviour = entries other than "happy/settled". Tummy = average of his face ratings (5 great … 1 very sore). Brother: N normal, L loose, H hard. Review: ✓ complete, ~ partly.')));
}

/* ============================ views: settings & export ============================ */

function viewSettings() {
  const nameInp = h('input', { class: 'input', value: state.name });
  const bg = h('textarea', { class: 'input', rows: 8, placeholder: 'Age, history, test results, treatments, what the doctor said, what you want to find out…' });
  Store.getSetting('background').then((v) => { if (!bg.value) bg.value = v || ''; }).catch(() => {});
  const withPhotos = h('input', { type: 'checkbox', checked: true, id: 'wp' });
  const progress = h('p', { class: 'muted' });
  const exportBtn = h('button', { class: 'btn wide', onclick: async () => {
    exportBtn.disabled = true;
    try { await exportPack(withPhotos.checked, (m) => { progress.textContent = m; }); }
    catch (e) { console.error(e); progress.textContent = 'Export failed: ' + e.message; }
    exportBtn.disabled = false;
  } }, '⬇️ Download data pack (.zip)');
  const syncInfo = h('p', { class: 'muted' });
  (async () => {
    const n = (await idb.keys()).filter((k) => String(k).startsWith('outbox:')).length;
    syncInfo.textContent = n ? `${n} item(s) waiting to sync.${syncError ? ' Last error: ' + syncError : ''}` : 'Everything on this phone is synced.';
  })();

  return h('div', { class: 'screen' },
    h('div', { class: 'formhead' },
      h('button', { class: 'iconbtn', 'aria-label': 'Back', onclick: goHome }, '‹'),
      h('h1', {}, '⚙️ Settings & export')),
    h('div', { class: 'card stack' },
      h('h2', {}, 'Export for AI analysis'),
      h('p', { class: 'muted' }, 'A zip with every entry (CSV + JSON), the evening reviews, the background notes below, a guide for the AI, and (optionally) the photos.'),
      h('label', { class: 'row', for: 'wp', style: 'align-items:center' }, withPhotos, ' Include photos'),
      exportBtn, progress),
    phaseCard(),
    kgCard(),
    h('div', { class: 'card stack' },
      h('h2', {}, 'Background for the AI'),
      h('p', { class: 'muted' }, 'Shared between both phones and included in the export.'),
      bg,
      h('button', { class: 'btn secondary', onclick: async () => {
        await saveSetting('background', bg.value);
        state.bgMissing = !bg.value.trim();
        toast('Saved ✓');
      } }, 'Save background')),
    h('div', { class: 'card stack' },
      h('h2', {}, 'This phone'),
      h('div', { class: 'flabel' }, 'Your name'), nameInp,
      h('button', { class: 'btn secondary', onclick: () => {
        const n = nameInp.value.trim(); if (!n) return;
        state.name = n; localStorage.setItem('gutlog_name', n); toast('Saved ✓');
      } }, 'Save name'),
      syncInfo,
      h('button', { class: 'btn secondary', onclick: () => { flush(); toast('Syncing…'); } }, 'Sync now'),
      DEMO ? null : h('p', { class: 'muted' }, 'Signed in as ' + (state.user && state.user.email)),
      DEMO ? null : h('button', { class: 'btn danger', onclick: async () => {
        if (!confirm('Sign out on this phone? Anything not yet synced stays saved here.')) return;
        await sb.auth.signOut();
      } }, 'Sign out')));
}

function phaseCard() {
  const vals = { phase: PHASES.includes(state.phase) ? state.phase : (state.phase ? 'Other' : undefined) };
  const detail = h('input', { class: 'input', placeholder: 'Details (optional), e.g. banana instead of raisins',
    value: state.phase && !PHASES.includes(state.phase) ? state.phase : '' });
  return h('div', { class: 'card stack' },
    h('h2', {}, '🧭 Experiment phase'),
    h('p', { class: 'muted' }, 'Change this on the day you start a new phase. It is timestamped in the log, so the AI can compare periods. Both phones see it.'),
    h('p', {}, 'Current: ', h('b', {}, state.phase || 'not set')),
    chipsOne({ k: 'phase', options: PHASES }, vals),
    detail,
    h('button', { class: 'btn', onclick: async () => {
      const name = vals.phase === 'Other' ? detail.value.trim() : vals.phase;
      if (!name) { toast('Pick a phase first', 'err'); return; }
      const extra = vals.phase === 'Other' ? '' : detail.value.trim();
      state.phase = name; localStorage.setItem('gutlog_phase', name);
      await saveSetting('phase', name);
      const now = new Date();
      await saveEventRow({ id: uuid(), type: 'phase', occurred_at: now.toISOString(), data: { phase: name }, note: extra || null,
        photo_paths: [], logged_by_name: state.name, updated_at: now.toISOString(), deleted_at: null }, []);
      toast('Phase started ✓');
      goHome();
    } }, 'Start this phase now'));
}

function kgCard() {
  const opts = [['weekdays', '🏫 Kindergarten Mon–Fri'], ['holiday', '🎄 Holiday (all days at home)']];
  const btns = opts.map(([v, l]) => h('button', { type: 'button', class: 'chip' + (kgMode() === v ? ' on' : ''), onclick: async () => {
    state.kgMode = v; localStorage.setItem('gutlog_kg', v);
    btns.forEach((b, i) => b.classList.toggle('on', opts[i][0] === v));
    await saveSetting('kg_mode', v);
    toast('Saved ✓');
  } }, l));
  return h('div', { class: 'card stack' },
    h('h2', {}, 'Kindergarten or holiday?'),
    h('p', { class: 'muted' }, 'On kindergarten weekdays, "Where" is left blank for daytime meals so you have to choose. In holiday mode it defaults to Home.'),
    h('div', { class: 'chips' }, btns));
}

/* ============================ export ============================ */

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const toCSV = (header, rows) => [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
const fmtVal = (v) => Array.isArray(v) ? v.join('; ') : v === true ? 'yes' : v == null ? '' : String(v);
const photoName = (p) => p.replace(/\//g, '_');

async function exportPack(includePhotos, progress) {
  if (!window.JSZip) throw new Error('Zip library did not load. Check your connection.');
  progress('Syncing this phone first…');
  await flush();
  progress('Fetching all entries…');
  const [allEv, daily, background] = await Promise.all([Store.allEvents(), Store.allDaily(), Store.getSetting('background')]);
  const evs = allEv.filter((e) => !e.deleted_at).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));

  const dataKeys = [...new Set(evs.flatMap((e) => Object.keys(e.data || {})))].sort();
  const evHeader = ['id', 'datetime_local', 'date', 'time', 'weekday', 'type', 'logged_by', 'edited_by', ...dataKeys.map((k) => 'data_' + k), 'note', 'photos'];
  const evRows = evs.map((e) => {
    const d = new Date(e.occurred_at);
    return [e.id, isoLocal(d), dayKey(d), fmtTime(d), WEEKDAYS[d.getDay()], e.type, e.logged_by_name || '', e.edited_by_name || '',
      ...dataKeys.map((k) => fmtVal(e.data && e.data[k])), e.note || '', (e.photo_paths || []).map((p) => 'photos/' + photoName(p)).join('; ')];
  });
  const dKeys = [...new Set(daily.flatMap((d) => Object.keys(d.data || {})))].sort();
  const dHeader = ['date', 'weekday', ...dKeys, 'updated_by'];
  const dRows = daily.map((d) => [d.day, WEEKDAYS[dayStart(d.day).getDay()], ...dKeys.map((k) => fmtVal(d.data && d.data[k])), d.updated_by_name || '']);

  const zip = new window.JSZip();
  zip.file('events.csv', toCSV(evHeader, evRows));
  zip.file('events.json', JSON.stringify(evs.map((e) => ({
    id: e.id, datetime_local: isoLocal(new Date(e.occurred_at)), type: e.type, data: e.data, note: e.note || undefined,
    photos: (e.photo_paths || []).map((p) => 'photos/' + photoName(p)), logged_by: e.logged_by_name, edited_by: e.edited_by_name || undefined,
  })), null, 2));
  zip.file('daily_reviews.csv', toCSV(dHeader, dRows));
  zip.file('daily_reviews.json', JSON.stringify(daily.map((d) => ({ date: d.day, ...d.data })), null, 2));
  zip.file('README_FOR_AI.md', aiReadme(evs, daily, background));

  if (includePhotos) {
    const paths = evs.flatMap((e) => e.photo_paths || []);
    let i = 0, failed = 0;
    for (const p of paths) {
      progress(`Adding photos ${++i}/${paths.length}…`);
      try { const b = await Store.photoBlob(p); if (b) zip.file('photos/' + photoName(p), b); else failed++; } catch { failed++; }
    }
    if (failed) zip.file('photos/MISSING.txt', `${failed} photo(s) could not be downloaded.`);
  }
  progress('Building zip…');
  const blob = await zip.generateAsync({ type: 'blob' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `gut-log-${dayKey(new Date())}.zip` });
  document.body.append(a); a.click(); a.remove();
  progress(`Done: ${evs.length} entries, ${daily.length} daily reviews.`);
}

function aiReadme(evs, daily, background) {
  const counts = {};
  evs.forEach((e) => { counts[e.type] = (counts[e.type] || 0) + 1; });
  const first = evs[0] ? dayKey(new Date(evs[0].occurred_at)) : '–';
  const last = evs.length ? dayKey(new Date(evs[evs.length - 1].occurred_at)) : '–';
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `# Gut Log: data pack

Exported ${isoLocal(new Date())} (time zone ${tz}). Covers ${first} to ${last}.
${evs.length} entries: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}. ${daily.length} evening reviews.

## Background (written by the parents)

${background ? background : '(none provided)'}

## What we want from you

Find patterns that could explain his loose, gassy stools and say how confident you are in each.
In particular:

1. **Food → stool lag.** For each stool (especially Bristol 6–7 or "gas: Lots"), look at what was eaten 2–48 hours before.
   Compare foods/tags that precede loose stools with those that precede normal ones (Bristol 3–5). Use any timing
   clues from earlier food tests mentioned in the background above.
2. **Behaviour ↔ stools (cause or effect?).** Compare behaviour entries and tummy ratings in the 0–6 hours *before* and
   *after* loose stools vs. normal stools, and vs. the child's baseline. The "before" field on each stool is the parents'
   impression of the hour before.
3. **Sleep.** Does a short or disturbed night predict next-day stool type or behaviour (or follow a bad stool day)?
4. **Food tests** (type = challenge) are deliberate single-food tests. Treat them as the strongest evidence.
5. **Confounders** from the daily reviews (visitors, parties, sweets, illness, travel, late nights).
6. **Experiment phases** (type = phase): each marks the moment a new phase began (e.g. a food removed or reintroduced).
   Compare stool type, gas and behaviour between phases, allowing 1–2 days for changes to take effect.
7. **Brother comparison** (type = sibling): a younger brother eating essentially the same food. Loose stools in both
   on the same days point to something shared (food, hygiene, a bug); loose stools only in this child point to him.
8. **Kindergarten vs home days** (daily review context "Kindergarten day", food where = Kindergarten): routine,
   early waking and kindergarten lunches differ from home days.
9. Time-of-day patterns, frequency trends over the period, and anything else that stands out.

Please be explicit about sample sizes, alternative explanations and what further logging or food tests would best
confirm or rule out each hypothesis. Don't diagnose; frame findings as things to discuss with his doctor.

## Files

- \`events.csv\` / \`events.json\`: one row per logged event. Times are local, with UTC offset.
  Columns \`data_*\` depend on the type (see below). Empty = not recorded (not the same as "no").
- \`daily_reviews.csv\` / \`.json\`: one evening review per day.
- \`photos/\`: meal and stool photos referenced in the \`photos\` column.

## Event types and fields

- **food**: meal, what (free text), tags (contains…), eaten (All/Most/Half/A little/None), where.
- **drink**: what, amount.
- **stool**: bristol (1–7: 1 separate hard lumps, 2 lumpy sausage, 3 cracked sausage, 4 smooth soft sausage,
  5 soft blobs, 6 mushy/ragged, 7 watery), gas (gas while passing: a rough count None / 1–3 / 4–9 / 10+; entries
  before 18 Dec 2026 used the vaguer None/Some/Lots), urgency, amount, colour, smell, features (e.g. splattery,
  red/sore bottom after, undigested food), blood (yes if seen), before (how he was in the hour before).
- **sibling**: the younger brother's stool: consistency (Hard / Normal / Loose), gas.
- **phase**: start of a new experiment phase: phase name, note = details.
- **symptom**: gas/tummy episodes not tied to a stool: kinds, severity, doing.
- **behaviour**: tags, intensity, trigger.
- **tummy**: the child's own rating, score 5 = great … 1 = very sore.
- **sleep**: kind (Fell asleep / Woke up (morning) / Night waking / Nap start / Nap end), quality.
- **meds**: what, dose.
- **challenge**: a deliberate food test: what, amount, tags.
- **weight**: kg, clothes.
- **note**: free text.

Daily review fields: mood_am / mood_pm (1–5), energy, activity, fluids, context (unusual things that day), illness,
complete (how complete the parents think that day's log is; down-weight days marked incomplete), notes,
phase (the experiment phase that day).
Drinks: amounts are rough (Sips ≈ 20 ml). Milk in porridge is recorded with the food, not as a drink.

Parents log nearly every stool. A day with no stool entry and a review marked "Everything logged" means no stool that day.
`;
}

/* ============================ boot ============================ */

function boot() {
  if (!state.user) { state.view = 'login'; render(); return; }
  if (!state.name) { state.view = 'name'; render(); return; }
  state.view = 'home';
  history.replaceState({ v: 'home' }, '');
  render();
  refreshDay();
  flush();
  subscribeRealtime();
  loadSharedSettings();
}

async function start() {
  history.replaceState({ v: 'home' }, '');
  if (DEMO) {
    state.user = { email: 'demo' };
  } else {
    const { data } = await sb.auth.getSession();
    state.user = data.session ? data.session.user : null;
    sb.auth.onAuthStateChange((_evt, session) => {
      const u = session ? session.user : null;
      const changed = !!u !== !!state.user;
      state.user = u;
      if (changed) boot();
    });
  }
  boot();
}

window.addEventListener('online', () => { flush(); updateSyncBadge(); });
window.addEventListener('offline', updateSyncBadge);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.user) return;
  const today = dayKey(new Date());
  if (state.todayAtLoad !== today && state.day === state.todayAtLoad) state.day = today;
  state.todayAtLoad = today;
  flush();
  if (state.view === 'home') refreshDay();
});
setInterval(flush, 30000);

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

start();
