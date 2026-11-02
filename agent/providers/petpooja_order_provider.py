"""
PetpoojaOrderProvider interface — see
docs/PETPOOJA_CAPTAIN_ORDER_AUTOMATION.md section 6. The tool only ever
calls this interface, never branches on provider type, so swapping
dummy_api -> real later changes zero business logic.
"""
import json
import random
import string
from abc import ABC, abstractmethod

import httpx
from loguru import logger

from config import config
from providers.petpooja_payload import build_save_order_payload


class PetpoojaOrderProvider(ABC):
    @abstractmethod
    async def create_order(self, order: dict) -> dict:
        """order: { whatsapp_message_id, bus_number, passenger_count, items:
        [{quantity, matched_item_id, matched_item_name, price}] }. Returns
        { order_id: str, raw_response: dict }. Raises on failure — callers
        decide retry/backoff, this method never retries internally."""

    @abstractmethod
    async def get_order_status(self, order_row: dict) -> dict | None:
        """Reconciliation hook used by the retry sweep BEFORE retrying (never
        blindly retry — see design doc section 5.2). Returns None if this
        provider can't answer or genuinely has no record.

        NOTE: the real Petpooja API (petpooja-api-docs.pdf) has no polling
        "get order status" endpoint at all — reconciliation on the real
        system happens via Petpooja calling OUR /callback webhook, not us
        polling them. Phase 2 will need to rethink retry-before-reconcile
        around that fact rather than this method as currently shaped."""

    @abstractmethod
    async def cancel_order(self, order_row: dict, reason: str) -> None:
        """Tells Petpooja to cancel (Update Order Status API, status -1).
        Raises if Petpooja refuses, e.g. the restaurant already accepted it."""


class MockPetpoojaOrderProvider(PetpoojaOrderProvider):
    """Pure in-process dry-run — no network at all, deterministic, for unit
    tests (see design doc section 11). Use DummyApiPetpoojaOrderProvider
    instead for anything that should exercise a real HTTP round trip."""

    async def create_order(self, order: dict) -> dict:
        payload = build_save_order_payload(order, rest_id="MOCK-REST-ID")
        fake_order_id = "MOCK-" + "".join(random.choices(string.digits, k=8))
        logger.info(f"[PetpoojaMock] create_order (dry-run, no HTTP call) -> {fake_order_id}\n{payload}")
        return {"order_id": fake_order_id, "raw_response": {"mock": True, "payload": payload}}

    async def get_order_status(self, order_row: dict) -> dict | None:
        return None

    async def cancel_order(self, order_row: dict, reason: str) -> None:
        logger.info(f"[PetpoojaMock] cancel_order (dry-run) {order_row['whatsapp_message_id']}")


class DummyApiPetpoojaOrderProvider(PetpoojaOrderProvider):
    """Calls our own local dummy simulation of Petpooja's real /saveorder +
    /orderstatus (agent/providers/dummy_petpooja_api.py, mounted at
    /dummy-petpooja in agent/main.py) over real HTTP, using the exact
    payload shape from petpooja-api-docs.pdf. This is what
    PETPOOJA_ORDER_PROVIDER=dummy_api selects — the default while testing
    the pipeline end-to-end, before real Petpooja credentials exist."""

    def __init__(self):
        self.base_url = config.petpooja_dummy_api_base_url
        self.rest_id = config.petpooja_rest_id or "DUMMY-REST-ID"

    async def create_order(self, order: dict) -> dict:
        payload = build_save_order_payload(order, rest_id=self.rest_id)
        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.post(f"{self.base_url}/saveorder", json=payload)
            body = resp.json()

        if body.get("success") != "1":
            # Real /saveorder's 400 shape (errorCode + validation_errors) —
            # surfaced as the exception message so the tool's failed-state
            # bookkeeping (last_error) is actually useful to read later.
            raise RuntimeError(f"Petpooja save_order rejected: {body.get('message')} ({body.get('errorCode')}) {body.get('validation_errors')}")

        logger.info(f"[PetpoojaDummyApi] create_order -> petpooja orderID {body['orderID']} (client {body['clientOrderID']})")
        return {"order_id": body["orderID"], "raw_response": body}

    async def get_order_status(self, order_row: dict) -> dict | None:
        # See the ABC docstring above — the real API has no such endpoint,
        # and the dummy intentionally doesn't invent one it would have to
        # un-invent later. The dummy's /_debug/orders is for manual
        # inspection only, not meant to be relied on by application code.
        return None

    async def cancel_order(self, order_row: dict, reason: str) -> None:
        body = {"restID": self.rest_id, "orderID": "", "clientorderID": order_row["whatsapp_message_id"],
                "cancelReason": reason, "status": "-1"}
        async with httpx.AsyncClient(timeout=30) as client:
            result = (await client.post(f"{self.base_url}/orderstatus", json=body)).json()
        if result.get("success") != "1":
            raise RuntimeError(f"Petpooja update_order_status rejected: {result.get('message')} ({result.get('errorCode')})")


