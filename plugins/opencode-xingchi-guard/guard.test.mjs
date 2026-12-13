import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, parseOptions, countHistory, reached, createGuard, setup } from "./guard.mjs";

const model = { providerID: "xingchi", id: "gpt-test" };
const cfg = (extra = {}) => parseOptions({ sessions: ["source"], maxTurns: 5, switchAt: 4, ...extra });
const history = (n, role = "user") => Array.from({ length: n }, () => ({ role, content: "synthetic test marker" }));
const event = (body, extra = {}) => ({
  sessionID: "source", model, kind: "primary",
  request: new Request("https://example.invalid/v1/responses", {
    method: "POST", headers: { authorization: "Bearer SYNTHETIC_SECRET" }, body: JSON.stringify(body),
  }), ...extra,
});

function host() {
  const calls = [];
  const hooks = new Map();
  const commands = [];
  const ctx = {
    options: { sessions: ["source"], maxTurns: 5, switchAt: 4 },
    storage: new Proxy({}, { get() { throw new Error("durable storage forbidden"); } }),
    session: {
      async hook(name, fn) { hooks.set(name, fn); },
      async get() { return { model, agent: "build", location: { directory: "/synthetic" }, time: { idle: 2 } }; },
      async create(input) { calls.push(["create", input]); return { id: "new-session" }; },
      async synthetic(input) { calls.push(["synthetic", input]); },
    },
    command: { async transform(fn) { fn({ add: (x) => commands.push(x) }); } },
  };
  return { ctx, calls, hooks, commands };
}

test("defaults are policy values and nested options are isolated", () => {
  const a = parseOptions();
  assert.equal(a.maxTurns, 100);
  assert.equal(a.switchAt, 95);
  assert.deepEqual(a.sessions, []);
  assert.ok(Object.isFrozen(a.sessions));
  assert.notEqual(a.sessions, DEFAULTS.sessions);
  for (const options of [DEFAULTS, a]) {
    assert.equal(Object.hasOwn(options, "strategy"), false);
    assert.equal(Object.hasOwn(options, "summaryModel"), false);
  }
  assert.ok(Object.isFrozen(a.providers));
  assert.notEqual(a.providers, DEFAULTS.providers);
});

test("configuration validation does not echo unknown values or secrets", () => {
  for (const input of [null, [], { maxTurns: 1 }, { maxTurns: Infinity }, { switchAt: 100 },
    { switchAt: 0 }, { switchAt: 1.2 }, { providers: [] }, { providers: ["*"] }, { models: "x" },
    { sessions: null }, { sessions: "source" }, { sessions: ["*"] }, { sessions: [""] },
    { sessions: ["source/other"] }, { sessions: [42] },
    { count: "requests" }, { strategy: "automatic" }, { maxSummaryChars: 1 },
    { strategy: "model" }, { summaryModel: { providerID: "x" } },
    { summaryModel: { providerID: "x", id: "y", apiKey: "SYNTHETIC_SECRET" } },
    { apiKey: "SYNTHETIC_SECRET" }]) {
    assert.throws(() => parseOptions(input), (error) => !error.message.includes("SYNTHETIC_SECRET"));
  }
});

test("counts user, assistant and native model items, not tool results", () => {
  assert.deepEqual(countHistory([
    { role: "user" }, { role: "assistant" }, { role: "tool" },
    { type: "reasoning" }, { type: "function_call" }, { type: "function_call_output" },
    { type: "custom_tool_call" }, { type: "item_reference" }, { type: "web_search_call" },
  ]), { user: 1, model: 6 });
  assert.equal(reached({ user: 4, model: 0 }, cfg()), true);
  assert.equal(reached({ user: 0, model: 4 }, cfg()), true);
  assert.equal(reached({ user: 4, model: 0 }, cfg({ count: "model" })), false);
  assert.equal(reached({ user: 0, model: 4 }, cfg({ count: "user" })), false);
});

test("selected HTTP thresholds protect 95/100/101 and preserve safe request streams", async () => {
  const guard = createGuard(host().ctx, parseOptions({ sessions: ["source"] }));
  for (const n of [0, 1, 94, 95, 100, 101]) {
    const e = event({ input: history(n) });
    const original = e.request;
    await guard.httpRequest(e);
    assert.equal(!!e.response, n >= 95);
    assert.equal(e.request, original);
    assert.equal(e.request.bodyUsed, false);
    assert.deepEqual(await e.request.json(), { input: history(n) });
    if (e.response) assert.equal(e.response.status, 400);
  }
});

