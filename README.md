# neuroflash for Node (unofficial sample)

A Node client for the [neuroflash](https://app.neuroflash.com/api-docs/) API, made for its Digital Twins. One file, no dependencies, Node 18 or later, with types. Built from the public docs by Vivek Kumar Sulaniya. Not affiliated with neuroflash.

```
npm install github:Vivek300705/NeuroflashNode
```

```js
import { Neuroflash } from "neuroflash-node";

const neuroflash = new Neuroflash({
  clientId: process.env.NEUROFLASH_CLIENT_ID,
  clientSecret: process.env.NEUROFLASH_CLIENT_SECRET,
});
const [{ id: workspace }] = await neuroflash.workspaces();

const ids = [];
for await (const twin of neuroflash.twins(workspace, { group: "gen_z" })) ids.push(twin.id);

for await (const { summary, twinResponses } of neuroflash.survey(workspace, ids, "Would you buy an electric car?")) {
  console.log(summary);
  for (const [twin, { answer }] of Object.entries(twinResponses)) console.log(twin, answer);
}
```

| Call | What it does |
| --- | --- |
| `workspaces()` | Your workspaces |
| `groups()` | The ready-made groups |
| `twins(workspace, { group })` | Every twin of a group, or your own ones without `group` |
| `ask(workspace, twin, question)` | Asks one twin |
| `survey(workspace, twinIds, question)` | Asks any number of twins, 20 at a time |
| `createTwins(workspace, audience, count)` | Creates twins for an audience and waits for them |
| `get`, `post`, `put`, `delete`, `all` | Any other service, by its path. The answers are not typed |

## What it handles for you

- **Sign-in.** One token is shared by all calls, renewed a minute before it runs out and once more if neuroflash answers 401.
- **Surveys.** neuroflash takes at most 20 twins per question. `survey()` splits a longer list and hands over each batch when it is ready, so a failure in the middle does not cost you the answers you already have. Each batch has its own summary.
- **Careful retries.** There are no idempotency keys and questions use up credits, so after a lost answer or a 5xx only calls that read are sent again. A 429 is waited out for as long as `Retry-After` says, up to a minute.
- **Errors.** `NeuroflashError` has `status`, `code`, `details`, `body` and the `requestId` that support asks for. The services report wrong fields in different ways. All of them end up in the message. A twin job that went wrong keeps its `jobId` for `waitForTwins()`.

Streaming (`stream: true` in Content Generation) is not supported.

## Tests

`npm test` runs against a local stand-in server, so it needs no account. The client has not been used with a real account yet. The Digital Twins types are written by hand from the docs pages, because the API file those pages link to was missing (404) on 24 December 2026.
