"""
Makes a word drivers type always mean one menu item, e.g. "biryani" ->
Chicken Dum Biryani Plate. Adds it as an exact alias in menu_catalogue.json
(exact aliases are checked before Gemini, so it is never "ambiguous" again)
and removes the same alias from any other item so there is only one owner.

  python add_menu_alias.py "biryani" "Chicken Dum Biryani Plate"
  python add_menu_alias.py "roti" "Tandoori Roti"

Run it on the VPS: that copy of menu_catalogue.json has the production IDs.
No restart needed — the catalogue is re-read on every order.
"""
import json
import os
import re
import sys

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from petpooja.menu_catalogue import _normalize, match_item

CATALOGUE = os.path.join(HERE, "petpooja", "menu_catalogue.json")


def set_alias(items: list, alias: str, item_name: str) -> str:
    """Moves `alias` onto the item named `item_name`; returns that item's full name."""
    key = _normalize(alias)
    # Menu names end in a dietary marker like "(d)"; compare without it, as match_item() does.
    bare = lambda name: _normalize(re.sub(r"\s*\([^)]*\)\s*$", "", name))
    targets = [i for i in items if bare(i["name"]) == bare(item_name)]
    if len(targets) != 1:
        raise SystemExit(f"Menu item '{item_name}' not found. Names look like: {', '.join(i['name'] for i in items[:5])} ...")
    for item in items:
        item["aliases"] = [a for a in item.get("aliases", []) if _normalize(a) != key]
    targets[0]["aliases"].append(alias.lower())
    return targets[0]["name"]


def _self_check():
    items = [{"itemid": "1", "name": "Chicken Dum Biryani Plate (d)", "aliases": [], "price": 1},
             {"itemid": "2", "name": "Veg Biryani (D)", "aliases": ["biryani"], "price": 1}]
    assert set_alias(items, "Biryani", "chicken dum biryani plate") == "Chicken Dum Biryani Plate (d)"
    assert items[0]["aliases"] == ["biryani"] and items[1]["aliases"] == []
    assert match_item("biryani", items)["matched_item_name"] == "Chicken Dum Biryani Plate (d)"


if __name__ == "__main__":
    _self_check()
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    alias, item_name = sys.argv[1], sys.argv[2]
    with open(CATALOGUE, encoding="utf-8") as f:
        catalogue = json.load(f)
    full_name = set_alias(catalogue["items"], alias, item_name)
    with open(CATALOGUE, "w", encoding="utf-8") as f:
        json.dump(catalogue, f, indent=2, ensure_ascii=False)
    result = match_item(alias, catalogue["items"])
    print(f"'{alias}' now means: {result['matched_item_name']}")
    assert result["matched_item_name"] == full_name
