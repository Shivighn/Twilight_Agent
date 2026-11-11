# Petpooja Order Agent — Handover (KT)

## What it does

Bus drivers send their food order as a WhatsApp message in one group. The agent
reads the message, finds the dishes on our menu, sends the order to Petpooja
(the restaurant's billing/kitchen system), and replies in the group with an
order number. Drivers can also cancel with `cancel <number>`.

Example message:

```
Bus num KA01TA0668
2 Chicken Curry
1 Butter Naan
```

Reply:

```
✅ Order sent to kitchen
Bus: KA01TA0668

* 2 x Chicken Curry (d)
* 1 x Butter Naan (D)

Order ID: 7
To cancel, reply: cancel 7
```

## How a message flows

```
WhatsApp group
   │
   ▼
Node gateway (src/)            listens to WhatsApp, forwards text to the Python agent
   │  POST http://localhost:<AGENT_PORT>/process
   ▼
Python agent (agent/)          decides which tool handles the message
   │
   ▼
petpooja_captain_order_tool    the whole order logic:
   1. is it "cancel N"?        → cancel at Petpooja, mark cancelled, reply
   2. save the raw message     → database (stops the same message being ordered twice)
   3. read bus number + items  → regex first, Gemini only if the regex can't
   4. match items to the menu  → our menu file first, Gemini only for misspellings
   5. anything wrong?          → reply "Order NOT sent to kitchen — <reason>"
   6. send to Petpooja         → save_order API
   7. save result + reply      → database, then the gateway posts the reply
```

Messages with no bus number (normal chat) are ignored silently.

## Files

### Node side (WhatsApp)

| File | What it does |
|---|---|
| `src/whatsapp/client.js` | Connects to WhatsApp (Baileys library). Login session lives in `baileys_auth/`. |
| `src/whatsapp/messageHandler.js` | Only forwards messages from groups listed in `WA_MONITORED_CHATS`, sends them to the Python agent, posts the reply back. |
| `src/config/index.js` | Node settings, read from `.env` (e.g. `AGENT_SERVICE_URL`). |

### Python side (the agent)

| File | What it does |
|---|---|
| `agent/main.py` | Starts the web server and registers the tools. |
| `agent/agent/agent.py` | Routes a message. Anything from the orders group goes straight to the order tool. |
| `agent/config.py` | Every setting, read from `.env`. |
| `agent/tools/petpooja_captain_order_tool.py` | **The main file.** Steps 1–7 above: cancel, save, parse, match, validate, send, reply. |
| `agent/petpooja/simple_parser.py` | Fast regex reader: finds the bus number, passenger count and `<qty> <item>` lines. |
| `agent/petpooja/llm_structure_parser.py` | Backup reader using Gemini, only when the regex fails. |
| `agent/petpooja/menu_catalogue.json` | **Our menu**: Petpooja item ID, name, price, and common misspellings for each dish. |
| `agent/petpooja/menu_catalogue.py` | Matches a typed dish name to the menu. Rules first, Gemini only for what the rules can't match. |
| `agent/petpooja/basemenu.txt` | The original menu list copied from the Petpooja dashboard (reference only, not used by code). |
| `agent/petpooja/db.py` | Reads/writes the `petpooja_captain_orders` table in Supabase. Cannot delete data. |
| `agent/providers/petpooja_payload.py` | Builds the exact JSON Petpooja's save_order API expects (items, tax, totals). |
| `agent/providers/petpooja_order_provider.py` | Sends that JSON to Petpooja. `PETPOOJA_ORDER_PROVIDER` picks: `real` (Petpooja), `dummy_api` (our fake local Petpooja), `mock` (no network). |
| `agent/providers/dummy_petpooja_api.py` | A fake Petpooja for local testing without credentials. |
| `agent/llm/gemini_client.py` | Calls Google Gemini (paid key). |
| `agent/llm/llm_client.py` | Single entry point the code uses for Gemini. |
| `agent/petpooja_webhooks.py` | **Separate server** (pm2 `petpooja-webhooks`, port 8090, public through nginx on port 80) for the calls Petpooja makes to us: menu push (saved to `petpooja_menu.json`), item in/out of stock, store open/closed, and order status callbacks (accepted / food ready / cancelled → `pos_status` column). Every URL contains the secret `PETPOOJA_WEBHOOK_TOKEN`. |
| `agent/sync_petpooja_menu.py` | **Ops tool.** Downloads the menu from Petpooja and updates item IDs/prices in `menu_catalogue.json`; also prints the tax IDs. Run when switching to production or after the restaurant changes its menu. |

### Petpooja certification only (delete after production is live)

| File | What it does |
|---|---|
| `agent/_test_case_orders.py` | Places Petpooja's 5 required test orders (items, addon, variation, discount, addon+variation). |
| `agent/petpooja/test_menu.py` | Lets WhatsApp orders use the sandbox menu (addons/variations/discounts). Only active when `PETPOOJA_TEST_MENU_FILE` is set. |
| `menu_item_id_trigger.json` | The sandbox demo menu copied from Petpooja's Menu Trigger. |

### Database (Supabase)

One table, `petpooja_captain_orders`: one row per WhatsApp message in the orders group.
Holds the raw message, bus number, matched items, status (`parsing_status`,
`petpooja_status`), our short `order_no`, Petpooja's response and the reply sent.
Created by the files in `migrations/` named `*petpooja*` (run in the Supabase SQL editor, in date order).

### Other docs

- `docs/PETPOOJA_CAPTAIN_ORDER_AUTOMATION.md` — original detailed design.
- `docs/ordersflow.md` — code flow, function by function.
- `docs/PETPOOJA_STAGING_TEST_GUIDE.md` — sandbox testing notes.
- PDFs in the repo root — Petpooja's official API docs.

## Settings (`.env`)

| Setting | Meaning |
|---|---|
| `PETPOOJA_ORDERS_ENABLED` | `true` turns the feature on. |
| `PETPOOJA_ORDERS_WHATSAPP_GROUP_NAME` | The group drivers order in. Must **also** be in `WA_MONITORED_CHATS`. |
| `PETPOOJA_ORDER_PROVIDER` | `real` to send to Petpooja. |
| `PETPOOJA_APP_KEY`, `PETPOOJA_APP_SECRET`, `PETPOOJA_ACCESS_TOKEN` | Petpooja credentials (sandbox now, production later). |
| `PETPOOJA_REST_ID` | Restaurant code (menu sharing code), e.g. `js51a42pb3`. |
| `PETPOOJA_SAVE_ORDER_URL`, `PETPOOJA_FETCH_MENU_URL`, `PETPOOJA_UPDATE_ORDER_STATUS_URL` | Petpooja API addresses. Blank = staging defaults. |
| `PETPOOJA_WEBHOOK_TOKEN`, `PETPOOJA_WEBHOOK_PORT` | Secret in every webhook URL, and the local port (8090) nginx forwards to. |
| `PETPOOJA_CALLBACK_URL` | Sent with every order so Petpooja can report status: `http://88.222.245.34/<token>/callback`. |
| `PETPOOJA_CGST_TAX_ID`, `PETPOOJA_SGST_TAX_ID` | Tax IDs from the Petpooja menu (GST 5% = 2.5% + 2.5%). |
| `PETPOOJA_TEST_MENU_FILE` | Certification only. Leave blank in production. |
| `PETPOOJA_SUPABASE_URL`, `PETPOOJA_SUPABASE_SERVICE_ROLE_KEY` | Database for the orders table. |
| `GEMINI_API_KEY` | Google Gemini key (paid). |
| `AGENT_PORT`, `AGENT_SERVICE_URL` | Port the Python agent listens on, and where Node finds it. On the VPS: `8001` (port 8000 is taken by a Docker container). |

## Running and deploying

**Local:** in one terminal `cd agent && python main.py`; in another `npm run dev`.

**VPS** (`ssh twilight@88.222.245.34`, project in `~/Intern_Twilight_Agent`):
1. Copy changed files from your machine with `scp <file> twilight@88.222.245.34:~/Intern_Twilight_Agent/<same path>`.
2. On the VPS: `pm2 restart intern-agent --update-env` (Python) and/or `pm2 restart whatsapp-gateway --update-env` (Node).
3. Watch: `pm2 logs intern-agent --lines 50`.

## Switching to production

Nothing in the code changes. Once Petpooja sends production details:

1. **Update `.env` on the VPS** with the production values:
   `PETPOOJA_APP_KEY`, `PETPOOJA_APP_SECRET`, `PETPOOJA_ACCESS_TOKEN`, `PETPOOJA_REST_ID`,
   and the `PETPOOJA_*_URL` settings if Petpooja gives different production addresses.
   In the production Petpooja Configuration page, point the webhooks at the same
   `http://88.222.245.34/<token>/...` URLs as on sandbox.
2. **Remove** `PETPOOJA_TEST_MENU_FILE` from `.env`.
3. **Sync the menu:** `cd agent && python sync_petpooja_menu.py` — check what it says it will
   change, then `python sync_petpooja_menu.py --write`. Put the tax IDs it prints into `.env`.
4. If it lists dishes **not on the Petpooja menu**, fix their names in `menu_catalogue.json`
   to match the Petpooja name exactly (or remove them), then run step 3 again.
5. Set `PETPOOJA_ORDERS_WHATSAPP_GROUP_NAME` to the real drivers' group and add that group to `WA_MONITORED_CHATS`.
6. Restart both: `pm2 restart intern-agent whatsapp-gateway --update-env`.
7. Send one real test order and check it appears in the Petpooja dashboard.

## Known limits

- **Cancel only works before the restaurant accepts.** After that Petpooja refuses and the driver is told to call the kitchen.
- **Status updates are only stored**, in `pos_status`. Drivers are not messaged when food is ready.
- **Stock and store status are only stored** (`storage/petpooja_webhook_state.json`); orders are not blocked for out-of-stock items.
- **Webhooks use plain http**, not https. If Petpooja insists on https we need a domain + certificate.
- **No automatic retry.** If Petpooja is down, the order is marked `failed` and the driver
  is told; nothing resends it.
- **Drivers can't order addons/variations/discounts** (only the certification test mode can).
- **Menu is a file.** If the restaurant changes prices or dishes, run `sync_petpooja_menu.py --write` again.
- **Placeholder prices.** Several items (teas, coffee, some dals) are ₹1 on the Petpooja dashboard. Confirm real prices before going live.




. Price change or new item
Price changes on an existing item:

The restaurant changes the price in Petpooja.
Petpooja sends the updated menu to our server automatically, replacing petpooja_menu.json on the VPS.
On the VPS, run:

cd ~/Intern_Twilight_Agent/agent
venv/bin/python sync_petpooja_menu.py --from-file ../petpooja_menu.json --write
That's all; no restart is needed, because the menu file is reloaded on every order.

A new item added to the drivers' menu: the sync script only updates items we already have. It does not add new ones, so add the item by hand first:

The restaurant adds the item in Petpooja.
On the VPS, open agent/petpooja/menu_catalogue.json and add a new entry. Copy an existing entry and change it:

{
  "itemid": "0",
  "name": "Exact Name As In Petpooja",
  "aliases": ["common spelling 1", "common spelling 2"],
  "price": 0
}
The name must match Petpooja exactly.
itemid and price can be left as placeholders, because the sync fills in the real values.
The aliases are the misspellings drivers are likely to type.
Run the same sync command as above, and check the output says this item will be updated.
After either change:

Copy the menu back to your laptop so a later deploy doesn't overwrite it with an old copy:

scp twilight@88.222.245.34:~/Intern_Twilight_Agent/agent/petpooja/menu_catalogue.json agent/petpooja/menu_catalogue.json
Check the push actually arrived: if prices don't change after the sync, run this on the VPS:

ls -l ~/Intern_Twilight_Agent/petpooja_menu.json
If the time shown is older than the restaurant's change, the menu push hasn't come through, so ask Ajay to trigger it.


