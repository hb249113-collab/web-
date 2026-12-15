# scripts/04_edge_risk.py
# 事故を最寄りの道路区間（30m以内）に割り当て、天候別の危険度を「積み上げ式」で付ける。
#
#   risk_clear = 基礎        （天候に関係なくその道で起きる事故。元々危ない道）
#   risk_rain  = 基礎 + 濡れ路面
#   risk_snow  = 基礎 + 濡れ路面 + 凍結・積雪
#
# 各層は「その条件の日1日あたりの事故件数 × 365」（年換算件数）。
#   基礎       : 全事故      ÷ 全日数
#   濡れ路面   : 路面=湿潤 または 天候=雨 の事故       ÷ 雨の日＋雪の日の日数
#   凍結・積雪 : 路面=凍結/積雪 または 天候=雪 の事故  ÷ 雪の日の日数
# 層を足し算するので、どの道路でも 雪 ≥ 雨 ≥ 晴れ が必ず成り立つ。
# 雪の日は日数が少ないため、雪の事故1件は晴れの事故1件より重く数えられる。
import geopandas as gpd
import osmnx as ox
import pandas as pd

MAX_DIST_M = 30
TENKO_RAIN, TENKO_SNOW = 3, 5            # 天候コード：3=雨, 5=雪
ROMEN_WET, ROMEN_ICE = {2}, {3, 4}        # 路面状態：2=湿潤, 3=凍結, 4=積雪

G = ox.load_graphml("data/processed/fukui_drive.graphml")
Gp = ox.project_graph(G)                  # メートル単位の座標系に投影（ノードIDは同じ）

acc = pd.read_csv("data/processed/accidents_fukui.csv")
days = (pd.read_csv("data/processed/day_counts.csv")
        .pivot(index="station", columns="cat", values="days").fillna(0))
d_all = days.sum(axis=1)
d_wet = days["rain"] + days["snow"]
d_snow = days["snow"]

acc["wet"] = acc["romen"].isin(ROMEN_WET) | (acc["tenko"] == TENKO_RAIN)
acc["ice"] = acc["romen"].isin(ROMEN_ICE) | (acc["tenko"] == TENKO_SNOW)
acc["w_base"] = 365 / acc["station"].map(d_all)
acc["w_wet"] = (365 / acc["station"].map(d_wet)).where(acc["wet"], 0.0)
acc["w_ice"] = (365 / acc["station"].map(d_snow)).where(acc["ice"], 0.0)

# グラフの範囲内の事故だけ使う
west, south, east, north = ox.graph_to_gdfs(G, edges=False).total_bounds
acc = acc[acc["lon"].between(west, east) & acc["lat"].between(south, north)]

pts = gpd.GeoSeries(gpd.points_from_xy(acc["lon"], acc["lat"]), crs="EPSG:4326")
pts = pts.to_crs(Gp.graph["crs"])
nearest, dist = ox.distance.nearest_edges(Gp, X=pts.x.to_numpy(), Y=pts.y.to_numpy(),
                                          return_dist=True)

LAYERS = ["base", "wet", "ice"]
for _, _, d in G.edges(data=True):
    for l in LAYERS:
        d[f"r_{l}"] = 0.0
    d["n_acc"] = 0


def add(u, v, k, row):
    e = G[u][v][k]
    for l in LAYERS:
        e[f"r_{l}"] += row[f"w_{l}"]
    e["n_acc"] += 1


used = 0
for (u, v, k), dd, (_, row) in zip(nearest, dist, acc.iterrows()):
    if dd > MAX_DIST_M:
        continue
    used += 1
    add(u, v, k, row)
    if G.has_edge(v, u):                  # 対向車線（逆向きの辺）にも同じ危険度を付ける
        for kk in G[v][u]:
            add(v, u, kk, row)

for _, _, d in G.edges(data=True):
    d["risk_clear"] = d["r_base"]
    d["risk_rain"] = d["r_base"] + d["r_wet"]
    d["risk_snow"] = d["r_base"] + d["r_wet"] + d["r_ice"]

ox.save_graphml(G, "data/processed/fukui_risk.graphml")
print(f"{used}/{len(acc)} 件を道路に割り当て（濡れ {int(acc.wet.sum())} 件, 凍結・積雪 {int(acc.ice.sum())} 件）")
edges = ox.graph_to_gdfs(G, nodes=False)
for c in ["clear", "rain", "snow"]:
    r = edges[f"risk_{c}"]
    print(c, "危険度>0 の区間", int((r > 0).sum()), "合計", round(r.sum(), 1),
          "分位(50/90/99%)", [round(x, 2) for x in r[r > 0].quantile([.5, .9, .99])])
