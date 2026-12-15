// app/static/api_server.js
// Flask 版：画面（ui.js）からの呼び出しを、サーバーの /api/... に送る。
// 静的版（GitHub Pages）では、代わりに docs/engine.js がブラウザ内で同じ処理をする。
async function call(url, opts) {
  const res = await fetch(url, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "サーバーに接続できません");
  return body;
}

export const api = {
  load: () => call("api/bounds"),
  risk: (cat) => call(`api/risk?cat=${cat}`),
  routes: (origin, dest, cat) => call("api/routes", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ origin, dest, cat }),
  }),
  geocode: (q) => call(`api/geocode?q=${encodeURIComponent(q)}`),
  reverse: (lat, lon) => call(`api/reverse?lat=${lat}&lon=${lon}`),
  weatherNow: (lat = 36.06, lon = 136.22) => call(`api/weather_now?lat=${lat}&lon=${lon}`)
    .then(w => { if (!w.cat) throw new Error("天気を取得できません"); return w; }),
};
