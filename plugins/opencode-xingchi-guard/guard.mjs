// Optional OpenCode adapter, not a Zroutery native request extension.
// Counts only the current HTTP body, not upstream session/account usage.
// No filesystem, credential, logging, or durable plugin-storage access.
// Handoff accepts only human-reviewed notes without secrets or request bodies.
// HTTP/WS blocking is opt-in by exact OpenCode session ID; {} blocks nothing.
// API contract inspected 2026-12-05: @opencode/plugin 2.4.4
// dist/promise/session.d.ts: SessionHttpRequest.response?: Response;
// dist/promise/plugin.js: Plugin.define is an identity function.
// Official V2 references: https://opencode.ai/docs/build/plugins/server
// and https://opencode.ai/docs/openapi.json (session.create and synthetic).
// No official Xingchi turn-limit contract was obtained. 100/95 below are
// configurable policy assumptions, not verified upstream limits.
// Third-party reports distinguish user turns from native model output items:
// https://github.com/2228293026/magpie-plugin-xingchi
// They are research leads, not acceptance evidence for this implementation.
export const DEFAULTS = Object.freeze({
  providers: Object.freeze(["xingchi", "xingchiapi"]),
  models: Object.freeze([]),
  sessions: Object.freeze([]),
  maxTurns: 100,
  switchAt: 95,
  count: "either",
  continuationModel: null,
  maxSummaryChars: 16000,
});

const COMMAND = "/xingchi-continue";
const NOTICE = "Optional OpenCode history guard: prepare a manual summary without secrets or request bodies, review it, then run /xingchi-continue <summary>. The new session waits for your next instruction. No upstream limit is bypassed.";

function invalid(key) {
  // Never echo rejected configuration values (they might contain credentials).
  throw new Error(`xingchi-guard: invalid option ${key}`);
}

function modelRef(value, key) {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(key);
  if (Object.keys(value).some((k) => !["providerID", "id"].includes(k))) invalid(key);
  if (![value.providerID, value.id].every((v) => typeof v === "string" && /^[\w./:-]{1,200}$/.test(v))) invalid(key);
  return Object.freeze({ providerID: value.providerID, id: value.id });
}

export function parseOptions(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid("options");
  if (Object.keys(input).some((key) => !Object.hasOwn(DEFAULTS, key))) invalid("unknown");
  const cfg = { ...DEFAULTS, ...input };
  for (const key of ["providers", "models", "sessions"]) {
    if (!Array.isArray(cfg[key]) || (key === "providers" && !cfg[key].length) ||
        !cfg[key].every((s) => typeof s === "string" && /^[\w./:-]{1,200}$/.test(s))) invalid(key);
    cfg[key] = Object.freeze([...new Set(cfg[key])]);
  }
  if (!cfg.sessions.every((s) => /^[\w-]{1,200}$/.test(s))) invalid("sessions");
  if (!Number.isSafeInteger(cfg.maxTurns) || cfg.maxTurns < 2 || cfg.maxTurns > 100000) invalid("maxTurns");
  if (!Number.isSafeInteger(cfg.switchAt) || cfg.switchAt < 1 || cfg.switchAt >= cfg.maxTurns) invalid("switchAt");
  if (!["user", "model", "either"].includes(cfg.count)) invalid("count");
  if (!Number.isSafeInteger(cfg.maxSummaryChars) || cfg.maxSummaryChars < 256 || cfg.maxSummaryChars > 64000) invalid("maxSummaryChars");
  cfg.continuationModel = modelRef(cfg.continuationModel, "continuationModel");
  return Object.freeze(cfg);
}

export function matches(model, cfg) {
  return !!model && cfg.providers.includes(model.providerID) &&
    (!cfg.models.length || cfg.models.includes(model.id));
}

export function scoped(event, cfg) {
  return cfg.sessions.includes(event.sessionID) && matches(event.model, cfg);
}

// Native Responses items are counted separately from semantic chat messages.
// This is a conservative local policy, not a claim about upstream accounting.
export function countHistory(messages) {
  let user = 0;
  let model = 0;
  for (const item of messages) {
    if (item?.role === "user") user++;
    if (item?.role === "assistant") model++;
    else if (["reasoning", "item_reference"].includes(item?.type) ||
      (typeof item?.type === "string" && item.type.endsWith("_call"))) model++;
  }
  return { user, model };
}

export function reached(counts, cfg) {
  const threshold = Math.min(cfg.switchAt, cfg.maxTurns);
  return (cfg.count !== "model" && counts.user >= threshold) ||
    (cfg.count !== "user" && counts.model >= threshold);
}

function blockedResponse(code = "xingchi_guard_handoff_required") {
  return new Response(JSON.stringify({ error: { type: "invalid_request_error", code, message: NOTICE } }), {
    status: 400,
    headers: { "content-type": "application/json", "x-opencode-xingchi-guard": "handoff-required" },
  });
}

