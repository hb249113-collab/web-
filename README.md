# 福井 雪道セーフルート（標準プラン：OSMnx + NetworkX + Flask + Leaflet）

地図で出発地・目的地をクリックし、天候と「安全重視 α」を選ぶと、
最短ルート（青点線）と事故リスクを避けた安全ルート（緑）を表示して比較する。

## セットアップ

```bash
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## データ

| データ | 取得方法 | 置き場所 |
| --- | --- | --- |
| 警察庁 交通事故統計オープンデータ（本票） | `curl -o data/raw/honhyo_2024.csv https://www.npa.go.jp/publications/statistics/koutsuu/opendata/2024/honhyo_2024.csv`（2021〜2024年分） | `data/raw/honhyo_YYYY.csv` |
| 気象（日別の降水・降雪・積雪） | 気象庁CSVを `data/raw/jma_福井.csv` などで置けばそれを使う。無ければ Open-Meteo Historical API から自動取得 | 自動 |
| 道路網 | OpenStreetMap（OSMnx が自動取得） | 自動 |

## 実行順

```bash
python scripts/01_accidents.py   # 福井県（コード52）抽出・度分秒→10進
python scripts/02_weather.py     # 日ごとの天候区分（clear/rain/snow）と日数表、事故へ結合
python scripts/03_graph.py       # 福井市の道路グラフ取得（初回 約3分）
python scripts/04_edge_risk.py   # 事故を30m以内の道路区間に割り当て
python app/app.py                # http://localhost:5000
```

## 画面の使い方

- 出発地・目的地は、地名・住所・施設名を入力して候補から選ぶ（Photon と国土地理院で検索）か、地図をクリックして指定する。ピンはドラッグで動かせる。◎ で現在地を出発地にできる
- 道路の状態は、起動時に Open-Meteo の「今の福井市の天気」から自動で選ぶ。手動でも切り替えられる
- ルート候補は「最短 / バランス / 安全優先」の3本。同じ道になった候補は1枚のカードにまとめる。遠回りが「3分 または 最短の20%」以内で、危険度を最も減らせる候補に「おすすめ」を付ける

## 危険度の式（積み上げ式）

事故1件ごとの「天候」「路面状態」コードを使う。各層は「その条件の日1日あたりの事故件数 × 365」で表す。

| 天候 | 危険度 |
| --- | --- |
| 晴れ・曇り | 基礎（全事故 ÷ 全日数） |
| 雨 | 基礎 ＋ 濡れ路面（路面=湿潤 or 天候=雨 の事故 ÷ 雨・雪の日数） |
| 雪・凍結 | 基礎 ＋ 濡れ路面 ＋ 凍結・積雪（路面=凍結/積雪 or 天候=雪 の事故 ÷ 雪の日数） |

層を足し算するので、どの道路でも 雪 ≥ 雨 ≥ 晴れ になる。危険レベル（注意 / 危険 ≥0.45 / 非常に危険 ≥1.0）は天候に関係なく同じしきい値で塗る。

## 経路の重み

辺の重み = 長さ(m) + α × 1000 × 危険度。α は 最短 0 / バランス 0.2 / 安全優先 2。
（福井市内のランダムな25区間で、バランスは平均 +1.5分で危険度 −55〜65%、安全優先は +3分で −92%）

## 静的版（GitHub Pages）

`docs/` フォルダは、サーバーなしでブラウザだけで動く版です。GitHub Pages で `main` ブランチの `/docs` を公開しています。

| ファイル | 役割 |
| --- | --- |
| `docs/index.html` | 画面。`scripts/06_build_static_html.py` が Flask 版の画面から自動で作る（直接編集しない） |
| `docs/engine.js` | `app/app.py` と同じ処理（ダイクストラ法・地名検索・天気判定）を JavaScript で行う |
| `docs/data/graph.json` | 危険度付き道路グラフ。`scripts/05_export_static.py` が `fukui_risk.graphml` から作る |
| `docs/構成とセットアップ解説.pdf` | 初学者向けの解説資料 |

データや画面を変えたら、次を実行してからコミットする。

```bash
python scripts/05_export_static.py      # データを変えたとき
python scripts/06_build_static_html.py  # 画面（app/templates/index.html）を変えたとき
```

ローカルで確認するときは `cd docs && python -m http.server 8000` で http://localhost:8000 を開く
（`index.html` をダブルクリックで開くと、データを読み込めず動かない）。

公開ページには `noindex` を付けて検索エンジンに載らないようにしているが、URL を知っていれば誰でも見られる。

## データの出典とライセンス

- 道路網データ（`data/processed/fukui_risk.graphml`、`docs/data/graph.json`）は © OpenStreetMap contributors のデータから作成しており、[Open Database License（ODbL）](https://opendatacommons.org/licenses/odbl/) の下で提供します。
- 事故データ（`data/processed/accidents_*.csv` と、それをもとにした危険度）は、警察庁「[交通事故統計情報のオープンデータ](https://www.npa.go.jp/publications/statistics/koutsuu/opendata/index_opendata.html)」を加工して作成したものです。
- 気象データ（`data/processed/weather_daily.csv`）は [Open-Meteo](https://open-meteo.com/) のデータ（CC BY 4.0）を加工して作成したものです。
