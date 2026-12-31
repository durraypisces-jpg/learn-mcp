-- create_order can be called twice for one order, when the answer to the first
-- call was lost on its way. The caller gives every new order a request ID, and
-- the same ID again means the same order. Older orders have none.
-- The company is part of the rule, so two companies can never disturb each other.
ALTER TABLE orders ADD COLUMN request_id uuid;
ALTER TABLE orders ADD CONSTRAINT orders_request_once UNIQUE (org_id, request_id);
