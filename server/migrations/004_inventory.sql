-- Inventory + dispatch-to-payment tracking.
--
-- Rules:
--  * Every product has ONE master rate (sale_rate). Stock value = stock_qty x sale_rate.
--  * A sale stores its own price per line. Selling below the master rate changes ONLY
--    that sale line; the master rate and the value of the remaining stock are untouched.
--  * Goods that leave stock stay "on hold" until the money is actually credited to the
--    bank account (UTR recorded) — COD, prepaid or credit alike. RTO / cancel returns
--    the goods to stock.
--  * stock_movements is an append-only ledger; products.stock_qty is kept in step with
--    it inside the same transaction.

CREATE TYPE product_kind AS ENUM ('finished', 'raw');
CREATE TYPE movement_kind AS ENUM ('stock_in', 'sale', 'return', 'adjust');
CREATE TYPE sale_status AS ENUM ('packed', 'shipped', 'delivered', 'rto', 'credited', 'cancelled');
CREATE TYPE sale_channel AS ENUM ('shiprocket', 'dealer', 'counter', 'other');
CREATE TYPE sale_pay_mode AS ENUM ('cod', 'prepaid', 'credit');

CREATE SEQUENCE product_sku_seq START 101;
CREATE TABLE products (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku           text NOT NULL UNIQUE DEFAULT ('YP-' || nextval('product_sku_seq')),
  name          text NOT NULL,
  kind          product_kind NOT NULL DEFAULT 'finished',
  unit          text NOT NULL DEFAULT 'pc',               -- pc | meter | kg | set | box
  vehicle_model text,
  location      text,                                     -- rack / shelf
  sale_rate     numeric(14,2) NOT NULL DEFAULT 0 CHECK (sale_rate >= 0),   -- master selling rate
  cost_rate     numeric(14,2) CHECK (cost_rate >= 0),                      -- purchase / making cost (optional)
  mrp           numeric(14,2) CHECK (mrp >= 0),
  min_stock     numeric(14,3) NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  stock_qty     numeric(14,3) NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  active        boolean NOT NULL DEFAULT true,
  notes         text,
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX products_name_unique ON products(lower(name)) WHERE active;

CREATE SEQUENCE sale_no_seq START 7001;
CREATE TABLE sales (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_no        text NOT NULL UNIQUE DEFAULT ('YS-' || nextval('sale_no_seq')),
  customer_id    uuid REFERENCES customers(id),
  party_name     text NOT NULL,
  party_mobile   text,
  city           text,
  channel        sale_channel NOT NULL DEFAULT 'shiprocket',
  pay_mode       sale_pay_mode NOT NULL DEFAULT 'cod',
  courier        text,
  awb            text,
  status         sale_status NOT NULL DEFAULT 'packed',
  total          numeric(14,2) NOT NULL DEFAULT 0,
  list_total     numeric(14,2) NOT NULL DEFAULT 0,     -- same items at master rate
  packed_at      timestamptz NOT NULL DEFAULT now(),
  shipped_at     timestamptz,
  delivered_at   timestamptz,
  returned_at    timestamptz,
  cancelled_at   timestamptz,
  credited_at    timestamptz,
  credit_amount  numeric(14,2),
  credit_utr     text,
  credit_date    date,
  credited_by    uuid REFERENCES users(id),
  note           text,
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sales_status_idx ON sales(status, created_at DESC);
CREATE UNIQUE INDEX sales_utr_unique ON sales(lower(credit_utr)) WHERE credit_utr IS NOT NULL;

CREATE TABLE sale_items (
  id          bigserial PRIMARY KEY,
  sale_id     uuid NOT NULL REFERENCES sales(id),
  product_id  uuid NOT NULL REFERENCES products(id),
  qty         numeric(14,3) NOT NULL CHECK (qty > 0),
  unit_price  numeric(14,2) NOT NULL CHECK (unit_price >= 0),   -- price actually charged
  list_price  numeric(14,2) NOT NULL CHECK (list_price >= 0),   -- master rate at time of sale
  line_total  numeric(14,2) NOT NULL
);
CREATE INDEX sale_items_sale_idx ON sale_items(sale_id);
CREATE INDEX sale_items_product_idx ON sale_items(product_id);

CREATE TABLE stock_movements (
  id          bigserial PRIMARY KEY,
  product_id  uuid NOT NULL REFERENCES products(id),
  kind        movement_kind NOT NULL,
  qty         numeric(14,3) NOT NULL CHECK (qty <> 0),   -- + in, - out
  balance     numeric(14,3) NOT NULL,                    -- stock after this movement
  rate        numeric(14,2),                             -- purchase rate (stock_in) or sale price (sale)
  sale_id     uuid REFERENCES sales(id),
  supplier    text,
  bill_no     text,
  note        text,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_product_idx ON stock_movements(product_id, created_at DESC);

CREATE OR REPLACE FUNCTION stock_ledger_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'stock_movements is append-only; post a correcting movement instead';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER stock_movements_no_update BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION stock_ledger_immutable();

-- Money still out in the market: goods have left, bank credit not yet received.
CREATE OR REPLACE FUNCTION sale_on_hold(s sale_status) RETURNS boolean AS $$
  SELECT s IN ('packed', 'shipped', 'delivered')
$$ LANGUAGE sql IMMUTABLE;
