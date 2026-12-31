-- The login that the server uses. The owner's login only runs migrations.
--
-- It is made here in SQL and not in the Neon console, because a role made in the
-- console gets BYPASSRLS, which skips every row-level security policy.
-- It has no password yet, so nobody can use it. The password is set by hand in
-- Neon, because this file is public.
CREATE ROLE sales_connector LOGIN NOBYPASSRLS;

-- A new role has no rights on our tables. These are all that it gets.
GRANT USAGE ON SCHEMA public, staging TO sales_connector;
GRANT SELECT ON customers, categories, products, orders, order_items, staging.flat_sales
	TO sales_connector;
GRANT INSERT ON orders, order_items TO sales_connector;

-- By default Postgres lets every role make temporary tables. This one needs none.
DO $$
BEGIN
	EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END
$$;
