-- Runs once, when the mysql container starts on an empty volume. DATETIME columns hold UTC.

CREATE TABLE products (
  id     CHAR(36)      NOT NULL PRIMARY KEY DEFAULT (UUID()),
  sku    VARCHAR(32)   NOT NULL UNIQUE,
  name   VARCHAR(200)  NOT NULL,
  price  DECIMAL(10,2) NOT NULL,
  active BOOLEAN       NOT NULL DEFAULT TRUE
);

-- A sale or a refund. A refund points at the sale it refunds and has no lines.
CREATE TABLE sales (
  id               CHAR(36)      NOT NULL PRIMARY KEY DEFAULT (UUID()),
  store_id         CHAR(36)      NOT NULL,
  terminal_id      VARCHAR(64)   NOT NULL,
  sold_at          DATETIME(3)   NOT NULL,
  total            DECIMAL(10,2) NOT NULL,
  kind             ENUM('sale', 'refund') NOT NULL DEFAULT 'sale',
  original_sale_id CHAR(36)      NULL,
  INDEX ix_sales_store_sold (store_id, sold_at),
  INDEX ix_sales_original (original_sale_id)
);

-- store_id is repeated here so reports by store don't need a join.
CREATE TABLE sale_lines (
  id         CHAR(36)      NOT NULL PRIMARY KEY DEFAULT (UUID()),
  sale_id    CHAR(36)      NOT NULL,
  store_id   CHAR(36)      NOT NULL,
  product_id CHAR(36)      NOT NULL,
  qty        INT           NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL, -- the price at the time of the sale
  INDEX ix_sale_lines_sale (sale_id)
);

INSERT INTO products (sku, name, price) VALUES
  ('LATTE', 'Latte', 4.50),
  ('CAPP', 'Cappuccino', 4.25),
  ('ESP', 'Espresso', 3.00),
  ('DRIP', 'Drip coffee', 2.75),
  ('CROIS', 'Croissant', 3.50),
  ('MUFFIN', 'Blueberry muffin', 3.25),
  ('BAGEL', 'Bagel', 2.95),
  ('OJ', 'Orange juice', 3.95);