class RealPetpoojaOrderProvider(PetpoojaOrderProvider):
    """Calls Petpooja's actual save_order endpoint — staging today,
    production later. Staging vs. production is meant to be exactly a
    config change (PETPOOJA_APP_KEY/APP_SECRET/ACCESS_TOKEN/REST_ID and,
    if Petpooja says it differs, PETPOOJA_SAVE_ORDER_URL) — this class
    itself never needs to change between the two."""

    def __init__(self):
        self.base_url = config.petpooja_save_order_url
        self.rest_id = config.petpooja_rest_id
        self.app_key = config.petpooja_app_key
        self.app_secret = config.petpooja_app_secret
        self.access_token = config.petpooja_access_token

    async def create_order(self, order: dict) -> dict:
        payload = build_save_order_payload(order, rest_id=self.rest_id, callback_url=config.petpooja_callback_url)
        payload["app_key"] = self.app_key
        payload["app_secret"] = self.app_secret
        payload["access_token"] = self.access_token

        # Credentials redacted — this is the exact wire payload otherwise,
        # logged so it can be copy-pasted (e.g. into a vendor email) without
        # having to reconstruct it from build_save_order_payload's code.
        redacted = {**payload, "app_key": "***", "app_secret": "***", "access_token": "***"}
        logger.info(f"[PetpoojaReal] create_order payload: {json.dumps(redacted, indent=2)}")

        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.post(self.base_url, json=payload)
            body = resp.json()

        if body.get("success") != "1":
            raise RuntimeError(f"Petpooja save_order rejected: {body.get('message')} ({body.get('errorCode')}) {body.get('validation_errors')}")

        logger.info(f"[PetpoojaReal] create_order -> petpooja orderID {body.get('orderID')} (client {body.get('clientOrderID')})")
        return {"order_id": body.get("orderID"), "raw_response": body}

    async def get_order_status(self, order_row: dict) -> dict | None:
        # See the ABC docstring above — the real API has no such endpoint.
        return None

    async def cancel_order(self, order_row: dict, reason: str) -> None:
        body = {
            "app_key": self.app_key,
            "app_secret": self.app_secret,
            "access_token": self.access_token,
            "restID": self.rest_id,
            "orderID": "",  # Petpooja's own order id: deprecated, pass blank
            "clientorderID": order_row["whatsapp_message_id"],
            "cancelReason": reason,
            "status": "-1",
        }
        async with httpx.AsyncClient(timeout=30) as client:
            result = (await client.post(config.petpooja_update_order_status_url, json=body)).json()
        logger.info(f"[PetpoojaReal] cancel_order {order_row['whatsapp_message_id']} -> {result}")
        if result.get("success") != "1":
            raise RuntimeError(f"Petpooja update_order_status rejected: {result.get('message')} ({result.get('errorCode')})")


def get_provider(provider_mode: str) -> PetpoojaOrderProvider:
    if provider_mode == "real":
        return RealPetpoojaOrderProvider()
    if provider_mode == "mock":
        return MockPetpoojaOrderProvider()
    return DummyApiPetpoojaOrderProvider()
