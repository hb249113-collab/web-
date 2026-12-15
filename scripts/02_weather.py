# scripts/02_weather.py
# 観測所ごとの日別気象から天候区分（clear / rain / snow）を作り、事故に結合する。
#
# データ源:
#   - data/raw/jma_<観測所名>*.csv があれば気象庁CSV（推奨・観測値）を使う
#   - なければ Open-Meteo Historical Weather API（再解析の推定値）で観測所の座標の値を取る
import glob
import time

import numpy as np
import pandas as pd
import requests
from scipy.spatial import cKDTree

# 観測所名: (緯度, 経度) ※おおよその値。気象庁の地点情報で置き換える
STATIONS = {
    "福井": (36.055, 136.222),
    "敦賀": (35.653, 136.062),
    "大野": (35.983, 136.497),
    "今庄": (35.772, 136.200),
}
COL_PRECIP, COL_SNOWFALL, COL_DEPTH = 1, 4, 7  # 気象庁CSV：print で確認して合わせる


def load_jma(name, paths):
    frames = []
    for path in paths:
        raw = pd.read_csv(path, encoding="cp932", header=None, skiprows=3)
        raw = raw[raw[0].astype(str).str.match(r"\d{4}/\d{1,2}/\d{1,2}")]
        frames.append(pd.DataFrame({
            "date": pd.to_datetime(raw[0]).dt.strftime("%Y-%m-%d"),
            "precip_mm": pd.to_numeric(raw[COL_PRECIP], errors="coerce"),
            "snowfall_cm": pd.to_numeric(raw[COL_SNOWFALL], errors="coerce"),
            "snow_depth_cm": pd.to_numeric(raw[COL_DEPTH], errors="coerce"),
        }))
    return pd.concat(frames)


def load_open_meteo(name, start, end):
    lat, lon = STATIONS[name]
    r = requests.get("https://archive-api.open-meteo.com/v1/archive", params={
        "latitude": lat, "longitude": lon, "start_date": start, "end_date": end,
        "daily": "precipitation_sum,snowfall_sum", "hourly": "snow_depth",
        "timezone": "Asia/Tokyo",
    }, timeout=60)
    r.raise_for_status()
    j = r.json()
    daily = pd.DataFrame({
        "date": j["daily"]["time"],
        "precip_mm": j["daily"]["precipitation_sum"],
        "snowfall_cm": j["daily"]["snowfall_sum"],
    })
    hourly = pd.DataFrame({"time": pd.to_datetime(j["hourly"]["time"]),
                           "depth_m": j["hourly"]["snow_depth"]})
    hourly["date"] = hourly["time"].dt.strftime("%Y-%m-%d")
    depth = (hourly.groupby("date")["depth_m"].max() * 100).rename("snow_depth_cm")
    return daily.merge(depth, on="date", how="left")


acc = pd.read_csv("data/processed/accidents_raw_fukui.csv")
start, end = acc["date"].min(), acc["date"].max()

frames = []
for name in STATIONS:
    paths = sorted(glob.glob(f"data/raw/jma_{name}*.csv"))
    if paths:
        df = load_jma(name, paths); df["source"] = "jma"
    else:
        df = load_open_meteo(name, start, end); df["source"] = "open-meteo"
        time.sleep(1)
    df = df.fillna(0)
    df["station"] = name
    frames.append(df)
    print(name, df["source"].iloc[0], len(df), "日")
weather = pd.concat(frames, ignore_index=True)


def classify(r):
    # 再解析値はごく小さな降雪が毎日のように出るので、Open-Meteo のときは閾値を 1cm にする
    snow_th = 0 if r.source == "jma" else 1.0
    if r.snowfall_cm > snow_th or r.snow_depth_cm >= 1:
        return "snow"
    if r.precip_mm >= 1:
        return "rain"
    return "clear"


weather["cat"] = weather.apply(classify, axis=1)
weather.to_csv("data/processed/weather_daily.csv", index=False)

# 分母：観測所 × 区分ごとの日数
day_counts = weather.groupby(["station", "cat"]).size().rename("days").reset_index()
day_counts.to_csv("data/processed/day_counts.csv", index=False)

# 事故に最寄り観測所を付ける（狭い範囲なので緯度経度のままの距離で十分）
names = list(STATIONS)
tree = cKDTree(np.array([STATIONS[n] for n in names]))
_, idx = tree.query(acc[["lat", "lon"]].to_numpy())
acc["station"] = [names[i] for i in idx]

acc = acc.merge(weather[["station", "date", "cat", "snow_depth_cm"]],
                on=["station", "date"], how="left")
acc.to_csv("data/processed/accidents_fukui.csv", index=False)

print(day_counts.pivot(index="station", columns="cat", values="days"))
print(acc["cat"].value_counts(dropna=False))
