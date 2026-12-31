-- Every order says in which currency it was made, just as every order line
-- keeps the price of its day. Changing a setting can then never turn an old
-- 5,000 rupees into 5,000 dollars. All orders so far are in rupees.
ALTER TABLE orders ADD COLUMN currency text NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$');
-- From now on whoever adds an order must say it. Nothing is assumed.
ALTER TABLE orders ALTER COLUMN currency DROP DEFAULT;

-- One row for each company that has changed something. Without a row, the
-- server uses the usual values.
CREATE TABLE company_settings (
	org_id text PRIMARY KEY,
	currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
	fiscal_year_start_month integer NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
	-- An order of this amount or more counts as a large sale. Empty means: no mark.
	sales_threshold numeric(12, 2) CHECK (sales_threshold > 0)
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY own_company ON company_settings
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON company_settings FROM PUBLIC, CURRENT_USER;

GRANT SELECT, INSERT, UPDATE ON company_settings TO sales_connector;