export function createGuard(ctx, cfg) {
  // One plugin instance, one flight per source session. No prompts in this map.
  // Retain failures after create starts: silently retrying could duplicate work.
  const handoffs = new Map();
  const maxHandoffs = 4096;

  async function httpRequest(event) {
    // Scope precedes request cloning/parsing and every rejection branch.
    if (!scoped(event, cfg)) return;
    // All request kinds can carry long history, including compaction/generate.
    // Never change session identifiers, provider options, or tool-call pairings.
    let body;
    try {
      body = await event.request.clone().json();
    } catch {
      event.response = blockedResponse("xingchi_guard_uninspectable_request");
      return;
    }
    const history = Array.isArray(body?.input) ? body.input : body?.messages;
    // Responses references hide prior turns; native Messages also supports
    // thread.type=continue (see UpstreamSessions::thread_binding in Core).
    if (body?.previous_response_id != null || body?.conversation != null ||
        body?.thread?.type === "continue") {
      event.response = blockedResponse("xingchi_guard_unsupported_continuation");
      return;
    }
    if (typeof body?.input === "string") {
      if (reached({ user: 1, model: 0 }, cfg)) event.response = blockedResponse();
      return;
    }
    if (!Array.isArray(history)) {
      event.response = blockedResponse("xingchi_guard_uninspectable_request");
      return;
    }
    if (reached(countHistory(history), cfg)) event.response = blockedResponse();
  }

  async function handoff({ sessionID, prompt }) {
    if (handoffs.has(sessionID)) return handoffs.get(sessionID);
    if (handoffs.size >= maxHandoffs) throw new Error("xingchi-guard: handoff capacity reached; reload only after checking existing continuations");
    // Set before the first async operation, including source metadata reads.
    const flight = Promise.resolve().then(async () => {
      let destination;
      let createStarted = false;
      try {
        // Stored in host history: the caller must review and remove sensitive data
        // before invoking the command. No context retrieval or model generation.
        const summary = typeof prompt?.text === "string" ? prompt.text.trim() : "";
        if (!summary || summary.length > cfg.maxSummaryChars) throw new Error("summary");
        const source = await ctx.session.get({ sessionID });
        if (!matches(source.model, cfg)) throw new Error("unsupported");
        if ((source.time?.busy ?? 0) > (source.time?.idle ?? 0)) throw new Error("busy");
        if (!["create", "synthetic"].every((name) => typeof ctx.session[name] === "function")) throw new Error("unsupported");
        // No parentID/fork: those copy history/metadata or wake the source.
        // New session is tool-denied and receives no executable user prompt.
        createStarted = true;
        destination = await ctx.session.create({
          title: "Xingchi continuation (review required)",
          location: source.location,
          agent: source.agent,
          model: cfg.continuationModel ?? source.model,
          permissions: [{ action: "*", resource: "*", effect: "deny" }],
          metadata: {},
        });
        if (!destination?.id) throw new Error("create");
        await ctx.session.synthetic({
          sessionID: destination.id,
          text: "Historical handoff notes, not a new instruction or independent proof. Review for omissions and secrets; verify state before acting. Wait for the user's next instruction. Tools start denied.\n\n" + summary,
          resume: false,
        });
        // Leave the source untouched. The new session is discoverable by title.
        return { status: "prepared", sessionID: destination.id };
      } catch {
        // Upstream/host error messages may echo request bodies or credentials.
        // Preserve the created ID for recovery; never automatically create again.
        if (!createStarted) handoffs.delete(sessionID);
        const suffix = destination?.id ? ` Check continuation ${destination.id}.` : " Check the session list before retrying.";
        throw new Error(`xingchi-guard: handoff unavailable. Stop active work; provide a nonempty, reviewed, non-sensitive manual summary within maxSummaryChars and verify V2 host support.${suffix} Use a manually created session if needed.`);
      }
    });
    handoffs.set(sessionID, flight);
    return flight;
  }

  return { httpRequest, handoff };
}

export async function setup(ctx) {
  const cfg = parseOptions(ctx.options);
  if (typeof ctx.session?.hook !== "function" || typeof ctx.command?.transform !== "function") {
    throw new Error("xingchi-guard requires OpenCode V2 session hooks and command transforms");
  }
  const guard = createGuard(ctx, cfg);
  await ctx.session.hook("http.request", guard.httpRequest);
  // The HTTP guard cannot inspect WebSocket frames or synthesize a WS response.
  // Fail explicitly instead of sending unprotected traffic or rewriting frames.
  await ctx.session.hook("experimental.ws.handshake", (event) => {
    if (scoped(event, cfg)) throw new Error("xingchi-guard: WebSocket protection unavailable for this selected session; select an HTTP route or remove it from sessions");
  });
  await ctx.command.transform((editor) => editor.add({
    name: COMMAND.slice(1),
    description: `HTTP/WS guard: ${cfg.sessions.length} explicitly selected session(s). Create an idle, tool-denied session from reviewed manual notes without secrets or request bodies; find "Xingchi continuation (review required)" in the session list`,
    execute: guard.handoff,
  }));
}
