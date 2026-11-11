"""
Endpoints Petpooja calls on us (petpooja-api-docs.pdf): menu push, item
stock on/off, store status, and order status callbacks. Runs as its own
public server (separate pm2 process), so the main agent — whose /process
has no auth — stays bound to localhost.

Every URL starts with PETPOOJA_WEBHOOK_TOKEN, e.g.
  http://<server>:8090/<token>/callback
so only someone who knows the token (Petpooja) can call these.

  python petpooja_webhooks.py
"""
import hmac
import json
import os
import sys
from datetime import datetime, timezone

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from loguru import logger

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from config import config
from petpooja import db
from sync_petpooja_menu import apply_menu

TABLE = "petpooja_captain_orders"
MENU_FILE = os.path.join(HERE, "..", "petpooja_menu.json")  # sync_petpooja_menu.py --from-file reads this
STATE_FILE = os.path.join(HERE, "..", "storage", "petpooja_webhook_state.json")

# Callback status codes (docs: -1=Cancelled, 1/2/3=Accepted, 4=Dispatch, 5=Food Ready, 10=Delivered)
POS_STATUS = {"-1": "cancelled", "1": "accepted", "2": "accepted", "3": "accepted",
              "4": "dispatched", "5": "food_ready", "10": "delivered"}

app = FastAPI(title="Petpooja webhooks")


def _check_token(token: str):
    if not hmac.compare_digest(token, config.petpooja_webhook_token):
        raise HTTPException(status_code=404)


async def _body(request: Request) -> dict:
    try:
        body = await request.json()
    except ValueError:
        body = dict(await request.form())
    logger.info(f"[PetpoojaWebhook] {request.url.path.split('/')[-1]}: {json.dumps(body)[:2000]}")
    return body


def _load_state() -> dict:
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {"store_status": "1", "out_of_stock": []}


def _save_state(state: dict):
    os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
    with open(STATE_FILE, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2)


@app.post("/{token}/pushmenu")
@app.post("/{token}/pushmenu_endpoint")
async def push_menu(token: str, request: Request):
    _check_token(token)
    menu = await _body(request)
    if not isinstance(menu.get("items"), list):
        return JSONResponse({"success": "0", "message": "Menu sync failed"}, status_code=400)
    with open(MENU_FILE, "w", encoding="utf-8") as f:
        json.dump(menu, f, indent=2, ensure_ascii=False)
    try:
        # New dishes and price changes go live for drivers without anyone running the sync by hand.
        for line in apply_menu(menu, write=True):
            logger.info(f"[PetpoojaWebhook] menu sync: {line}")
    except Exception as err:
        logger.error(f"[PetpoojaWebhook] menu sync failed (menu still saved): {err}")
    return {"success": "1", "message": "Menu items are successfully listed."}


@app.post("/{token}/item_stock")
@app.post("/{token}/item_stock_off")
async def item_stock(token: str, request: Request):
    _check_token(token)
    body = await _body(request)
    if not isinstance(body.get("itemID"), list):
        return JSONResponse({"code": 400, "status": "failed", "message": "Stock status not updated successfully"}, status_code=400)
    state = _load_state()
    out = set(state["out_of_stock"])
    in_stock = body.get("inStock") in (True, "true", "1", 1)
    out = out - set(map(str, body["itemID"])) if in_stock else out | set(map(str, body["itemID"]))
    state["out_of_stock"] = sorted(out)
    _save_state(state)
    return {"code": 200, "status": "success", "message": "Stock status updated successfully"}


@app.post("/{token}/get_store_status")
async def get_store_status(token: str, request: Request):
    _check_token(token)
    await _body(request)
    return {"http_code": 200, "status": "success", "store_status": _load_state()["store_status"],
            "message": "Store Delivery Status fetched successfully"}


@app.post("/{token}/update_store_status")
async def update_store_status(token: str, request: Request):
    _check_token(token)
    body = await _body(request)
    state = _load_state()
    state["store_status"] = str(body.get("store_status", state["store_status"]))
    state["store_turn_on_time"] = body.get("turn_on_time", "")
    _save_state(state)
    return {"http_code": 200, "status": "success",
            "message": f"Store Status updated successfully for store {body.get('restID', '')}"}


@app.post("/{token}/callback")
async def order_callback(token: str, request: Request):
    _check_token(token)
    body = await _body(request)
    client_order_id = body.get("orderID")
    pos_status = POS_STATUS.get(str(body.get("status")))
    if not client_order_id or not pos_status:
        return JSONResponse({"success": "0", "message": "Invalid orderID or status"}, status_code=400)

    patch = {"pos_status": pos_status, "updated_at": datetime.now(timezone.utc).isoformat()}
    if pos_status == "cancelled":
        patch["petpooja_status"] = "cancelled"
        patch["last_error"] = body.get("cancel_reason") or None
    await db.update(TABLE, {"whatsapp_message_id": f"eq.{client_order_id}"}, patch)
    return {"success": "1", "message": "Callback received successfully"}


def _self_check():
    assert POS_STATUS["-1"] == "cancelled" and POS_STATUS["5"] == "food_ready"
    try:
        _check_token("x" + config.petpooja_webhook_token)
        raise AssertionError("wrong token accepted")
    except HTTPException:
        pass


if __name__ == "__main__":
    if len(config.petpooja_webhook_token) < 16:
        sys.exit("Set PETPOOJA_WEBHOOK_TOKEN in .env (16+ random characters) first.")
    _self_check()
    uvicorn.run(app, host="0.0.0.0", port=config.petpooja_webhook_port)
