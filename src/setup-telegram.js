// Optional local setup helper shipped as part of the bot source; no token output.
const { BOT_TOKEN, WEBHOOK_SECRET, WORKER_URL } = process.env;
if (!BOT_TOKEN || !/^[A-Za-z0-9_-]{16,256}$/.test(WEBHOOK_SECRET || "")) {
  console.error("Set BOT_TOKEN and WEBHOOK_SECRET (16-256 letters, digits, _ or -) in .dev.vars or environment.");
  process.exit(1);
}
let url;
try { url = new URL(WORKER_URL); } catch { console.error("Set WORKER_URL to your HTTPS Worker origin."); process.exit(1); }
if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
  console.error("WORKER_URL must be an HTTPS origin, with no path, credentials or query."); process.exit(1);
}
async function api(method, body = {}) {
  let response;
  try {
    response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000)
    });
    const data = await response.json();
    if (!data.ok) throw new Error("Telegram rejected setup");
    return data.result;
  } catch { console.error(`Setup failed at ${method}; check token, connectivity and configuration. No secrets were printed.`); process.exit(1); }
}
const me = await api("getMe");
console.log(`Configuring @${me.username}`);
await api("setMyCommands", { commands: [
  { command: "start", description: "Open the menu" },
  { command: "search", description: "Find an anonymous partner" },
  { command: "next", description: "Move to another partner" },
  { command: "stop", description: "End the current chat or search" },
  { command: "cancel", description: "Cancel the current action" },
  { command: "myid", description: "Show your Telegram numeric ID" },
  { command: "admin", description: "Open the administrator panel" }
] });
await api("setChatMenuButton", { menu_button: { type: "commands" } });
await api("setWebhook", {
  url: new URL("/webhook", url).href,
  secret_token: WEBHOOK_SECRET,
  max_connections: 1,
  allowed_updates: ["message", "callback_query", "poll_answer", "my_chat_member"],
  drop_pending_updates: false
});
const info = await api("getWebhookInfo");
console.log(`Webhook configured: ${info.url}\nPending updates: ${info.pending_update_count}`);
if (info.last_error_message) console.log("Telegram reports a recent delivery error; inspect getWebhookInfo privately after deployment.");
