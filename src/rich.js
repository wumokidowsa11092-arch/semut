// Turns a classic "text + inline keyboard" message into a Telegram rich message (Bot API 10.3),
// where buttons live inside the message body and can sit in the middle of a sentence.
// The classic payload stays the source of truth so it can be sent unchanged if Telegram refuses.
import { escapeHtml, MARK } from "./ui.js";

const button = (b, inline) => `<tg-button type="callback_data" data="${escapeHtml(b.callback_data)}"${inline ? ' style="link"' : ""}>${escapeHtml(b.text)}</tg-button>`;

export function toRich(method, payload) {
  if (!["sendMessage", "editMessageText"].includes(method)) return null;
  const markup = payload.reply_markup || {};
  const rows = markup.inline_keyboard || [];
  const byData = new Map(rows.flat().map(b => [b.callback_data, b]));
  const used = new Set();
  const source = [markup.rich ?? payload.text, markup.after].filter(Boolean).join("\n");
  const body = source.split("\n").filter(line => line.trim()).map(line => `<p>${line.replace(new RegExp(`${MARK}([^${MARK}]+)${MARK}`, "g"), (_, data) => {
    const found = byData.get(data);
    if (!found) return "";
    used.add(data);
    return button(found, true);
  })}</p>`).join("");
  // Buttons not mentioned in a sentence are shown as rows inside the same message.
  const rest = rows.map(row => row.filter(b => !used.has(b.callback_data))).filter(row => row.length)
    .map(row => `<tg-button-row>${row.map(b => button(b, false)).join("")}</tg-button-row>`).join("");
  const { text, parse_mode, link_preview_options, reply_markup, ...common } = payload;
  return { method: method === "sendMessage" ? "sendRichMessage" : method, payload: { ...common, rich_message: { html: body + rest } } };
}

export function toClassic(payload) {
  if (!payload.reply_markup) return payload;
  const { rich, after, ...reply_markup } = payload.reply_markup;
  return { ...payload, reply_markup };
}
