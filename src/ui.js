export const kb = rows => ({ inline_keyboard: rows.map(row => row.map(([text, callback_data]) => ({ text, callback_data }))) });
export const escapeHtml = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
export const clean = (value, max = 60) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
export const CANCEL = kb([[["Cancel / Batal", "prompt:cancel"]]]);
export const BACK = kb([[["Menu", "menu:home"]]]);
const labels = {
  id: ["Chat anonim", "Link pribadi", "Leaderboard", "Profil", "Kuis", "Donasi", "Pengaturan", "Saran", "Privasi"],
  en: ["Anonymous chat", "Personal link", "Leaderboard", "Profile", "Quiz", "Donate", "Settings", "Feedback", "Privacy"],
  hi: ["अनाम चैट", "निजी लिंक", "लीडरबोर्ड", "प्रोफ़ाइल", "क्विज़", "दान", "सेटिंग्स", "सुझाव", "गोपनीयता"]
};
export function home(admin, lang) {
  const x = labels[lang] || labels.id;
  const keys = ["anon", "personal", "leaderboard", "profile", "quiz", "donate", "settings", "suggest", "privacy"];
  const rows = [];
  for (let i = 0; i < 8; i += 2) rows.push([[x[i], `menu:${keys[i]}`], [x[i + 1], `menu:${keys[i + 1]}`]]);
  rows.push([[x[8], "menu:privacy"]]);
  if (admin) rows.push([["Admin panel", "admin:panel"]]);
  return kb(rows);
}
export const ANON = kb([[["Search / Cari", "anon:search"]], [["Filters", "anon:filters"], ["My photo", "anon:photo"]], [["Menu", "menu:home"]]]);
export const CHAT = kb([[["Next", "anon:next"], ["Stop", "anon:stop"]], [["Block", "anon:block"], ["Report", "anon:report"]]]);
export const personalControls = sid => kb([[["End chatting", `personal:end:${sid}`], ["Report", `personal:session_report:${sid}`]]]);
export const threadControls = (id, owner = true) => owner
  ? kb([[["Reply", `personal:reply:${id}`], ["Chatting", `personal:request:${id}`]], [["Block", `personal:block:${id}`], ["Skip", `personal:skip:${id}`]], [["Remove chat", `personal:remove:${id}`], ["Report", `personal:report:${id}`]]])
  : kb([[["Reply", `personal:sender_reply:${id}`], ["Report", `personal:sender_report:${id}`]]]);
export const ADMIN = kb([[["Statistics", "admin:stats"], ["Security", "admin:security"]], [["Ban", "admin:ban"], ["Unban", "admin:unban"]], [["New button quiz", "admin:newquiz:custom"], ["New poll quiz", "admin:newquiz:poll"]], [["Manage quizzes", "admin:quizzes"], ["Recent reports", "admin:reports"]], [["Backup guidance", "admin:backup"], ["Menu", "menu:home"]]]);
export function filterControls(p) {
  return kb([[[`Gender: ${p.target_gender}`, "filter:gender"]], [[`Age: ${p.min_age}-${p.max_age}`, "filter:age"]], [[`Same hobby: ${p.same_hobby ? "ON" : "OFF"}`, "filter:hobby"]], [["Reset", "filter:reset"], ["Back", "menu:anon"]]]);
}
export const langKeyboard = kb([[["Indonesia", "lang:id"], ["English", "lang:en"], ["हिन्दी", "lang:hi"]], [["Menu", "menu:home"]]]);
export function text(lang, id, en, hi) { return lang === "en" ? en : lang === "hi" ? (hi || en) : id; }
