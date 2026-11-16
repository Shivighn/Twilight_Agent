"""
Syncs our menu_catalogue.json with the Petpooja menu: updates item IDs and
prices (matched by name) and adds dishes that are new on Petpooja.
Runs automatically whenever Petpooja pushes a menu (petpooja_webhooks.py);
run it by hand to preview, or after switching environment.

  python sync_petpooja_menu.py                 fetch + show what would change
  python sync_petpooja_menu.py --write         fetch + save the changes
  python sync_petpooja_menu.py --from-file X   use a saved menu JSON instead of fetching
"""
import json
import os
import re
import sys

import httpx

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from config import config

CATALOGUE = os.path.join(HERE, "petpooja", "menu_catalogue.json")
SAVED_MENU = os.path.join(HERE, "..", "petpooja_menu.json")


def norm(name: str) -> str:
    """'Chicken Curry (d)' and 'chicken  curry' compare equal (used for what drivers type)."""
    name = re.sub(r"\s*\([^)]*\)\s*$", "", name or "")
    return re.sub(r"\s+", " ", name).strip().lower()


def full_key(name: str) -> str:
    """Keeps the suffix: 'Veg Biryani (D)' and 'Veg Biryani' are different Petpooja dishes.
    'Panner Curry(D)' and 'Panner Curry (d)' are the same."""
    name = re.sub(r"\s*\(\s*", " (", re.sub(r"\s*\)", ")", name or ""))
    return re.sub(r"\s+", " ", name).strip().lower()


def fetch_menu() -> dict:
    resp = httpx.post(
        config.petpooja_fetch_menu_url,
        headers={
            "Content-Type": "application/json",
            "app-key": config.petpooja_app_key,
            "app-secret": config.petpooja_app_secret,
            "access-token": config.petpooja_access_token,
        },
        json={"restID": config.petpooja_rest_id},
        timeout=30,
    )
    menu = resp.json()
    if menu.get("success") != "1":
        sys.exit(f"Fetch Menu failed (HTTP {resp.status_code}): {menu.get('message')}")
    with open(SAVED_MENU, "w", encoding="utf-8") as f:
        json.dump(menu, f, indent=2, ensure_ascii=False)
    print(f"Menu saved to {os.path.abspath(SAVED_MENU)}")
    return menu


def sync(catalogue: dict, menu: dict) -> tuple[list, list, list]:
    """Updates catalogue items in place. Returns (changes, not_found, has_variations)."""
    by_name = {full_key(i["itemname"]): i for i in menu["items"]}
    changes, not_found, has_variations = [], [], []
    for item in catalogue["items"]:
        match = by_name.get(full_key(item["name"]))
        if match is None:
            not_found.append(item["name"])
            continue
        if match["variation"]:
            # Ordering these needs a variation ID too, which our driver flow doesn't send.
            has_variations.append(item["name"])
        new_id, new_price = match["itemid"], float(match["price"])
        if (item["itemid"], float(item["price"])) != (new_id, new_price):
            changes.append(f"{item['name']}: id {item['itemid']} -> {new_id}, price {item['price']} -> {new_price:g}")
            item["itemid"], item["price"] = new_id, new_price
    return changes, not_found, has_variations


DRIVER_MARKER = re.compile(r"\(d\)\s*$", re.IGNORECASE)


def add_new_items(catalogue: dict, menu: dict) -> tuple[list, list]:
    """Adds Petpooja dishes we don't have yet. Only drivers' dishes — the
    restaurant marks those "(d)"; the push also carries the full restaurant
    menu, which drivers must not order from. Returns (added, skipped)."""
    have = {full_key(item["name"]) for item in catalogue["items"]}
    owner = {}  # what drivers type -> our driver dish that already answers to it
    for item in catalogue["items"]:
        if DRIVER_MARKER.search(item["name"]):
            for n in [item["name"], *item.get("aliases", [])]:
                owner.setdefault(norm(n), item["name"])
    added, skipped = [], []
    for m in menu["items"]:
        if not DRIVER_MARKER.search(m["itemname"]) or str(m.get("active", "1")) != "1":
            continue
        if full_key(m["itemname"]) in have:
            continue
        key = norm(m["itemname"])
        if key in owner:
            skipped.append(f"{m['itemname']} (drivers typing '{key}' already get {owner[key]})")
            continue
        price = float(m.get("price") or 0)
        if m.get("variation"):
            skipped.append(f"{m['itemname']} (has variations — driver orders can't send a variation)")
        elif price <= 0:
            skipped.append(f"{m['itemname']} (price is 0 on Petpooja)")
        else:
            catalogue["items"].append({"itemid": m["itemid"], "name": m["itemname"], "aliases": [key], "price": price})
            added.append(f"{m['itemname']} — id {m['itemid']}, ₹{price:g}")
        owner[key] = m["itemname"]
        have.add(full_key(m["itemname"]))
    return added, skipped