test("tool-driven histories trigger without more user messages", async () => {
  const guard = createGuard(host().ctx, cfg());
  const e = event({ input: [{ role: "user" }, ...history(4, "assistant")] });
  await guard.httpRequest(e);
  assert.ok(e.response);
});

test("chat, auxiliary calls, exact provider/model scoping", async () => {
  const guard = createGuard(host().ctx, cfg({ models: ["gpt-test"] }));
  for (const kind of ["primary", "compaction", "generate", "title"]) {
    const e = event({ messages: history(4) }, { kind });
    await guard.httpRequest(e);
    assert.ok(e.response);
  }
  for (const selection of [{ providerID: "other", id: "gpt-test" }, { providerID: "xingchi", id: "other" }]) {
    const e = event({ input: history(20) }, { model: selection });
    await guard.httpRequest(e);
    assert.equal(e.response, undefined);
  }
});

test("uninspectable requests and recognized Responses references fail closed, strings are accepted", async () => {
  const guard = createGuard(host().ctx, cfg());
  for (const body of [{ input: history(1), previous_response_id: "r" }, { input: "hello", conversation: "c" }, {}, null]) {
    const e = event(body);
    await guard.httpRequest(e);
    assert.ok(e.response);
  }
  const malformed = event({});
  malformed.request = new Request("https://example.invalid", { method: "POST", body: "{" });
  await guard.httpRequest(malformed);
  assert.ok(malformed.response);
  const plain = event({ input: "hello" });
  await guard.httpRequest(plain);
  assert.equal(plain.response, undefined);
  const first = event({ input: "hello" });
  await createGuard(host().ctx, cfg({ switchAt: 1 })).httpRequest(first);
  assert.ok(first.response);
});

test("duplicate/concurrent hooks do not mutate, consume, or replay the request", async () => {
  const guard = createGuard(host().ctx, cfg());
  const e = event({ input: history(5) });
  await Promise.all(Array.from({ length: 12 }, () => guard.httpRequest(e)));
  assert.deepEqual(await e.request.json(), { input: history(5) });
  assert.equal(e.response.status, 400);
});

test("local rejection identifies the optional OpenCode adapter and creates no handoff", async () => {
  const { ctx, calls } = host();
  const guard = createGuard(ctx, cfg());
  const e = event({ input: history(4) });
  await guard.httpRequest(e);
  assert.equal(e.response.headers.get("x-opencode-xingchi-guard"), "handoff-required");
  assert.equal(e.response.headers.has("x-zroutery-xingchi-guard"), false);
  const rejection = await e.response.json();
  assert.equal(rejection.error.code, "xingchi_guard_handoff_required");
  assert.match(rejection.error.message, /Optional OpenCode/);
  assert.match(rejection.error.message, /No upstream limit is bypassed/);
  assert.deepEqual(calls, []);
});

test("request history counts do not establish cumulative upstream session turns", async () => {
  const { ctx, calls } = host();
  const guard = createGuard(ctx, cfg());
  for (let n = 0; n < 101; n++) {
    const e = event({ input: history(1) });
    await guard.httpRequest(e);
    assert.equal(e.response, undefined);
  }
  const long = event({ input: history(4) });
  await guard.httpRequest(long);
  assert.equal(long.response.status, 400);
  assert.deepEqual(calls, []);
});

test("gateway route scope sees OpenCode IDs, not Zroutery's selected upstream", async () => {
  const { ctx } = host();
  const e = event({ model: "xingchi-internal", input: history(100) }, {
    model: { providerID: "zroutery", id: "tier-auto" },
  });
  await createGuard(ctx, cfg()).httpRequest(e);
  assert.equal(e.response, undefined);
  await createGuard(ctx, cfg({ providers: ["zroutery"], models: ["tier-auto"] })).httpRequest(e);
  assert.equal(e.response.status, 400);
});

test("guard preserves session identifiers and history even when locally blocked", async () => {
  const guard = createGuard(host().ctx, cfg());
  for (const n of [1, 4, 101]) {
    const body = {
      input: history(n), session_id: "wire-session", prompt_cache_key: "cache-key",
      metadata: { session_id: "metadata-session" }, user: "account-user",
    };
    const e = event(body);
    e.request.headers.set("session_id", "header-session");
    e.request.headers.set("x-opencode-session", "source");
    await guard.httpRequest(e);
    assert.equal(!!e.response, n >= 4);
    assert.equal(e.sessionID, "source");
    assert.equal(e.request.headers.get("session_id"), "header-session");
    assert.equal(e.request.headers.get("x-opencode-session"), "source");
    assert.deepEqual(await e.request.json(), body);
  }
});

