-- 0125: purchase order receipts can't over-credit (docs/PURCHASE-ORDERS-PLAN.md,
-- review follow-up 2026-12-22).
--
-- lib/po-receiving.ts allocates a container's pieces to order lines in the
-- app, then inserts receipts. Two matches of the same container at the same
-- moment (Apply while someone presses "Match received containers") each read
-- the state before the other wrote, and could credit the same pieces twice.
-- The app talks to the database over separate requests, so it can't hold a
-- lock across them; the database refuses instead.
--
-- Before each receipt is inserted, the trigger locks its container line and
-- its order line (so concurrent inserts for either take turns), re-adds what's
-- already credited, and refuses the insert if it would:
--   - give out more pieces than the container line received, or
--   - credit an order line more pieces than it ordered.
-- A refused insert fails the whole batch; the app reports "Match again", and
-- the next match recomputes from what's actually stored.
--
-- No table, so no grants. Runs as the caller (the server's key), which has
-- all privileges on both tables (0048, 0124).
--
-- HOW TO APPLY: paste into the Supabase SQL editor, select all, run once, then
-- read back:
--   select tgname from pg_trigger where tgname = 'trg_po_receipt_guard';   -- 1 row

create or replace function public.po_receipt_guard()
returns trigger language plpgsql as $$
declare
  shipped  integer;
  ordered  integer;
  used_in  integer;
  used_out integer;
begin
  -- Lock both rows: a second receipt for either waits here until this
  -- transaction ends, then sees what it wrote (READ COMMITTED: each statement
  -- below takes a fresh snapshot).
  select qty_received into shipped from public.shipment_lines where id = new.shipment_line_id for update;
  select pieces into ordered from public.purchase_order_lines where id = new.po_line_id for update;
  if shipped is null or ordered is null then
    raise exception 'po_receipt_guard: container line or order line not found' using errcode = 'P0001';
  end if;
  select coalesce(sum(pieces), 0) into used_out from public.purchase_order_receipts where shipment_line_id = new.shipment_line_id;
  select coalesce(sum(pieces), 0) into used_in from public.purchase_order_receipts where po_line_id = new.po_line_id;
  if used_out + new.pieces > shipped then
    raise exception 'po_receipt_guard: container line over-credited (% already + % > % received)', used_out, new.pieces, shipped using errcode = 'P0001';
  end if;
  if used_in + new.pieces > ordered then
    raise exception 'po_receipt_guard: order line over-filled (% already + % > % ordered)', used_in, new.pieces, ordered using errcode = 'P0001';
  end if;
  return new;
end
$$;

drop trigger if exists trg_po_receipt_guard on public.purchase_order_receipts;
create trigger trg_po_receipt_guard
  before insert on public.purchase_order_receipts
  for each row execute function public.po_receipt_guard();
