/*
 * openmct-plugin.js — snow-hokkaido instruments for Open MCT.
 *
 * Structure follows dwg7/cafebabe's Open MCT notes and tabularmaps/do:
 *   objects.addProvider + composition.addProvider + objectViews.addProvider only;
 *   no Telemetry API, no Plot, no Display Layout. Each view fetches static JSON itself.
 *
 * Tree:  root (snow.instrument, kind 'root')
 *          ├─ maplibre            MapLibre map: per-date raster PMTiles (last known / observed) under the basemap's line work
 *          ├─ tabular:snow_rate   tabularmaps cells coloured by a series
 *          ├─ tabular:cloud_rate
 *          ├─ tabular:visible_rate
 *          ├─ tabular:scan_rate
 *          ├─ tabular:snow_rate_last
 *          ├─ tabular:freshness
 *          └─ about               text page: the algorithm explanation (about-algorithm.html)
 *
 * Data (all under dataUrl): stage1.json, view/dates.json + view/{obs,state}-<date>.pmtiles,
 *   series/<key>.json ({label, unit, asOf, min, max, values:{code:number}, notes:{code:string}}),
 *   layout-v08.json, municipalities.json, sapporo-wards.json (tabularmaps/do).
 */
window.SnowHokkaidoPlugin = function SnowHokkaidoPlugin(options) {
  'use strict';
  const NS = 'snow';
  const dataUrl = (options && options.dataUrl) || './data/';
  // Where the per-date raster PMTiles and view/dates.json live. The published copy is on Source Cooperative; the local
  // copy under dataUrl is the fallback. Override with ?viewbase=<url ending in /> (e.g. ./data/view/ for local work).
  const viewBases = (() => {
    const q = new URLSearchParams(location.search).get('viewbase');
    return [q || (options && options.viewUrl), dataUrl + 'view/'].filter(Boolean);
  })();
  // Basemap: bvmap-starlight (GSI optimized vector tiles), served by stars.optgeo.org (CORS allowed).
  const STYLE_URL = (options && options.styleUrl) || 'https://stars.optgeo.org/style/bvmap-starlight.json';
  const TABULAR = [
    { key: 'snow_rate', name: '積雪率 (当日)' },
    { key: 'cloud_rate', name: '雲の割合' },
    { key: 'visible_rate', name: '見えた割合' },
    { key: 'scan_rate', name: '撮影できた割合' },
    { key: 'snow_rate_last', name: '積雪率 (累積)' },
    { key: 'freshness', name: '情報の新しさ' }
  ];

  const fetchJson = (p) => fetch(dataUrl + p, { cache: 'no-store' }).then((r) => {
    if (!r.ok) throw new Error(p + ' ' + r.status);
    return r.json();
  });
  // The files that change every day (stage1.json, series/*.json) are published next to view/ on Source Cooperative, so a
  // daily run needs no commit; the copies under dataUrl are the fallback (and what ?viewbase=./data/view/ reads).
  const fetchDaily = (p) => {
    const bases = viewBases.map((b) => b.replace(/view\/$/, ''));
    const tryBase = (i) => fetch(new URL(bases[i] + p, document.baseURI).href, { cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error(p + ': ' + r.status); return r.json(); })
      .catch((err) => { if (i + 1 < bases.length) return tryBase(i + 1); throw err; });
    return tryBase(0);
  };
  let layoutPromise = null;
  const loadLayout = () => layoutPromise || (layoutPromise = Promise.all([
    fetchJson('layout-v08.json'), fetchJson('municipalities.json'), fetchJson('sapporo-wards.json')
  ]).then(([layout, municipalities, wards]) => ({ layout, municipalities, wards })));

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  const ATTRIBUTION = 'Contains modified Copernicus Sentinel data 2026 / 「国土数値情報(行政区域データ)」(国土交通省)をもとに作成(国が作成したものではありません) / 背景地図: 国土地理院最適化ベクトルタイルをもとにしたスタイル(bvmap-starlight) / データ: CC BY 4.0';

  function rootView(host) {
    host.appendChild(el('h2', 'sh-h', '北海道の積雪'));
    host.appendChild(el('p', 'sh-p', '北海道の積雪を、雲で見えなかったことも含めて記録する台帳の計器盤。左のツリーから計器を選んでください。'));
    host.appendChild(el('p', 'sh-p sh-muted', ATTRIBUTION));
    host.appendChild(el('p', 'sh-p', '2024-08から毎日、新しい撮影を取り込んでいます。その日の撮影に写らなかった市町村や、雲で見えなかった市町村は、当日の計器では「無データ」です(累積と地図の計器は、最後に見えた状態を使います)。地図の計器は、セルの色の上に、背景地図の線画(海岸・川・道路・行政界)と地名を重ねて表示します。'));
    fetchDaily('stage1.json').then((m) => {
      host.appendChild(el('p', 'sh-p sh-muted', '観測: ' + m.asOf + ' / ' + m.scene + ' / ' + m.algo_version + ' (暫定の判定規則)'));
    }).catch(() => {});
  }

  function initialView() {
    const q = new URLSearchParams(location.search);
    const c = (q.get('center') || '').split(',').map(Number);
    const z = Number(q.get('zoom'));
    return c.length === 2 && c.every(Number.isFinite) && Number.isFinite(z) && q.get('zoom') ? { center: c, zoom: z } : null;
  }

  function ensurePmtiles() {
    if (!window.__pmtilesProtocol) {
      window.__pmtilesProtocol = new pmtiles.Protocol();
      maplibregl.addProtocol('pmtiles', window.__pmtilesProtocol.tile);
    }
  }

  // Try each base in turn (remote first, then the local copy); remember which one answered.
  function loadViewIndex() {
    const tryBase = (i) => fetch(new URL(viewBases[i] + 'dates.json', document.baseURI).href, { cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((j) => Object.assign(j, { base: viewBases[i] }))
      .catch((err) => { if (i + 1 < viewBases.length) return tryBase(i + 1); throw err; });
    return tryBase(0);
  }

  const AGE_LABELS = ['〜1', '2–3', '4–7', '8–14', '15〜'];  // days since the cell was last seen clear (bucket edges: pixel.AGE_BUCKETS)

  function mapView(host, state) {
    // blocked (SRI mismatch) or unreachable MapLibre: say so instead of leaving the view blank
    if (!window.maplibregl) { host.appendChild(el('p', 'sh-p', '地図ライブラリの読み込みに失敗しました。再読み込みしてください。')); return; }
    ensurePmtiles();
    const wrap = el('div', 'sh-map');
    host.appendChild(wrap);
    Promise.all([fetchDaily('stage1.json'), loadViewIndex()]).then(([meta, view]) => {
      if (state.disposed) return;
      const map = state.map = new maplibregl.Map({
        container: wrap,
        style: STYLE_URL,
        // ?center=lon,lat&zoom=z opens at that view (for links); otherwise fit all of Hokkaido
        ...(initialView() || { bounds: [[view.bbox[0], view.bbox[1]], [view.bbox[2], view.bbox[3]]], fitBoundsOptions: { padding: 20 } }),
        maxZoom: 17
      });
      // zoom buttons plus a compass: it follows bearing and pitch, and a click returns the map to north-up and flat
      map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'top-right');

      // View state: which display layer (mode) and which date. "state" = last known state with age; "obs" = observed that day.
      const mode = { value: view.state.length ? 'state' : 'obs', index: 0 };
      const dates = () => view[mode.value];
      mode.index = dates().length - 1;
      let rasterBefore;

      // The raster goes under the basemap's water fill and every line layer (coast, rivers, boundaries, roads), so line
      // work and labels stay on top; the basemap already draws prefecture / subprefecture / municipality boundaries for
      // the whole region. 'nearest' keeps cell edges crisp; it rendered black for an image source in the embedded
      // browser (cause unconfirmed), so check other browsers too.
      // Double buffering: the next dates' rasters are added at raster-opacity 0.001 (loaded, practically not drawn: MapLibre
      // loads no tiles at 0) and shown only after their tiles have loaded, fading in over the old one. `pre` holds the
      // prefetched buffers by key. (Partial opacity is fine for these PMTiles raster layers: 0.5 was drawn lighter, not
      // black, in the embedded browser; the black rendering seen earlier was with an image source.)
      const HIDDEN = 0.001;  // MapLibre loads no tiles for a raster layer at opacity 0, so "hidden" is practically transparent instead
      let seq = 0, token = 0, cur = null;
      // "Loading" cue: while a requested date is not on screen yet, the map is dimmed (after 200 ms, so quick loads do not
      // flash), so the raster that is still shown is not taken for the requested date.
      const loadingEl = el('div', 'sh-loading');
      const loadingText = el('span', 'sh-loading-t', '');
      loadingEl.appendChild(loadingText);
      wrap.appendChild(loadingEl);
      let loadTimer = null;
      function loadingOn(label) {
        clearTimeout(loadTimer);
        loadTimer = setTimeout(() => { loadingText.textContent = '読み込み中 ' + label; loadingEl.classList.add('on'); }, 200);
      }
      function loadingOff() { clearTimeout(loadTimer); loadingEl.classList.remove('on'); }
      // Fade the new raster in over the old one (the old one stays at opacity 1 below), then the caller drops the old one.
      function fadeIn(bf, ms) {
        return new Promise((resolve) => {
          const t0 = performance.now();
          const iv = setInterval(() => {
            const t = Math.min(1, (performance.now() - t0) / ms);
            if (!map.getLayer(bf.id)) { clearInterval(iv); return resolve(); }
            map.setPaintProperty(bf.id, 'raster-opacity', Math.max(HIDDEN, t));
            if (t >= 1) { clearInterval(iv); resolve(); }
          }, 33);
        });
      }
      const pre = new Map();
      const live = new Set();  // every buffer added and not dropped yet (shown, prefetched or still loading)
      const bufKey = (i) => mode.value + ':' + dates()[i];
      function addBuffer(i) {
        const id = 'obs-' + (++seq);
        const url = new URL(view.base + view.templates[mode.value].replace('{date}', dates()[i]), document.baseURI).href;
        map.addSource(id, { type: 'raster', url: 'pmtiles://' + url, tileSize: 256 });
        map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-resampling': 'nearest', 'raster-opacity': HIDDEN } }, map.getLayer('shade') ? 'shade' : rasterBefore);
        if (!tracker) tracker = setInterval(trackBuffers, 100);
        const bf = { id, key: bufKey(i), n: 0, since: performance.now(), created: performance.now(), ready: false };
        live.add(bf);
        return bf;
      }
      function drop(bf) {
        if (!bf) return;
        if (map.getLayer(bf.id)) map.removeLayer(bf.id);
        if (map.getSource(bf.id)) map.removeSource(bf.id);
        live.delete(bf);
      }
      function dropAllPre() { for (const bf of pre.values()) drop(bf); pre.clear(); }
      // A buffer is ready when its count of loaded tiles is above 0 and has not changed for 300 ms. (MapLibre's
      // isSourceLoaded() never turns true here, and tiles outside the PMTiles archive stay "loading" for good, so
      // "nothing is loading" cannot be used.) The count comes from the source cache's tile table, an internal API
      // (checked on maplibre-gl 5.6.0, 5.24.2 and 6.23.1); a 12 s cap in loaded() guards against that changing. One 100 ms timer updates every buffer.
      let tracker = null, loadMs = 0;  // loadMs: moving average of the time one date takes to load
      // How many dates to prefetch: one while loading keeps up with the frame time, two when it does not (a slow connection
      // gains little from more, they share the bandwidth).
      const prefetchDepth = (frameMs) => (loadMs > 0.8 * frameMs ? 2 : 1);
      // `sourceCaches` became `tileManagers` and `_tiles` moved to `_inViewTiles._tiles` (maplibre-gl 5.6.0 -> 5.24.2); both layouts are tried so that either version works.
      const tileManagerOf = (id) => { const st = map.style; const t = st && (st.tileManagers || st.sourceCaches); return t && t[id]; };
      function trackBuffers() {
        const now = performance.now();
        for (const bf of live) {
          const c = tileManagerOf(bf.id);
          const tiles = c && (c._tiles || (c._inViewTiles && c._inViewTiles._tiles));  // 5.6.0: _tiles; 5.24.2: _inViewTiles._tiles
          const n = tiles ? Object.values(tiles).filter((t) => t.state === 'loaded').length : 0;
          if (n !== bf.n) { bf.n = n; bf.since = now; }
          if (!bf.ready && settled(bf)) {  // first time ready: remember how long a date takes to load on this connection
            bf.ready = true;
            loadMs = loadMs ? 0.6 * loadMs + 0.4 * (now - bf.created) : now - bf.created;
          }
        }
        if (state.disposed) clearInterval(tracker);
      }
      const settled = (bf) => bf.n > 0 && performance.now() - bf.since >= 300;
      function loaded(bf) {  // resolves when the buffer is ready, after 12 s at the latest, or at once while the cells are hidden
        return new Promise((resolve) => {
          const done = () => { clearInterval(poll); clearTimeout(cap); resolve(); };
          const poll = setInterval(() => { if (settled(bf)) done(); }, 100);
          const cap = setTimeout(done, 12000);
        });
      }
      // Immediate replacement (first draw, mode change).
      function showLayer() {
        token++;
        loadingOff();
        drop(cur); dropAllPre();
        cur = addBuffer(mode.index);
        map.setPaintProperty(cur.id, 'raster-opacity', 1);
        renderLegend();
      }
      // Show a date once it has loaded, fading it in; the promise resolves when it is fully on screen.
      async function showDate(i) {
        const my = ++token;
        loadingOn(dates()[i]);
        const key = bufKey(i);
        let bf = pre.get(key);
        if (bf) pre.delete(key); else bf = addBuffer(i);
        await loaded(bf);
        if (my !== token) { drop(bf); return; }  // a newer request took over (and keeps the loading cue)
        loadingOff();
        const old = cur; cur = bf;
        renderLegend();
        const frame = picker.frameMs();  // while playing, fade for up to half a frame; for a single pick, 150 ms
        await fadeIn(bf, frame ? Math.min(600, 0.5 * frame) : 150);
        drop(old);
      }
      // Keep the buffers of the given upcoming dates loading, and drop any other prefetched ones.
      function prefetch(indices) {
        if (!cur) return;
        const want = new Map(indices.map((i) => [bufKey(i), i]));
        for (const [k, bf] of [...pre]) if (!want.has(k)) { drop(bf); pre.delete(k); }
        for (const [k, i] of want) if (!pre.has(k) && k !== cur.key) pre.set(k, addBuffer(i));
      }

      map.on('style.load', () => {
        const layers = map.getStyle().layers;
        rasterBefore = (layers.find((l) => l.type === 'fill' && l['source-layer'] === 'WA') || layers.find((l) => l.type === 'line') || {}).id;
        // The basemap's topographic area fill (TpgphArea: wetland 7401, perennial snow 7402, gravel 7403) would show
        // light-gray "snow" patches that readers could take for our data. Drop perennial snow (7402) and draw the rest
        // below the cell raster, so the cells are never covered by it.
        const tp = layers.find((l) => l.type === 'fill' && l['source-layer'] === 'TpgphArea');
        if (tp) {
          map.setFilter(tp.id, ['all', map.getFilter(tp.id), ['!=', ['get', 'vt_code'], 7402]]);
          map.moveLayer(tp.id, rasterBefore);
        }
        showLayer();
      });

      const legend = el('div', 'sh-legend');
      // Date of the raster on screen (top left); renderLegend runs when a date is fully shown, so it never runs ahead of the map.
      const dateEl = el('div', 'sh-date');
      wrap.appendChild(dateEl);
      const legendBody = el('div');
      const controls = el('div', 'sh-legend-n');
      const picker = datePicker((i) => { mode.index = i; return showDate(i); }, { prefetch, depth: prefetchDepth });

      function renderLegend() {
        legendBody.textContent = '';
        dateEl.textContent = dates()[mode.index];
        legendBody.appendChild(el('div', 'sh-legend-t', dates()[mode.index] + ' (JST)'));
        if (mode.value === 'obs') {
          for (const k of ['4', '3', '2', '1']) {
            const r = el('div', 'sh-legend-r');
            const sw = el('i'); sw.style.background = view.palette.obs[+k];
            r.appendChild(sw); r.appendChild(document.createTextNode(meta.classes[k]));
            legendBody.appendChild(r);
          }
          legendBody.appendChild(el('div', 'sh-legend-n', '当日 = その日に撮れた場所だけ。透明 = 撮れていない'));
        } else {
          const r0 = el('div', 'sh-legend-r sh-legend-head');
          r0.appendChild(el('span', 'sh-legend-lab', '見えてから(日)'));
          for (const l of AGE_LABELS) r0.appendChild(el('span', 'sh-legend-cell', l));
          legendBody.appendChild(r0);
          for (const [name, off] of [['雪', 6], ['雪以外', 1]]) {
            const r = el('div', 'sh-legend-r');
            r.appendChild(el('span', 'sh-legend-lab', name));
            for (let i = 0; i < 5; i++) { const sw = el('i', 'sh-legend-cell'); sw.style.background = view.palette.state[off + i]; r.appendChild(sw); }
            legendBody.appendChild(r);
          }
          legendBody.appendChild(el('div', 'sh-legend-n', '累積 = 最後に晴れて見えた状態。色が薄いほど古い。透明 = まだ一度も見えていない'));
        }
        picker.set(dates(), mode.index);
      }

      const modes = el('div', 'sh-legend-n');
      for (const [val, label] of [['state', '累積'], ['obs', '当日']]) {
        if (!view[val].length) continue;
        const lab = el('label', 'sh-mode'); const rb = document.createElement('input');
        rb.type = 'radio'; rb.name = 'sh-mode'; rb.checked = mode.value === val;
        rb.addEventListener('change', () => {
          picker.stop();
          const day = dates()[mode.index];  // keep the date: the same day in the other list, else the last earlier day (else the first)
          mode.value = val;
          const list = dates();
          let at = -1;
          for (let i = 0; i < list.length && list[i] <= day; i++) at = i;
          mode.index = at >= 0 ? at : 0;
          showLayer();
        });
        lab.appendChild(rb); lab.appendChild(document.createTextNode(' ' + label + ' '));
        modes.appendChild(lab);
      }
      controls.appendChild(modes);
      // Relief: a 3D terrain view and a hillshade, both from the Japan DEM (GSI, Terrarium tiles) served by stars. Off by
      // default; the DEM tiles are 140-230 KB each, so they are fetched only when one of the buttons is used.
      const DEM_URL = (options && options.demUrl) || 'https://stars.optgeo.org/mapterhorn-japan-bridge';
      function ensureDem() {
        if (!map.getSource('dem')) map.addSource('dem', { type: 'raster-dem', url: DEM_URL, encoding: 'terrarium', tileSize: 512, maxzoom: 14 });
      }
      const mkToggle = (text, title) => { const b = el('button', 'sh-dp-b', text); b.type = 'button'; b.title = title; return b; };
      const b3d = mkToggle('3D', '地形を立体で表示する (もう一度押すと平面に戻る)');
      const bShade = mkToggle('陰影', '地形の陰影を重ねる');
      b3d.addEventListener('click', () => {
        const on = !b3d.classList.contains('sh-on');
        b3d.classList.toggle('sh-on', on);
        if (on) { ensureDem(); map.setTerrain({ source: 'dem', exaggeration: 1.5 }); map.easeTo({ pitch: 60, duration: 900 }); }
        else { map.setTerrain(null); map.easeTo({ pitch: 0, bearing: 0, duration: 600 }); }
      });
      bShade.addEventListener('click', () => {
        const on = !bShade.classList.contains('sh-on');
        bShade.classList.toggle('sh-on', on);
        if (on) {
          ensureDem();
          if (!map.getLayer('shade')) map.addLayer({ id: 'shade', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': 0.2, 'hillshade-shadow-color': '#000000', 'hillshade-highlight-color': '#ffffff', 'hillshade-illumination-direction': 315 } }, rasterBefore);
        } else if (map.getLayer('shade')) map.removeLayer('shade');
      });
      const reliefRow = el('div', 'sh-dp-bar'); reliefRow.appendChild(b3d); reliefRow.appendChild(bShade);
      const sliderRow = el('div'); sliderRow.appendChild(picker.el);
      controls.appendChild(sliderRow);
      controls.appendChild(reliefRow);
      legend.appendChild(legendBody);
      legend.appendChild(controls);
      legend.appendChild(el('div', 'sh-legend-n sh-attr', 'Contains modified Copernicus Sentinel data 2026 / 国土数値情報(行政区域データ)(国土交通省)をもとに作成 / 国土地理院'));
      wrap.appendChild(legend);
      renderLegend();
    }).catch((err) => { host.appendChild(el('p', 'sh-p', '読み込みに失敗: ' + err.message)); });
  }

  // Text page: the algorithm explanation lives in docs/about-algorithm.html (a trusted same-origin fragment).
  function aboutView(host, state) {
    const box = el('div', 'sh-about');
    host.appendChild(box);
    fetch(new URL('about-algorithm.html', document.baseURI).href, { cache: 'no-store' }).then((r) => {
      if (!r.ok) throw new Error('about-algorithm.html ' + r.status);
      return r.text();
    }).then((html) => {
      if (state.disposed) return;
      box.innerHTML = html;
      box.appendChild(el('p', 'sh-p sh-muted', ATTRIBUTION));
    }).catch((err) => { box.appendChild(el('p', 'sh-p', '読み込みに失敗: ' + err.message)); });
  }

  const TS_KEYS = ['snow_rate', 'cloud_rate', 'visible_rate', 'scan_rate', 'snow_rate_last', 'freshness'];  // these have a per-day series (series/<key>_ts.json)
  const LAST_KNOWN = ['snow_rate_last', 'freshness'];  // calendar-day series (every day, ages advance); the others are observed days only

  // Date picker in the manner of the Copernicus Browser: previous / next *available* date, a calendar in which only
  // dates with data can be chosen, and a jump to the latest. `dates` are ascending 'YYYY-MM-DD' strings.
  const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
  const pad = (n) => String(n).padStart(2, '0');
  function datePicker(onPick, opts) {
    const root = el('div', 'sh-dp'); root.tabIndex = 0;
    const mkBtn = (text, title, cls) => { const b = el('button', 'sh-dp-b ' + (cls || ''), text); b.type = 'button'; b.title = title; return b; };
    const prev = mkBtn('◀', '前の観測日'), next = mkBtn('▶', '次の観測日');
    const label = mkBtn('', 'カレンダーを開く', 'sh-dp-date'), latest = mkBtn('最新', '最新の日へ');
    const pop = el('div', 'sh-dp-pop'); pop.hidden = true;
    let dates = [], idx = 0, ym = [2000, 1];
    const wd = (iso) => WEEK[new Date(iso + 'T00:00:00Z').getUTCDay()];
    function pick(i, auto) {
      if (!auto) stop();  // a manual choice ends the animation
      if (i < 0 || i >= dates.length || i === idx) return Promise.resolve();
      idx = i; update();
      return Promise.resolve(onPick(i));
    }
    function renderPop() {
      pop.textContent = '';
      const first = dates[0].slice(0, 7), last = dates[dates.length - 1].slice(0, 7);
      const cur = ym[0] + '-' + pad(ym[1]);
      const head = el('div', 'sh-dp-head');
      const mp = mkBtn('◀', '前の月'), mn = mkBtn('▶', '次の月');
      mp.disabled = cur <= first; mn.disabled = cur >= last;
      const shift = (d) => { const t = new Date(Date.UTC(ym[0], ym[1] - 1 + d, 1)); ym = [t.getUTCFullYear(), t.getUTCMonth() + 1]; renderPop(); };
      mp.addEventListener('click', () => shift(-1)); mn.addEventListener('click', () => shift(1));
      head.appendChild(mp); head.appendChild(el('span', 'sh-dp-month', ym[0] + '年' + ym[1] + '月')); head.appendChild(mn);
      pop.appendChild(head);
      const grid = el('div', 'sh-dp-grid');
      for (const w of WEEK) grid.appendChild(el('span', 'sh-dp-wd', w));
      const dow = new Date(Date.UTC(ym[0], ym[1] - 1, 1)).getUTCDay();
      for (let i = 0; i < dow; i++) grid.appendChild(el('span'));
      const days = new Date(Date.UTC(ym[0], ym[1], 0)).getUTCDate();
      const at = new Map(dates.map((d, i) => [d, i]));
      for (let d = 1; d <= days; d++) {
        const iso = ym[0] + '-' + pad(ym[1]) + '-' + pad(d);
        const c = mkBtn(String(d), at.has(iso) ? iso + ' を表示' : 'この日のデータはありません', 'sh-dp-day');
        if (!at.has(iso)) c.disabled = true;
        else {
          if (at.get(iso) === idx) c.classList.add('sh-dp-sel');
          c.addEventListener('click', () => { pick(at.get(iso)); pop.hidden = true; });
        }
        grid.appendChild(c);
      }
      pop.appendChild(grid);
      pop.appendChild(el('div', 'sh-dp-n', '色のついた日だけ選べます (データのある日)'));
    }
    function update() {
      label.textContent = dates.length ? dates[idx] + ' (' + wd(dates[idx]) + ')' : '日付なし';
      prev.disabled = idx <= 0; next.disabled = idx >= dates.length - 1; latest.disabled = idx >= dates.length - 1;
      if (!pop.hidden) { ym = dates[idx].slice(0, 7).split('-').map(Number); renderPop(); }
    }
    label.addEventListener('click', () => {
      pop.hidden = !pop.hidden;
      if (!pop.hidden) { ym = dates[idx].slice(0, 7).split('-').map(Number); renderPop(); }
    });
    prev.addEventListener('click', () => pick(idx - 1)); next.addEventListener('click', () => pick(idx + 1));
    latest.addEventListener('click', () => pick(dates.length - 1));
    root.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { pick(idx - 1); e.preventDefault(); }
      else if (e.key === 'ArrowRight') { pick(idx + 1); e.preventDefault(); }
      else if (e.key === 'Escape') pop.hidden = true;
      else if (e.key === ' ') { if (playing) stop(); else start(); e.preventDefault(); }
    });
    document.addEventListener('mousedown', (e) => { if (!pop.hidden && root.isConnected && !root.contains(e.target)) pop.hidden = true; });
    // Animation: the whole period in order; the next frame is prefetched while the current one is shown, and a frame is
    // shown only once it has loaded, so a slow connection slows the animation instead of flickering.
    const play = mkBtn('▶ 再生', '全期間を順に再生する', 'sh-dp-play');
    const speed = document.createElement('select'); speed.className = 'sh-dp-speed'; speed.title = '1日分を表示する秒数';
    for (const v of [0.25, 0.5, 1, 2, 4, 8]) { const o = document.createElement('option'); o.value = v; o.textContent = v + '秒/日'; speed.appendChild(o); }
    speed.value = '1';
    const loopLab = el('label', 'sh-dp-loop'); const loop = document.createElement('input'); loop.type = 'checkbox'; loop.checked = true;
    loopLab.appendChild(loop); loopLab.appendChild(document.createTextNode(' くり返し'));
    let playing = false, run = 0;
    function stop() { playing = false; run++; play.textContent = '▶ 再生'; }
    async function start() {
      if (!dates.length) return;
      playing = true; const my = ++run; play.textContent = '⏸ 停止';
      if (idx >= dates.length - 1) {  // start again from the first date, with its first frames already loading
        if (opts && opts.prefetch) opts.prefetch([0, 1].filter((j) => j < dates.length));
        await pick(0, true);
      }
      while (playing && my === run && root.isConnected) {
        let nxt = idx + 1;
        if (nxt >= dates.length) { if (!loop.checked) { stop(); break; } nxt = 0; }
        if (opts && opts.prefetch) {  // the next dates (as many as opts.depth asks for), wrapping round when the animation repeats
          const ahead = [], depth = opts.depth ? opts.depth(1000 * +speed.value) : 3;
          for (let k = 0; k < depth; k++) {
            let j = nxt + k;
            if (j >= dates.length) { if (!loop.checked) break; j %= dates.length; }
            ahead.push(j);
          }
          opts.prefetch(ahead);
        }
        await new Promise((r) => setTimeout(r, 1000 * +speed.value));  // seconds per day: one frame stays this long
        if (!playing || my !== run) break;
        await pick(nxt, true);
      }
    }
    play.addEventListener('click', () => { if (playing) stop(); else start(); });
    const bar = el('div', 'sh-dp-bar'), bar2 = el('div', 'sh-dp-bar');
    for (const n of [prev, label, next, latest]) bar.appendChild(n);
    for (const n of [play, speed, loopLab]) bar2.appendChild(n);
    root.appendChild(bar); root.appendChild(bar2); root.appendChild(pop);
    return {
      el: root, stop, frameMs: () => (playing ? 1000 * +speed.value : 0), get index() { return idx; },
      set(newDates, newIdx) { dates = newDates; idx = Math.min(Math.max(newIdx, 0), Math.max(dates.length - 1, 0)); update(); }
    };
  }

  function tabularView(host, state, key, name) {
    const hasTs = TS_KEYS.includes(key);
    Promise.all([loadLayout(), fetchDaily('series/' + key + '.json'), hasTs ? fetchDaily('series/' + key + '_ts.json') : Promise.resolve(null)]).then(([data, latest, ts]) => {
      if (state.disposed) return;
      state.map = window.TabularMap.create(host, {
        layout: data.layout, municipalities: data.municipalities, wards: data.wards,
        mode: 'region', title: name, includeNorthernTerritoriesVillages: true
      });
      let noteText = '';
      if (ts) {
        // one value per observed day: a slider steps through the days; municipalities not scanned that day show no data
        const seriesAt = (i) => {
          const values = {};
          for (const [code, arr] of Object.entries(ts.values)) if (arr[i] != null) values[code] = arr[i];
          return { label: ts.label, unit: ts.unit, min: ts.min, max: ts.max, values, asOf: ts.dates[i] + (LAST_KNOWN.includes(key) ? ' 時点' : ' (日本時間の1日分)') };
        };
        let idx = ts.dates.length - 1;
        state.map.setSeries(seriesAt(idx));
        const row = el('div', 'sh-ts-row');
        const picker = datePicker((i) => { idx = i; state.map.setSeries(seriesAt(idx)); });
        picker.set(ts.dates, idx);
        row.appendChild(picker.el);
        host.appendChild(row);
        noteText = LAST_KNOWN.includes(key)
          ? ATTRIBUTION + '。日付は、◀ ▶ かカレンダーで選べます。その日までに最後に晴れて見えた状態で数えた値で、観測のない日も、古さだけが進みます。一度も見えていない場所は数に入りません。'
          : ATTRIBUTION + '。日付は、◀ ▶ かカレンダーで選べます (その日に撮れた観測だけの値。同じ日に複数回撮れた場所は、最後に晴れて見えた観測を使います)。写らなかった市町村は無データです。「見えた割合」と「走査できた割合」は、市町村全体に対する割合なので、一部しか写らなかった日は小さくなります。積雪率と雲の割合は、写った範囲だけの割合です。';
      } else {
        state.map.setSeries(latest);
        noteText = ATTRIBUTION + '。最新の日の値です (日付は上の見出し)。累積の計算は、雲で見えなかった場所に、最後に見えた状態を使います。';
      }
      host.appendChild(el('div', 'sh-tabular-note', noteText));
    }).catch((err) => { host.appendChild(el('p', 'sh-p', '読み込みに失敗: ' + err.message)); });
  }

  return function install(openmct) {
    openmct.types.addType('snow.instrument', {
      name: 'snow-hokkaido instrument',
      description: 'snow-hokkaido 計器',
      creatable: false
    });

    const objects = new Map();
    const add = (key, name, kind, extra) => {
      objects.set(key, Object.assign({ identifier: { namespace: NS, key }, name, type: 'snow.instrument', snow: Object.assign({ kind }, extra) },
        key === 'root' ? { location: 'ROOT' } : {}));
    };
    add('root', '北海道の積雪', 'root');
    add('maplibre', '積雪の地図', 'maplibre');
    add('about', '数字と色の作り方', 'about');
    for (const t of TABULAR) add('tabular:' + t.key, t.name, 'tabular', { series: t.key });
    const children = [{ namespace: NS, key: 'maplibre' }, ...TABULAR.map((t) => ({ namespace: NS, key: 'tabular:' + t.key })), { namespace: NS, key: 'about' }];

    openmct.objects.addRoot({ namespace: NS, key: 'root' });
    openmct.objects.addProvider(NS, {
      get(identifier) {
        const o = objects.get(identifier.key);
        return o ? Promise.resolve(o) : Promise.reject(new Error('Unknown object ' + identifier.key));
      }
    });
    openmct.composition.addProvider({
      appliesTo: (d) => d.identifier.namespace === NS && d.identifier.key === 'root',
      load: () => Promise.resolve(children)
    });
    openmct.objectViews.addProvider({
      key: 'snow.view',
      name: '北海道の積雪',
      canView: (d) => d.identifier.namespace === NS && d.type === 'snow.instrument',
      view(domainObject) {
        const state = { disposed: false, map: null };
        let host = null;
        return {
          show(element) {
            host = el('div', 'sh-host');
            element.appendChild(host);
            const kind = domainObject.snow.kind;
            if (kind === 'root') rootView(host);
            else if (kind === 'maplibre') mapView(host, state);
            else if (kind === 'about') aboutView(host, state);
            else tabularView(host, state, domainObject.snow.series, domainObject.name);
          },
          destroy() {
            state.disposed = true;
            if (state.map) {
              // MapLibre: remove() frees the WebGL context; TabularMap: destroy()
              if (typeof state.map.remove === 'function') state.map.remove();
              else if (typeof state.map.destroy === 'function') state.map.destroy();
            }
            if (host && host.parentNode) host.parentNode.removeChild(host);
          }
        };
      }
    });
  };
};
