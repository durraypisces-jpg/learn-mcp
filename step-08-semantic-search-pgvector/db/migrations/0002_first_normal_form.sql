-- First normal form (1NF): each cell holds one value.
-- It was broken by product, category, unit_price and quantity: six rows of the
-- sheet hold several products, such as "Paper Towels, Mineral Water".

CREATE TABLE staging.sales_1nf (
	org_id text NOT NULL,
	order_id integer NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text NOT NULL,
	customer_city text NOT NULL,
	product text NOT NULL,
	category text NOT NULL,
	-- With one value in each cell, these two can be real numbers.
	unit_price numeric(10, 2) NOT NULL,
	quantity integer NOT NULL,
	-- One order can have many products, so it takes both to find one row.
	PRIMARY KEY (org_id, order_id, product)
);

-- unnest makes one row for each value in the cells, and matches the values by
-- their position. If a cell had a value too few, NOT NULL would stop the migration.
INSERT INTO staging.sales_1nf
SELECT
	org_id, order_id, order_date, customer_name, customer_email, customer_city,
	item.product, item.category, item.unit_price::numeric, item.quantity::integer
FROM staging.flat_sales AS sheet
CROSS JOIN LATERAL unnest(
	string_to_array(sheet.product, ', '),
	string_to_array(sheet.category, ', '),
	string_to_array(sheet.unit_price, ', '),
	string_to_array(sheet.quantity, ', ')
) AS item (product, category, unit_price, quantity);
