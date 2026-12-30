-- The spreadsheet that a customer of Stockroom sends: every order line of 2026
-- in one flat table. It is messy on purpose, so that the next migrations have
-- something to repair. All names are made up, and the numbers come from fixed
-- formulas, so every database gets exactly the same rows.

CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
	-- The company that owns the sheet, so nobody else can ever read it.
	org_id text NOT NULL,
	-- The row's place in the sheet.
	row_no integer NOT NULL,
	order_id integer NOT NULL,
	order_date date NOT NULL,
	customer_name text NOT NULL,
	customer_email text NOT NULL,
	customer_city text NOT NULL,
	-- These four are text, because some cells hold several values: "Green Tea, Basmati Rice".
	product text NOT NULL,
	category text NOT NULL,
	unit_price text NOT NULL,
	quantity text NOT NULL,
	PRIMARY KEY (org_id, row_no)
);

WITH
customer (id, name, email, city) AS (
	VALUES
		(1, 'City Mart', 'orders@citymart.example', 'Karachi'),
		(2, 'Noor Traders', 'buy@noortraders.example', 'Lahore'),
		(3, 'Al Madina Store', 'shop@almadina.example', 'Faisalabad'),
		(4, 'Green Valley Grocers', 'hello@greenvalley.example', 'Islamabad'),
		(5, 'Bismillah Foods', 'office@bismillahfoods.example', 'Karachi'),
		(6, 'Sunrise Superstore', 'orders@sunrise.example', 'Rawalpindi'),
		(7, 'Punjab Wholesale', 'sales@punjabwholesale.example', 'Lahore'),
		(8, 'Khyber Mart', 'info@khybermart.example', 'Peshawar'),
		(9, 'Seaview Bakers', 'kitchen@seaview.example', 'Karachi'),
		(10, 'Quetta Dry Fruits', 'contact@quettadry.example', 'Quetta'),
		(11, 'Hilltop Cafe', 'cafe@hilltop.example', 'Murree')
),
product (id, name, category, price) AS (
	VALUES
		(1, 'Green Tea', 'Drinks', 450),
		(2, 'Black Tea', 'Drinks', 620),
		(3, 'Mango Juice', 'Drinks', 280),
		(4, 'Mineral Water', 'Drinks', 90),
		(5, 'Basmati Rice', 'Food', 1900),
		(6, 'Wheat Flour', 'Food', 1350),
		(7, 'Red Lentils', 'Food', 380),
		(8, 'Cooking Oil', 'Food', 2750),
		(9, 'Sugar', 'Food', 160),
		(10, 'Salted Biscuits', 'Snacks', 120),
		(11, 'Potato Chips', 'Snacks', 100),
		(12, 'Roasted Peanuts', 'Snacks', 340),
		(13, 'Dish Soap', 'Household', 260),
		(14, 'Laundry Powder', 'Household', 780),
		(15, 'Paper Towels', 'Household', 210)
),
-- 240 orders, from 4 January to 28 December. The list of customer numbers
-- makes some customers buy more often than others.
sale AS (
	SELECT
		n,
		1000 + n AS order_id,
		date '2026-01-02' + (n * 3 + 1) / 2 AS order_date,
		CASE
			WHEN n = 99 THEN 11 -- Hilltop Cafe bought once
			ELSE (ARRAY[1, 2, 7, 3, 1, 4, 5, 2, 6, 1, 7, 8, 3, 9, 2, 10, 1])[1 + (n * 5) % 17]
		END AS customer_id
	FROM generate_series(1, 240) AS n
),
-- One to three products in each order.
line AS (
	SELECT
		sale.*,
		line_no,
		1 + (n * 7 + line_no * 4) % 15 AS product_id,
		2 + (n * 3 + line_no * 5) % 11 AS quantity
	FROM sale
	CROSS JOIN LATERAL generate_series(1, 1 + n % 3) AS line_no
),
sheet AS (
	SELECT
		line.n,
		line.line_no,
		line.order_id,
		line.order_date,
		customer.name AS customer_name,
		customer.email AS customer_email,
		-- City Mart moved in August. New rows got the new city, and nobody changed the old ones.
		CASE
			WHEN customer.id = 1 AND line.order_date >= date '2026-08-15' THEN 'Multan'
			ELSE customer.city
		END AS customer_city,
		product.name AS product,
		product.category,
		-- Drinks cost 10 percent more from July. The old orders keep the old price.
		CASE
			WHEN product.category = 'Drinks' AND line.order_date >= date '2026-07-01'
				THEN product.price * 11 / 10
			ELSE product.price
		END AS unit_price,
		line.quantity
	FROM line
	JOIN customer ON customer.id = line.customer_id
	JOIN product ON product.id = line.product_id
),
-- In six orders, somebody typed all the products into one row.
rows_as_typed AS (
	SELECT
		order_id, line_no, order_date, customer_name, customer_email, customer_city,
		product, category, unit_price::text AS unit_price, quantity::text AS quantity
	FROM sheet
	WHERE n NOT IN (40, 80, 115, 160, 200, 235)
	UNION ALL
	SELECT
		order_id, 1, order_date, customer_name, customer_email, customer_city,
		string_agg(product, ', ' ORDER BY line_no),
		string_agg(category, ', ' ORDER BY line_no),
		string_agg(unit_price::text, ', ' ORDER BY line_no),
		string_agg(quantity::text, ', ' ORDER BY line_no)
	FROM sheet
	WHERE n IN (40, 80, 115, 160, 200, 235)
	GROUP BY order_id, order_date, customer_name, customer_email, customer_city
)
INSERT INTO staging.flat_sales
SELECT
	'org_demo',
	row_number() OVER (ORDER BY order_id, line_no),
	order_id, order_date, customer_name, customer_email, customer_city,
	product, category, unit_price, quantity
FROM rows_as_typed;
