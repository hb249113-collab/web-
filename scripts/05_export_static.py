# scripts/05_export_static.py
# 危険度付きの道路グラフを、ブラウザだけで動く静的版（GitHub Pages）用の JSON に書き出す。
# 出力: docs/data/graph.json
#
# サイズを小さくするため、値は整数に丸めて列ごとの配列で持つ。
#   座標      : 度 × 1e5（約1m精度）
#   長さ      : m × 100
#   所要時間  : 秒 × 100
#   危険度    : × 1,000,000（経路の選び方が Flask 版と変わらない精度）
# 対向車線は同じ形状なので、形状（geoms）は1本だけ持ち、辺からは番号と向きで参照する。
import json
from pathlib import Path

import osmnx as ox

CATS = ["clear", "rain", "snow"]
OUT = Path("docs/data/graph.json")

G = ox.load_graphml("data/processed/fukui_risk.graphml",
                    edge_dtypes={f"risk_{c}": float for c in CATS} | {"n_acc": int})
edges = ox.graph_to_gdfs(G, nodes=False)

node_ids = list(G.nodes)
nidx = {n: i for i, n in enumerate(node_ids)}
nodes = []
for n in node_ids:
    nodes += [round(G.nodes[n]["x"] * 1e5), round(G.nodes[n]["y"] * 1e5)]

out = {k: [] for k in ["u", "v", "len", "tt", "rc", "rr", "rs", "n", "g"]}
geoms, gidx = [], {}
for (u, v, k), row in edges.iterrows():
    coords = [(round(x * 1e5), round(y * 1e5)) for x, y in row.geometry.coords]
    key = tuple(coords)
    if key in gidx:
        g = gidx[key]
    elif tuple(reversed(coords)) in gidx:
        g = ~gidx[tuple(reversed(coords))]     # 負の番号 = 逆向きにたどる
    else:
        g = gidx[key] = len(geoms)
        geoms.append([c for xy in coords for c in xy])
    out["u"].append(nidx[u]); out["v"].append(nidx[v])
    out["len"].append(round(row["length"] * 100))
    out["tt"].append(round(row["travel_time"] * 100))
    out["rc"].append(round(row["risk_clear"] * 1_000_000))
    out["rr"].append(round(row["risk_rain"] * 1_000_000))
    out["rs"].append(round(row["risk_snow"] * 1_000_000))
    out["n"].append(int(row["n_acc"]))
    out["g"].append(g)

west, south, east, north = edges.total_bounds
data = {"bounds": [south, west, north, east], "nodes": nodes, "edges": out, "geoms": geoms}
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(data, separators=(",", ":")))
print(f"ノード {len(node_ids)} / 辺 {len(out['u'])} / 形状 {len(geoms)} → {OUT}（{OUT.stat().st_size/1e6:.1f} MB）")
