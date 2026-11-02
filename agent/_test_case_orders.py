"""
Places Petpooja's 5 required test-case orders using real IDs from the sandbox
menu (menu_item_id_trigger.json), then prints the order IDs by test case.

  python _test_case_orders.py --dry-run   builds and prints, sends nothing
  python _test_case_orders.py             really places the orders
"""
import asyncio
import json
import os
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from config import config
from providers.petpooja_order_provider import get_provider
from providers.petpooja_payload import build_save_order_payload

with open(os.path.join(HERE, "..", "menu_item_id_trigger.json"), encoding="utf-8") as f:
    MENU = json.load(f)
ITEMS = {i["itemname"]: i for i in MENU["items"]}
ADDON_GROUPS = {g["addongroupid"]: g for g in MENU["addongroups"]}


def plain_item(name, quantity=1, item_discount=0):
    item = ITEMS[name]
    return {
        "matched_item_id": item["itemid"],
        "matched_item_name": name,
        "price": item["price"],
        "quantity": quantity,
        "item_discount": item_discount,
    }


def variation_item(name, variation_name):
    variation = next(v for v in ITEMS[name]["variation"] if v["name"] == variation_name)
    return {
        "matched_item_id": variation["id"],
        "matched_item_name": f"{name} ({variation_name})",
        "price": variation["price"],
        "quantity": 1,
        "variation_id": variation["variationid"],
        "variation_name": variation_name,
    }


def first_addon(group_id):
    group = ADDON_GROUPS[group_id]
    addon = group["addongroupitems"][0]
    return {
        "id": addon["addonitemid"],
        "name": addon["addonitem_name"],
        "group_name": group["addongroup_name"],
        "price": addon["addonitem_price"],
        "group_id": int(group_id),  # Petpooja: passed as an int, not a string
        "quantity": "1",
    }


def addon_only_item():
    """An item with addons but no variations, or None if the menu has none."""
    for item in MENU["items"]:
        if item["addon"] and not item["variation"]:
            # Quantity 2 keeps the 2.5% tax exact for this test (Tea + Coke = 75 would give 1.875).
            order_item = plain_item(item["itemname"], quantity=2)
            order_item["addons"] = [first_addon(item["addon"][0]["addon_group_id"])]
            return order_item
    return None


def variation_with_addon_item():
    order_item = variation_item("Plain Dahi", "Half")
    group_id = ITEMS["Plain Dahi"]["variation"][0]["addon"][0]["addon_group_id"]
    order_item["addons"] = [first_addon(group_id)]
    return order_item


TEST_CASES = [
    ("Items + Tax", plain_item("Spring Roll", quantity=2)),
    ("Item with Addons + Tax", addon_only_item()),
    ("Item with Variation + Tax", variation_item("Veg Fried Rice", "Half")),
    ("Item with Discount + Tax", plain_item("Cold Coffee", item_discount=12)),
    ("Item with Addon and Variation + Tax", variation_with_addon_item()),
]


async def main():
    dry_run = "--dry-run" in sys.argv
    if not dry_run and config.petpooja_order_provider != "real":
        sys.exit(f"PETPOOJA_ORDER_PROVIDER is '{config.petpooja_order_provider}', expected 'real'")

    provider = get_provider("real")
    stamp = int(time.time())
    results = []
    for number, (label, item) in enumerate(TEST_CASES, start=1):
        if item is None:
            results.append(f"{number}) {label} — SKIPPED: no item in the menu has addons without variations")
            continue

        order = {
            "whatsapp_message_id": f"TC{number}-{stamp}",
            "bus_number": f"TESTCASE{number}",
            "passenger_count": 1,
            "items": [item],
        }
        if dry_run:
            payload = build_save_order_payload(order, rest_id=config.petpooja_rest_id, callback_url=config.petpooja_callback_url)
            info = payload["orderinfo"]["OrderInfo"]
            print(f"\n--- {number}) {label} ---")
            print(json.dumps({
                "item": info["OrderItem"]["details"][0],
                "Tax": info["Tax"]["details"],
                "tax_total": info["Order"]["details"]["tax_total"],
                "discount_total": info["Order"]["details"]["discount_total"],
                "total": info["Order"]["details"]["total"],
                "collect_cash": info["Order"]["details"]["collect_cash"],
                "callback_url": info["Order"]["details"]["callback_url"],
            }, indent=2, ensure_ascii=False))
            continue

        try:
            result = await provider.create_order(order)
            results.append(f"{number}) {label} — {result['raw_response']['clientOrderID']}")
        except Exception as err:
            results.append(f"{number}) {label} — FAILED: {err}")

    if results:
        print("\n=== Order IDs by test case ===")
        print("\n".join(results))


if __name__ == "__main__":
    asyncio.run(main())
