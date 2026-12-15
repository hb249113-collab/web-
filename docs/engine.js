// docs/engine.js
// Flask 版 app/app.py と同じ処理を、ブラウザの中だけで行う（GitHub Pages 用の静的版）。
//   api.risk(cat)               天候別の危険な道路区間
//   api.routes(origin, dest, cat)  パレート最適な候補ルート（最大4本）とおすすめ（app/pareto.py と同じ）
//   api.geocode(q)              地名・住所の検索（Photon + 国土地理院）
//   api.reverse(lat, lon)       座標 → 町名（国土地理院）
//   api.weatherNow(lat, lon)    今の天気から天候区分を判定（app/weather_now.py と同じ）
// 返す値の形は Flask 版の /api/... と同じにしてある。

const CATS = ["clear", "rain", "snow"];
const RISK_COL = { clear: "rc", rain: "rr", snow: "rs" };
const PENALTY_M = 1000;                 // 危険度1あたりの遠回り許容量（m）
const TIE = 0.01;                       // 長さがほぼ同じ道なら速いほうを選ぶための、ごく小さな所要時間の重み
const ALPHAS = [0, 0.1, 0.2, 0.3, 0.5, 1, 2, 3, 5, 8, 12, 20];   // 発展プラン：α を何段階も変える
const MAX_SHOWN = 4;
const LEVELS = [[1.0, 3], [0.45, 2], [0.0, 1]];   // [しきい値, レベル]
const MAX_SNAP_M = 400;

// 外部サービスが応答しないときに、いつまでも待たないようにする
const get = (url, ms = 8000) => fetch(url, { signal: AbortSignal.timeout(ms) })
  .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
// engine.js?v=xxxx の版番号を graph.json にも付けて、古いキャッシュと混ざらないようにする
const DATA_URL = new URL("data/graph.json" + new URL(import.meta.url).search, import.meta.url);

let G = null;   // 読み込んだグラフ
let ADJ = null; // ノードごとの出ていく辺の番号

export async function load(url = DATA_URL) {
  const d = await get(url, 60000);
  const E = d.edges, n = d.nodes.length / 2, m = E.u.length;
  // 隣接リスト（CSR 形式）：ノード i の辺は ADJ.idx[ADJ.start[i] .. ADJ.start[i+1]]
  const start = new Int32Array(n + 1);
  for (let e = 0; e < m; e++) start[E.u[e] + 1]++;
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const fill = start.slice(0, n), idx = new Int32Array(m);
  for (let e = 0; e < m; e++) idx[fill[E.u[e]]++] = e;
  ADJ = { start, idx };
  G = { ...d, n, m, risk: {} };
  for (const c of CATS) G.risk[c] = Float64Array.from(E[RISK_COL[c]], x => x / 1e6);
  return G.bounds;
}



function levelOf(r) {
  if (r <= 0) return 0;
  for (const [th, lv] of LEVELS) if (r >= th) return lv;
}

function haversine(lat1, lon1, lat2, lon2) {
  const p = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * p / 2) ** 2 +
            Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin((lon2 - lon1) * p / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(a));
}

const nodeLatLon = (i) => [G.nodes[2 * i + 1] / 1e5, G.nodes[2 * i] / 1e5];

// 一番近い交差点（全ノードを調べても 1万6千個なので一瞬）
function snap(lat, lon) {
  const kx = Math.cos(lat * Math.PI / 180);
  let best = -1, bd = Infinity;
  for (let i = 0; i < G.n; i++) {
    const dx = (G.nodes[2 * i] / 1e5 - lon) * kx, dy = G.nodes[2 * i + 1] / 1e5 - lat;
    const d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = i; }
  }
  const [nl, nn] = nodeLatLon(best);
  return [best, haversine(lat, lon, nl, nn)];
}

// 辺 e の形状を [[lat, lon], ...] で返す
function edgeCoords(e) {
  const g = G.edges.g[e], flat = G.geoms[g < 0 ? ~g : g], out = [];
  for (let i = 0; i < flat.length; i += 2) out.push([flat[i + 1] / 1e5, flat[i] / 1e5]);
  return g < 0 ? out.reverse() : out;
}

