"""
One-off: call Petpooja's Fetch Menu API (petpooja-api-docs.pdf, page 11)
for our restID and save the raw response, so we can read the real item,
variation, addon and tax IDs out of it.
"""
import json
import os
import sys

import httpx

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from config import config

URL = "https://qle1yy2ydc.execute-api.ap-southeast-1.amazonaws.com/V1/mapped_restaurant_menus"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "sandbox_menu.json")

headers = {
    "Content-Type": "application/json",
    "app-key": config.petpooja_app_key,
    "app-secret": config.petpooja_app_secret,
    "access-token": config.petpooja_access_token,
}
resp = httpx.post(URL, headers=headers, json={"restID": config.petpooja_rest_id}, timeout=30)
print(f"HTTP {resp.status_code}")

try:
    data = resp.json()
except ValueError:
    print(resp.text[:2000])
    sys.exit(1)

with open(OUT, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
print(f"Saved to {os.path.abspath(OUT)}")
print(json.dumps(data, indent=2, ensure_ascii=False)[:1500])
