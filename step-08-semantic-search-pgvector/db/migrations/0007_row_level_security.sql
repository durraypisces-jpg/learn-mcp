-- From here on the database itself keeps the companies apart, even when a query
-- of ours forgets its company filter.
--
-- The server says which company is asking with set_config('app.tenant_id', ...),
-- for one transaction only. When nobody has said it, current_setting(..., true)
-- is null or empty, no row matches, and the query sees nothing.
--
-- USING hides the rows of other companies from every query, change and delete.
-- WITH CHECK refuses to save a row for another company.
-- FORCE makes the rule count for the owner of the table too. Neon's own owner role
-- has BYPASSRLS and still skips it, so only our scripts use that login.
--
-- TRUNCATE empties a whole table and ignores the rules, so nobody keeps that right.
DO $$
DECLARE
	sales_table text;
BEGIN
	FOREACH sales_table IN ARRAY ARRAY[
		'customers', 'categories', 'products', 'orders', 'order_items',
		'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf',
		'staging.products_2nf', 'staging.order_lines_2nf'
	]
	LOOP
		EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', sales_table);
		EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', sales_table);
		EXECUTE format(
			$policy$CREATE POLICY own_company ON %s
				USING (org_id = current_setting('app.tenant_id', true))
				WITH CHECK (org_id = current_setting('app.tenant_id', true))$policy$,
			sales_table
		);
		EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, CURRENT_USER', sales_table);
	END LOOP;
END
$$;
