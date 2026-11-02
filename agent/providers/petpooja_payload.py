"""
Maps our internal `order` dict to the Save Order API request body — built
from two official Petpooja docs: petpooja-api-docs.pdf ("PetpoojaOnlineOrdering
APIs", v2.1.0, the full nested orderinfo.OrderInfo wire structure with
device_type/udid) and "API Guide for Placing Orders on Petpooja POS" (the
later field-reference guide covering the SAME save_order endpoint, which
confirmed several required fields the first draft of this file didn't yet
have: advanced_order, enable_delivery, discount_type, Customer.address,
and per-item tax_inclusive/gst_liability/variation_id/variation_name).
Nesting follows the first (detailed) doc; field completeness follows the
second (the later guide never shows a full combined payload, just field
tables, so it doesn't contradict the nesting — only adds fields the first
draft was missing). Shared by the dummy-API provider and the real
staging/production provider, so switching providers only changes WHERE
this payload is sent and which credentials go with it — never how it's
built.
"""
from datetime import datetime, timedelta, timezone

from config import config

# This Captain-order flow is always a restaurant-floor order, not an
# aggregator delivery — Dine In ("D") and Cash on Delivery are the only
# sensible defaults until there's a real reason to vary them per message.
ORDER_TYPE_DINE_IN = "D"
PAYMENT_TYPE_COD = "COD"
DEVICE_TYPE = "Web"  # docs: "Default: Web (case sensitive)"

# Confirmed via Petpooja dashboard (Menu > Taxes): GST 5% = CGST@2.5% +
# SGST@2.5%, Forward Tax (added on top of price, not included in it).
CGST_PERCENTAGE = 2.5
SGST_PERCENTAGE = 2.5

IST = timezone(timedelta(hours=5, minutes=30))


