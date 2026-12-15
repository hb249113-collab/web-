# 福井 雪道セーフルート（発展プラン：OSMnx + NetworkX + Flask + Leaflet + パレート最適 + 天候自動判定）

福井市内で出発地と目的地を指定すると、過去の事故データから「事故の多い道」を避けたルートを、
路面状態（乾燥・雨・雪）に合わせて最大4本提案する。所要時間と危険度のトレードオフ（例：+2分で危険 −40%）を比べて選べる。

公開版：https://hb249113-collab.github.io/web-/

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
python scripts/05_export_static.py   # 静的版のデータ（docs/data/graph.json）
python app/app.py                # http://localhost:5000
```

## 画面の使い方

- 出発地・目的地は、名前・住所を入力して候補から選ぶ（Enter で先頭の候補）か、地図をクリックする。ピンはドラッグで動かせる。出発地の欄の照準ボタンで現在地を使える
- 路面（乾燥 / 雨 / 雪・凍結）は、開いたときの福井市の天気（Open-Meteo）から自動で選ぶ。変えたあとは「自動に戻す」で戻せる
- ルート候補は地図上の吹き出しと一覧の両方に出る。吹き出し・線・一覧のどれを押しても選べる
- 「リンクをコピー」で、出発地・目的地・路面を含んだURLを共有できる（`#o=緯度,経度&on=名前&d=...&dn=...&w=snow`）
- スマートフォンでは、入力欄が上、ルート一覧が下（ボトムシート）になる

### UI の方針（参考にした考え方）

- 地図を画面いっぱいに使い、操作は1枚のパネルにまとめる（地図アプリの慣習に合わせる：Jakob の法則）
- 候補はパレート最適から最大4本に絞る（選択肢を増やしすぎない：Hick の法則）
- ルートの線上に所要時間の吹き出しを付け、押すと選べる（Mapbox Navigation の route callout と同じ考え方）
- 絵文字アイコン・グラデーション・どこでもカード、をやめ、アイコンは線画で統一。色はルートの青と危険度の橙〜赤だけにする（Anti-AI slop ban list）
- 背景地図は白黒にして、ルートと危険区間だけに色を持たせる

## 危険度の式（積み上げ式）

事故1件ごとの「天候」「路面状態」コードを使う。各層は「その条件の日1日あたりの事故件数 × 365」で表す。

| 天候 | 危険度 |
| --- | --- |
| 乾燥（晴れ・曇り） | 基礎（全事故 ÷ 全日数） |
| 雨 | 基礎 ＋ 濡れ路面（路面=湿潤 or 天候=雨 の事故 ÷ 雨・雪の日数） |
| 雪・凍結 | 基礎 ＋ 濡れ路面 ＋ 凍結・積雪（路面=凍結/積雪 or 天候=雪 の事故 ÷ 雪の日数） |

層を足し算するので、どの道路でも 雪 ≥ 雨 ≥ 晴れ になる。危険レベル（注意 / 危険 ≥0.45 / 非常に危険 ≥1.0）は天候に関係なく同じしきい値で塗る。

## 経路の重みと候補の選び方（発展プラン）

辺の重み = 長さ(m) + α × 1000 × 危険度（＋ 長さが同じ道なら速いほうを選ぶための 0.01 × 所要時間(秒)）。

1. α を 0, 0.1, 0.2, 0.3, 0.5, 1, 2, 3, 5, 8, 12, 20 の12段階に変えてダイクストラ法を解き、同じ道を除く（重み付き和法）
2. 所要時間でも危険度でも他の候補に負けているルートを捨てる（パレート最適）
3. 5本以上残ったら、最速・最も安全と、両端を結ぶ線から最も離れた「ひざ」（少しの遠回りで危険が大きく減る点）を残して最大4本にする
4. 遠回りが「3分 または 最速の20%」以内で危険度が最も低い候補を「おすすめ」にする

処理は `app/pareto.py`（Flask 版）と `docs/engine.js`（静的版）に同じ内容で書いている。
福井市内のランダムな30区間 × 2天候で、両者の候補・時間・距離・おすすめが一致することを確認した。

今の天候の判定（`app/weather_now.py`）：天気コードが雪・今の降雪あり・今日の積雪1cm以上なら「雪・凍結」、
天気コードが雨・今の降水0.5mm以上なら「雨」、それ以外は「乾燥」。Open-Meteo の予報値なので、画面では「自動で選択」と明示し、手動で変えられる。

## 静的版（GitHub Pages）

`docs/` フォルダは、サーバーなしでブラウザだけで動く版です。GitHub Pages で `main` ブランチの `/docs` を公開しています。

| ファイル | 役割 |
| --- | --- |
| `docs/index.html`, `docs/static/` | 画面。`scripts/06_build_static_html.py` が `app/templates/index.html` と `app/static/style.css`, `ui.js` から作る（直接編集しない） |
| `docs/engine.js` | `app/app.py`・`pareto.py`・`weather_now.py` と同じ処理（ダイクストラ法・パレート最適・地名検索・天気判定）を JavaScript で行う |
| `docs/data/graph.json` | 危険度付き道路グラフ。`scripts/05_export_static.py` が `fukui_risk.graphml` から作る |
| `docs/構成とセットアップ解説.pdf` | 初学者向けの解説資料 |

データや画面を変えたら、次を実行してからコミットする。

```bash
python scripts/05_export_static.py      # データを変えたとき
python scripts/06_build_static_html.py  # 画面（app/templates/index.html, app/static/）を変えたとき
```

ローカルで確認するときは `cd docs && python -m http.server 8000` で http://localhost:8000 を開く
（`index.html` をダブルクリックで開くと、データを読み込めず動かない）。

公開ページには `noindex` を付けて検索エンジンに載らないようにしているが、URL を知っていれば誰でも見られる。

## データの出典とライセンス

- 道路網データ（`data/processed/fukui_risk.graphml`、`docs/data/graph.json`）は © OpenStreetMap contributors のデータから作成しており、[Open Database License（ODbL）](https://opendatacommons.org/licenses/odbl/) の下で提供します。
- 事故データ（`data/processed/accidents_*.csv` と、それをもとにした危険度）は、警察庁「[交通事故統計情報のオープンデータ](https://www.npa.go.jp/publications/statistics/koutsuu/opendata/index_opendata.html)」を加工して作成したものです。
- 気象データ（`data/processed/weather_daily.csv`）は [Open-Meteo](https://open-meteo.com/) のデータ（CC BY 4.0）を加工して作成したものです。
