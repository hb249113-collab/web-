# app/weather_now.py
# 発展プラン：Open-Meteo の予報APIで「今の天候」を判定する（10分間キャッシュ）
#   snow : 天気コードが雪 / 今の降雪あり / 今日の積雪が1cm以上
#   rain : 天気コードが雨・霧雨・雷雨 / 今の降水 0.5mm 以上
#   clear: それ以外
import time

import requests

SNOW_CODES = {71, 73, 75, 77, 85, 86}
RAIN_CODES = {51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99}
_cache = {}


def current_weather(lat=36.06, lon=136.22):
    key = (round(lat, 2), round(lon, 2))
    if key in _cache and time.time() - _cache[key][0] < 600:
        return _cache[key][1]
    r = requests.get("https://api.open-meteo.com/v1/forecast", timeout=10, params={
        "latitude": lat, "longitude": lon, "timezone": "Asia/Tokyo", "forecast_days": 1,
        "current": "weather_code,temperature_2m,precipitation,snowfall",
        "hourly": "snow_depth",
    })
    r.raise_for_status()
    j = r.json()
    cur = j["current"]
    depth_m = max([d or 0 for d in j["hourly"]["snow_depth"]] or [0])   # 今日の最大積雪（m）
    code = cur["weather_code"]
    if code in SNOW_CODES or (cur["snowfall"] or 0) > 0 or depth_m >= 0.01:
        cat = "snow"
    elif code in RAIN_CODES or (cur["precipitation"] or 0) >= 0.5:
        cat = "rain"
    else:
        cat = "clear"
    result = {"cat": cat, "weather_code": code, "temp_c": cur["temperature_2m"],
              "snow_depth_cm": round(depth_m * 100)}
    _cache[key] = (time.time(), result)
    return result
