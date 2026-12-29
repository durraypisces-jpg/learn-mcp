# Step 03 notes: Resources and Prompts

Live server: https://learn-mcp-step-03.stockroom-connect.workers.dev/mcp
Route: Semester edition
Hours: in class 0 · at home 1 · total 1

## What I built and how to run it

| Job | Command |
| --- | --- |
| Install the packages (once) | `npm install` |
| Run the server on this computer | `npm run dev`, then use the address it prints, with `/mcp` at the end |
| Check the types | `npm run typecheck` |
| Run the tests | `npm test` |
| Publish a new version | `npm run deploy` |

### Watch the "list has changed" message arrive

Start `npm run dev`. Then open two Git Bash terminals.

Terminal 1 holds a `subscriptions/listen` stream open. It stays open and waits:

```bash
curl -N http://localhost:5173/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: subscriptions/listen' \
  -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0.0"},"io.modelcontextprotocol/clientCapabilities":{}}}}'
```

Terminal 2 saves a note:

```bash
curl http://localhost:5173/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"company":"Karachi Foods","summary":"Wants a price list"}}}'
```

Terminal 1 then shows `notifications/resources/list_changed`.

The message reaches only the apps that hold such a stream open on the same running copy of the server. Cloudflare can run many copies at once, and each keeps its own list of listeners, so on the live server some apps will miss it. That is fine for this step, because an app that misses it still gets the right list the next time it asks.

## Why MCP prompts are rarely used today, and how a skill differs

Claude wrote this section, as the step's prompt asks.

A prompt helps only a person who remembers that it exists, finds it in a menu and picks it, and only in an app that has such a menu. Many apps show a server's tools and nothing else. So most servers now offer a reusable procedure as a skill (step 10).

| | Prompt | Skill served over MCP |
| --- | --- | --- |
| Who picks it | A person, from a menu | The model, when the skill's description fits the request |
| When it loads | When the person picks it, all at once | The short description first, and the full steps only when they are needed |
| Across apps | Needs a menu for prompts | Needs no menu and no special words from the user, but the app must be able to load skills |

A prompt still fits when a person must decide the moment, such as a manager who wants the weekly summary now.

## Tool, resource or prompt?

Claude wrote this table, as the step's prompt asks, after we talked it through.

| Feature | What it is | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model has to find notes by itself when a rep asks a question in their own words |
| `get_note` | Tool | The model has to read a full note when nobody attached it |
| `create_note` | Tool | It changes data, and only tools may do that |
| `delete_note` | Tool | It changes data and can't be undone, so apps can ask the user first |
| `note://{id}` | Resource | The rep already knows the note and wants exactly that one in the chat |
| `summarize_notes` | Prompt | The manager decides when to ask for the summary |

`get_note` and `note://{id}` return the same text, but a different party picks each one, so both stay. Nothing should move now. In step 10, the steps inside `summarize_notes` could become a skill, so that they also work when a manager only types the question.

## What each app shows (checked on 30 December 2026)

| | Claude | ChatGPT |
| --- | --- | --- |
| Tools | Yes. The prompt made Claude call `list_notes` once and `get_note` three times (`claude-2.png`) | Yes, with the plugin chosen by `@` in the message (`chatgpt.png`) |
| Notes as resources | Yes, under **+ > Plugins > Files**, with their titles. The attached file is then named by the note's ID (`claude.png`) | Not seen. The part of the menu we looked at offers the server only as a whole plugin |
| The prompt | Yes, by searching for "Summarize" in **+ > Plugins**. It asks for the optional company | Not seen, in the same part of the menu |

For an app that doesn't show resources or prompts, the MCP Inspector can check the server itself: run `npx @modelcontextprotocol/inspector`, connect to the live address with Streamable HTTP, and open its Resources and Prompts tabs. We haven't run the Inspector. We checked the same requests (`resources/list`, `resources/read` and `prompts/get`) on the live server with `curl`, and all of them worked.

## My decisions

1. **Separate storage for step 03:** I chose a separate storage so that creating, changing or deleting notes while testing step 03 could not affect my submitted step 02 work.
2. **Only the 50 newest notes:** I limited the list to the 50 newest notes to keep the reply short and quick to read, with the most recent customer notes always included.
3. **Optional company in the prompt:** I made the company optional so that one prompt can summarize all customers when it is left blank, or just one when a name is given.

## Practice

Practice:

## Reflection

- What I learned: I learned how to connect Claude to a tool that saves and reads customer notes. Before this, I thought an AI assistant could only answer from what I typed into the chat. Now I understand that it can list notes, open each one and summarize them by company and follow-up date. I also learned that clear instructions matter: when I said exactly which dates to include and what to leave out, the summary was much more useful.
- What was hard, and how I got past it: The only thing was the plugin summarize part.
- What I will learn next on my own: Next, I want to learn more Python so that I can understand and change the code myself. This matters to me because, as a teacher, I would like to build simple tools for lesson planning and tracking student progress. My first step is to practise for 20 minutes a day and build one small tool for my own classroom.
