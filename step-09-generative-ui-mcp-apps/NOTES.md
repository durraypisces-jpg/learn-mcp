# Step 09 notes: Screens in the Chat with MCP Apps

Live server: https://learn-mcp-step-09.stockroom-connect.workers.dev/mcp
Route: Semester edition
Hours: in class 0 · at home 2.5 · total 2.5

## What I built and how to run it

Claude wrote the facts in this section.

Three tools now open a screen inside the chat. Each screen is one file with everything in it, and the server serves it at a `ui://` address. The data comes only with a tool's result, for the signed-in person's company. An app that can't show screens shows the tool's text.

| The salesperson wants to | Tool | Screen |
| --- | --- | --- |
| See how sales went | `get_sales_summary` | Chart by month, product or customer |
| Look at single orders | `list_orders` | Table, newest or largest first |
| Enter a new order | `open_order_form`, which saves nothing | Form. Its button calls `create_order` |

`list_order_choices` gives the form its customers and products. It is marked as only for the page, which keeps a long list out of the chat. That is no protection, so the server checks the person and the company there too.

| Job | Command |
| --- | --- |
| Install the packages (once) | `npm install` |
| Make the local secrets (once) | Copy `.dev.vars.example` to `.dev.vars`, and follow the comments in it |
| Build the screens | `npm run build:widgets` (also runs before dev, test and deploy) |
| See the screens with made-up data | `npm run preview:widgets`, then open http://localhost:5199 |
| Run the tests | `npm test` |

## My decisions

These are my own answers from the lesson, and Claude only put them together here.

1. **When to use a screen.** "Use screens for exploring and comparing data. Use text for simple answers and explanations."
2. **The server sorts, not the page.** Otherwise "the salesperson might wrongly believe that the first row is the largest order among all 242 orders."
3. **A separate tool opens the order form and saves nothing.** With one tool for both, "Claude might accidentally create an incomplete order."
4. **"Show me November's sales" opens the chart,** "because the salesperson wants to see November’s sales performance, not browse individual orders."
5. **The quantity box starts empty.** "The salesperson must enter the quantity instead of accidentally accepting 1." The price of this choice: "It requires an extra action and may slow down order entry."

## Tests in Claude and ChatGPT

Claude wrote this section from the screenshots, and compared the numbers with the database. All data is made up.

| App and person | Prompt | What opened | Picture |
| --- | --- | --- | --- |
| Claude, Rida from the retailer | Show me November's sales | The chart by product: 20 orders, 179,252 PKR | `claude.png` |
| | Show me November's orders, largest first | The table, all 20 orders in the right order | `claude-2.png` |
| | I want to enter a new order for City Mart | The form. Its button saved order 1241, and the receipt came back | `claude-3.png` |
| | Can we give a 20% discount? | No screen. The right rule, with document and line | `claude-4.png` |

After the order, Claude knew that it was saved and what it cost, because the form tells the model.

| App and person | Prompt | What opened | Picture |
| --- | --- | --- | --- |
| ChatGPT, Omar from the small shop | Show me November's sales | The chart by product. The numbers are the same as Rida's, because both companies have a copy of the same demo sales | `chatgpt.png` |
| | Show me our newest orders | The table. The newest order is 1240, and Rida's order 1241 isn't there | `chatgpt-2.png` |
| | I want to enter a new order for City Mart | The form. Its button saved Omar's own order 1241, for 5,700 PKR | `chatgpt-3.png` |
| | The **Largest first** button in the table | The server sorted all 241 orders. Order 1077 (35,670 PKR) is at the top, the same as in the database | `chatgpt-4.png` |
| | The **Customers** button in the November chart | All 10 customers, City Mart (test) first with 30,936 PKR. Every number is the same as in the database | `chatgpt-5.png` |

Each company counts its own orders, so both have an order 1241, and they are different orders.

What was different in ChatGPT:

- It showed the pages without the space that `body` had above and below. The space is now on our own element, but this fix isn't confirmed in ChatGPT: the last pictures still show no space, probably because ChatGPT keeps a copy of the old page.
- After an update it kept asking for the old address of a page, even after a new connection, and the screen didn't open. ChatGPT then showed the orders as text. The server now answers the old addresses too, with the newest page. ChatGPT went on showing the error without asking the server, until **Retry** was pressed. Then the table opened.
- While the screen was missing, ChatGPT's text still said "the table above". The model doesn't know that a screen failed.
- The plugin must be chosen with `@` in every message, and a sign-in lasts about 10 minutes.
- ChatGPT's text under the form was written before the order was saved, and it doesn't change afterwards. The receipt in the form is right.

## Reflection

- What I learned: I learned that security must be enforced at the database level, not just in application code. Even if a developer forgets to add a company filter to a new tool, Row-Level Security (RLS) can prevent users from accessing other companies’ data. I also learned that marking a tool as “only for the page” controls where the tool is offered, but does not protect the data from direct access. Authentication, company-level permissions, and database security work together to keep each company’s information private.
- What was hard, and how I got past it: the hardpart was the plugin connection in chatgpt and the results when the list was not their. i read the instructions and followed them shared the screenshots for clarification
- What I will learn next on my own: I will learn more about building secure AI-powered applications, especially how to protect company data, manage user access, and prevent data leaks. I also want to explore semantic search, database security, and how to connect AI assistants with business tools. I will practise by building small projects, testing different scenarios, and improving my coding skills step by step.
