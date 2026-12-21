/* Scent Shelf: on-device replacements for the claude.ai page APIs.
   db     -> IndexedDB (seeded from data/*.json on first launch)
   sample -> Anthropic Messages API with the owner's own key (stored on this device only)
   assets -> photos kept on device as compressed data URLs */
(function () {
  'use strict';
  const DB_NAME = 'scentshelf', STORE = 'docs';
  const MODELS = { default: 'claude-sonnet-5-5', quick: 'claude-haiku-5-5' };
  const KEY_LS = 'anthropicKey';

  /* ---------- storage ---------- */
  const mem = new Map(); // "coll/id" -> {c,id,data}
  const listeners = new Set();
  let idb, readyResolve;
  const ready = new Promise(r => (readyResolve = r));

  function openIDB() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  function tx(mode, fn) {
    return new Promise((res, rej) => {
      const t = idb.transaction(STORE, mode);
      const s = t.objectStore(STORE);
      fn(s);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  const k = (c, id) => c + '/' + id;
  const clone = o => JSON.parse(JSON.stringify(o));

  async function loadAll() {
    await new Promise((res, rej) => {
      const t = idb.transaction(STORE, 'readonly');
      const q = t.objectStore(STORE).openCursor();
      q.onsuccess = () => {
        const cur = q.result;
        if (cur) { mem.set(cur.key, cur.value); cur.continue(); } else res();
      };
      q.onerror = () => rej(q.error);
    });
  }
  async function putMany(rows) {
    await tx('readwrite', s => rows.forEach(r => s.put(r, k(r.c, r.id))));
    rows.forEach(r => mem.set(k(r.c, r.id), r));
  }
  const DEFAULT_BOTTLE_PHOTOS = {"al-safwah-oil":"bottles/al-safwah-oil.png","amber-oud":"bottles/amber-oud.png","amber-oud-aqua-dubai":"bottles/amber-oud-aqua-dubai.png","amber-oud-dubai-night":"bottles/amber-oud-dubai-night.png","artisan-pure":"bottles/artisan-pure.png","bad-boy":"bottles/bad-boy.png","club-de-nuit-intense-overdose":"bottles/club-de-nuit-intense-overdose.png","club-de-nuit-sillage":"bottles/club-de-nuit-sillage.png","detour-noir":"bottles/detour-noir.png","hawas-nautilus":"bottles/hawas-nautilus.png","hayaati":"bottles/hayaati.png","island":"bottles/island.png","lion":"bottles/lion.png","liquid-brun-limited":"bottles/liquid-brun-limited.png","maahir-honor":"bottles/maahir-honor.png","maison-blanc":"bottles/maison-blanc.png","maison-bleu":"bottles/maison-bleu.png","midnight-desert":"bottles/midnight-desert.png","nitro-gold":"bottles/nitro-gold.png","nitro-pour-homme":"bottles/nitro-pour-homme.png","nitro-red":"bottles/nitro-red.png","platinum-edition":"bottles/platinum-edition.png","prodigy":"bottles/prodigy.png","ra-ed-absolu":"bottles/ra-ed-absolu.png","spicebomb":"bottles/spicebomb.png","touch-for-men":"bottles/touch-for-men.png","vulcan-red-eyes":"bottles/vulcan-red-eyes.png"};
  async function backfillBottlePhotos() {
    const updates = [];
    for (const r of mem.values()) {
      if (r.c !== 'bottles' || !r.data) continue;
      if (r.data.img || r.data.photo) continue;
      const def = DEFAULT_BOTTLE_PHOTOS[r.id];
      if (def) {
        const next = { ...r.data, img: def };
        updates.push({ c: r.c, id: r.id, data: next });
      }
    }
    if (updates.length) await putMany(updates);
  }

  async function seedIfEmpty() {
    if (mem.size || localStorage.getItem('seeded')) return;
    const rows = [];
    for (const c of ['bottles', 'pairs', 'profile']) {
      try {
        const res = await fetch('data/' + c + '.json', { cache: 'no-store' });
        if (!res.ok) continue;
        const obj = await res.json();
        for (const [id, data] of Object.entries(obj)) rows.push({ c, id, data });
      } catch (e) { /* no seed file: start empty */ }
    }
    if (rows.length) await putMany(rows);
    localStorage.setItem('seeded', '1');
  }
  function notify() { listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); }

  const docSnap = (c, id) => {
    const r = mem.get(k(c, id));
    return { id, exists: !!r, data: () => (r ? clone(r.data) : undefined) };
  };
  const collSnap = c => {
    const docs = [];
    for (const r of mem.values()) if (r.c === c) docs.push({ id: r.id, exists: true, data: () => clone(r.data) });
    return { docs, size: docs.length, empty: !docs.length };
  };
  function watch(fn) {
    const run = () => fn();
    listeners.add(run);
    ready.then(() => setTimeout(run, 0));
    return () => listeners.delete(run);
  }
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  const db = {
    collection(c) {
      return {
        async add(d) { await ready; const id = newId(); await putMany([{ c, id, data: clone(d) }]); notify(); return { id }; },
        onSnapshot(cb) { return watch(() => cb(collSnap(c))); },
        async get() { await ready; return collSnap(c); },
        doc(id) {
          return {
            id,
            async get() { await ready; return docSnap(c, id); },
            async set(d, opt) {
              await ready;
              const cur = mem.get(k(c, id));
              const data = opt && opt.merge && cur ? { ...cur.data, ...clone(d) } : clone(d);
              await putMany([{ c, id, data }]); notify();
            },
            async update(p) {
              await ready;
              const cur = mem.get(k(c, id));
              if (!cur) throw new Error('No such item: ' + id);
              await putMany([{ c, id, data: { ...cur.data, ...clone(p) } }]); notify();
            },
            async delete() {
              await ready;
              await tx('readwrite', s => s.delete(k(c, id)));
              mem.delete(k(c, id)); notify();
            },
            onSnapshot(cb) { return watch(() => cb(docSnap(c, id))); }
          };
        }
      };
    }
  };

  /* ---------- backup ---------- */
  function exportData() {
    const out = { app: 'scent-shelf', version: 1, exported: new Date().toISOString(), collections: {} };
    for (const r of mem.values()) (out.collections[r.c] = out.collections[r.c] || {})[r.id] = r.data;
    return out;
  }
  async function importData(obj) {
    await ready;
    const cols = obj && obj.collections;
    if (!cols || typeof cols !== 'object') throw new Error('That file is not a Scent Shelf backup.');
    const rows = [];
    for (const [c, docs] of Object.entries(cols)) for (const [id, data] of Object.entries(docs || {})) rows.push({ c, id, data });
    if (!rows.length) throw new Error('The backup is empty.');
    await tx('readwrite', s => s.clear());
    mem.clear();
    await putMany(rows);
    await backfillBottlePhotos();
    notify();
    return rows.length;
  }

  /* ---------- images ---------- */
  function fileToImage(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); res(img); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not read that photo.')); };
      img.src = url;
    });
  }
  async function shrink(file, max, q) {
    const img = await fileToImage(file);
    const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.naturalWidth * s); cv.height = Math.round(img.naturalHeight * s);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/jpeg', q);
  }
  const assets = { async upload(file) { return { url: await shrink(file, 900, 0.82) }; } };

  /* ---------- Claude ---------- */
  const getKey = () => { try { return localStorage.getItem(KEY_LS) || ''; } catch (e) { return ''; } };
  function needKey() {
    const err = new Error('Add your Anthropic API key in Settings first.');
    err.code = 'no_key';
    if (confirm('Lookups need your Anthropic API key. Open Settings to add it?')) location.hash = '#settings';
    return err;
  }
  function client() {
    if (!window.Anthropic) throw new Error('The Claude library did not load.');
    return new window.Anthropic({ apiKey: getKey(), dangerouslyAllowBrowser: true, maxRetries: 2 });
  }
  function parseJSON(text) {
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const cands = [];
    if (fence) cands.push(fence[1]);
    const a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a >= 0 && b > a) cands.push(text.slice(a, b + 1));
    for (const c of cands) { try { return JSON.parse(c); } catch (e) { /* try next */ } }
    throw new Error('The answer was not readable JSON.');
  }
  async function ask(prompt, opts = {}) {
    if (!getKey()) throw needKey();
    const tier = opts.modelTier === 'quick' ? 'quick' : 'default';
    const model = MODELS[tier];
    const content = [];
    for (const f of opts.images || []) {
      const url = await shrink(f, 1568, 0.85);
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: url.split(',')[1] } });
    }
    content.push({ type: 'text', text: prompt });
    const messages = [{ role: 'user', content }];
    const params = {
      model,
      max_tokens: 16000,
      system: 'You research fragrances for a personal collection app. Use web search when it is available and only state facts a source supports. Reply with only the JSON object requested, no other text.',
      output_config: { effort: tier === 'quick' ? 'low' : 'medium' },
      messages
    };
    if (opts.webSearch) params.tools = [{ type: 'web_search_20260318', name: 'web_search', max_uses: 6 }];
    const c = client();
    let msg;
    for (let i = 0; i < 6; i++) {
      msg = model === MODELS.default
        ? await c.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
        : await c.messages.create(params);
      if (msg.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: msg.content }); continue; }
      break;
    }
    if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request.');
    const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    return text;
  }
  const sample = {
    async json(prompt, opts) { return parseJSON(await ask(prompt, opts)); },
    async text(prompt, opts) { return ask(prompt, opts); },
    async limits() { return { images: true, webSearch: true }; }
  };
  async function testKey(key) {
    const c = new window.Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 0 });
    const m = await c.messages.create({ model: MODELS.quick, max_tokens: 50, messages: [{ role: 'user', content: 'Reply with the word ok.' }] });
    return m.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  }

  /* ---------- weather (Open-Meteo, no key) ---------- */
  const ST = 'AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming'
    .split(',').reduce((m, s) => { m[s.slice(0, 2)] = s.slice(3); return m; }, {});
  const WMO = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 95: 'Thunderstorms', 96: 'Thunderstorms with hail', 99: 'Thunderstorms with hail' };
  async function weather(place) {
    const [name, qual = ''] = place.split(',').map(s => s.trim());
    const want = (ST[qual.toUpperCase()] || qual).toLowerCase();
    const g = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?count=10&name=' + encodeURIComponent(name))).json();
    const res = (g.results || []);
    const hit = (want && res.find(r => [r.admin1, r.country, r.country_code].some(x => String(x || '').toLowerCase() === want))) || res[0];
    if (!hit) throw new Error('Place not found');
    const f = await (await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${hit.latitude}&longitude=${hit.longitude}&daily=temperature_2m_max,weather_code&temperature_unit=fahrenheit&timezone=auto&forecast_days=1`)).json();
    const high = f.daily && f.daily.temperature_2m_max && f.daily.temperature_2m_max[0];
    if (typeof high !== 'number') throw new Error('No forecast');
    return { high, summary: WMO[f.daily.weather_code[0]] || '', place: hit.name + (hit.admin1 ? ', ' + hit.admin1 : '') };
  }

  /* ---------- boot ---------- */
  (async () => {
    try {
      idb = await openIDB();
      await loadAll();
      await seedIfEmpty();
      await backfillBottlePhotos();
    } catch (e) { console.error('Storage failed', e); }
    readyResolve();
  })();

  window.claude = {
    use: async name => (name === 'db' ? (await ready, db) : name === 'sample' ? sample : name === 'assets' ? assets : null)
  };
  window.scentShelf = { exportData, importData, testKey, weather, getKey, setKey: v => localStorage.setItem(KEY_LS, v), clearKey: () => localStorage.removeItem(KEY_LS) };
})();
