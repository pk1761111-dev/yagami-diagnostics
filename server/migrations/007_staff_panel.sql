-- 'seller' = staff login that sees only Sell, Stock and its COD deliveries. No totals, no money reports.
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'seller';

-- Cost of each piece at the time it was sold, so profit does not change when the cost changes later.
ALTER TABLE sale_items ADD COLUMN cost_price numeric(14,2) CHECK (cost_price >= 0);

-- A courier pays many COD parcels in one bank transfer, so one UTR may cover several COD orders.
-- Every other payment still needs its own UTR.
DROP INDEX sales_utr_unique;
CREATE UNIQUE INDEX sales_utr_unique ON sales(lower(credit_utr)) WHERE credit_utr IS NOT NULL AND pay_mode <> 'cod';
CREATE INDEX sales_utr_idx ON sales(lower(credit_utr)) WHERE credit_utr IS NOT NULL;

-- Phones that receive alerts even when the app is closed (Web Push).
CREATE TABLE push_subscriptions (
  endpoint    text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id),
  session_id  uuid NOT NULL REFERENCES sessions(id),
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions(user_id);