test("explicit handoff creates one idle tool-denied session with no fork", async () => {
  const { ctx, calls } = host();
  const guard = createGuard(ctx, cfg());
  const input = { sessionID: "source", prompt: { text: "Synthetic handoff: inspect tests next." } };
  const result = await Promise.all(Array.from({ length: 12 }, () => guard.handoff(input)));
  assert.equal(calls.filter(([name]) => name === "create").length, 1);
  assert.ok(result.every((x) => x.sessionID === "new-session"));
  const created = calls[0][1];
  assert.deepEqual(created.permissions, [{ action: "*", resource: "*", effect: "deny" }]);
  assert.equal(created.parentID, undefined);
  assert.deepEqual(created.metadata, {});
  assert.deepEqual(created.model, model);
  assert.ok(calls.slice(1).every(([, x]) => x.resume === false));
  assert.deepEqual(calls.slice(1).map(([, x]) => x.sessionID), ["new-session"]);
  await guard.handoff(input);
  assert.equal(calls.length, 2);
});

test("continuation model is explicit and source is preserved", async () => {
  const { ctx, calls } = host();
  const next = { providerID: "approved", id: "next" };
  await createGuard(ctx, cfg({ continuationModel: next })).handoff({ sessionID: "source", prompt: { text: "notes" } });
  assert.deepEqual(calls[0][1].model, next);
});

test("unsupported host has actionable fallback and never copies history", async () => {
  const { ctx, calls } = host();
  delete ctx.session.create;
  const guard = createGuard(ctx, cfg());
  const input = { sessionID: "source", prompt: { text: "notes" } };
  await assert.rejects(guard.handoff(input), /manually created session/);
  await assert.rejects(guard.handoff(input), /manually created session/);
  assert.deepEqual(calls, []);
});

test("pre-creation validation failure allows corrected notes without reload", async () => {
  const { ctx, calls } = host();
  const guard = createGuard(ctx, cfg());
  await assert.rejects(guard.handoff({ sessionID: "source", prompt: { text: "" } }));
  await guard.handoff({ sessionID: "source", prompt: { text: "Reviewed corrected notes" } });
  assert.equal(calls.filter(([name]) => name === "create").length, 1);
});

test("busy sessions and missing/oversized manual summaries create nothing", async () => {
  for (const text of ["", "x".repeat(16001)]) {
    const { ctx, calls } = host();
    await assert.rejects(createGuard(ctx, cfg()).handoff({ sessionID: "source", prompt: { text } }));
    assert.deepEqual(calls, []);
  }
  const { ctx, calls } = host();
  ctx.session.get = async () => ({ model, time: { busy: 3, idle: 2 } });
  await assert.rejects(createGuard(ctx, cfg()).handoff({ sessionID: "source", prompt: { text: "notes" } }));
  assert.deepEqual(calls, []);
});

test("ambiguous creation failure is sanitized and not retried", async () => {
  const { ctx } = host();
  let attempts = 0;
  ctx.session.create = async () => { attempts++; throw new Error("SYNTHETIC_SECRET request body"); };
  const guard = createGuard(ctx, cfg());
  const input = { sessionID: "source", prompt: { text: "notes" } };
  for (let n = 0; n < 2; n++) {
    await assert.rejects(guard.handoff(input), (e) => !e.message.includes("SYNTHETIC_SECRET") && /session list/.test(e.message));
  }
  assert.equal(attempts, 1);
});

test("partial handoff reports destination and does not create another", async () => {
  const { ctx, calls } = host();
  ctx.session.synthetic = async () => { throw new Error("synthetic secret"); };
  const guard = createGuard(ctx, cfg());
  const input = { sessionID: "source", prompt: { text: "notes" } };
  await assert.rejects(guard.handoff(input), /Check continuation new-session/);
  await assert.rejects(guard.handoff(input), /Check continuation new-session/);
  assert.equal(calls.length, 1);
});

test("manual handoff never reads source context or invokes a model", async () => {
  const { ctx, calls } = host();
  const accessed = [];
  ctx.session.context = async () => { accessed.push("context"); return [{ text: "SYNTHETIC_PRIVATE_CONTEXT" }]; };
  ctx.session.generate = async () => { accessed.push("session.generate"); return { text: "SYNTHETIC_GENERATED_NOTES" }; };
  ctx.experimental = { generate: { async text() {
    accessed.push("experimental.generate.text");
    return { text: "SYNTHETIC_GENERATED_NOTES" };
  } } };
  const summary = "Reviewed non-sensitive notes: inspect tests next.";
  await createGuard(ctx, cfg()).handoff({ sessionID: "source", prompt: { text: summary } });
  assert.deepEqual(accessed, []);
  assert.ok(calls[1][1].text.endsWith("\n\n" + summary));
  assert.doesNotMatch(JSON.stringify(calls), /SYNTHETIC_PRIVATE_CONTEXT|SYNTHETIC_GENERATED_NOTES/);
});

