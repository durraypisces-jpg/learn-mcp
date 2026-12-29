# A bad tool beside a good one

Both tools are meant to save a note after a customer call. The bad one is in `src/bad-example.ts`, and the server never loads it. The good one is `create_note` in `src/server.ts`.

A sales rep says: "Called Karachi Foods, nobody picked up, try again Monday."

| | Bad: `save_data` | Good: `create_note` | What the difference does |
| --- | --- | --- | --- |
| Name | Could mean any data | Says what it makes | Apps that search tools by the user's words can find "note" |
| Description | "Saves data." | Says what it does, when to use it, and that it never changes an old note | The model can match a sentence such as "called Karachi Foods" to the tool |
| Input names | `data`, `name`, `info`, `when` | `company`, `contact`, `summary`, `followUpDate` | In the bad tool, `name` could be the company or the person |
| Required inputs | None | `company` and `summary` | The bad tool accepts an empty call. The good one refuses it and says what is missing |
| Date | Any text, such as "Monday" | A real date, as YYYY-MM-DD | Three weeks later, "Monday" means nothing |
| Annotations | None | Adds, doesn't destroy | Without them, apps assume that the tool may destroy something |
| Answer | "ok" | The saved note with its ID | After "ok", the model can't read or delete what it saved |

## Why the good version is called correctly more often

A call goes right only if two things happen: the model picks the tool, and then it fills in the inputs correctly. The name and the description decide the first. The input names, the required fields and the formats decide the second.

The most damaging change is hard to see: with every input optional, a wrong call looks like a success. A strict schema turns the same mistake into an error that the model can read and repair.

This comparison is reasoning, not a measurement. The tests show only what each schema accepts and refuses. The selection test in Claude and ChatGPT shows whether the good tools are picked.
