-- Second normal form (2NF): every column depends on the whole key.
-- The key of sales_1nf is the order and the product together. These columns
-- needed only one part of it:
--   the order alone:   order_date, customer_name, customer_email, customer_city
--   the product alone: category
-- Each group moves to a table with that part as its key.

CREATE TABLE staging.orders_2nf (
	org_id text NOT NULL,
	order_id integer NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text NOT NULL,
	customer_city text NOT NULL,
	PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.products_2nf (
	org_id text NOT NULL,
	product text NOT NULL,
	category text NOT NULL,
	-- Today's price. It changes when the catalog changes.
	current_price numeric(10, 2) NOT NULL,
	PRIMARY KEY (org_id, product)
);

CREATE TABLE staging.order_lines_2nf (
	org_id text NOT NULL,
	order_id integer NOT NULL,
	product text NOT NULL,
	quantity integer NOT NULL,
	-- The price on the day of the sale. It looks like a copy of the product's
	-- price, but it is another fact, and it must never change.
	unit_price numeric(10, 2) NOT NULL,
	PRIMARY KEY (org_id, order_id, product),
	FOREIGN KEY (org_id, order_id) REFERENCES staging.orders_2nf,
	FOREIGN KEY (org_id, product) REFERENCES staging.products_2nf
);

-- DISTINCT makes one row of equal rows. If two rows of one order disagreed,
-- for example about the date, the primary key would stop the migration.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- DISTINCT ON keeps the first row for each product: the one from its newest
-- order, which has today's price.
INSERT INTO staging.products_2nf
SELECT DISTINCT ON (org_id, product) org_id, product, category, unit_price
FROM staging.sales_1nf
ORDER BY org_id, product, order_date DESC, order_id DESC;

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_id, product, quantity, unit_price
FROM staging.sales_1nf;
