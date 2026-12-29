import { DurableObject } from "cloudflare:workers";
import { BotModel, parseAdminIds } from "./model.js";
import { escapeHtml } from "./ui.js";
import { toRich, toClassic } from "./rich.js";

const MAX_BODY = 1024 * 1024;
const json = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
function configured(env) {
  const rawIds = String(env.ADMIN_IDS || "").split(",").map(x => x.trim());
  return /^[0-9]+:[A-Za-z0-9_-]{20,}$/.test(env.BOT_TOKEN || "")
    && /^[A-Za-z0-9_-]{16,256}$/.test(env.WEBHOOK_SECRET || "")
    && rawIds.length > 0 && rawIds.every(x => /^[1-9]\d*$/.test(x)) && parseAdminIds(env.ADMIN_IDS).length === rawIds.length;
}
async function sameSecret(input, expected) {
  if (typeof input !== "string" || input.length > 256) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(input)), crypto.subtle.digest("SHA-256", enc.encode(expected))]);
  const aa = new Uint8Array(a), bb = new Uint8Array(b); let different = 0;
  for (let i = 0; i < aa.length; i++) different |= aa[i] ^ bb[i];
  return different === 0;
}
async function readBounded(request) {
  const declared = Number(request.headers.get("content-length"));
  if (declared > MAX_BODY) return null;
  if (!request.body) return "";
  const reader = request.body.getReader(), chunks = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(size); let at = 0;
  for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
  return new TextDecoder().decode(all);
}

function page(lines, status = 200) {
  const out = lines.map(x => `<p>${escapeHtml(x)}</p>`).join("");
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Webhook setup</title><h1>Telegram webhook setup</h1>${out}<form method="post" action="/setup"><label>WEBHOOK_SECRET<br><input type="password" name="secret" required autocomplete="off"></label> <button>Connect bot</button></form>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY" } });
}
// Registers the webhook from inside the Worker, so the bot token never has to be typed into a URL.
async function setup(request, env) {
  if (request.method === "GET") return page(["Enter the WEBHOOK_SECRET saved in Cloudflare."]);
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const raw = await readBounded(request);
  if (!await sameSecret(new URLSearchParams(raw || "").get("secret"), env.WEBHOOK_SECRET)) return page(["Incorrect WEBHOOK_SECRET."], 401);
  const api = async (method, body = {}) => {
    try {
      const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
      });
      return await response.json();
    } catch { return { ok: false, description: "Telegram could not be reached" }; }
  };
  const failed = (step, r) => page([`Setup failed at ${step}: ${r.description || "unknown error"}`, "If it says Unauthorized or Not Found, check BOT_TOKEN."], 502);
  const me = await api("getMe");
  if (!me.ok) return failed("getMe", me);
  const set = await api("setWebhook", {
    url: new URL("/webhook", request.url).href, secret_token: env.WEBHOOK_SECRET,
    max_connections: 1, allowed_updates: ["message", "callback_query", "poll_answer", "my_chat_member"]
  });
  if (!set.ok) return failed("setWebhook", set);
  await api("setMyCommands", { commands: [
    { command: "start", description: "Open the menu" },
    { command: "search", description: "Find anonymous partner" },
    { command: "next", description: "Next random partner" },
    { command: "stop", description: "Stop current chat" },
    { command: "cancel", description: "Cancel current prompt" },
    { command: "myid", description: "Show your Telegram numeric ID" },
    { command: "admin", description: "Admin workspace" }
  ] });
  const info = await api("getWebhookInfo");
  return page([`Connected. Bot: @${me.result.username}`, `Webhook: ${info.result?.url || "-"}`,
    `Pending updates: ${info.result?.pending_update_count ?? "-"}`,
    `Last error: ${info.result?.last_error_message || "none"}`, "You can now send /start to the bot."]);
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if ((path === "/" || path === "/health") && request.method === "GET") return json({ service: "semut", status: configured(env) ? "configured" : "configuration_required" });
    if (path === "/setup") return configured(env) ? setup(request, env) : json({ error: "configuration_required" }, 503);
    if (path !== "/webhook") return json({ error: "not_found" }, 404);
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!configured(env)) return json({ error: "configuration_required" }, 503);
    if (!await sameSecret(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.WEBHOOK_SECRET)) return json({ error: "unauthorized" }, 401);
    if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) return json({ error: "json_required" }, 415);
    let raw, update;
    try {
      raw = await readBounded(request);
      if (raw === null) return json({ error: "body_too_large" }, 413);
      update = JSON.parse(raw);
    } catch { return json({ error: "invalid_json" }, 400); }
    if (!update || !Number.isSafeInteger(update.update_id) || update.update_id < 0) return json({ error: "invalid_update" }, 400);
    try {
      // One stable object identity prevents different Worker instances matching the same user twice.
      const stub = env.BOT_STATE.get(env.BOT_STATE.idFromName("semut-v3"));
      return await stub.fetch(new Request("https://bot.internal/update", { method: "POST", headers: { "content-type": "application/json" }, body: raw }));
    } catch { console.error("semut_storage_unavailable"); return json({ error: "temporarily_unavailable" }, 503); }
  }
};

