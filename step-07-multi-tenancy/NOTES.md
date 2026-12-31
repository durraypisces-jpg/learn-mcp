# Step 07 notes: Multi-Tenant Architecture

Live server: https://learn-mcp-step-07.stockroom-connect.workers.dev/mcp
Route: Semester edition
Hours: in class 0 · at home 3 · total 3

## What I built and how to run it

Claude wrote the facts in this section.

One server now serves many companies. The small shops share one database, and row-level security keeps them apart. The large retailer has a database of its own. The server takes the person and the company from the sign-in, and looks up the role and the kind of company at every request. The full story, with the comparison, the attacks and the results, is in [TENANCY.md](TENANCY.md).

| Job | Command |
| --- | --- |
| Install the packages (once) | `npm install` |
| Make the local secrets (once) | Copy `.dev.vars.example` to `.dev.vars`, and `.env.example` to `.env.owner-dev`, and follow the comments in them |
| Bring the practice branch up to date | `npm run db:migrate` |
| Bring both live databases up to date, and check them | `npm run db:migrate:all` |
| Give the server's login a new password | `npm run db:password` |
| Check the login's rights and the security rules | `npm run db:check` |
| Copy made-up sales into a company | `npm run db:seed -- <company ID> <file with the connection string>` |
| Check the types | `npm run typecheck` |
| Run the tests | `npm test` (they start their own Postgres on this computer) |

## My decisions

These are my own answers from the lesson, and Claude only put them together here.

1. **Shared tables for the 40 small shops, and a separate database for the large retailer.** "This reduces cost and makes maintenance easier." The retailer gets its own database "because it requires stronger isolation, independent control and possibly better performance."
2. **Look up the kind of company at every request.** "If the tier is stored in the token, the token might still say shared after the company upgrades to enterprise."
3. **When the retailer's database is down, refuse.** "The server should fail safely and reject the order temporarily rather than sending it to the shared database."
4. **Every order keeps its own currency.** "Every order should store its own currency code (PKR or USD) so that changing company settings never changes the meaning of past transactions."
5. **Never remove the last admin.** "Do not allow removal if Omar is the company's only admin, otherwise nobody would be able to manage the company."

## New tools

Claude wrote this table. No tool takes a company or a user ID, and no tool changes the company of a connection.

| Tool | What it does | Who may use it |
| --- | --- | --- |
| `list_my_companies` | Shows the person's companies, and which one this connection is for | Everybody |
| `get_company_settings` | Shows the currency, the start of the financial year and the sales threshold | Everybody |
| `update_company_settings` | Changes them | Admins |
| `invite_member` | Invites a person by email. They accept on the page `/invitations` | Admins |
| `remove_member` | Removes a person, but never the last admin | Admins |

## What we checked (31 December 2026)

Claude wrote this list from the test runs, the live databases and the screenshots. All people, shops and sales are made up.

- 411 tests pass on this computer. 83 of them attack one company as another.
- Claude, as Rida from the retailer: her new order is only in the retailer's database (`claude.png`). Omar's company isn't on her list, so Claude stopped there and asked our server for no orders (`claude-2.png`).
- ChatGPT, as Omar from a small shop: he can't find Rida's order (`chatgpt.png`). As a member of the retailer he can't change its settings (`chatgpt-2.png`), and as the admin of his own shop he can (`chatgpt-3.png`).
- After Rida removed Omar, the sign-in page offers him only his own shop (`after-removal.png`).

The known limits are in [TENANCY.md](TENANCY.md). We skipped single sign-on, which is optional in this step.

## Practice

Practice:

## Reflection

- What I learned: I learned how a hybrid database system keeps small companies' data safe using shared tables and security rules, while larger companies can have separate databases. I also learned that separate databases cost more to host and maintain, and that security tests must be run before changes go live.
- What was hard, and how I got past it: the hard part was plugin connection in chatgpt as was not getting connected. i got past throgh it reading the instructions using AI assistant
- What I will learn next on my own: I will learn how to implement database isolation for large customers, including setting up separate databases, managing security, understanding the costs, and maintaining them efficiently.