// 二分ヒープ（優先度付きキュー）
class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
    if (n) {
      let i = 0;
      while (true) {
        let c = 2 * i + 1; if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
  topKey() { return this.k[0]; }
}

// ダイクストラ法：重み = 長さ + α × 1000 × 危険度。たどった辺の番号の列を返す
function dijkstra(s, t, risk, alpha) {
  const dist = new Float64Array(G.n).fill(Infinity), via = new Int32Array(G.n).fill(-1);
  const done = new Uint8Array(G.n), heap = new Heap();
  const { start, idx } = ADJ, V = G.edges.v, L = G.edges.len, TT = G.edges.tt;
  dist[s] = 0; heap.push(0, s);
  while (heap.size) {
    const u = heap.pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === t) break;
    for (let j = start[u]; j < start[u + 1]; j++) {
      const e = idx[j], v = V[e];
      const nd = dist[u] + L[e] / 100 + alpha * PENALTY_M * risk[e] + TIE * TT[e] / 100;
      if (nd < dist[v]) { dist[v] = nd; via[v] = e; heap.push(nd, v); }
    }
  }
  if (!done[t]) return null;
  const path = [];
  for (let x = t; x !== s; x = G.edges.u[via[x]]) path.push(via[x]);
  return path.reverse();
}

function summarize(path, cat) {
  const risk = G.risk[cat], E = G.edges;
  let coords = [], length = 0, ttime = 0, total = 0;
  const spots = [];
  for (const e of path) {
    const c = edgeCoords(e), r = risk[e];
    length += E.len[e] / 100; ttime += E.tt[e] / 100; total += r;
    const lv = levelOf(r);
    if (lv >= 2) spots.push({ at: c[c.length >> 1], level: lv, n: E.n[e] });
    coords = coords.concat(c);
  }
  const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
  return { coords, distance_km: round(length / 1000, 2), duration_min: round(ttime / 60, 1),
           risk: round(total, 2), spots, _t: ttime, _r: total };
}

// ---------- パレート最適化（app/pareto.py と同じ処理） ----------
const dominated = (r, others) => others.some(o =>
  o._t <= r._t && o._r <= r._r && (o._t < r._t || o._r < r._r));

function pareto(routes) {
  return routes.filter(r => !dominated(r, routes)).sort((a, b) => a._t - b._t || a._r - b._r);
}

function pick(front) {
  if (front.length <= MAX_SHOWN) return front;
  const first = front[0], last = front[front.length - 1];
  const dt = (last._t - first._t) || 1, dr = (first._r - last._r) || 1;
  const gain = r => 1 - (r._t - first._t) / dt - (r._r - last._r) / dr;
  const middle = front.slice(1, -1).sort((a, b) => gain(b) - gain(a)).slice(0, MAX_SHOWN - 2);
  return [first, ...middle, last].sort((a, b) => a._t - b._t);
}

function recommend(routes) {
  const base = routes[0], limit = Math.max(3, base.duration_min * 0.2);
  return routes.filter(r => r.duration_min - base.duration_min <= limit)
               .sort((a, b) => a._r - b._r || a._t - b._t)[0];
}

function finalize(front) {
  const base = front[0], rec = recommend(front);
  front.forEach((r, i) => {
    r.id = `r${i}`;
    r.label = i === 0 ? "最速" : i === front.length - 1 ? "最も安全" : "バランス";
    r.extra_min = Math.round((r.duration_min - base.duration_min) * 10) / 10;
    r.risk_cut_pct = base._r > 0 ? Math.round(100 * (1 - r._r / base._r)) : 0;
  });
  if (front.length === 1) front[0].label = "最速・最も安全";
  for (const r of front) { delete r._t; delete r._r; }
  return { routes: front, recommended: rec.id };
}

