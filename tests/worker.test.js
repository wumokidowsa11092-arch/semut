import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions, Response as RuntimeResponse } from "miniflare";

const root = fileURLToPath(new URL("../", import.meta.url));
const SECRET = "test_webhook_secret_1234567890";
const env = { BOT_TOKEN: "123456:fake_token_for_tests_1234567890", ADMIN_IDS: "999", WEBHOOK_SECRET: SECRET };
async function runtime(t, overrides = {}, handler = null) {
  const calls = [];
  const opts = convertV4MiniflareOptions({
    name: "semut", rootPath: root, modulesRoot: root,
    modules: ["worker", "model", "schema", "ui", "rich"].map(name => ({ type: "ESModule", path: `${root}src/${name}.js` })),
    compatibilityDate: "2026-12-01", cf: false,
    durableObjects: { BOT_STATE: { className: "BotState", useSQLite: true } },
    bindings: { ...env, ...overrides },
    outboundService: async request => {
      const method = new URL(request.url).pathname.split("/").at(-1);
      const body = await request.json(); calls.push({ method, body });
      if (handler) { const response = handler(method, body); if (response) return response; }
      return RuntimeResponse.json({ ok: true, result: method === "getMe" ? { id: 123456, username: "semut_test_bot" } : method === "sendPoll" ? { message_id: calls.length, poll: { id: "poll-test" } } : { message_id: calls.length } });
    }
  });
  opts.unsafeInspectDurableObjects = true;
  const mf = new Miniflare(opts); t.after(() => mf.dispose());
  const post = (update, headers = {}) => mf.dispatchFetch("https://test/webhook", {
    method: "POST", headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": SECRET, ...headers }, body: JSON.stringify(update)
  });
  const storage = () => mf.unsafeGetDurableObjectStorage("semut", "BotState", { name: "semut-v3" });
  return { mf, post, calls, storage };
}
const message = (id, uid, body) => ({ update_id: id, message: { message_id: id, from: { id: uid }, chat: { id: uid, type: "private" }, text: body } });
const click = (id, uid, data) => ({ update_id: id, callback_query: { id: `c${id}`, from: { id: uid }, message: { message_id: id, chat: { id: uid, type: "private" } }, data } });

async function seed(storage, uid) {
  await storage.exec("INSERT INTO users(user_id,nickname,gender,age,created_at,last_active) VALUES(?,?,'other',25,?,?)", uid, `Test ${uid}`, Date.now(), Date.now());
  await storage.exec("INSERT INTO preferences(user_id) VALUES(?)", uid);
}

