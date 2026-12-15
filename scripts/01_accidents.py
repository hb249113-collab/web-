# scripts/01_accidents.py
# 警察庁「本票」CSVから福井県分を抽出し、度分秒の座標を10進数に直す
import glob
import re

import pandas as pd

FUKUI_CODE = 52  # 都道府県コード（福井県）。座標が福井市付近に集まることで確認済み


def norm(col):
    return re.sub(r"[\s　]", "", col)  # 半角・全角スペースを除去


def dms_to_deg(s, deg_digits):
    s = str(s).strip().zfill(deg_digits + 7)
    d = int(s[:deg_digits])
    m = int(s[deg_digits:deg_digits + 2])
    sec = int(s[deg_digits + 2:]) / 1000
    return d + m / 60 + sec / 3600


frames = []
for path in sorted(glob.glob("data/raw/honhyo_*.csv")):
    df = pd.read_csv(path, encoding="cp932", dtype=str)
    df.columns = [norm(c) for c in df.columns]
    frames.append(df)
    print(path, len(df), "行")
df = pd.concat(frames, ignore_index=True)

df = df[pd.to_numeric(df["都道府県コード"], errors="coerce") == FUKUI_CODE].copy()
df = df.dropna(subset=["地点緯度（北緯）", "地点経度（東経）"])

df["lat"] = df["地点緯度（北緯）"].map(lambda s: dms_to_deg(s, 2))
df["lon"] = df["地点経度（東経）"].map(lambda s: dms_to_deg(s, 3))
# 福井県のおおよその範囲外（座標の欠損・誤り）を除く
df = df[df["lat"].between(35.3, 36.4) & df["lon"].between(135.4, 136.9)]

df["date"] = pd.to_datetime(dict(
    year=df["発生日時年"].astype(int),
    month=df["発生日時月"].astype(int),
    day=df["発生日時日"].astype(int),
)).dt.strftime("%Y-%m-%d")
df["hour"] = df["発生日時時"].astype(int)

out = df.rename(columns={"天候": "tenko", "路面状態": "romen"})[
    ["date", "hour", "lat", "lon", "tenko", "romen"]
].drop_duplicates()
out.to_csv("data/processed/accidents_raw_fukui.csv", index=False)
print(len(out), "件", out["date"].min(), "〜", out["date"].max())