export const api = {
  load,
  async risk(cat) {
    const risk = G.risk[cat], seen = new Set(), segments = [];
    for (let e = 0; e < G.m; e++) {
      if (risk[e] <= 0) continue;
      const g = G.edges.g[e], key = g < 0 ? ~g : g;   // 対向車線は同じ線なので1本だけ
      if (seen.has(key)) continue;
      seen.add(key);
      segments.push({ coords: edgeCoords(e), level: levelOf(risk[e]), risk: risk[e] });
    }
    const counts = { 1: 0, 2: 0, 3: 0 };
    for (const s of segments) counts[s.level]++;
    return { segments, counts };
  },

  async routes(origin, dest, cat) {
    const [s, ds] = snap(...origin), [t, dt] = snap(...dest);
    if (ds > MAX_SNAP_M || dt > MAX_SNAP_M) throw new Error("福井市の外です。福井市内の地点を選んでください");
    if (s === t) throw new Error("出発地と目的地が近すぎます");
    const cands = [], seen = new Set();
    for (const alpha of ALPHAS) {
      const path = dijkstra(s, t, G.risk[cat], alpha);
      if (!path) throw new Error("経路が見つかりません。地点を少しずらしてください");
      const key = path.join(",");
      if (seen.has(key)) continue;          // 同じ道になった候補は1つにする
      seen.add(key);
      cands.push(summarize(path, cat));
    }
    return finalize(pick(pareto(cands)));
  },

  async geocode(q) {
    const [S, W, N, E] = G.bounds, m = 0.01;
    const inB = (lat, lon) => S - m <= lat && lat <= N + m && W - m <= lon && lon <= E + m;
    const results = [];
    const photon = get(`https://photon.komoot.io/api/?${new URLSearchParams({
      q, limit: 10, lang: "default", lat: (S + N) / 2, lon: (W + E) / 2, bbox: `${W},${S},${E},${N}` })}`)
      .then(j => j.features.map(f => {
        const p = f.properties, [lon, lat] = f.geometry.coordinates;
        const sub = [p.city, p.locality || p.district, p.name ? p.street : null].filter(Boolean).join(" ");
        return { name: p.name || p.street || "", sub, lat, lon };
      }));
    const gsi = get(`https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(q)}`)
      .then(j => j.slice(0, 30).map(f => ({
        name: f.properties.title.replace(/^福井県(?=福井市)/, ""), sub: "住所",
        lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] })));
    const settled = await Promise.allSettled([photon, gsi]);
    if (settled.every(x => x.status === "rejected")) throw new Error("検索サービスに接続できません");
    for (const x of settled) if (x.status === "fulfilled") results.push(...x.value);
    const seen = new Set(), out = [];
    for (const x of results) {
      const key = `${x.name}|${x.lat.toFixed(3)}|${x.lon.toFixed(3)}`;
      if (!x.name || seen.has(key) || !inB(x.lat, x.lon)) continue;
      seen.add(key); out.push(x);
    }
    return { results: out.slice(0, 8) };
  },

  async reverse(lat, lon) {
    try {
      const j = await get(`https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${lat}&lon=${lon}`, 5000);
      const name = j.results && j.results.lv01Nm;
      if (name && name !== "－") return { name: `${name}付近` };
    } catch (e) { /* 町名が取れなければ座標を出す */ }
    return { name: `${lat.toFixed(4)}, ${lon.toFixed(4)}` };
  },

  // app/weather_now.py と同じ判定
  async weatherNow(lat = 36.06, lon = 136.22) {
    const j = await get("https://api.open-meteo.com/v1/forecast?" + new URLSearchParams({
      latitude: lat, longitude: lon, timezone: "Asia/Tokyo", forecast_days: 1,
      current: "weather_code,temperature_2m,precipitation,snowfall", hourly: "snow_depth" }), 6000);
    const cur = j.current, code = cur.weather_code;
    const depth = Math.max(0, ...j.hourly.snow_depth.map(d => d || 0));   // 今日の最大積雪（m）
    const snowy = [71, 73, 75, 77, 85, 86].includes(code) || (cur.snowfall || 0) > 0 || depth >= 0.01;
    const rainy = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99].includes(code)
                  || (cur.precipitation || 0) >= 0.5;
    return { cat: snowy ? "snow" : rainy ? "rain" : "clear", weather_code: code,
             temp_c: cur.temperature_2m, snow_depth_cm: Math.round(depth * 100) };
  },
};
