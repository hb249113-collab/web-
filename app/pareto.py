# app/pareto.py
# 発展プラン：候補ルートの生成とパレート最適化（重み付き和法）
#
# α（安全重視の強さ）を何段階も変えてダイクストラ法を解き、重複を除いた候補から
# 「所要時間でも危険度でも他の候補に負けている」ルートを捨てる。
# 残った候補（パレート最適解）が多すぎると選びにくいので、
# 最速・最も安全・そのあいだで最も効率のよい（ひざ）ルートの最大4本に絞る。
# docs/engine.js の同名の処理と同じ結果になるようにしてある。

ALPHAS = [0, 0.1, 0.2, 0.3, 0.5, 1, 2, 3, 5, 8, 12, 20]
MAX_SHOWN = 4


def dominated(r, others):
    # 時間も危険度も同じか良く、どちらかが厳密に良いルートがあれば「負け」
    return any(o["_t"] <= r["_t"] and o["_r"] <= r["_r"] and (o["_t"] < r["_t"] or o["_r"] < r["_r"])
               for o in others)


def pareto(routes):
    front = [r for r in routes if not dominated(r, routes)]
    return sorted(front, key=lambda r: (r["_t"], r["_r"]))


def pick(front):
    """最速・最も安全と、そのあいだの「ひざ」（少しの遠回りで危険が大きく減る点）を残す"""
    if len(front) <= MAX_SHOWN:
        return front
    first, last = front[0], front[-1]
    dt, dr = (last["_t"] - first["_t"]) or 1, (first["_r"] - last["_r"]) or 1

    def gain(r):  # 0〜1 に正規化した (時間, 危険度) が、両端を結ぶ線よりどれだけ良いか
        return 1 - (r["_t"] - first["_t"]) / dt - (r["_r"] - last["_r"]) / dr

    middle = sorted(front[1:-1], key=gain, reverse=True)[:MAX_SHOWN - 2]
    return sorted([first, *middle, last], key=lambda r: r["_t"])


def recommend(routes):
    """遠回りが「3分 または 最速の20%」以内で、危険度が最も低い候補"""
    base = routes[0]
    limit = max(3.0, base["duration_min"] * 0.2)
    ok = [r for r in routes if r["duration_min"] - base["duration_min"] <= limit]
    return min(ok, key=lambda r: (r["_r"], r["_t"]))


def finalize(front):
    base = front[0]
    rec = recommend(front)
    for i, r in enumerate(front):
        r["id"] = f"r{i}"
        r["label"] = ("最速" if i == 0 else "最も安全" if i == len(front) - 1 else "バランス")
        r["extra_min"] = round(r["duration_min"] - base["duration_min"], 1)
        r["risk_cut_pct"] = round(100 * (1 - r["_r"] / base["_r"])) if base["_r"] > 0 else 0
    if len(front) == 1:
        front[0]["label"] = "最速・最も安全"
    for r in front:
        del r["_t"], r["_r"]
    return {"routes": front, "recommended": rec["id"]}
