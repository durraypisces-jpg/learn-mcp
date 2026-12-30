# Step 06 notes: Production Data Tools on Neon

Live server: https://learn-mcp-step-06.stockroom-connect.workers.dev/mcp
Route: Semester edition
Hours: in class 0 · at home 2 · total 2

## What I built and how to run it

Claude wrote the facts in this section.

The sales server now has tools that a real company could use. It lists orders page by page, sums up sales, and saves new orders. It reaches Neon through Cloudflare Hyperdrive with a login that has few rights, and the database itself keeps the companies apart.

| Job | Command |
| --- | --- |
| Install the packages (once) | `npm install` |
| Make the local secrets (once) | Copy `.dev.vars.example` to `.dev.vars`, and `.env.example` to `.env.owner-dev`, and follow the comments in them |
| Bring the practice branch up to date | `npm run db:migrate` |
| Give the server's login a new password | `npm run db:password` |
| Check the login's rights and the security rules | `npm run db:check` |
| Copy the demo sales into a company | `npm run db:seed -- <company ID>` |
| Check the types | `npm run typecheck` |
| Run the tests | `npm test` (they start their own Postgres on this computer) |

`db:migrate`, `db:check` and `db:seed` use the practice branch `step-06-dev`. For the live branch, put `.env.owner-live` at the end.

## My decisions

1. **`USING` and `WITH CHECK` together:** They protect company data by controlling what can be read and preventing orders from being saved under another company's ID.
2. **Server decides prices and totals:** Claude can misunderstand or guess, so the server must retrieve approved prices and calculate totals to prevent incorrect charges.
3. **Recognising repeated orders:** Idempotency keys prevent accidental duplicate orders when a connection fails and Claude retries the request.

## The tools

Claude wrote this table. Every tool sees only the signed-in user's company, which comes from the token.

| Tool | What it does |
| --- | --- |
| `list_orders` | Lists single orders, newest first, 20 on a page and at most 50, with filters and a cursor for the next page |
| `get_sales_summary` | Totals for a period, split by month, product or customer |
| `create_order` | Saves a new order. The caller gives the customer, the products and the quantities. The server finds the prices, and makes the number, the date and the total |
| `answer_business_question` | Six special questions that the other tools don't answer, such as `slow_products` and `price_changes` |
| `describe_schema`, `compare_designs` | From step 05 |
| `list_company_members` | From step 04, for admins only |

`create_order` runs in one transaction, so an order is saved completely or not at all. A `request_id` stops the same order from being saved twice. A customer or product that isn't found exactly is never guessed.

## Two logins and Hyperdrive

Claude wrote this section.

| Login | Who uses it | What it may do |
| --- | --- | --- |
| The owner | Only our scripts, on this computer | Change tables, load data |
| `sales_connector` | The server | Read the sales tables, and add orders and order lines. No change, no delete, no new tables, and no way around row-level security |

Hyperdrive keeps a few connections to Neon open and lends them to many requests. Its query cache is off, because the cache doesn't know which company is asking.

## Which check catches which bug

Claude wrote this table from the test runs. Each bug was planted on purpose, tested alone and removed.

| Planted bug | Data matrix (acts as one company, with the server's login) | Query check (the same queries, with a login that skips row-level security) |
| --- | --- | --- |
| The policy has `WITH CHECK (true)` | **Catches it:** a row for another company was accepted | Passes |
| `list_orders` runs outside `forTenant` | **Catches it:** the company's own orders disappeared | Passes, because it calls the queries itself |
| `list_orders` has no `org_id` in its `WHERE` | Passes, because row-level security still hides the other rows | **Catches it:** orders of other companies appear |

The third bug leaks nothing today. But then only one of the two walls is left, and nobody would know. So both checks run with every `npm test`.

## What we checked (31 December 2026)

Claude wrote this table from the screenshots and the live database. Hina is a made-up test user, and every customer has "(test)" behind the name.

| Check | Result |
| --- | --- |
| A request without a token | Refused with 401 |
| The rules on both Neon branches | `npm run db:check` passes: 10 tables, each with its forced policy |
| Paging, in Claude | Orders 1240 to 1236, then 1235 to 1231 (`claude.png`, `claude-2.png`) |
| An order for "City Mart", in Claude | Nothing saved, because the name is "City Mart (test)". Claude asked, and then order 1241 was saved once, at the price of the product list (`claude-3.png`) |
| Sales of November and December, in ChatGPT | PKR 179,252 and PKR 196,856, with the new order in it (`chatgpt.png`) |
| Paging and a new order, in ChatGPT | Orders 1241 to 1239, then 1238 to 1236. Order 1242 for "Khyber Mart (test)" is in the live database once (`chatgpt-2.png` to `chatgpt-4.png`) |
| The way to Neon | Neon shows the server's connections as "Cloudflare Hyperdrive", signed in as `sales_connector`. One opened at 02:25 was used again at 02:30 |
| Tests on this computer | 266 pass |

## Known limits

Claude wrote this list.

- **Neon's own owner login skips row-level security** (`BYPASSRLS`), even when it is forced. Only our scripts use it, and the server doesn't have it.
- **An order doesn't record who made it**, and nothing limits how many orders one person can create. Later steps add both.
- **An order can't be changed or deleted** with these tools. That was our choice for this step.
- **ChatGPT's sign-in lasts about 10 minutes**, and then it has to connect again.
- **Test accounts only**, as in steps 04 and 05: emails are not verified yet.

## Practice

Practice:

## Reflection

- What I learned: AI applications must not blindly trust AI-generated inputs. The server and database must independently enforce security, accuracy and reliability. I also learned how to design secure tools, retrieve data using pagination, create orders safely, prevent duplicates, use transactions and test for security vulnerabilities.
- What was hard, and how I got past it: The hard part was the branch making in Neon console, then child branch, connecting the branch and copying in VS Code. Plus ChatGPT plugin got a little connection issue. I got past it by reading steps and asking help of AI assistant.
- What I will learn next on my own: I will learn how to build and deploy complete MCP applications, improve my SQL and Python skills, explore advanced OAuth security, and develop reliable AI agents that can interact safely with real-world databases.
