# Step 05 notes: Relational Databases and Normal Forms with Neon

Live server: https://learn-mcp-step-05.stockroom-connect.workers.dev/mcp
Route: Semester edition
Hours: in class 0 · at home 2.5 · total 2.5

## What I built and how to run it

Claude wrote the facts in this section.

The sales data is in Neon Postgres, and Cloudflare D1 keeps only the sign-in data. Four numbered migrations take a messy spreadsheet to five clean tables.

| Job | Command |
| --- | --- |
| Install the packages (once) | `npm install` |
| Make the local secrets (once) | Copy `.dev.vars.example` to `.dev.vars` and follow the comments in it |
| Bring the practice branch up to date | `npm run db:migrate` |
| Copy the demo sales into a company | `npm run db:seed -- <company ID>` |
| Check the types | `npm run typecheck` |
| Run the tests | `npm test` (they start their own Postgres on this computer) |

## My decisions

1. **Separate test database:** I chose to keep tests separate to protect real sales data and avoid accidental changes.
2. **Unit price in two tables:** I stored the current price in `products` and the historical price in `order_items` to preserve old order totals.
3. **Fixed list of queries:** I chose approved, predefined queries to prevent unsafe SQL and protect different companies' data.

## From the spreadsheet to 3NF

Claude wrote this walkthrough from the migrations and the results on the practice branch. All the data is made up.

**The spreadsheet** (`0001`, `staging.flat_sales`): 472 rows for 240 orders. Each row repeats the customer's details and the product's details. It has three problems:

| Problem | What happened |
| --- | --- |
| Update anomaly | City Mart moved in August. 69 of its rows say Karachi and 42 say Multan. |
| Insertion anomaly | Honey, which nobody has bought, can't be added: `null value in column "order_id"`. |
| Deletion anomaly | Hilltop Cafe has one order. Deleting it also deletes the cafe's name, email and city. |

**1NF: each cell holds one value** (`0002`). `product`, `category`, `unit_price` and `quantity` broke it: six rows held several products. They became 14 rows, so the table has 480. The key is the company, the order and the product together.

**2NF: every column depends on the whole key** (`0003`). `order_date` and the three customer columns needed only the order. `category` needed only the product. `quantity` needs both. So the table became orders, products and order lines.

**3NF: no column depends on another column that isn't the key** (`0004`). The customer's name and city depend on the customer, not on the order. Each customer now has one row, and an order holds only `customer_id`. Where the sheet had two cities, the newest order decided: City Mart is in Multan. Categories also got their own table, so that each name is written once.

**The copy on purpose.** `products.current_price` is today's price, and `order_items.unit_price` is the price on the day of the sale. Green Tea costs 495 now, and orders before July still show 450.

**The company in every key.** Every key and foreign key starts with `org_id`, so an order can't point at another company's customer. The database refuses it.

## The tables

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "is sold in"
    categories ||--o{ products : groups

    customers {
        text org_id PK
        int customer_id PK
        text name
        text email "unique in a company"
        text city
    }
    categories {
        text org_id PK
        int category_id PK
        text name "unique in a company"
    }
    products {
        text org_id PK, FK
        int product_id PK
        int category_id FK
        text name "unique in a company"
        numeric current_price "today's price"
    }
    orders {
        text org_id PK, FK
        int order_id PK
        int customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        int order_id PK, FK
        int product_id PK, FK
        int quantity "more than 0"
        numeric unit_price "price on the day of the sale"
    }
```

## The tools

Claude wrote this table. All the tools only read, and each one sees only the signed-in user's company, which comes from the token.

| Tool | What it does |
| --- | --- |
| `answer_business_question` | Answers one of ten named questions, for a period: `sales_summary`, `monthly_revenue`, `top_products`, `slow_products`, `top_customers`, `inactive_customers`, `revenue_by_category`, `revenue_by_city`, `largest_orders`, `price_changes` |
| `describe_schema` | Shows the tables, columns, keys and rules |
| `compare_designs` | Asks the same question of the spreadsheet and of the tables, and shows the differences |
| `list_company_members` | From step 04, for admins only |

The queries run in a read-only transaction, so the database refuses any change. The tests work out the expected totals from the spreadsheet without the server's SQL, and both agree.

## What we checked (30 December 2026)

Claude wrote this table from the screenshots, the live server's logs and the databases. Sana is a made-up test user with her own company.

| Check | Result |
| --- | --- |
| A request without a token | Refused with 401 |
| The migrations on the empty branch `step-05` | All four ran in one go: 11 customers, 4 categories, 15 products, 240 orders, 480 order lines |
| Top customers in November, in Claude | The same three customers and amounts as in the database (`claude.png`) |
| The design of the database, in Claude | Five tables with the right keys (`claude-2.png`) |
| Why City Mart had two cities, in Claude | 69 rows with Karachi and 42 with Multan (`claude-3.png`) |
| Revenue by category, in ChatGPT | The same four totals as in the database (`chatgpt.png`) |
| The design of the database, in ChatGPT | Five tables with the right row counts (`chatgpt-2.png`) |
| Tests on this computer | 93 pass, with tests for another company, a colleague and a demoted admin |

## Known limits

Claude wrote this list.

- **The server connects as the owner of the database.** Step 06 gives it a role with fewer rights, and row-level security, so that the database also checks the company.
- **The first question after a quiet time is slow**, because Neon's free plan puts an unused database to sleep. Once, a script waited more than 10 seconds, so the server now waits up to 20.
- **The database knows only today's city.** City Mart's sales from before its move also count under Multan in `revenue_by_city`.
- **ChatGPT's sign-in lasts about 10 minutes**, because ChatGPT doesn't ask for a token to renew it. Then it has to connect again.
- **Test accounts only**, as in step 04: emails are not verified yet.

## Practice

Practice:

## Reflection

- What I learned: I learned database normalization (1NF, 2NF, 3NF), how to organize data into separate tables, and how to prevent update, insertion and deletion anomalies.
- What was hard, and how I got past it: Understanding composite keys and deciding where to store information was challenging, but examples and step-by-step explanations helped me.
- What I will learn next on my own: I will learn how to write SQL queries and connect AI models to databases securely.
