import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { Neuroflash } from "./index.js";

let calls, answers, server, client, url;
before(async () => {
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
    const next = answers.shift() ?? [200, {}];
    if (next === "lost") return req.socket.destroy();
    const [status, answer, headers] = next;
    res.writeHead(status, headers).end(typeof answer === "object" ? JSON.stringify(answer) : answer);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => {
  calls = [];
  answers = [];
  client = new Neuroflash({ clientId: "id", clientSecret: "s&cret", baseUrl: `${url}/api`, tokenUrl: `${url}/token`, timeout: 2000 });
});

const token = (value, expires_in = 14399) => [200, { access_token: value, token_type: "Bearer", expires_in }];
const page = (data, currentPage, totalPages) => [200, { data, page: { size: 2, totalElements: 3, totalPages, currentPage } }];

test("calls that start together share one token", async () => {
  answers = [token("t1"), [200, []], [200, []], [200, []]];
  await Promise.all([client.groups(), client.groups({ language: "de" }), client.groups()]);
  assert.equal(calls.length, 4);
  assert.equal(calls[0].url, "/token");
  assert.equal(calls[0].body, "grant_type=client_credentials&client_id=id&client_secret=s%26cret&scope=openid");
  assert.ok(calls.slice(1).every((c) => c.headers.authorization === "Bearer t1"));
});

test("a token is renewed before it runs out, and after a 401", async () => {
  answers = [token("t1", 60), [200, []], token("t2"), [200, []], [401, { error: "Unauthorized" }], token("t3"), [200, { answer: "yes" }]];
  await client.groups();
  await client.groups();
  assert.deepEqual(await client.ask("w", "t", "Hi?"), { answer: "yes" });
  assert.deepEqual(calls.filter((c) => c.url !== "/token").map((c) => c.headers.authorization), ["Bearer t1", "Bearer t2", "Bearer t2", "Bearer t3"]);
  answers = [[401, { error: "Unauthorized" }], token("t4"), [401, { error: "Unauthorized" }]];
  await assert.rejects(client.groups(), { status: 401 }); // once, not for ever
});

test("wrong credentials are reported, and the next call tries again", async () => {
  // Copied from the real token address.
  answers = [[400, { error: "invalid_client", error_description: "client not found" }], token("t1"), [200, []]];
  await assert.rejects(client.groups(), { status: 400, message: "invalid_client: client not found" });
  assert.deepEqual(await client.groups(), []);
});

test("twins() reads every page of a group", async () => {
  answers = [token("t1"), page([{ id: "a" }, { id: "b" }], 1, 2), page([{ id: "c" }], 2, 2)];
  const ids = [];
  for await (const twin of client.twins("w/1", { group: "gen_z", size: 2 })) ids.push(twin.id);
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.equal(calls[2].url, "/api/digital-twin-service/v1/workspaces/w%2F1/static-groups/gen_z/twins?size=2&page=2");
});

test("survey() asks 20 twins at a time and keeps what it has when a batch fails", async () => {
  const ids = Array.from({ length: 45 }, (_, i) => `t${i}`);
  answers = [token("t1"), [200, { summary: "one", twinResponses: {} }], [200, { summary: "two", twinResponses: {} }], "lost"];
  const summaries = [];
  await assert.rejects(async () => {
    for await (const { summary } of client.survey("w", [...ids, "t0"], "Would you buy this?", { temperature: 0.2 })) summaries.push(summary);
  }, { code: "no_answer" });
  assert.deepEqual(summaries, ["one", "two"]);
  const bodies = calls.slice(1).map((c) => JSON.parse(c.body));
  assert.deepEqual(bodies.map((b) => b.twinIds.length), [20, 20, 5]); // and the lost one was not sent again
  assert.deepEqual(bodies.flatMap((b) => b.twinIds), ids);
  assert.deepEqual(bodies[0].messages, [{ role: "user", content: "Would you buy this?" }]);
  assert.equal(bodies[0].temperature, 0.2);
});

test("createTwins() waits for the job, starts it once and keeps its id", async () => {
  const job = (rest) => [200, { id: "j1", successful: false, retries: 0, createdTwinIds: [], ...rest }];
  answers = [token("t1"), job(), job(), job({ successful: true, createdTwinIds: ["a", "b"] })];
  assert.deepEqual(await client.createTwins("w", "aud", 2, { interval: 1 }), ["a", "b"]);
  assert.equal(calls[1].body, '{"numberOfTwinsToCreate":2}');
  assert.equal(calls[3].url, "/api/digital-twin-service/v1/workspaces/w/target-audiences/aud/twin-creation-jobs/j1");
  answers = [job(), job({ retries: 3 })];
  await assert.rejects(client.createTwins("w", "aud", 2, { interval: 50, maxWait: 10 }), { code: "still_waiting", jobId: "j1" });
  answers = [job(), [404, { error: "gone" }]];
  await assert.rejects(client.createTwins("w", "aud", 2), { status: 404, jobId: "j1" });
  calls = [];
  answers = ["lost"];
  await assert.rejects(client.createTwins("w", "aud", 2), { code: "no_answer" });
  assert.equal(calls.length, 1);
});

test("workspaces() reads both documented shapes", async () => {
  answers = [token("t1"), [200, { data: [{ id: "a" }], page: {} }], [200, { _embedded: { workspaces: [{ id: "b" }] } }]];
  assert.equal((await client.workspaces())[0].id, "a");
  assert.equal((await client.workspaces())[0].id, "b");
});

test("every error shape gives a readable message", async () => {
  answers = [
    token("t1"),
    [403, { error: "Target audience limit reached", code: "TARGET_AUDIENCE_LIMIT_REACHED" }, { "x-request-id": "r1" }],
    [400, { errors: [{ field: "name", message: "must be between 3 and 100 characters", type: "validation" }] }],
    [422, { detail: [{ loc: ["body", "messages"], msg: "Field required", type: "missing" }] }],
  ];
  await assert.rejects(client.get("/x"), { status: 403, code: "TARGET_AUDIENCE_LIMIT_REACHED", requestId: "r1", message: "Target audience limit reached" });
  await assert.rejects(client.get("/x"), { message: "name: must be between 3 and 100 characters" });
  await assert.rejects(client.get("/x"), { message: "body.messages: Field required" });
  await assert.rejects(client.get("/{id}", { params: { id: ".." } }), TypeError);
});

test("a 429 is waited out, also for a question", async () => {
  answers = [token("t1"), [429, { error: "Too many" }, { "retry-after": "1" }], [200, { answer: "yes" }]];
  assert.equal((await client.ask("w", "t", "Hi?")).answer, "yes");
  assert.equal(calls.length, 3);
});
