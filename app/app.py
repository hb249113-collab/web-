# app/app.py
# 福井 雪道セーフルート：Flask + NetworkX（発展プラン）
#   GET  /                 画面
#   GET  /api/bounds       道路網の範囲
#   GET  /api/risk         天候別の危険な道路区間（危険レベル付き）
#   POST /api/routes       パレート最適な候補ルート（最大4本）とおすすめ
#   GET  /api/geocode      地名・住所の検索（Photon + 国土地理院）
#   GET  /api/reverse      座標 → 町名（国土地理院）
#   GET  /api/weather_now  今の天気から天候区分を判定（Open-Meteo）
import math
import re
from functools import lru_cache
from pathlib import Path

import networkx as nx
import osmnx as ox
import requests
from flask import Flask, jsonify, render_template, request

from pareto import ALPHAS, finalize, pareto, pick
from weather_now import current_weather

BASE = Path(__file__).resolve().parent.parent
CATS = ["clear", "rain", "snow"]
PENALTY_M = 1000          # 危険度1あたりの遠回り許容量（m）
TIE = 0.01                # 長さがほぼ同じ道なら速いほうを選ぶための、ごく小さな所要時間の重み
# 危険レベルのしきい値（年換算の事故件数）。天候に関係なく同じ基準で塗るので、雪の日ほど赤くなる
LEVELS = [(1.0, 3), (0.45, 2), (0.0, 1)]
MAX_SNAP_M = 400          # 指定地点から道路までこれ以上離れていたら範囲外とする
UA = {"User-Agent": "fukui-safe-route-prototype/0.3"}

G = ox.load_graphml(BASE / "data/processed/fukui_risk.graphml",
                    edge_dtypes={f"risk_{c}": float for c in CATS} | {"n_acc": int})
EDGES = ox.graph_to_gdfs(G, nodes=False)
WEST, SOUTH, EAST, NORTH = EDGES.total_bounds
COORDS = {idx: [[lat, lon] for lon, lat in g.coords] for idx, g in zip(EDGES.index, EDGES.geometry)}

# 天候 × α ごとの重みを事前計算（毎回 Python 関数で重みを計算するより速い）
for _, _, d in G.edges(data=True):
    for c in CATS:
        for i, a in enumerate(ALPHAS):
            d[f"w_{c}_{i}"] = d["length"] + a * PENALTY_M * d[f"risk_{c}"] + TIE * d["travel_time"]

app = Flask(__name__)


def level_of(r):
    if r <= 0:
        return 0
    return next(lv for th, lv in LEVELS if r >= th)


def haversine_m(lat1, lon1, lat2, lon2):
    p = math.pi / 180
    a = (math.sin((lat2 - lat1) * p / 2) ** 2
         + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin((lon2 - lon1) * p / 2) ** 2)
    return 12742000 * math.asin(math.sqrt(a))


def snap(lat, lon):
    n = ox.distance.nearest_nodes(G, X=lon, Y=lat)
    return n, haversine_m(lat, lon, G.nodes[n]["y"], G.nodes[n]["x"])