def build_save_order_payload(order: dict, rest_id: str, callback_url: str = "") -> dict:
    """
    order: { whatsapp_message_id, bus_number, passenger_count,
             items: [{quantity, matched_item_id, matched_item_name, price}] }
    Returns the full /saveorder JSON body (minus app_key/app_secret/
    access_token, which the caller attaches — those are credentials, not
    order data, and differ between the dummy and real providers).
    """
    now = datetime.now(IST)

    # Until both are set, send no tax at all rather than an ID that doesn't
    # exist on Petpooja's side. IDs come from the menu payload's `taxes`.
    taxes_configured = bool(config.petpooja_cgst_tax_id and config.petpooja_sgst_tax_id)

    order_items = []
    items_total = 0.0
    discount_total = 0.0
    total_cgst = 0.0
    total_sgst = 0.0
    for item in order["items"]:
        addons = item.get("addons") or []
        quantity = int(item["quantity"])
        discount = float(item.get("item_discount") or 0)
        # Petpooja: price/final_price are for ONE unit (price includes addons,
        # final_price = price - item discount), while item_tax covers the
        # whole quantity, calculated on the discounted amount.
        unit_price = float(item.get("price") or 0) + sum(float(a["price"]) * int(a["quantity"]) for a in addons)
        final_price = unit_price - discount
        line_total = final_price * quantity
        items_total += line_total
        discount_total += discount * quantity

        item_tax = []
        if taxes_configured:
            cgst_amount = round(line_total * CGST_PERCENTAGE / 100, 2)
            sgst_amount = round(line_total * SGST_PERCENTAGE / 100, 2)
            total_cgst += cgst_amount
            total_sgst += sgst_amount
            item_tax = [
                {"id": config.petpooja_cgst_tax_id, "name": "CGST", "tax_percentage": f"{CGST_PERCENTAGE}", "amount": f"{cgst_amount:.2f}"},
                {"id": config.petpooja_sgst_tax_id, "name": "SGST", "tax_percentage": f"{SGST_PERCENTAGE}", "amount": f"{sgst_amount:.2f}"},
            ]

        order_items.append({
            "id": str(item["matched_item_id"]),
            "name": item["matched_item_name"],
            "item_tax": item_tax,
            "item_discount": f"{discount:.2f}",
            "price": f"{unit_price:.2f}",
            "final_price": f"{final_price:.2f}",
            "quantity": str(quantity),
            "description": "",
            # Prices here exclude tax (GST is added on top, "Forward Tax"
            # per the Petpooja dashboard) — this is an internal crew-meal
            # order the restaurant itself absorbs, not a vendor/aggregator.
            "tax_inclusive": False,
            "gst_liability": "restaurant",
            "variation_name": item.get("variation_name", ""),
            "variation_id": item.get("variation_id", ""),
            "AddonItem": {"details": addons},
        })

    tax_total = total_cgst + total_sgst

    tax_details = []
    if taxes_configured:
        tax_details = [
            {
                "id": config.petpooja_cgst_tax_id,
                "title": "CGST",
                "type": "P",
                "price": f"{CGST_PERCENTAGE}",
                "tax": f"{total_cgst:.2f}",
                # Restaurant absorbs the tax — matches every item's
                # gst_liability: "restaurant" above.
                "restaurant_liable_amt": f"{total_cgst:.2f}",
            },
            {
                "id": config.petpooja_sgst_tax_id,
                "title": "SGST",
                "type": "P",
                "price": f"{SGST_PERCENTAGE}",
                "tax": f"{total_sgst:.2f}",
                "restaurant_liable_amt": f"{total_sgst:.2f}",
            },
        ]

    return {
        "orderinfo": {
            "OrderInfo": {
                "Restaurant": {
                    "details": {
                        "res_name": "Twilight T44 Captain Orders",
                        "restID": rest_id,
                        "contact_information": "",  # not collected — no real restaurant contact in a Captain-order message
                    }
                },
                "Customer": {
                    "details": {
                        "name": f"Vehicle {order['bus_number']}",
                        "phone": "0000000000",  # no real customer phone in a Captain-order message
                        "email": "",  # not collected
                        # Required per the later field-reference guide, missing from
                        # the first draft — this is a Dine-in/pickup order at the
                        # restaurant itself, not a delivery, so the restaurant's own
                        # location stands in for a real customer address.
                        "address": "Terminal 44, Hyderabad",
                        "latitude": "0",  # dine-in at the restaurant itself — no real customer geo-location
                        "longitude": "0",
                    }
                },
                "Order": {
                    "details": {
                        "orderID": order["whatsapp_message_id"],
                        "preorder_date": now.strftime("%Y-%m-%d"),
                        "preorder_time": now.strftime("%H:%M:%S"),
                        # "N": this is an immediate order, not booked ahead of time.
                        "advanced_order": "N",
                        "service_charge": "0",
                        "sc_tax_amount": "0",
                        "dc_tax_percentage": "0",
                        "dc_tax_amount": "0",
                        "pc_tax_amount": "0",
                        "pc_tax_percentage": "0",
                        "order_type": ORDER_TYPE_DINE_IN,
                        "payment_type": PAYMENT_TYPE_COD,
                        # 0 = third-party rider — doesn't really apply to a Dine-in
                        # order, but the field is marked required either way.
                        "enable_delivery": 0,
                        "no_of_persons": str(order.get("passenger_count") or ""),
                        "discount_total": f"{discount_total:.2f}",
                        "discount_type": "F",
                        "tax_total": f"{tax_total:.2f}",
                        "total": f"{(items_total + tax_total):.2f}",
                        # Petpooja: COD orders must carry collect_cash equal to total.
                        "collect_cash": f"{(items_total + tax_total):.2f}",
                        "description": f"Captain order via WhatsApp — message {order['whatsapp_message_id']}",
                        "created_on": now.strftime("%Y-%m-%d %H:%M:%S"),
                        "callback_url": callback_url,
                    },
                },
                "OrderItem": {"details": order_items},
                "Tax": {"details": tax_details},
            },
            "udid": "",
            "device_type": DEVICE_TYPE,
        },
    }
