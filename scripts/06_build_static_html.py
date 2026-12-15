# scripts/06_build_static_html.py
# Flask 版の画面（app/templates/index.html）から、静的版の docs/index.html を作る。
# サーバーの /api/... を呼んでいる箇所を、docs/engine.js の関数呼び出しに置き換えるだけ。
# 画面を直したら app/templates/index.html を編集し、このスクリプトを再実行する。
from pathlib import Path

src = Path("app/templates/index.html").read_text()

REPLACE = [
    # 検索エンジンに載せない（URL を知っている人だけが見る想定）
    ('<meta charset="utf-8">',
     '<meta charset="utf-8">\n  <meta name="robots" content="noindex, nofollow">'),
    ("<script>\nconst BOUNDS = {{ bounds | tojson }};   // [south, west, north, east]",
     '<script type="module">\nimport { load, api } from "./engine.js";\n'
     'document.querySelector("#status").textContent = "道路データを読み込み中…";\n'
     "const BOUNDS = await load();   // [south, west, north, east]\n"
     'document.querySelector("#status").textContent = "";'),
    ("const r = await fetch(`/api/reverse?lat=${latlng[0]}&lon=${latlng[1]}`).then(r => r.json()).catch(() => null);",
     "const r = await api.reverse(latlng[0], latlng[1]).catch(() => null);"),
    ('const r = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`).then(r => r.json()).catch(() => ({ error: "検索できませんでした" }));',
     'const r = await api.geocode(q).catch(() => ({ error: "検索できませんでした" }));'),
    ("const data = await fetch(`/api/risk?cat=${cat}`).then(r => r.json());",
     "const data = await api.risk(cat);"),
    ("""  const res = await fetch("/api/routes", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ origin: state.origin, dest: state.dest, cat: state.cat }),
  }).catch(() => null);
  if (seq !== routeSeq) return;
  const r = res ? await res.json() : { error: "サーバーに接続できません" };
  if (!res || !res.ok) { $("#cards").innerHTML = ""; return showStatus(r.error, true); }""",
     """  await new Promise(requestAnimationFrame);   // 「計算中…」を先に画面に出す
  let r;
  try { r = await api.routes(state.origin, state.dest, state.cat); }
  catch (e) { if (seq !== routeSeq) return; $("#cards").innerHTML = ""; return showStatus(e.message, true); }
  if (seq !== routeSeq) return;"""),
    ('const w = await fetch("/api/weather_now").then(r => r.ok ? r.json() : null).catch(() => null);',
     "const w = await api.weatherNow().catch(() => null);"),
    ("<footer>出典：",
     '<footer><a href="%E6%A7%8B%E6%88%90%E3%81%A8%E3%82%BB%E3%83%83%E3%83%88%E3%82%A2%E3%83%83%E3%83%97%E8%A7%A3%E8%AA%AC.pdf" target="_blank">📄 構成とセットアップの解説（PDF）</a><br>出典：'),
]
out = src
for old, new in REPLACE:
    assert out.count(old) == 1, f"置き換え対象が見つからない: {old[:40]}"
    out = out.replace(old, new)
assert "fetch(" not in out.split('<script type="module">')[1], "まだサーバー呼び出しが残っている"
Path("docs/index.html").write_text(out)
print("docs/index.html を作成")
