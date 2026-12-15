# scripts/06_build_static_html.py
# Flask 版の画面から、GitHub Pages 用の静的版を docs/ に作る。
#   app/templates/index.html → docs/index.html（API の読み込み先だけ engine.js に差し替え）
#   app/static/style.css, ui.js → docs/static/
# 画面を直したら app/ 側を編集して、このスクリプトを再実行する。
import shutil
from pathlib import Path

DOCS = Path("docs")
src = Path("app/templates/index.html").read_text()
old = 'import { api } from "./static/api_server.js";'
assert src.count(old) == 1, "index.html の API 読み込み行が見つからない"
(DOCS / "index.html").write_text(src.replace(old, 'import { api } from "./engine.js";'))

(DOCS / "static").mkdir(exist_ok=True)
for name in ["style.css", "ui.js"]:
    shutil.copy(Path("app/static") / name, DOCS / "static" / name)
print("docs/index.html と docs/static/ を更新")
