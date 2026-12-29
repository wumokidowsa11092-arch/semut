export const kb = rows => ({ inline_keyboard: rows.map(row => row.map(([text, callback_data]) => ({ text, callback_data }))) });
export const escapeHtml = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
export const clean = (value, max = 60) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
export const CANCEL = kb([[["Cancel", "prompt:cancel"]]]);
export const BACK = kb([[["Menu", "menu:home"]]]);
export function home(admin) {
  const rows = [
    [["Anonymous chat", "menu:anon"], ["Personal link", "menu:personal"]],
    [["Leaderboard", "menu:leaderboard"], ["Profile", "menu:profile"]],
    [["Quizzes", "menu:quiz"], ["Donate", "menu:donate"]],
    [["Feedback", "menu:suggest"], ["Privacy", "menu:privacy"]]
  ];
  if (admin) rows.push([["Admin panel", "admin:panel"]]);
  return kb(rows);
}
export const ANON = kb([[["Search", "anon:search"]], [["Filters", "anon:filters"], ["My photo", "anon:photo"]], [["Menu", "menu:home"]]]);
export const CHAT = kb([[["Next", "anon:next"], ["Stop", "anon:stop"]], [["Block", "anon:block"], ["Report", "anon:report"]]]);
export const personalControls = sid => kb([[["End chat", `personal:end:${sid}`], ["Report", `personal:session_report:${sid}`]]]);
export const threadControls = (id, owner = true) => owner
  ? kb([[["Reply", `personal:reply:${id}`], ["Start chat", `personal:request:${id}`]], [["Block", `personal:block:${id}`], ["Skip", `personal:skip:${id}`]], [["Remove chat", `personal:remove:${id}`], ["Report", `personal:report:${id}`]]])
  : kb([[["Reply", `personal:sender_reply:${id}`], ["Report", `personal:sender_report:${id}`]]]);
export const ADMIN = kb([[["Statistics", "admin:stats"], ["Security", "admin:security"]], [["Ban", "admin:ban"], ["Unban", "admin:unban"]], [["New button quiz", "admin:newquiz:custom"], ["New poll quiz", "admin:newquiz:poll"]], [["Manage quizzes", "admin:quizzes"], ["Recent reports", "admin:reports"]], [["Backup guidance", "admin:backup"], ["Menu", "menu:home"]]]);
export function filterControls(p) {
  return kb([[[`Gender: ${p.target_gender}`, "filter:gender"]], [[`Age: ${p.min_age}-${p.max_age}`, "filter:age"]], [[`Same hobby: ${p.same_hobby ? "ON" : "OFF"}`, "filter:hobby"]], [["Reset", "filter:reset"], ["Back", "menu:anon"]]]);
}
