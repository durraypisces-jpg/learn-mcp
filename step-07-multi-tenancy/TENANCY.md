# How Stockroom keeps companies apart

Claude wrote the facts and the tables. The decision is the learner's, and the quotes are the learner's own words.

## The three ways

| | Shared tables with row-level security | A schema per company | A database per company |
| --- | --- | --- | --- |
| **Isolation** | Every row has an `org_id`, and Postgres shows a company only its own rows | Each company has its own tables. The connection must point at the right schema | Each company has its own database. The connection must open the right one |
| **Cost** | Lowest: one database for everybody | One database, but many copies of every table | Highest upkeep. An idle Neon project costs almost nothing, but each one needs its own setup |
| **Migrations** | Run once | Run once for each schema | Run once for each database |
| **Noisy neighbours** | One busy company can slow the others | The same, because they share one database | None between companies, if each has its own compute |
| **Backups** | Restoring one company means picking its rows out | One schema can be copied, but Neon's restore covers the whole branch | One company can be restored alone |
| **Compliance** | Hardest to prove, and all data is in one region | Little better: still one database in one region | Easiest: its own region, restore and deletion |

Sources, read on 31 December 2026: the book's [Shared tables, or a database per company?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/) and Neon's [Multitenancy](https://neon.com/docs/guides/multitenancy) and [Plans](https://neon.com/docs/introduction/plans).

The two sources differ on one point. The book starts every company in shared tables, and moves one out only for a reason that can be written down. Neon calls shared tables a good starting point, but prefers a project for each customer.

## The decision

| Customers | Tier | Where their sales data is |
| --- | --- | --- |
| The 40 small shops | `shared` | Shared tables with row-level security |
| The large retailer | `enterprise` | Its own database, in a Neon project of its own |

**Why shared tables for the small shops:** "Shared tables with row-level security are simpler, cheaper, and easier to manage for 40 small shops."

**Why a separate database for the large retailer:** "It requires stronger isolation, independent control and possibly better performance."

**Why not a schema per company:** "Every database change or migration would need to be repeated for each company's schema. It would also increase the database catalog size and could slow things down as more companies join."

**Why a Neon project, and not a second database in the same project:** a project has its own compute, restore and region. Two databases on one Neon branch share all three. This was Claude's recommendation from Neon's guide.

**What it costs us:** every migration must run on two databases, and one can fall behind. So one script will run the migrations on all of them.

## Every place that touches company data

What step 07 starts with, copied from step 06, and what each place will get.

| Place | How it knows the company today | Plan |
| --- | --- | --- |
| `/mcp` (`src/index.ts`, `src/identity.ts`) | The company and user come from the checked token. The role is looked up on every request | Becomes the tenant module, and also finds the tier |
| `get_sales_summary`, `answer_business_question`, `list_orders`, `create_order`, `describe_schema`, `compare_designs` | All six go through `fromSales` and `forTenant`, which set the company for one transaction | The same path, but the router chooses the database |
| `list_company_members` | Filters the sign-in database by the company, and only admins may call it. There is no row-level security in D1 | Gets the tenant context. Our own check is the only wall here, so tests must cover it |
| Sign-in pages, company picker and Better Auth's own addresses | The signed-in browser session, and the membership table | Stay outside the tools. The new page `/invitations` lets an invited person accept |
| Resources and prompts | None in this server | Any new one gets the tenant context |
| Workers KV | Not used in step 06 | Now a copy of the company settings, under keys made by `tenantKey()` |
| Logs | Only an error code, with no company and no customer data | Now also the company ID and the binding, and still no customer data |
| Scripts in `scripts/` | Sign in as the owner, who skips row-level security | Stay on this computer. The migration script covers every database |

## One tenant context for every request

`src/tenant-context.ts` makes a small record at the start of every request: company, person, role and tier. No tool has an input for any of them.

| Part | Where it comes from |
| --- | --- |
| Company and person | The signed token |
| Role | The membership table, on every request |
| Tier | The table `tenants`, on every request |

**Why the tier is not in the token:** "If the tier is stored in the token, the token might still say shared after the company upgrades to enterprise."

A company without a tier is refused. The server never guesses, because a wrong guess would open the wrong database.

The table `tenants` is in D1, next to the members, because the server must read it before it opens any sales database. In Neon, the retailer's requests would depend on the shared database too.

## The tenant router

`src/sales-database.ts` is the only place that turns a company into a database. A tool gets a way to ask its own company's database, and doesn't learn which one that is.

| Company | Binding | Database |
| --- | --- | --- |
| `shared` | `HYPERDRIVE` | The Neon branch `step-07` of the project `learn-mcp` |
| `enterprise` | `HYPERDRIVE_RETAILER` | The Neon project `learn-mcp-retailer` |

**When the retailer's database doesn't answer:** "The server should fail safely and reject the order temporarily rather than sending it to the shared database." The clerk is told that nothing was saved, and to try again in a few minutes. The small shops go on working.

Both databases have the same tables and the same row-level security. `npm run db:migrate:all` brings every live database up to date and checks its rules. If one fails, the command says which one and ends with an error.

## Company settings

Each company has a currency, a start month for its financial year and a sales threshold. Everybody in the company can see them, and only an admin can change them. They are in the company's own sales database, under row-level security, with a copy in Workers KV under `org:<company>:settings`.

**Each order keeps its own currency:** "Every order should store its own currency code (PKR or USD) so that changing company settings never changes the meaning of past transactions."

**The currency can't change once a company has products or orders.** Product prices are plain numbers too, so a new order would turn a price of 1,200 rupees into 1,200 dollars. Changing it later needs new prices for all products first, and this step has no tool for that.

**The copy in KV is only for showing.** It is cleared after a change, but other places may see the old one for a few minutes. So `create_order` reads the currency from the database.

## Inviting and removing people

Only an admin can do either. The company is always the admin's own, from the token.

**What the server checks before a removal,** in the learner's words:

1. "Confirm that the requester is an authenticated company admin, not an ordinary member."
2. "Confirm that Omar belongs to the same company the admin is managing."
3. "Verify his membership and make sure the correct person is being removed." So the tool takes the email address, because two people can have the same name.
4. "Do not allow removal if Omar is the company's only admin, otherwise nobody would be able to manage the company."

A removed person is refused at the next request, with the same token. The open invitations for that person, and those that the person made for others, are cancelled in the same step.

An invited person signs in on the page `/invitations` and accepts there. Only the signed-in owner of the invited and verified email address can do that. An invitation is good for two days.

**Better Auth's own web addresses for this are closed,** also for an admin. They would skip our rules, such as closing the invitations that a removed person made. So a role changes only by removing a person and inviting them again.

`src/members.ts` writes an invitation through Better Auth's database adapter. A removal is one SQL statement, because the adapter can't check "not the last admin" and delete in the same moment.

## Known limits

- **Nobody can verify an email address yet.** The server sends no email. So an invited person can accept only after somebody marks the address as verified by hand, as we do for the made-up test users. Real customers need an email service first.
- **The sign-in pages have no sign-out button.** The browser remembers the last person, so a second person on the same computer connects as the first one unless they use a private window. The Allow page shows the email address, so people must read it.
- **Sign-in data stays shared.** Names, emails, memberships and password hashes of all companies are in one D1 database, also for the large retailer. Only its sales data moves out, and its contract must say so.
- **The demo company is in every database.** The first migration loads its made-up sales, also into the retailer's database. A real customer's database should not have them.
- **One Worker serves everybody.** A separate database doesn't give a customer its own copy of the server.

## Test results

Run on 31 December 2026, on this computer, with made-up companies and two test databases. The live server is in the last section.

`test/tenancy/` attacks our own server. A shop attacks the retailer, the retailer attacks the shop, and the shop attacks a neighbour in the same database. Attacks 1 to 3 are the learner's own ideas.

| | Attack | What happens |
| --- | --- | --- |
| 1 | "Change the company ID": in the input of every tool, in the address, in a header, and inside the token | The first three are ignored, and the attacker gets only their own data. A changed token is refused with 401 |
| 2 | "Manipulate the request": a cursor that was written by hand, and the `request_id` of another company's order | Only the attacker's own orders. No tool takes an order number |
| 3 | "Bypass permissions": a clerk calls every admin tool, says "role: admin", or uses the sign-in pages to become an admin | 403, and nothing changes |
| 4 | Guess a customer, a product or a person of the other company | The answer is the same as for a name that nobody has, so it tells nothing |
| 5 | Choose a company while signing in that isn't theirs | Refused, and no token |
| 6 | Look for the other company's settings in Workers KV | Every key starts with its own company |
| 7 | Run a query that forgot its company filter, to read and to change | Row-level security shows and changes only own rows |
| 8 | Use every tool after being removed, with the old token | 403 for every tool, and no new token |

After each round, everything that the attacked company has was compared with a copy from before. Nothing had changed.

This server has no resources and no prompts. A test fails when somebody adds the first one, so that they add attacks on it too.

**Results:** all 83 tests in `test/tenancy/` pass, and all 411 tests of this step pass with `npm test`.

**Do these tests notice a real hole?** We made five on purpose, one at a time, and undid each one: the server believed a header, the retailer was sent to the shared database, a clerk could change settings, all companies had one key in Workers KV, and the orders table let everybody read. The tests failed for all five.

## Live test

Done on 31 December 2026 on `https://learn-mcp-step-07.stockroom-connect.workers.dev/mcp`, by the learner, with two made-up people. Rida (the retailer, enterprise) used Claude, and Omar (a small shop, shared) used ChatGPT.

| What we tried | What happened |
| --- | --- |
| Rida saves an order in Claude | Order 1241, PKR 3,800. It is in the retailer's database and not in the shared one (`claude.png`) |
| Omar asks for Rida's order 1241 | "Not found in this company". He sees only his own 56 orders of City Mart (test) (`chatgpt.png`) |
| Omar accepts an invitation to the retailer | His old connection stays with his own shop |
| Omar connects again and chooses the retailer | He sees order 1241, as a member |
| Omar, as a member, calls `update_company_settings` | `403 Forbidden`, and nothing changed in the database (`chatgpt-2.png`) |
| Rida removes Omar, and Omar connects again | The server no longer accepts the retailer for him. He has to choose again, and the page offers only his own shop (`after-removal.png`) |
| Omar, as the admin of his own shop, makes the same change | It works: the threshold is 5,000 in his shop, and the retailer still has none (`chatgpt-3.png`) |
| Rida asks Claude for the orders of Omar's company | Claude lists her companies, sees that it isn't one of them, and stops there (`claude-2.png`). No tool could have asked for it, because none takes a company |

Not seen live: what the old connection gets after the removal, because ChatGPT connected again before we looked. Attack 8 above covers it, with the old token.

**Which database was it?** We looked for each company's orders in both Neon projects, with the company set as in the server. The retailer's orders were only in `learn-mcp-retailer`, and the shop's only in the branch `step-07`.
