# Petpooja Order Agent: Quick KT

## What it does

Drivers send a food order in a WhatsApp group. The agent reads it, sends it to Petpooja (the restaurant's kitchen and billing system), and replies with an order number.

```
Bus num KA01TA0668
2 Chicken Curry
1 Butter Naan
```

## Flow

```
Driver sends WhatsApp message
        ↓
Node gateway receives it and sends it to the Python agent
        ↓
Python agent:
  1. Reads the bus number and items (regex first, Gemini if that fails)
  2. Matches items to our menu (rules first, Gemini for misspellings)
  3. Problem found? Replies "Order NOT sent" and stops
  4. Builds the order with tax and totals, and sends it to Petpooja
  5. Saves it in Supabase and replies with the order number
        ↓
Restaurant accepts or rejects the order in Petpooja
        ↓
Petpooja calls our webhook, and we save the new status
```

- **Normal chat:** a message with no bus number gets no reply.
- **Cancel:** `cancel 7` cancels order 7 at Petpooja. If Petpooja refuses, the driver is told to call the kitchen.

## Files

**WhatsApp (Node)**

| File | Job |
|---|---|
| `src/whatsapp/client.js` | Connects to WhatsApp |
| `src/whatsapp/messageHandler.js` | Picks messages from allowed groups, calls the agent, posts the reply |

**Order logic (Python)**

| File | Job |
|---|---|
| `agent/main.py` | Starts the agent |
| `agent/agent/agent.py` | Sends orders-group messages to the order tool |
| `agent/tools/petpooja_captain_order_tool.py` | **Main file:** runs the whole order and cancel flow |
| `agent/petpooja/simple_parser.py` | Reads the bus number and items with regex |
| `agent/petpooja/llm_structure_parser.py` | Reads the message with Gemini when regex fails |
| `agent/petpooja/menu_catalogue.py` | Matches typed names to menu items |
| `agent/petpooja/menu_catalogue.json` | Our menu: item IDs, prices, misspellings |
| `agent/petpooja/db.py` | Reads and writes the Supabase order table |
| `agent/llm/gemini_client.py`, `agent/llm/llm_client.py` | Call Gemini |

**Talking to Petpooja**

| File | Job |
|---|---|
| `agent/providers/petpooja_payload.py` | Builds the order JSON: items, tax, totals |
| `agent/providers/petpooja_order_provider.py` | Sends orders and cancellations to Petpooja |
| `agent/petpooja_webhooks.py` | Receives Petpooja's calls: order status, menu push, item stock, store status |
| `agent/sync_petpooja_menu.py` | Updates our menu's IDs and prices from Petpooja |

**Settings and database**

| File | Job |
|---|---|
| `.env` | Keys, URLs, group name, tax IDs |
| `agent/config.py` | Loads the Python agent's settings |
| `migrations/*petpooja*.sql` | Create and update the `petpooja_captain_orders` table |

**Test only (delete after go-live)**

`agent/_test_case_orders.py`, `agent/petpooja/test_menu.py`, `menu_item_id_trigger.json`

## Where it runs

VPS: `ssh twilight@88.222.245.34`, folder `~/Intern_Twilight_Agent`

| PM2 process | Job |
|---|---|
| `whatsapp-gateway` | WhatsApp connection (Node) |
| `intern-agent` | Order logic (Python, private port 8001) |
| `petpooja-webhooks` | Petpooja's incoming calls (port 8090, public through nginx on port 80) |

```bash
pm2 status
pm2 logs intern-agent --lines 50
pm2 restart intern-agent --update-env
```

**To deploy:** copy changed files with `scp`, then restart the matching process.

## Good to know

- Drivers can't order addons or variations, or get discounts. Only the test setup can.
- Order status, item stock and store status are saved, but drivers aren't notified and out-of-stock items aren't blocked.
- If Petpooja is down, the order is marked failed and isn't retried automatically.
- After a menu change, run `python sync_petpooja_menu.py --write`.
- Keep `PETPOOJA_WEBHOOK_TOKEN` private. It's part of every webhook URL.

Full details: `docs/PETPOOJA_ORDER_AGENT_KT.md`