test("real Worker validates health, route, method, webhook secret, JSON and size", async t => {
  const f = await runtime(t);
  const health = await f.mf.dispatchFetch("https://test/health"); assert.equal(health.status, 200); assert.equal((await health.json()).status, "configured");
  assert.equal((await f.mf.dispatchFetch("https://test/unknown")).status, 404);
  assert.equal((await f.mf.dispatchFetch("https://test/webhook")).status, 405);
  assert.equal((await f.post(message(1, 1, "/start"), { "X-Telegram-Bot-Api-Secret-Token": "wrong" })).status, 401);
  assert.equal((await f.post(message(2, 1, "/start"), { "content-type": "text/plain" })).status, 415);
  assert.equal((await f.post({ update_id: -1 })).status, 400);
  assert.equal((await f.post({ update_id: 1.5 })).status, 400);
  const badJson = await f.mf.dispatchFetch("https://test/webhook", { method: "POST", headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": SECRET }, body: "{" }); assert.equal(badJson.status, 400);
  assert.equal((await f.post({ update_id: 3, blob: "x".repeat(1024 * 1024) })).status, 413);
  assert.equal(f.calls.length, 0);
});

test("missing runtime secrets fail closed rather than accepting spoofed updates", async t => {
  const f = await runtime(t, { BOT_TOKEN: "", ADMIN_IDS: "", WEBHOOK_SECRET: "" });
  assert.equal((await f.post(message(1, 1, "/start"))).status, 503);
  assert.equal((await (await f.mf.dispatchFetch("https://test/health")).json()).status, "configuration_required");
});

test("real SQLite Durable Object commits onboarding, dedupes and survives eviction", async t => {
  const f = await runtime(t);
  const update = message(1, 1, "/start");
  const first = await f.post(update); assert.equal(first.status, 200); assert.equal((await first.json()).duplicate, false);
  assert.ok(f.calls.some(x => x.method === "sendRichMessage" && /No email or OTP/.test(x.body.rich_message.html)));
  const count = f.calls.length; assert.equal((await (await f.post(update)).json()).duplicate, true); assert.equal(f.calls.length, count);
  await f.mf.unsafeEvictDurableObject("semut", "BotState", { name: "semut-v3" });
  const s = await f.storage(); const states = await s.exec("SELECT * FROM states WHERE user_id=1"); assert.equal(states[0].step, "register:consent");
  const updates = await s.exec("SELECT COUNT(*) n FROM updates"); assert.equal(updates[0].n, 1);
});

test("real runtime supports concurrent matching, anonymous copy and stop", async t => {
  const f = await runtime(t); await f.post(message(1, 999, "/myid")); const s = await f.storage();
  await seed(s, 1); await seed(s, 2); await seed(s, 3);
  const responses = await Promise.all([f.post(message(2, 1, "/search")), f.post(message(3, 2, "/search")), f.post(message(4, 3, "/search"))]);
  assert.ok(responses.every(r => r.status === 200));
  const sessions = await s.exec("SELECT * FROM sessions WHERE ended_at IS NULL"); assert.equal(sessions.length, 1);
  const active = sessions[0];
  await f.post(message(5, active.user_a, "text must not be in SQLite"));
  const copy = f.calls.find(x => x.method === "copyMessage"); assert.equal(copy.body.chat_id, active.user_b); assert.equal(copy.body.from_chat_id, active.user_a); assert.ok(!JSON.stringify(copy.body).includes("text must not"));
  await f.post(message(6, active.user_a, "/stop")); assert.equal((await s.exec("SELECT COUNT(*) n FROM active_members"))[0].n, 0);
});

test("personal links resolve getMe at runtime; no BOT_USERNAME variable needed", async t => {
  const f = await runtime(t); await f.post(message(1, 999, "/myid")); const s = await f.storage(); await seed(s, 1);
  assert.equal((await f.post(click(2, 1, "menu:personal"))).status, 200);
  assert.ok(f.calls.some(x => x.method === "getMe")); assert.ok(f.calls.some(x => x.body.rich_message?.html.includes("https://t.me/semut_test_bot?start=p_")));
});

test("Telegram transient failure persists delivery intent and retry metadata", async t => {
  const f = await runtime(t, {}, method => method === "sendRichMessage" ? RuntimeResponse.json({ ok: false, error_code: 429, parameters: { retry_after: 60 } }, { status: 429 }) : null);
  const response = await f.post(message(1, 1, "/myid")); assert.equal(response.status, 200);
  const s = await f.storage(), rows = await s.exec("SELECT * FROM outbox"); assert.equal(rows.length, 1); assert.equal(rows[0].attempts, 1); assert.ok(rows[0].due_at > Date.now());
  const count = f.calls.length; await f.post(message(1, 1, "/myid")); assert.equal(f.calls.length, count);
});

test("a failed recipient does not block another recipient's notifications", async t => {
  const f = await runtime(t, {}, (method, body) => method === "sendRichMessage" && body.chat_id === 1 ? RuntimeResponse.json({ ok: false, error_code: 429, parameters: { retry_after: 60 } }, { status: 429 }) : null);
  await f.post(message(1, 1, "/myid")); await f.post(message(2, 2, "/myid"));
  assert.ok(f.calls.some(x => x.method === "sendRichMessage" && x.body.chat_id === 2));
  const s = await f.storage(); assert.equal((await s.exec("SELECT COUNT(*) n FROM outbox"))[0].n, 1);
});

test("permanent Telegram errors are dropped and recorded without token leakage", async t => {
  const f = await runtime(t, {}, method => method === "sendRichMessage" ? RuntimeResponse.json({ ok: false, error_code: 403 }, { status: 403 }) : null);
  await f.post(message(1, 1, "/myid")); const s = await f.storage(); assert.equal((await s.exec("SELECT COUNT(*) n FROM outbox"))[0].n, 0);
  assert.equal((await s.exec("SELECT event_type FROM security_events"))[0].event_type, "delivery_failed");
});

test("poll mapping is stored from Telegram delivery result in real Worker", async t => {
  const f = await runtime(t); await f.post(message(1, 999, "/myid")); const s = await f.storage(); await seed(s, 1);
  await s.exec("INSERT INTO quizzes(mode,question,options,correct_index,created_by) VALUES('poll','Question','[\"A\",\"B\"]',0,999)");
  await f.post(click(2, 1, "quiz:open:1")); const rows = await s.exec("SELECT * FROM polls"); assert.equal(rows[0].poll_id, "poll-test"); assert.equal(rows[0].user_id, 1);
});

test("setup page registers the webhook only with the correct secret", async t => {
  const f = await runtime(t);
  const submit = secret => f.mf.dispatchFetch("https://test/setup", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ secret }).toString() });
  const form = await f.mf.dispatchFetch("https://test/setup"); assert.equal(form.status, 200); await form.text();
  const denied = await submit("wrong"); assert.equal(denied.status, 401); await denied.text(); assert.equal(f.calls.length, 0);
  const ok = await submit(SECRET); assert.equal(ok.status, 200);
  const html = await ok.text(); assert.ok(!html.includes(SECRET)); assert.ok(!html.includes(env.BOT_TOKEN));
  const hook = f.calls.find(x => x.method === "setWebhook"); assert.equal(hook.body.url, "https://test/webhook"); assert.equal(hook.body.secret_token, SECRET);
});

test("a refused rich message falls back to the classic keyboard", async t => {
  const f = await runtime(t, {}, method => method === "sendRichMessage" ? RuntimeResponse.json({ ok: false, error_code: 400 }, { status: 400 }) : null);
  await f.post(message(1, 1, "/start"));
  const classic = f.calls.find(x => x.method === "sendMessage");
  assert.ok(classic.body.reply_markup.inline_keyboard.length); assert.equal(classic.body.reply_markup.rich, undefined);
  const s = await f.storage(); assert.equal((await s.exec("SELECT COUNT(*) n FROM outbox"))[0].n, 0);
  assert.equal((await s.exec("SELECT event_type FROM security_events"))[0].event_type, "rich_fallback");
});
