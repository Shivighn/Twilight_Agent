"""
Pulls the menu from Petpooja (Fetch Menu API) and updates our
menu_catalogue.json item IDs and prices to match it, matching items by name.
Run it whenever you switch environment (sandbox -> production) or the
restaurant changes its menu.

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
    """'Chicken Curry (d)' and 'chicken  curry' compare equal."""
    name = re.sub(r"\s*\([^)]*\)\s*$", "", name or "")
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
    by_name = {norm(i["itemname"]): i for i in menu["items"]}
    changes, not_found, has_variations = [], [], []
    for item in catalogue["items"]:
        match = by_name.get(norm(item["name"]))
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


def _self_check():
    catalogue = {"items": [{"itemid": "701", "name": "Chicken Curry (d)", "price": 395},
                           {"itemid": "702", "name": "Gone Dish", "price": 1}]}
    menu = {"items": [{"itemid": "9001", "itemname": "chicken curry", "price": "400.00", "variation": []}]}
    changes, not_found, _ = sync(catalogue, menu)
    assert catalogue["items"][0]["itemid"] == "9001" and catalogue["items"][0]["price"] == 400.0
    assert len(changes) == 1 and not_found == ["Gone Dish"]


def main():
    _self_check()
    if "--from-file" in sys.argv:
        with open(sys.argv[sys.argv.index("--from-file") + 1], encoding="utf-8") as f:
            menu = json.load(f)
    else:
        menu = fetch_menu()

    with open(CATALOGUE, encoding="utf-8") as f:
        catalogue = json.load(f)
    changes, not_found, has_variations = sync(catalogue, menu)

    print(f"\n{len(changes)} item(s) to update:")
    print("\n".join(f"  {c}" for c in changes) or "  none")
    if not_found:
        print("\nNOT on the Petpooja menu (drivers ordering these will get 'not on the menu' "
              "until you fix the name or remove them):")
        print("\n".join(f"  {n}" for n in not_found))
    if has_variations:
        print("\nHave variations on Petpooja, so orders for them may be rejected:")
        print("\n".join(f"  {n}" for n in has_variations))

    print("\nTax IDs from this menu, put these in .env:")
    for tax in menu.get("taxes", []):
        key = {"CGST": "PETPOOJA_CGST_TAX_ID", "SGST": "PETPOOJA_SGST_TAX_ID"}.get(tax["taxname"].upper(), tax["taxname"])
        print(f"  {key}={tax['taxid']}   ({tax['taxname']} {tax['tax']}%)")

    if "--write" in sys.argv:
        with open(CATALOGUE, "w", encoding="utf-8") as f:
            json.dump(catalogue, f, indent=2, ensure_ascii=False)
        print(f"\nSaved {CATALOGUE}")
    else:
        print("\nNothing saved. Run again with --write to apply.")


if __name__ == "__main__":
    main()
