-- Petpooja Captain Order Automation — restaurant-side order status
-- Run against the SAME Supabase project as the other petpooja_captain_orders
-- migrations (dxcmvzlfvwtpsejkmpoy). Safe to re-run.
--
-- pos_status is what Petpooja's callback last told us the restaurant did
-- with the order: accepted / food_ready / dispatched / delivered / cancelled.
-- Written by agent/petpooja_webhooks.py.

alter table petpooja_captain_orders add column if not exists pos_status text;
