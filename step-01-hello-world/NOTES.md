# Step 01 notes: Hello World: A Minimal Remote MCP Server on Cloudflare

Live server: https://learn-mcp-step-01.stockroom-connect.workers.dev/mcp
Route: Semester edition
Hours: in class 0 · at home 2 · total 2

## What I built and how to run it

A remote MCP server on Cloudflare Workers with two tools: `greet`, which greets a person by name, and `get_time`, which gives the current time in an IANA time zone. It has no sign-in and stores nothing.

Run these commands in this folder:

| Job | Command |
| --- | --- |
| Install the packages (once) | `npm install` |
| Run the server on this computer | `npm run dev`, then use the address it prints, with `/mcp` at the end |
| Inspect it (in a second terminal) | `npx @modelcontextprotocol/inspector`, with that address |
| Check the types | `npm run typecheck` |
| Run the tests | `npm test` |
| Publish a new version | `npm run deploy` |

Saving a file changes only the copy on this computer. The live server changes after a deploy.

## My decisions

- Time zone validation: I chose to return an error for `Lahore` because it is not a valid time zone identifier. This prevents incorrect results.
- Subdomain name: I chose `stockroom-connect` because it sounds professional and clearly represents a service connecting Stockroom with AI tools like Claude and ChatGPT.

## Practice

Practice:

## Reflection

- What I learned: I learned how MCP servers work, how tools like greet and get_time communicate with Claude and ChatGPT, and how Cloudflare Workers make tools accessible online.
- What was hard, and how I got past it: Understanding how the client, server, and tools communicate was challenging. I got past it by practising with MCP Inspector and testing different inputs.
- What I will learn next on my own: I will learn how to add authentication, connect more tools, and make my MCP server more secure and useful.