def menu_rest_id(menu: dict) -> str:
    try:
        return menu["restaurants"][0]["details"]["menusharingcode"]
    except (KeyError, IndexError, TypeError):
        return ""


def apply_menu(menu: dict, write: bool) -> list[str]:
    """Sync + add new dishes; returns report lines. Refuses a menu from another
    restaurant (e.g. a sandbox push), which would overwrite production IDs."""
    code = menu_rest_id(menu)
    if code != config.petpooja_rest_id:
        return [f"Skipped: menu is for restaurant '{code}', we use '{config.petpooja_rest_id}'"]
    with open(CATALOGUE, encoding="utf-8") as f:
        catalogue = json.load(f)
    changes, not_found, has_variations = sync(catalogue, menu)
    added, skipped = add_new_items(catalogue, menu)

    report = [f"{len(added)} new dish(es) added:"] + [f"  {a}" for a in added]
    report += [f"{len(changes)} price/ID update(s):"] + [f"  {c}" for c in changes]
    if skipped:
        report += ["Not added:"] + [f"  {s}" for s in skipped]
    if not_found:
        report += ["In our menu but NOT on Petpooja (drivers get 'not on the menu'):"] + [f"  {n}" for n in not_found]
    if has_variations:
        report += ["Have variations on Petpooja, so orders for them may be rejected:"] + [f"  {n}" for n in has_variations]

    if write and (added or changes):
        tmp = CATALOGUE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(catalogue, f, indent=2, ensure_ascii=False)
        os.replace(tmp, CATALOGUE)  # atomic: an order never reads a half-written file
        report.append(f"Saved {CATALOGUE}")
    return report


def _self_check():
    catalogue = {"items": [{"itemid": "701", "name": "Chicken Curry (d)", "price": 395, "aliases": []},
                           {"itemid": "702", "name": "Dal Fry (d)", "price": 275, "aliases": ["dal tadka"]},
                           {"itemid": "703", "name": "Gone Dish", "price": 1, "aliases": []}]}
    catalogue["items"].append({"itemid": "704", "name": "Egg Fried Rice", "price": 295, "aliases": []})
    menu = {"items": [
        {"itemid": "9000", "itemname": "Chicken Curry", "price": "450.00", "variation": []},
        {"itemid": "9001", "itemname": "Chicken  Curry (D)", "price": "400.00", "variation": []},
        {"itemid": "9002", "itemname": "Dal Fry (d)", "price": "275", "variation": []},
        {"itemid": "9003", "itemname": "Egg Bhurji (d)", "price": "180", "variation": [], "active": "1"},
        {"itemid": "9004", "itemname": "Dal Tadka (d)", "price": "240", "variation": []},
        {"itemid": "9005", "itemname": "Plain Dahi (d)", "price": "0", "variation": [{"id": "1"}]},
        {"itemid": "9006", "itemname": "Old Dish (d)", "price": "90", "variation": [], "active": "0"},
        {"itemid": "9007", "itemname": "Mutton Biryani", "price": "545", "variation": []},
        {"itemid": "9008", "itemname": "Paneer Tikka (N)", "price": "345", "variation": []},
        {"itemid": "9009", "itemname": "Egg Fried Rice", "price": "295", "variation": []},
        {"itemid": "9010", "itemname": "Egg Fried Rice (d)", "price": "245", "variation": []}]}
    changes, not_found, _ = sync(catalogue, menu)
    # the driver dish keeps the driver ID, not the same-named restaurant dish
    assert catalogue["items"][0]["itemid"] == "9001" and catalogue["items"][0]["price"] == 400.0
    assert catalogue["items"][3]["itemid"] == "9009"
    assert len(changes) == 3 and not_found == ["Gone Dish"], (changes, not_found)
    added, skipped = add_new_items(catalogue, menu)
    assert [i["name"] for i in catalogue["items"][4:]] == ["Egg Bhurji (d)", "Egg Fried Rice (d)"], catalogue["items"][4:]
    assert len(added) == 2 and len(skipped) == 2, skipped
    assert "already get Dal Fry (d)" in skipped[0] and "variations" in skipped[1]


def main():
    _self_check()
    if "--from-file" in sys.argv:
        with open(sys.argv[sys.argv.index("--from-file") + 1], encoding="utf-8") as f:
            menu = json.load(f)
    else:
        menu = fetch_menu()

    print("\n".join(apply_menu(menu, write="--write" in sys.argv)))

    print("\nTax IDs from this menu (should match .env):")
    for tax in menu.get("taxes", []):
        key = {"CGST": "PETPOOJA_CGST_TAX_ID", "SGST": "PETPOOJA_SGST_TAX_ID"}.get(tax["taxname"].upper(), tax["taxname"])
        print(f"  {key}={tax['taxid']}   ({tax['taxname']} {tax['tax']}%)")
    if "--write" not in sys.argv:
        print("\nNothing saved. Run again with --write to apply.")


if __name__ == "__main__":
    main()
