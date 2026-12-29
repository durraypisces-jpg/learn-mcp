# Step 02 notes: Designing Good Tools

Live server: https://learn-mcp-step-02.stockroom-connect.workers.dev/mcp
Route: Semester edition
Hours: in class 1 · at home 0 · total 1

## What I built and how to run it

Step 02 is an MCP server that allows Claude and ChatGPT to create, list, read, and delete customer notes. It stores notes in Cloudflare KV storage, so the data remains available even when the server restarts.

Run these commands in this folder:

| Job | Command |
| --- | --- |
| Install the packages (once) | `npm install` |
| Run the server on this computer | `npm run dev`, then use the address it prints, with `/mcp` at the end |
| Check the types | `npm run typecheck` |
| Run the tests | `npm test` |
| Publish a new version | `npm run deploy` |

## My decisions

1. **Required and Optional Inputs:** I made the company name and call summary required, while the contact name and follow-up date are optional. This allows reps to save useful notes even when they don't know the contact's name.
2. **Follow-up Date Format:** I chose YYYY-MM-DD because it provides an exact calendar date and avoids confusion when colleagues read notes later.
3. **Confirmation Before Saving:** I decided that Claude should ask the rep before saving a call if they have not explicitly requested it. This prevents unwanted or incorrect records and gives reps control over their data.

## Practice

Practice:

## Reflection

- What I learned: I learned how to build MCP tools, store customer notes using Cloudflare KV, validate inputs, handle errors, and use tool annotations.
- What was hard, and how I got past it: Understanding how tools communicate with Claude and how to store data safely was challenging. I overcame this by testing the tools, checking errors, and improving the design step by step.
- What I will learn next on my own: I will learn how to add authentication, improve security, and connect more useful tools to my MCP server.