def summarize(path, cat, weight):
    coords, length, ttime, risk, spots = [], 0.0, 0.0, 0.0, []
    for u, v in zip(path[:-1], path[1:]):
        k = min(G[u][v], key=lambda kk: G[u][v][kk][weight])
        e = G[u][v][k]
        r = e[f"risk_{cat}"]
        length += e["length"]; ttime += e["travel_time"]; risk += r
        c = COORDS[(u, v, k)]
        if level_of(r) >= 2:              # 危険以上の区間は「危険箇所」として地図に出す
            spots.append({"at": c[len(c) // 2], "level": level_of(r), "n": e["n_acc"]})
        coords += c
    return {"coords": coords, "distance_km": round(length / 1000, 2),
            "duration_min": round(ttime / 60, 1), "risk": round(risk, 2), "spots": spots,
            "_t": ttime, "_r": risk}


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/bounds")
def bounds():
    return jsonify([SOUTH, WEST, NORTH, EAST])


@app.get("/api/risk")
def risk():
    cat = request.args.get("cat", "clear")
    if cat not in CATS:
        return jsonify({"error": "cat は clear / rain / snow"}), 400
    col = f"risk_{cat}"
    hot = EDGES[EDGES[col] > 0]
    seen, out = set(), []
    for (u, v, k), r in zip(hot.index, hot[col]):
        if (v, u) in seen:                # 対向車線は同じ線なので1本だけ送る
            continue
        seen.add((u, v))
        out.append({"coords": COORDS[(u, v, k)], "level": level_of(r), "risk": round(r, 2)})
    counts = {lv: sum(o["level"] == lv for o in out) for _, lv in LEVELS}
    return jsonify({"segments": out, "counts": counts})


@app.post("/api/routes")
def routes():
    q = request.get_json()
    cat = q.get("cat", "clear")
    if cat not in CATS:
        return jsonify({"error": "cat は clear / rain / snow"}), 400
    (s, ds), (t, dt) = snap(*q["origin"]), snap(*q["dest"])
    if ds > MAX_SNAP_M or dt > MAX_SNAP_M:
        return jsonify({"error": "福井市の外です。福井市内の地点を選んでください"}), 400
    if s == t:
        return jsonify({"error": "出発地と目的地が近すぎます"}), 400

    cands, seen = [], set()
    for i in range(len(ALPHAS)):
        weight = f"w_{cat}_{i}"
        try:
            path = nx.shortest_path(G, s, t, weight=weight)
        except nx.NetworkXNoPath:
            return jsonify({"error": "経路が見つかりません。地点を少しずらしてください"}), 404
        if tuple(path) in seen:           # 同じ道になった候補は1つにする
            continue
        seen.add(tuple(path))
        cands.append(summarize(path, cat, weight))
    return jsonify(finalize(pick(pareto(cands))))


# ---------- 地名検索 ----------

def in_bounds(lat, lon, margin=0.01):
    return SOUTH - margin <= lat <= NORTH + margin and WEST - margin <= lon <= EAST + margin


@lru_cache(maxsize=512)
def geocode_cached(q):
    results, errors = [], 0
    try:  # Photon（OpenStreetMap）：施設名・駅名に強い
        r = requests.get("https://photon.komoot.io/api/", headers=UA, timeout=5, params={
            "q": q, "limit": 10, "lang": "default", "lat": (SOUTH + NORTH) / 2, "lon": (WEST + EAST) / 2,
            "bbox": f"{WEST},{SOUTH},{EAST},{NORTH}"})
        r.raise_for_status()
        for f in r.json()["features"]:
            p = f["properties"]; lon, lat = f["geometry"]["coordinates"]
            sub = " ".join(x for x in [p.get("city"), p.get("locality") or p.get("district"),
                                       p.get("street") if p.get("name") else None] if x)
            results.append({"name": p.get("name") or p.get("street") or "", "sub": sub, "lat": lat, "lon": lon})
    except Exception:
        errors += 1
    try:  # 国土地理院：住所に強い
        r = requests.get("https://msearch.gsi.go.jp/address-search/AddressSearch",
                         headers=UA, timeout=5, params={"q": q})
        r.raise_for_status()
        for f in r.json()[:30]:
            lon, lat = f["geometry"]["coordinates"]
            results.append({"name": re.sub(r"^福井県(?=福井市)", "", f["properties"]["title"]),
                            "sub": "住所", "lat": lat, "lon": lon})
    except Exception:
        errors += 1
    if errors == 2:
        raise RuntimeError("geocoding failed")

    seen, out = set(), []
    for x in results:
        key = (x["name"], round(x["lat"], 3), round(x["lon"], 3))
        if not x["name"] or key in seen or not in_bounds(x["lat"], x["lon"]):
            continue
        seen.add(key)
        out.append(x)
    return out[:8]


@app.get("/api/geocode")
def geocode():
    q = request.args.get("q", "").strip()
    if len(q) < 2:
        return jsonify({"results": []})
    try:
        return jsonify({"results": geocode_cached(q)})
    except RuntimeError:
        return jsonify({"error": "検索サービスに接続できません"}), 502


@lru_cache(maxsize=2048)
def reverse_cached(lat, lon):
    try:
        r = requests.get("https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress",
                         headers=UA, timeout=5, params={"lat": lat, "lon": lon})
        name = r.json()["results"]["lv01Nm"]
        if name and name != "－":
            return f"{name}付近"
    except Exception:
        pass
    return None


@app.get("/api/reverse")
def reverse():
    lat = round(float(request.args["lat"]), 5)
    lon = round(float(request.args["lon"]), 5)
    return jsonify({"name": reverse_cached(lat, lon) or f"{lat:.4f}, {lon:.4f}"})


# ---------- 今の天気 ----------

@app.get("/api/weather_now")
def weather_now():
    lat = float(request.args.get("lat", 36.06))
    lon = float(request.args.get("lon", 136.22))
    try:
        return jsonify(current_weather(lat, lon))
    except requests.RequestException:
        return jsonify({"cat": None}), 503   # 取れないときは手動選択に任せる


if __name__ == "__main__":
    # グラフ読み込みが重いので、自動再起動で2回読まないよう use_reloader=False
    app.run(debug=True, port=5000, use_reloader=False)