export class BotState extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.model = new BotModel(ctx.storage.sql, env);
    this.tail = Promise.resolve(); this.botUsername = null; this.cleanupAt = 0;
  }
  serial(work) {
    const result = this.tail.then(work);
    this.tail = result.catch(() => {});
    return result;
  }
  async fetch(request) {
    if (new URL(request.url).pathname !== "/update" || request.method !== "POST") return json({ error: "not_found" }, 404);
    const update = await request.json();
    return this.serial(async () => {
      if (this.model.one("SELECT COUNT(*) n FROM outbox").n > 2000) { await this.ctx.storage.setAlarm(Date.now() + 1000); return json({ error: "delivery_backlog" }, 503); }
      // Schedule before committing intents: an isolate crash cannot strand committed work.
      await this.ctx.storage.setAlarm(Date.now() + 1000);
      let accepted;
      this.ctx.storage.transactionSync(() => {
        if (Date.now() >= this.cleanupAt) { this.model.maintenance(); this.cleanupAt = Date.now() + 60000; }
        accepted = this.model.handle(update);
      });
      await this.flush(8);
      await this.schedule();
      return json({ ok: true, duplicate: !accepted });
    });
  }
  async alarm() {
    return this.serial(async () => {
      this.ctx.storage.transactionSync(() => this.model.maintenance());
      await this.flush(16);
      await this.schedule();
    });
  }
  async telegram(method, payload) {
    try {
      const response = await fetch(`https://api.telegram.org/bot${this.env.BOT_TOKEN}/${method}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(5000)
      });
      const data = await response.json();
      return data.ok && response.ok ? { ok: true, result: data.result } : {
        ok: false, code: data.error_code || response.status,
        retry: Math.max(1, Math.min(3600, Number(data.parameters?.retry_after) || 0))
      };
    } catch { return { ok: false, code: 503, retry: 5 }; }
  }
  async deliver(method, payload) {
    const rich = toRich(method, payload);
    if (!rich) return this.telegram(method, payload);
    const result = await this.telegram(rich.method, rich.payload);
    // Only a refusal of the format falls back; rate limits and blocked chats are handled as usual.
    if (result.ok || ![400, 404].includes(result.code)) return result;
    this.model.event("rich_fallback");
    return this.telegram(method, toClassic(payload));
  }
  async flush(limit) {
    const started = Date.now();
    for (let count = 0; count < limit && Date.now() - started < 15000; count++) {
      // Delayed items block only their recipient, not the entire bot. This preserves per-chat order.
      const row = this.model.one(`SELECT o.* FROM outbox o WHERE o.due_at<=? AND NOT EXISTS (
        SELECT 1 FROM outbox earlier WHERE earlier.id<o.id AND
        COALESCE(json_extract(earlier.payload,'$.chat_id'),json_extract(earlier.payload,'$.callback_query_id'))=
        COALESCE(json_extract(o.payload,'$.chat_id'),json_extract(o.payload,'$.callback_query_id'))
      ) ORDER BY o.id LIMIT 1`, Date.now());
      if (!row) break;
      const payload = JSON.parse(row.payload), meta = JSON.parse(row.meta);
      if (!this.model.guard(meta) || meta.personalLink && this.model.user(payload.chat_id)?.personal_token !== meta.personalLink) {
        this.model.exec("DELETE FROM outbox WHERE id=?", row.id); continue;
      }
      if (meta.personalLink) {
        if (!this.botUsername) {
          const me = await this.telegram("getMe", {});
          if (!me.ok) { this.failed(row, meta, me); continue; }
          this.botUsername = me.result.username;
        }
        if (!this.botUsername) { this.failed(row, meta, { code: 503, retry: 10 }); continue; }
        payload.text = `<b>Your personal link</b>\nhttps://t.me/${escapeHtml(this.botUsername)}?start=p_${meta.personalLink}\n\nLink is ${meta.enabled ? "enabled" : "disabled"}. Share it to receive messages in your inbox under your nickname. A live chat starts only when both sides agree.`;
      }
      const result = await this.deliver(row.method, payload);
      if (!result.ok) { this.failed(row, meta, result); continue; }
      this.ctx.storage.transactionSync(() => {
        this.model.exec("DELETE FROM outbox WHERE id=?", row.id);
        if (meta.pollQuiz && result.result?.poll?.id) this.model.exec("INSERT OR REPLACE INTO polls VALUES(?,?,?)", result.result.poll.id, meta.pollQuiz, meta.pollUser);
        for (const next of meta.success || []) this.model.send(next.uid, next.body, next.markup, meta.guard ? { guard: meta.guard, thread: meta.thread, session: meta.session, sender: meta.sender, recipient: meta.recipient } : {});
      });
    }
  }
  failed(row, meta, result) {
    const transient = result.code === 429 || result.code >= 500;
    if (transient && row.attempts < 5 && Date.now() - row.created_at < 86400000) {
      const delay = Math.max(result.retry || 1, Math.min(300, 2 ** (row.attempts + 1)));
      this.model.exec("UPDATE outbox SET attempts=attempts+1,due_at=? WHERE id=?", Date.now() + delay * 1000, row.id);
      return;
    }
    this.ctx.storage.transactionSync(() => {
      this.model.exec("DELETE FROM outbox WHERE id=?", row.id);
      if (row.method !== "answerCallbackQuery") this.model.event("delivery_failed");
      if (meta.source) this.model.send(meta.source, "Your message could not be delivered. The recipient may be unavailable, the content may be protected, or the session may have ended.");
    });
  }
  async schedule() {
    const next = this.model.one(`SELECT MIN(o.due_at) n FROM outbox o WHERE NOT EXISTS (
      SELECT 1 FROM outbox earlier WHERE earlier.id<o.id AND
      COALESCE(json_extract(earlier.payload,'$.chat_id'),json_extract(earlier.payload,'$.callback_query_id'))=
      COALESCE(json_extract(o.payload,'$.chat_id'),json_extract(o.payload,'$.callback_query_id'))
    )`).n;
    if (next !== null) await this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, next));
    else await this.ctx.storage.deleteAlarm();
  }
}
