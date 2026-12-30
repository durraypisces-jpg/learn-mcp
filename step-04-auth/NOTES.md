# Step 04 notes: Sign-in with Better Auth and D1

Live server: https://learn-mcp-step-04.stockroom-connect.workers.dev/mcp
Route: Semester edition
Hours: in class 0 · at home 2 · total 2
Defence video:

## What I built and how to run it

Claude wrote the facts in this section.

This step adds sign-in to the notes server. `/mcp` needs a token, every person belongs to a company with a role (admin or member), and each person sees only their own notes. The notes are in Workers KV. Users, companies, roles and hashed passwords are in D1.

| Job | Command |
| --- | --- |
| Install the packages (once) | `npm install` |
| Make the local secret key (once) | Copy `.dev.vars.example` to `.dev.vars` and follow the comment in it |
| Create the local sign-in tables (once) | `npx cf d1 migrations apply 6087d7f2-83d6-4a65-9f92-590f24661edf --local` |
| Run the server on this computer | `npm run dev` |
| Check the types | `npm run typecheck` |
| Run the tests | `npm test` |
| Publish a new version | `npm run deploy` |

The first deploy of a new Worker also needs its secret key: make a random key in your own terminal, save it in `.env.deploy` (Git ignores that file), run `npx cf deploy --secrets-file .env.deploy`, and delete the file.

## What we checked (30 December 2026)

Claude wrote this table from the live server's logs, the storage and the screenshots.

| Check | Result |
| --- | --- |
| A request without a token | Refused with 401, and the answer says where to sign in |
| Ana, a test user, in Claude | Signed in, saved a note and listed it (`sign-in.png`, `claude.png`) |
| Ana in ChatGPT | Sees the same note with the same ID (`chatgpt.png`) |
| Bilal, a test user in another company, in ChatGPT | Asked for Ana's exact note ID and got "not found" (`chatgpt-2.png`) |
| Tests on this computer | 68 pass, with tests for other companies, colleagues, removed members and changed tokens |

ChatGPT's first answer named "Stockroom Notes 04" but listed older notes. The logs showed that it had called the step 02 server. An app's reply is not proof, the tool call is.

## Known limits

Claude wrote this list.

- **Test accounts only.** Emails are not verified yet, so anyone can sign up with an address that isn't theirs. The sign-up page also shows whether an email already has an account. Email verification must come before real customers.
- **Invitations can't be accepted yet**, because that needs a verified email. So every test user is the admin of their own company. That a member can't list the company's people is checked by the tests, not on the live server.
- **Known apps only.** Claude and ChatGPT connect with a Client ID Metadata Document. Dynamic Client Registration, the older fallback that the step's prompt mentions, is off, because our plan allows known apps only.
- **Processing time.** Cloudflare's free plan allows 10 ms for each request. On the live server, a password request took 83 to 137 ms, a token request 55 to 61 ms and an `/mcp` call up to about 40 ms. All of them succeeded, because Cloudflare allows a request to go over now and then. With regular use it may answer with Error 1102, so this needs a solution, such as the paid plan, before real customers.

## My decisions

1. **Sign-in method:** I chose email and password authentication using Better Auth because it is simple and accessible.
2. **Sign-in database:** I chose a separate Cloudflare database to store users, companies and securely hashed passwords.
3. **Role checking:** I decided to check the user's current role in the database on every request so that removed permissions take effect immediately.

## Practice

Practice:

## Reflection

- What I learned: I now understand how OAuth works, how tokens identify users, and how a server protects company notes by checking company IDs, user IDs and roles. I also learned why separate databases and proper access controls are important for security.
- What was hard, and how I got past it: The hardest part was understanding how company IDs and user IDs protect notes from unauthorized access. I got past it by following the request step by step and understanding how the server checks tokens and permissions. PowerShell also had an issue signing in, and so did connecting ChatGPT with the new plugin of Stockroom Notes 04.
- What I will learn next on my own: I will learn how to build secure AI connectors, understand OAuth tokens, manage user permissions, and test authentication and company data isolation independently.
