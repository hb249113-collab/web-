# scripts/06_build_static_html.py
# Flask 版の画面から、GitHub Pages 用の静的版を docs/ に作る。
#   app/templates/index.html → docs/index.html（API の読み込み先だけ engine.js に差し替え）
#   app/static/style.css, ui.js → docs/static/
# 画面を直したら app/ 側を編集して、このスクリプトを再実行する。
import hashlib
import shutil
from pathlib import Path

DOCS = Path("docs")
src = Path("app/templates/index.html").read_text()
old = 'import { api } from "./static/api_server.js";'
assert src.count(old) == 1, "index.html の API 読み込み行が見つからない"
(DOCS / "static").mkdir(exist_ok=True)
for name in ["style.css", "ui.js"]:
    shutil.copy(Path("app/static") / name, DOCS / "static" / name)

# 中身が変わると版番号も変わるので、更新直後に古いキャッシュと新しいファイルが混ざらない
h = hashlib.sha1()
for f in ["static/style.css", "static/ui.js", "engine.js", "data/graph.json"]:
    h.update((DOCS / f).read_bytes())
v = "?v=" + h.hexdigest()[:8]
html = (src.replace(old, f'import {{ api }} from "./engine.js{v}";')
           .replace('import { start } from "./static/ui.js";', f'import {{ start }} from "./static/ui.js{v}";')
           .replace('href="static/style.css"', f'href="static/style.css{v}"'))
(DOCS / "index.html").write_text(html)
print("docs/index.html と docs/static/ を更新")
