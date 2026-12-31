# Step 08 notes: Search by Meaning, and Answers That Cite

Live server: https://learn-mcp-step-08.stockroom-connect.workers.dev/mcp
Route: Semester edition
Hours: in class 0 · at home 2.5 · total 2.5
Defence video: ___

## What I built and how to run it

Claude wrote the facts in this section.

The server can now search by meaning. A salesperson asks in their own words, and gets the rule of their own company with its document and line, or a clear "not covered". Each rule is one passage in Neon, with an embedding of 1,024 numbers from the model bge-m3 on Workers AI. The passages are under the same row-level security as the sales data.

| Tool | What it does | Who may use it |
| --- | --- | --- |
| `search_sales_policy` | Finds up to three rules that answer a question, or abstains | Everybody |
| `find_products` | Finds products by a description, such as "something hot to drink" | Everybody |
| `add_policy_document` | Saves a policy, or replaces its old version completely | Admins |

| Job | Command |
| --- | --- |
| Install the packages (once) | `npm install` |
| Make the local secrets (once) | Copy `.dev.vars.example` to `.dev.vars`, and follow the comments in `.env.example` |
| Bring the databases up to date | `npm run db:migrate` (practice), `npm run db:migrate:all` (live) |
| Save the sample policies with their embeddings | `npm run embed` (practice), `npm run embed -- live`, `npm run embed -- retailer` |
| Ask the 12 fixed questions with the real model | `npm run eval:retrieval` |
| Compare search by meaning with search by words | `npm run eval:words` |
| See how Postgres finds the rules | `npm run db:explain` |
| Run the tests | `npm test` (they start their own Postgres and need no network after the first run) |

## My decisions

These are my own answers from the lesson, and Claude only put them together here.

1. **One passage for each rule,** so that an answer can name "Returns Policy, Rule 7, making the answer easy to verify."
2. **A new version replaces the old one in one transaction.** "If the connection breaks, the update should roll back, keeping the complete old policy (10%) available until the new version is ready."
3. **The threshold is 0.60.** I first chose 0.3. After looking at the scores again I chose 0.60, and "we should validate it against all 12 fixed questions before finalising it."
4. **I kept the threshold when one question was wrong, and improved the policy instead.** "I would not simply increase the threshold because it could cause the search to miss genuinely relevant rules in other questions."
5. **I changed my own new rule** after I saw that the policy was "unclear for returns between day 8 and day 30."
6. **Only an admin may save a policy, only for their own company, and never an empty or damaged one.**
7. **No hybrid search now.** "We should only add the extra complexity when there is a real business need", such as product codes or invoice numbers.
8. **Keep the vector index, "but let Postgres decide when to use it."**

## Retrieval results (1 January 2027)

Claude wrote this section from the runs. `evals/retrieval.json` has 12 questions, six for each company. Ten have a rule, and two have none.

| Model | Threshold | Right rule in the top three | Rightly abstained |
| --- | --- | --- | --- |
| bge-m3, the real model | 0.60 | 10 of 10 | 2 of 2 |
| The test embedder, on GitHub | 0.30 | 8 of 10 | 2 of 2 |

- These numbers are the minimum: `npm run eval:retrieval` and the tests on GitHub (`.github/workflows/step-08.yml`) fail when one of them drops. The test embedder knows only words, so it says nothing about the quality of the real model.
- The first run abstained rightly only once. The question about an exchange after 30 days found a rule that was close but gave no answer. The policy then got a new rule, the question got a new expected result, and the small shop got another question without a rule.
- Search by words finds the rule for only 6 of the 10 questions. For three made-up product codes it finds all three, and search by meaning finds none at 0.60.
- Twelve questions are few, and I chose the threshold with some of the same policies. Real customers need more questions.

## Index and cost

Claude measured this. With 15 rules, Postgres reads them all and ignores the HNSW index. In a test on this computer with made-up rules, one company had half of them: with 1,000 rules a search took 5 ms without the index and 0.2 ms with it, and with 40,000 rules 277 ms and 1 ms. An HNSW index can miss a near rule, so the fixed questions should run again when it comes into use.

1,000 rules need about 13.5 MB, and 8 MB of that is the index. That is about half a US cent a month at Neon's paid price of $0.35 per GB. Embedding them once costs less than a tenth of a cent at $0.012 per million tokens. Both fit into the free plans.

## What we checked

Claude wrote this list from the test runs and the screenshots. All people, shops, policies and sales are made up.

- 493 tests pass on this computer. One of them gives two companies nearly the same policy, and proves that each gets only its own rule.
- Claude, as Rida from the retailer: 15% for a new customer is allowed, from Discount policy, line 1 (`claude.png`). Delivery to Dubai is not covered, and "something hot to drink" finds the two teas (`claude-2.png`).
- ChatGPT, as Omar from a small shop: the same question about 15% gets a no, with at most 5% (`chatgpt.png`). Dubai is not covered, and the exchange after 30 days is refused from Returns policy, line 6 (`chatgpt-2.png`).
- ChatGPT, as Omar, the admin of his shop: he saved a new "Delivery policy" with two lines, and the next question about Dubai was answered from it. The live databases show it only for his shop.
- Known limits: the server can't know whether a rule is right, and one person can search as often as they like. Step 11 adds limits.

## Practice

Practice:

## Reflection

- What I learned: I learned how to create and manage company policies, including first-time customer discounts (maximum 5%, with owner approval required for discounts above 10%). I also learned how semantic search retrieves relevant policy rules, why we use a 0.60 similarity threshold, and why AI must abstain instead of guessing when a policy does not cover a question. Finally, I learned that authenticated users can only access their own company's policies, regardless of whether they use ChatGPT or Claude. The server enforces company-level security and prevents cross-company data access.
- What was hard, and how I got past it: the hard part not as such just a little bit that was chatgpt when i didnt select stockroom steps 08 and send dubai question. i read the instructions  again and followed the steps
- What I will learn next on my own: I will learn how to improve policy search accuracy through testing different similarity thresholds, prevent incorrect answers, and strengthen company-level security. I will also explore how to ensure that ChatGPT and Claude retrieve the correct policies from the same server while respecting each user's permissions.
