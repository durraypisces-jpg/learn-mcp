# Lesson progress

The teacher's bookmark. It isn't graded, and it isn't evidence that anything is done.

- **Step:** 04, sign-in with Better Auth and D1 (`step-04-auth`), once the tag `step-03-done` exists and is pushed. If it doesn't, finish that first
- **Last piece finished:** step 03: live at `https://learn-mcp-step-03.stockroom-connect.workers.dev/mcp` (version 1.4.0), used from Claude (resources, prompt, tools) and ChatGPT (tools), with screenshots and `NOTES.md`; 33 tests pass
- **Next:** open step 04 in a new thread. The practice answers for steps 01 to 03 (home work, not graded) go on the `Practice:` line of each step's `NOTES.md`. Step 03, optional: in Claude an attached note is named by its ID, because the resource's `name` is the ID
- **Learner's choice:** no deny rules for `git commit` and `git push`; do not ask again
- **Skill self-tests on this Windows PC:** both fail as shipped. On a temporary copy, work-checker passes with UTF-8 forced throughout; practice-questions also needs a fix for `\` in paths. Bootcamp-owned files, so not edited here. Run both scripts with `python -X utf8`. On this PC, work-checker's `--run` can't start npm, and Cloudflare answers 403 to its `--live` request: run the tests and call the live URL directly instead
- **Ideas to check again:** who decides on a resource (the user or the app, not Claude); Claude never picks a prompt, only the person does; why each step has its own storage (needed a hint); tracing functions without help; a function returns to its caller, and the URL is where it asks; why a schema rule stops bad data before any request is sent; a reply that says "saved" is not proof, the tool call is; a follow-up date only records a day, because no tool can remind anyone; in ChatGPT, choose the plugin with `@` in each message