test("missing manual notes fail closed even when context and generation APIs exist", async () => {
  const { ctx, calls } = host();
  const accessed = [];
  ctx.session.get = async () => { accessed.push("get"); return { model }; };
  ctx.session.context = async () => { accessed.push("context"); return [{ text: "SYNTHETIC_PRIVATE_CONTEXT" }]; };
  ctx.session.generate = async () => { accessed.push("session.generate"); return { text: "SYNTHETIC_GENERATED_NOTES" }; };
  ctx.experimental = { generate: { async text() {
    accessed.push("experimental.generate.text");
    return { text: "SYNTHETIC_GENERATED_NOTES" };
  } } };
  const guard = createGuard(ctx, cfg());
  for (const prompt of [undefined, {}, { text: "" }, { text: " \n " }, { text: 42 }]) {
    await assert.rejects(guard.handoff({ sessionID: "source", prompt }), /non-sensitive manual summary/);
  }
  assert.deepEqual(accessed, []);
  assert.deepEqual(calls, []);
});

test("default hook path writes no files/storage/history, and output has no secrets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "xingchi-guard-test-"));
  const before = process.cwd();
  try {
    process.chdir(directory);
    const { ctx, calls } = host();
    const guard = createGuard(ctx, cfg());
    const e = event({ input: history(6).map((x) => ({ ...x, content: "SYNTHETIC_SECRET" })) });
    await guard.httpRequest(e);
    assert.doesNotMatch(await e.response.text(), /SYNTHETIC_SECRET/);
    assert.deepEqual(calls, []);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    process.chdir(before);
    await rm(directory, { recursive: true });
  }
});

test("V2 setup registers command and HTTP/WS guards; unsupported host is explicit", async () => {
  const { ctx, hooks, commands } = host();
  await setup(ctx);
  assert.equal(commands[0].name, "xingchi-continue");
  assert.equal(typeof hooks.get("http.request"), "function");
  assert.match(commands[0].description, /1 explicitly selected session/);
  assert.throws(() => hooks.get("experimental.ws.handshake")({ sessionID: "source", model }), /HTTP route/);
  assert.doesNotThrow(() => hooks.get("experimental.ws.handshake")({ sessionID: "other", model }));
  assert.doesNotThrow(() => hooks.get("experimental.ws.handshake")({ sessionID: "source", model: { providerID: "other", id: "x" } }));
  await assert.rejects(setup({ options: {} }), /OpenCode V2/);
});

test("empty options and empty session scope never inspect or block any request kind or WebSocket", async () => {
  for (const options of [{}, { sessions: [] }]) {
    const { ctx, hooks, commands, calls } = host();
    ctx.options = options;
    await setup(ctx);
    assert.equal(commands[0].name, "xingchi-continue");
    assert.match(commands[0].description, /0 explicitly selected session/);
    for (const kind of ["primary", "title", "compaction", "generate"]) {
      for (const sessionID of ["source", "other", undefined]) {
        const e = { sessionID, model, kind, get request() { throw new Error("must not inspect unselected request"); } };
        await hooks.get("http.request")(e);
        assert.equal(e.response, undefined);
        assert.doesNotThrow(() => hooks.get("experimental.ws.handshake")(e));
      }
    }
    assert.deepEqual(calls, []);
  }
});

test("nonselected sessions pass all rejection branches without consuming or replacing requests", async () => {
  const { ctx, hooks, calls } = host();
  await setup(ctx);
  for (const body of [JSON.stringify({ input: history(101) }), "{", "{}", "null",
    JSON.stringify({ input: "text", previous_response_id: "opaque" }),
    JSON.stringify({ messages: history(1), thread: { type: "continue" } })]) {
    const e = event({}, { sessionID: "other" });
    e.request = new Request("https://example.invalid/v1/responses", { method: "POST", body });
    const original = e.request;
    await hooks.get("http.request")(e);
    assert.equal(e.response, undefined);
    assert.equal(e.request, original);
    assert.equal(original.bodyUsed, false);
    assert.equal(await original.text(), body);
  }
  assert.deepEqual(calls, []);
});

