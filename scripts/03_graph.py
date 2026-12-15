# scripts/03_graph.py
# OpenStreetMap から福井市の車道ネットワークを取得し、graphml に保存する
import osmnx as ox

ox.settings.use_cache = True      # 再実行時はダウンロードを省く
ox.settings.cache_folder = "cache"
ox.settings.log_console = False

try:
    G = ox.graph_from_place("福井市, 福井県, 日本", network_type="drive")
except Exception as e:
    # 地名で取れないときは範囲（西, 南, 東, 北）で指定する（福井市中心部）
    print("place 失敗:", e)
    G = ox.graph_from_bbox((136.15, 36.00, 136.30, 36.12), network_type="drive")

G = ox.add_edge_speeds(G)         # 道路種別から速度（km/h）を推定
G = ox.add_edge_travel_times(G)   # 所要時間（秒）を計算
ox.save_graphml(G, "data/processed/fukui_drive.graphml")
print("ノード", len(G.nodes), "辺", len(G.edges))
