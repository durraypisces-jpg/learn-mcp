-- One row for each company: its tier, and the name of the binding that leads to
-- its sales database. It is here, next to the members, because the server must
-- know it before it opens any sales database.
create table "tenants" (
	"org_id" text not null primary key references "organization" ("id") on delete cascade,
	"tier" text not null default 'shared' check ("tier" in ('shared', 'enterprise')),
	"database_binding" text not null default 'HYPERDRIVE',
	-- An enterprise company never points at the shared database, and a shared one always does.
	check (("tier" = 'shared') = ("database_binding" = 'HYPERDRIVE'))
);

-- Companies that exist already.
insert into "tenants" ("org_id") select "id" from "organization";

-- One person is in a company once, with one role. A second row could keep
-- somebody in after a removal, or give them another role.
create unique index "member_once" on "member" ("organizationId", "userId");
