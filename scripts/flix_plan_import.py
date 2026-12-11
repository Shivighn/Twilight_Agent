"""
Flix monthly plan sheet (.xlsx) -> data/flix_plan/<YYYY-MM>.json, read by
src/flixPlan/ (the morning "Flix plan vs Terminal 44" message).

Usage (run on a PC that has openpyxl: `pip install openpyxl`):
    python scripts/flix_plan_import.py Terminal_44_Dec_2026.xlsx

Expected columns (first row): Date, lineName, uid, departureStation,
arrivalStation, departureTime, departureDate, concessionOwner, assignments,
Vehicle Numbers. One row = one planned bus on one line on one date.
"""
import json
import os
import re
import sys
from collections import Counter
from datetime import date, datetime, time

import openpyxl

REQUIRED = ["Date", "lineName", "departureStation", "arrivalStation", "departureTime", "Vehicle Numbers"]


def as_date(v):
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    s = str(v or "").strip()[:10]
    return s if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s) else None


def as_hhmm(v):
    if isinstance(v, (time, datetime)):
        return v.strftime("%H:%M")
    m = re.match(r"(\d{1,2}):(\d{2})", str(v or ""))
    return f"{int(m.group(1)):02d}:{m.group(2)}" if m else None


def partner_of(assignments):
    m = re.search(r'"partner":.*?"name":"([^"]*)"', str(assignments or ""))
    return m.group(1).strip() if m else None


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    ws = openpyxl.load_workbook(sys.argv[1], data_only=True).active
    rows = ws.iter_rows(values_only=True)
    header = [str(h or "").strip() for h in next(rows)]
    missing = [c for c in REQUIRED if c not in header]
    if missing:
        sys.exit(f"Missing columns: {missing} (found {header})")
    col = {h: i for i, h in enumerate(header)}

    plan, bad = [], 0
    for r in rows:
        day = as_date(r[col["Date"]])
        line = str(r[col["lineName"]] or "").strip()
        vehicle = re.sub(r"[\s-]", "", str(r[col["Vehicle Numbers"]] or "")).upper()
        if not day or not line or not vehicle:
            bad += 1
            continue
        plan.append({
            "date": day,
            "line": line,
            "uid": str(r[col["uid"]] or "").strip() if "uid" in col else None,
            "from": str(r[col["departureStation"]] or "").strip(),
            "to": str(r[col["arrivalStation"]] or "").strip(),
            "dep": as_hhmm(r[col["departureTime"]]),
            "vehicle": vehicle,
            "partner": partner_of(r[col["assignments"]]) if "assignments" in col else None,
        })

    months = Counter(p["date"][:7] for p in plan)
    os.makedirs(os.path.join("data", "flix_plan"), exist_ok=True)
    for month in sorted(months):
        out = os.path.join("data", "flix_plan", f"{month}.json")
        rows_m = sorted((p for p in plan if p["date"][:7] == month), key=lambda p: (p["date"], p["dep"] or "", p["line"]))
        with open(out, "w", encoding="utf-8") as f:
            json.dump(rows_m, f, indent=1, ensure_ascii=False)
        print(f"{out}: {len(rows_m)} planned buses over {len({p['date'] for p in rows_m})} days")
    if bad:
        print(f"Skipped {bad} row(s) with no date / line / vehicle")


if __name__ == "__main__":
    main()
