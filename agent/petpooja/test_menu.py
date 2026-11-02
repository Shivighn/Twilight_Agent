"""
Petpooja certification only: lets WhatsApp messages order from the sandbox
menu JSON, including addons, variations and discounts. Off unless
PETPOOJA_TEST_MENU_FILE is set, so drivers can never apply a discount.

Line formats after the quantity:
  Spring Roll
  Tea + Coke
  Veg Fried Rice Half
  Cold Coffee discount 12
  Plain Dahi Half + Coke
"""
import json
import os
import re

from config import config
from petpooja.menu_catalogue import CatalogueUnavailableError

_DISCOUNT_RE = re.compile(r"^(.*?)\s+discount\s+(\d+(?:\.\d+)?)$", re.IGNORECASE)


def load_test_menu() -> dict | None:
    if not config.petpooja_test_menu_file:
        return None
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", config.petpooja_test_menu_file)
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError) as err:
        raise CatalogueUnavailableError(f"Could not load {path}: {err}") from err


def _find_item(name: str, menu: dict):
    """Returns (item, variation), where variation is None for a plain item."""
    wanted = name.strip().lower()
    for item in menu["items"]:
        variations = item["variation"]
        if item["itemname"].lower() == wanted:
            # A variation item can only be ordered bare if there is one choice.
            if not variations:
                return item, None
            return (item, variations[0]) if len(variations) == 1 else (None, None)
        for variation in variations:
            if f"{item['itemname']} {variation['name']}".lower() == wanted:
                return item, variation
    return None, None


def _find_addons(names: list[str], allowed_groups: list[dict], menu: dict):
    """Returns the addon payload list, or None if any addon isn't allowed here."""
    addons = []
    for name in names:
        match = None
        for allowed in allowed_groups:
            group = next(g for g in menu["addongroups"] if g["addongroupid"] == allowed["addon_group_id"])
            selected = sum(1 for a in addons if a["group_id"] == int(group["addongroupid"]))
            if selected >= int(allowed["addon_item_selection_max"]):
                continue
            for addon in group["addongroupitems"]:
                if addon["addonitem_name"].lower() == name.strip().lower():
                    match = {
                        "id": addon["addonitemid"],
                        "name": addon["addonitem_name"],
                        "group_name": group["addongroup_name"],
                        "price": addon["addonitem_price"],
                        "group_id": int(group["addongroupid"]),  # Petpooja: int, not string
                        "quantity": "1",
                    }
        if match is None:
            return None
        addons.append(match)
    return addons


def resolve_test_item(raw_name: str, menu: dict) -> dict | None:
    """Same result shape as match_item(), or None if this isn't a valid test-menu line."""
    text = raw_name.strip()
    discount = 0.0
    discount_match = _DISCOUNT_RE.match(text)
    if discount_match:
        text, discount = discount_match.group(1), float(discount_match.group(2))

    head, *addon_names = text.split("+")
    item, variation = _find_item(head, menu)
    if item is None:
        return None

    addons = _find_addons(addon_names, (variation or item)["addon"], menu)
    if addons is None:
        return None

    price = float((variation or item)["price"])
    if discount > price + sum(float(a["price"]) for a in addons):
        return None

    return {
        "raw_name": raw_name,
        "matched_item_id": variation["id"] if variation else item["itemid"],
        "matched_item_name": f"{item['itemname']} ({variation['name']})" if variation else item["itemname"],
        "price": price,
        "variation_id": variation["variationid"] if variation else "",
        "variation_name": variation["name"] if variation else "",
        "addons": addons,
        "item_discount": discount,
        "match_status": "matched",
        "match_confidence": 1.0,
    }