test("scope uses only exact OpenCode event session IDs and exact provider/model IDs", async () => {
  const selected = cfg({ models: ["gpt-test"] });
  const guard = createGuard(host().ctx, selected);
  for (const sessionID of [undefined, null, "SOURCE", "source-extra", "other"]) {
    const e = event({ input: history(101), session_id: "source" }, { sessionID });
    e.request.headers.set("x-opencode-session", "source");
    await guard.httpRequest(e);
    assert.equal(e.response, undefined);
  }
  for (const selection of [{ providerID: "xingchi-other", id: "gpt-test" }, { providerID: "xingchi", id: "gpt-test-extra" }]) {
    const e = { sessionID: "source", model: selection, get request() { throw new Error("must not inspect other model"); } };
    await guard.httpRequest(e);
    assert.equal(e.response, undefined);
  }
  const e = event({ input: history(4) });
  await guard.httpRequest(e);
  assert.equal((await e.response.json()).error.code, "xingchi_guard_handoff_required");
});

test("manual command remains explicit and never reads context or replays tools with empty scope", async () => {
  const { ctx, hooks, commands, calls } = host();
  ctx.options = {};
  ctx.session.context = () => { throw new Error("context retrieval forbidden"); };
  ctx.session.prompt = () => { throw new Error("replay forbidden"); };
  ctx.session.generate = () => { throw new Error("model invocation forbidden"); };
  await setup(ctx);
  await hooks.get("http.request")(event({ input: history(101) }));
  assert.deepEqual(calls, []);
  await commands[0].execute({ sessionID: "source", prompt: { text: "Reviewed synthetic manual notes." } });
  assert.equal(calls[0][0], "create");
  assert.deepEqual(calls[0][1].permissions, [{ action: "*", resource: "*", effect: "deny" }]);
  assert.ok(calls.slice(1).every(([name, input]) => name === "synthetic" && input.resume === false));
  assert.deepEqual(calls.slice(1).map(([, input]) => input.sessionID), ["new-session"]);
});

test("removed summary options fail closed before registering hooks or commands", async () => {
  for (const options of [
    { strategy: "manual" }, { strategy: "model" }, { strategy: "automatic" },
    { summaryModel: null }, { summaryModel: model },
    { strategy: "model", summaryModel: model },
  ]) {
    assert.throws(() => parseOptions(options), /invalid option unknown/);
    const { ctx, calls, hooks, commands } = host();
    ctx.options = options;
    await assert.rejects(setup(ctx), /invalid option unknown/);
    assert.deepEqual(calls, []);
    assert.equal(hooks.size, 0);
    assert.deepEqual(commands, []);
  }
});

test("native Messages thread continuation fails closed without modifying or forwarding history", async () => {
  const { ctx, calls } = host();
  const guard = createGuard(ctx, cfg());
  for (const kind of ["primary", "compaction", "generate", "title"]) {
    for (const stream of [false, true]) {
      for (const thread of [
        { type: "continue", previous_message_id: "SYNTHETIC_OPAQUE_ID" },
        { type: "continue" },
      ]) {
        const body = { model: "gpt-test", max_tokens: 16, messages: history(1), thread, stream };
        const e = event(body, { kind });
        e.request = new Request("https://example.invalid/v1/messages", {
          method: "POST", headers: { "x-opencode-session": "source" }, body: JSON.stringify(body),
        });
        const original = e.request;
        await guard.httpRequest(e);
        assert.equal(e.response.status, 400);
        const rejection = await e.response.json();
        assert.equal(rejection.error.code, "xingchi_guard_unsupported_continuation");
        assert.doesNotMatch(JSON.stringify(rejection), /SYNTHETIC_OPAQUE_ID|synthetic test marker/);
        assert.equal(e.request, original);
        assert.equal(e.request.bodyUsed, false);
        assert.equal(e.sessionID, "source");
        assert.equal(e.request.headers.get("x-opencode-session"), "source");
        assert.deepEqual(await e.request.json(), body);
      }
    }
  }
  assert.deepEqual(calls, []);
});

test("new Messages threads and null Responses references use only explicit history", async () => {
  const guard = createGuard(host().ctx, cfg());
  for (const extra of [
    { thread: { type: "create" } }, { thread: null },
    { previous_response_id: null, conversation: null },
  ]) {
    const body = { messages: history(1), ...extra };
    const e = event(body);
    await guard.httpRequest(e);
    assert.equal(e.response, undefined);
    assert.deepEqual(await e.request.json(), body);
  }
  for (const extra of [
    { previous_response_id: "response-id" }, { previous_response_id: "" },
    { conversation: { id: "conversation-id" } }, { conversation: "" },
  ]) {
    const e = event({ input: history(1), ...extra });
    await guard.httpRequest(e);
    assert.equal((await e.response.json()).error.code, "xingchi_guard_unsupported_continuation");
  }
});
