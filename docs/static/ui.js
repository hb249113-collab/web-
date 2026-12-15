// app/static/ui.js
// 画面の動き。Flask 版でも静的版でも同じファイルを使い、データの取得は渡された api に任せる。
//   api.load() / risk(cat) / routes(origin, dest, cat) / geocode(q) / reverse(lat, lon) / weatherNow(lat, lon)

const CENTER = [36.062, 136.222];
const LV_COLOR = { 1: "#f0b351", 2: "#e0632a", 3: "#b01f2e" };
const ACCENT = "#0b57d0", ALT = "#8d96a3";
const ROAD = { clear: "乾燥", rain: "雨", snow: "雪・凍結" };

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const mobile = () => matchMedia("(max-width: 720px)").matches;
const fmtMin = (m) => (m < 60 ? m.toFixed(1) : String(Math.round(m)));

// WMO 天気コード → 日本語
function weatherName(code) {
  if (code <= 1) return "晴れ";
  if (code <= 3) return "くもり";
  if (code <= 48) return "霧";
  if (code <= 57) return "霧雨";
  if (code <= 67 || (code >= 80 && code <= 82)) return "雨";
  if (code <= 77 || code === 85 || code === 86) return "雪";
  return "雷雨";
}

export async function start(api) {
  const state = { origin: null, dest: null, cat: null, weather: null, manual: false,
                  routes: [], recommended: null, sel: null };

  // ---------- 地図 ----------
  const map = L.map("map", { zoomControl: false, attributionControl: true }).setView(CENTER, 13);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
    maxZoom: 19, maxNativeZoom: 18,
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a> | 道路 © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> | 事故：警察庁オープンデータを加工',
  }).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank">Leaflet</a>');
  map.createPane("risk").style.zIndex = 410;
  map.createPane("routes").style.zIndex = 420;
  map.createPane("spots").style.zIndex = 430;
  const riskRenderer = L.canvas({ pane: "risk" });
  const riskLayer = L.layerGroup().addTo(map);
  const routeLayer = L.layerGroup().addTo(map);

  const pins = {
    origin: L.marker(CENTER, { draggable: true, keyboard: false, title: "出発地",
      icon: L.divIcon({ className: "", html: '<div class="pin-o"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }) }),
    dest: L.marker(CENTER, { draggable: true, keyboard: false, title: "目的地",
      icon: L.divIcon({ className: "pin-d", iconSize: [30, 40], iconAnchor: [15, 38],
        html: '<svg viewBox="0 0 30 40"><path d="M15 39C15 39 28 24 28 14A13 13 0 0 0 2 14c0 10 13 25 13 25z" fill="#b3261e"/><circle cx="15" cy="14" r="5" fill="#fff"/></svg>' }) }),
  };
  for (const k of ["origin", "dest"]) {
    pins[k].on("dragend", (e) => { const p = e.target.getLatLng(); setPoint(k, { lat: p.lat, lon: p.lng }); });
  }

  // ---------- 進行中の表示・メッセージ ----------
  let busy = 0;
  const progress = (on) => { busy += on ? 1 : -1; $("#progress").hidden = busy <= 0; };
  let toastTimer;
  function toast(text) {
    const t = $("#toast"); t.textContent = text; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2200);
  }
  function showMsg(text) { $("#msg").textContent = text || ""; $("#msg").hidden = !text; }

  // ---------- 出発地・目的地 ----------
  const inputs = { origin: $("#in-origin"), dest: $("#in-dest") };
  const fieldOf = (k) => document.querySelector(`.field[data-k=${k}]`);

  function renderPoint(k) {
    const p = state[k];
    inputs[k].value = p ? p.name || "…" : "";
    fieldOf(k).classList.toggle("filled", !!p);
    if (p) pins[k].setLatLng([p.lat, p.lon]).addTo(map); else pins[k].remove();
  }

  async function setPoint(k, p, { fit = false } = {}) {
    state[k] = p;
    renderPoint(k);
    if (p && !p.name) {
      const r = await api.reverse(p.lat, p.lon).catch(() => null);
      if (state[k] === p) { p.name = r ? r.name : `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`; renderPoint(k); writeHash(); }
    }
    if (fit && p && !(state.origin && state.dest)) map.setView([p.lat, p.lon], Math.max(map.getZoom(), 15));
    updateRoutes({ fit: true });
  }

  map.on("click", (e) => {
    const p = { lat: e.latlng.lat, lon: e.latlng.lng };
    if (!state.origin) return setPoint("origin", p);
    if (!state.dest) return setPoint("dest", p);
    const box = el("div", "pick");
    for (const [k, label] of [["origin", "ここを出発地にする"], ["dest", "ここを目的地にする"]]) {
      const b = el("button", null, label);
      b.type = "button";
      b.onclick = () => { map.closePopup(); setPoint(k, p); };
      box.append(b);
    }
    L.popup({ closeButton: false, offset: [0, -2] }).setLatLng(e.latlng).setContent(box).openOn(map);
  });

  $("#swap").onclick = () => {
    [state.origin, state.dest] = [state.dest, state.origin];
    renderPoint("origin"); renderPoint("dest");
    updateRoutes();
  };
  document.querySelectorAll(".field .clear").forEach((b) => (b.onclick = () => {
    const k = b.dataset.k;
    state[k] = null; renderPoint(k); updateRoutes(); inputs[k].focus();
  }));
  $("#locate").onclick = () => {
    if (!navigator.geolocation) return toast("このブラウザでは現在地を使えません");
    progress(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => { progress(false); setPoint("origin", { lat: pos.coords.latitude, lon: pos.coords.longitude, name: "現在地" }, { fit: true }); if (!state.dest) inputs.dest.focus(); },
      () => { progress(false); toast("現在地を取得できませんでした"); },
      { enableHighAccuracy: true, timeout: 8000 });
  };

  // ---------- 検索候補 ----------
  const sug = $("#suggest");
  let sugFor = null, items = [], active = -1, timer = null, seq = 0;

  function closeSuggest() { sug.hidden = true; items = []; active = -1; }
  function renderSuggest(note) {
    sug.replaceChildren();
    if (note) sug.append(el("li", "note", note));
    items.forEach((x, i) => {
      const li = el("li"); li.setAttribute("role", "option"); li.setAttribute("aria-selected", i === active);
      li.append(el("div", "n", x.name), el("div", "s", x.sub));
      li.onmousedown = (e) => { e.preventDefault(); choose(i); };
      sug.append(li);
    });
    const f = fieldOf(sugFor);
    sug.style.top = `${f.offsetTop + f.offsetHeight + 14}px`;
    sug.hidden = !(note || items.length);
  }
  async function search(q) {
    const my = ++seq;
    const r = await api.geocode(q).catch((e) => ({ error: e.message }));
    if (my !== seq) return null;
    items = r.results || []; active = items.length ? 0 : -1;
    renderSuggest(r.error || (items.length ? null : "福井市内で見つかりません。地図をクリックしても指定できます"));
    return items;
  }
  function choose(i) {
    const x = items[i], k = sugFor;
    if (!x) return;
    closeSuggest();
    setPoint(k, { lat: x.lat, lon: x.lon, name: x.name }, { fit: true });
    if (k === "origin" && !state.dest) inputs.dest.focus(); else inputs[k].blur();
  }
  for (const k of ["origin", "dest"]) {
    const input = inputs[k];
    input.addEventListener("focus", () => { sugFor = k; input.select(); });
    input.addEventListener("blur", () => setTimeout(() => {
      closeSuggest();
      if (document.activeElement !== input) renderPoint(k);   // 選ばずに離れたら元の表示に戻す
    }, 120));
    input.addEventListener("input", () => {
      sugFor = k; clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) return closeSuggest();
      timer = setTimeout(() => search(q), 220);
    });
    input.addEventListener("keydown", async (e) => {
      if (e.isComposing) return;   // 日本語入力の変換確定の Enter は無視する
      if (e.key === "ArrowDown" && items.length) { active = (active + 1) % items.length; renderSuggest(); e.preventDefault(); }
      else if (e.key === "ArrowUp" && items.length) { active = (active - 1 + items.length) % items.length; renderSuggest(); e.preventDefault(); }
      else if (e.key === "Enter") {
        e.preventDefault();
        if (items.length) return choose(Math.max(active, 0));
        const q = input.value.trim();
        if (q.length >= 2) { clearTimeout(timer); const r = await search(q); if (r && r.length) choose(0); }
      } else if (e.key === "Escape") { closeSuggest(); renderPoint(k); input.blur(); }
    });
  }

  // ---------- 路面（天候） ----------
  const radios = [...document.querySelectorAll("input[name=cat]")];
  function setCat(cat, { manual }) {
    state.cat = cat; state.manual = manual;
    radios.forEach((r) => (r.checked = r.value === cat));
    renderWeather(); drawRisk(); updateRoutes(); writeHash();
  }
  radios.forEach((r) => r.addEventListener("change", () => setCat(r.value, { manual: true })));

  function renderWeather() {
    const w = state.weather, box = $("#wx");
    box.replaceChildren();
    if (!w) { box.textContent = "今の天気を取得できませんでした。路面を選んでください"; return; }
    const now = `今の福井市：${weatherName(w.weather_code)} ${Math.round(w.temp_c)}℃${w.snow_depth_cm > 0 ? `・積雪 ${w.snow_depth_cm}cm` : ""}`;
    if (!state.manual || state.cat === w.cat) { box.textContent = `${now}（自動で選択）`; return; }
    const back = el("button", null, "自動に戻す"); back.type = "button";
    back.onclick = () => setCat(w.cat, { manual: false });
    box.append(`${now}　`, back);
  }

  // ---------- 事故の多い道 ----------
  let riskSeq = 0, riskOn = true;
  async function drawRisk() {
    const my = ++riskSeq, cat = state.cat;
    const data = await api.risk(cat);
    if (my !== riskSeq) return;
    riskLayer.clearLayers();
    for (const d of data.segments.sort((a, b) => a.level - b.level)) {
      L.polyline(d.coords, { renderer: riskRenderer, color: LV_COLOR[d.level], weight: 1.5 + 1.5 * d.level,
        opacity: 0.5 + 0.15 * d.level, interactive: false }).addTo(riskLayer);
    }
    const c = data.counts;
    $("#risk-count").textContent = `${ROAD[cat]}：非常に危険 ${c[3]} / 危険 ${c[2]} 区間`;
  }
  $("#risk-toggle").onclick = (e) => {
    riskOn = !riskOn;
    e.currentTarget.setAttribute("aria-pressed", riskOn);
    $("#legend").hidden = !riskOn;
    riskOn ? riskLayer.addTo(map) : riskLayer.remove();
  };

  // ---------- ルート ----------
  let routeSeq = 0;
  function fitRoutes(latlngs) {
    const pad = mobile()
      ? { paddingTopLeft: [24, $("#search").offsetHeight + 24], paddingBottomRight: [24, innerHeight * 0.46 + 24] }
      : { paddingTopLeft: [372 + 40, 40], paddingBottomRight: [40, 40] };
    map.fitBounds(L.latLngBounds(latlngs), pad);
  }

  async function updateRoutes({ fit = false } = {}) {
    writeHash();
    $("#share").hidden = !(state.origin && state.dest);
    $("#hint").hidden = !!(state.origin && state.dest);
    if (!state.origin || !state.dest || !state.cat) {
      state.routes = []; routeLayer.clearLayers(); $("#routes").replaceChildren(); showMsg("");
      map.getPane("risk").style.opacity = 1;
      return;
    }
    const my = ++routeSeq;
    progress(true);
    await new Promise(requestAnimationFrame);
    let r;
    try { r = await api.routes([state.origin.lat, state.origin.lon], [state.dest.lat, state.dest.lon], state.cat); }
    catch (e) { r = { error: e.message }; }
    finally { progress(false); }
    if (my !== routeSeq) return;
    if (r.error) { state.routes = []; routeLayer.clearLayers(); $("#routes").replaceChildren(); return showMsg(r.error); }
    showMsg("");
    state.routes = r.routes; state.recommended = r.recommended; state.sel = r.recommended;
    renderRoutes();
    if (fit) fitRoutes(r.routes.flatMap((x) => x.coords));
  }

  // 吹き出しの位置：他のルートから一番離れた点（重なって読めなくならないように）
  function anchors(routes) {
    const sample = (c, n) => { const out = []; for (let i = 0; i < n; i++) out.push(c[Math.floor((c.length - 1) * (0.2 + 0.6 * i / (n - 1)))]); return out; };
    return routes.map((r, i) => {
      const mine = sample(r.coords, 30);
      const others = routes.filter((_, j) => j !== i).flatMap((o) => sample(o.coords, 60));
      if (!others.length) return mine[15];
      let best = mine[0], bd = -1;
      for (const p of mine) {
        let d = Infinity;
        for (const q of others) d = Math.min(d, (p[0] - q[0]) ** 2 + ((p[1] - q[1]) * 0.81) ** 2);
        if (d > bd) { bd = d; best = p; }
      }
      return best;
    });
  }

  function select(id) { state.sel = id; renderRoutes(); }

  function renderRoutes() {
    routeLayer.clearLayers();
    map.getPane("risk").style.opacity = 0.55;   // ルートを出したら危険区間は控えめに
    const routes = state.routes, at = anchors(routes);
    const order = routes.map((r, i) => i).sort((a, b) => (routes[a].id === state.sel) - (routes[b].id === state.sel));
    for (const i of order) {
      const r = routes[i], on = r.id === state.sel;
      if (on) L.polyline(r.coords, { pane: "routes", color: "#fff", weight: 11, opacity: 1, interactive: false }).addTo(routeLayer);
      L.polyline(r.coords, { pane: "routes", color: on ? ACCENT : ALT, weight: on ? 6.5 : 5, opacity: on ? 1 : 0.85 })
        .on("click", (e) => { L.DomEvent.stop(e); select(r.id); }).addTo(routeLayer);
      const label = `${fmtMin(r.duration_min)}分` + (r.risk_cut_pct > 0 ? `<small>危険 −${r.risk_cut_pct}%</small>` : "");
      const tip = L.tooltip({ permanent: true, interactive: true, direction: "center", className: `callout${on ? " sel" : ""}` })
        .setLatLng(at[i]).setContent(label).addTo(routeLayer);
      tip.getElement().addEventListener("click", (e) => { e.stopPropagation(); select(r.id); });
    }
    const sel = routes.find((r) => r.id === state.sel);
    for (const s of sel.spots) {
      L.circleMarker(s.at, { pane: "spots", radius: 5.5, color: "#fff", weight: 2, fillColor: LV_COLOR[s.level], fillOpacity: 1 })
        .bindTooltip(`${s.level === 3 ? "非常に危険" : "危険"}：この区間で事故 ${s.n} 件（2021〜24年）`, { className: "spot-tip", direction: "top" })
        .on("click", (e) => e.target.openTooltip()).addTo(routeLayer);
    }
    renderList();
  }

  function renderList() {
    const list = $("#routes");
    list.replaceChildren();
    for (const r of state.routes) {
      const b = el("button", "route"); b.type = "button";
      b.setAttribute("aria-pressed", r.id === state.sel);
      const top = el("div");
      const time = el("span", "time", fmtMin(r.duration_min)); time.append(el("small", null, "分"));
      top.append(time, el("span", "name", r.label));
      if (r.id === state.recommended && state.routes.length > 1) top.append(el("span", "rec", "おすすめ"));
      const meta = el("div", "meta", `${r.distance_km.toFixed(1)} km ・ 危険箇所 ${r.spots.length ? r.spots.length + " か所" : "なし"}`);
      const delta = el("div", "delta");
      if (r === state.routes[0]) delta.append(el("span", "base", state.routes.length > 1 ? "基準" : ""));
      else { delta.append(`+${r.extra_min.toFixed(1)}分`, el("br"), el("span", "cut", `危険 −${r.risk_cut_pct}%`)); }
      b.append(top, delta, meta);
      b.onclick = () => select(r.id);
      const li = el("li"); li.append(b); list.append(li);
    }
  }

  // ---------- 共有用の URL（#o=緯度,経度&on=名前&d=...&dn=...&w=路面） ----------
  function writeHash() {
    const p = new URLSearchParams();
    const put = (k, v) => { if (v) { p.set(k, `${v.lat.toFixed(5)},${v.lon.toFixed(5)}`); if (v.name) p.set(k + "n", v.name); } };
    put("o", state.origin); put("d", state.dest);
    if (state.manual && state.cat) p.set("w", state.cat);
    history.replaceState(null, "", p.toString() ? `#${p}` : location.pathname + location.search);
  }
  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    const get = (k) => {
      const v = (p.get(k) || "").split(",").map(Number);
      return v.length === 2 && v.every(Number.isFinite) ? { lat: v[0], lon: v[1], name: p.get(k + "n") || null } : null;
    };
    return { origin: get("o"), dest: get("d"), cat: ROAD[p.get("w")] ? p.get("w") : null };
  }
  $("#share").onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); toast("このルートのリンクをコピーしました"); }
    catch { toast("コピーできませんでした。アドレスバーのURLを共有してください"); }
  };

  // ---------- 説明 ----------
  $("#about-open").onclick = () => $("#about").showModal();
  $("#about").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  // スマートフォンでは、ルート一覧（ボトムシート）の高さに合わせて地図の部品をずらす
  new ResizeObserver(() => {
    document.documentElement.style.setProperty("--sheet", mobile() ? `${$("#results").offsetHeight}px` : "0px");
  }).observe($("#results"));

  // ---------- 起動 ----------
  progress(true);
  const fromHash = readHash();
  const timeout = (ms) => new Promise((resolve) => setTimeout(() => resolve(null), ms));
  const [loaded, weather] = await Promise.all([
    api.load().then(() => true, () => false),
    Promise.race([api.weatherNow().catch(() => null), timeout(6000)]),   // 天気は待ちすぎない
  ]);
  progress(false);
  if (!loaded) {
    showMsg("道路データを読み込めませんでした。通信状態を確かめて、ページを再読み込みしてください");
    return;
  }
  state.weather = weather;
  state.origin = fromHash.origin; state.dest = fromHash.dest;
  renderPoint("origin"); renderPoint("dest");
  for (const k of ["origin", "dest"]) if (state[k] && !state[k].name) setPoint(k, state[k]);
  setCat(fromHash.cat || (weather && weather.cat) || "snow", { manual: !!fromHash.cat || !weather });
  if (state.origin && state.dest) updateRoutes({ fit: true });
  else if (!mobile()) inputs.origin.focus();
}
