// A private-use character marks where a button belongs inside a sentence.
export const MARK = "\uE000";
export const at = data => `${MARK}${data}${MARK}`;
const ICONS = [
  [/^menu:anon$/, "💬"], [/^menu:personal$/, "🔗"], [/^menu:leaderboard$/, "🏆"], [/^menu:profile$/, "👤"],
  [/^menu:quiz$/, "📝"], [/^menu:donate$/, "🤝"], [/^menu:suggest$/, "✉️"], [/^menu:privacy$/, "🔒"], [/^menu:home$/, "🏠"],
  [/^admin:panel$/, "🛠️"], [/^admin:stats$/, "📊"], [/^admin:security$/, "🛡️"], [/^admin:ban$/, "🚫"], [/^admin:unban$/, "✅"],
  [/^admin:newquiz:/, "➕"], [/^admin:quizzes$/, "🗂️"], [/^admin:reports$/, "🚩"], [/^admin:backup$/, "💾"],
  [/^anon:search$/, "🔎"], [/^anon:filters$/, "⚙️"], [/^anon:photo$/, "🖼️"], [/^anon:photo:upload$/, "📤"], [/^anon:photo:clear$/, "🗑️"],
  [/^anon:next$/, "⏭️"], [/^anon:stop$/, "⏹️"], [/^anon:block$/, "🚫"], [/^anon:report$/, "🚩"],
  [/^(prompt:cancel|age:decline)$/, "✖️"], [/^age:accept$/, "✅"], [/^reg:region:skip$/, "⏭️"], [/^reg:hobbies:done$/, "✔️"],
  [/^personal:(sender_)?reply:/, "↩️"], [/^personal:request:/, "💬"], [/^personal:block:/, "🚫"], [/^personal:skip:/, "⏭️"],
  [/^personal:remove:/, "🗑️"], [/^personal:(sender_|session_)?report:|^report:after:/, "🚩"], [/^personal:end:/, "⏹️"],
  [/^personal:toggle$/, "🔁"], [/^personal:regen$/, "🔄"], [/^personal:open:/, "📂"],
  [/^personal:req_accept:/, "✅"], [/^personal:req_decline:/, "✖️"],
  [/^filter:gender$/, "👥"], [/^filter:age$/, "🎂"], [/^filter:hobby$/, "🎯"], [/^filter:reset$/, "♻️"]
];
const LABEL_ICONS = { Back: "⬅️", Previous: "⬅️", Next: "➡️", Inbox: "📥", Admin: "🛠️" };
const label = (text, data) => {
  const icon = ICONS.find(([pattern]) => pattern.test(data))?.[1] || LABEL_ICONS[text];
  return icon ? `${icon} ${text}` : text;
};
export const kb = (rows, extra = {}) => ({ inline_keyboard: rows.map(row => row.map(([text, callback_data]) => ({ text: label(text, callback_data), callback_data }))), ...extra });
export const escapeHtml = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
export const clean = (value, max = 60) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
export const CANCEL = kb([[["Cancel", "prompt:cancel"]]], { after: `Or ${at("prompt:cancel")} this step.` });
export const BACK = kb([[["Menu", "menu:home"]]], { after: `Return to the ${at("menu:home")}.` });
export function home(admin) {
  const rows = [
    [["Anonymous chat", "menu:anon"], ["Personal link", "menu:personal"]],
    [["Leaderboard", "menu:leaderboard"], ["Profile", "menu:profile"]],
    [["Quizzes", "menu:quiz"], ["Donate", "menu:donate"]],
    [["Feedback", "menu:suggest"], ["Privacy", "menu:privacy"]]
  ];
  if (admin) rows.push([["Admin panel", "admin:panel"]]);
  const after = `Start an ${at("menu:anon")} or share your ${at("menu:personal")}.
See the ${at("menu:leaderboard")} or your ${at("menu:profile")}.
Take part in ${at("menu:quiz")}, or ${at("menu:donate")} to support us.
Send us ${at("menu:suggest")}, or read about ${at("menu:privacy")}.` + (admin ? `\nOpen the ${at("admin:panel")}.` : "");
  return kb(rows, { after });
}
export const ANON = kb([[["Search", "anon:search"]], [["Filters", "anon:filters"], ["My photo", "anon:photo"]], [["Menu", "menu:home"]]], {
  after: `${at("anon:search")} for a partner, adjust ${at("anon:filters")}, manage ${at("anon:photo")}, or return to the ${at("menu:home")}.`
});
export const CHAT = kb([[["Next", "anon:next"], ["Stop", "anon:stop"]], [["Block", "anon:block"], ["Report", "anon:report"]]], {
  after: `You may go to the ${at("anon:next")} partner, ${at("anon:stop")}, ${at("anon:block")} or ${at("anon:report")}.`
});
export const personalControls = sid => kb([[["End chat", `personal:end:${sid}`], ["Report", `personal:session_report:${sid}`]]], {
  after: `When needed, ${at(`personal:end:${sid}`)} or ${at(`personal:session_report:${sid}`)}.`
});
export const threadControls = (id, owner = true) => owner
  ? kb([[["Reply", `personal:reply:${id}`], ["Start chat", `personal:request:${id}`]], [["Block", `personal:block:${id}`], ["Skip", `personal:skip:${id}`]], [["Remove chat", `personal:remove:${id}`], ["Report", `personal:report:${id}`]]])
  : kb([[["Reply", `personal:sender_reply:${id}`], ["Report", `personal:sender_report:${id}`]]]);
export const ADMIN = kb([[["Statistics", "admin:stats"], ["Security", "admin:security"]], [["Ban", "admin:ban"], ["Unban", "admin:unban"]], [["New button quiz", "admin:newquiz:custom"], ["New poll quiz", "admin:newquiz:poll"]], [["Manage quizzes", "admin:quizzes"], ["Recent reports", "admin:reports"]], [["Backup guidance", "admin:backup"], ["Menu", "menu:home"]]]);
export function filterControls(p) {
  return kb([[[`Gender: ${p.target_gender}`, "filter:gender"]], [[`Age: ${p.min_age}-${p.max_age}`, "filter:age"]], [[`Same hobby: ${p.same_hobby ? "ON" : "OFF"}`, "filter:hobby"]], [["Reset", "filter:reset"], ["Back", "menu:anon"]]]);
}
