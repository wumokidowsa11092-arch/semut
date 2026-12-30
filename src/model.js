import { SCHEMA } from "./schema.js";
import { kb, escapeHtml as h, clean, CANCEL, BACK, ANON, CHAT, ADMIN, home, personalControls, threadControls, filterControls } from "./ui.js";

export const parseAdminIds = raw => String(raw || "").split(",").map(s => s.trim()).filter(s => /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s))).map(Number);
export const validId = id => Number.isSafeInteger(id) && id > 0;
// Personal link codes are kept short; raise LINK_LENGTH if the bot grows large.
const LINK_LENGTH = 7;
const LINK_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const randomCode = () => {
  let code = "";
  // Bytes of 248 and above are discarded so every character is equally likely.
  while (code.length < LINK_LENGTH) for (const byte of crypto.getRandomValues(new Uint8Array(16))) if (byte < 248 && code.length < LINK_LENGTH) code += LINK_CHARS[byte % 62];
  return code;
};
const defaultPrefs = { target_gender: "any", min_age: 18, max_age: 70, same_hobby: 0 };

// All methods are synchronous: invoke handle() inside a single storage.transactionSync.
// State changes, update deduplication, and outbound intent commit atomically.
const HOBBIES = ["music", "gaming", "movies", "sports", "reading", "travel", "cooking", "art", "technology", "anime"];
const AGE_GROUPS = [[18, 24], [25, 34], [35, 44], [45, 54], [55, 64], [65, 70]];
const BAN_REASONS = { spam: "Spam", harassment: "Harassment", inappropriate: "Inappropriate content", scam: "Scam or fraud" };
const rowsOf = (items, size) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));
const capital = x => x[0].toUpperCase() + x.slice(1);
const CANCEL_ROW = [["Cancel", "prompt:cancel"]];
const ageKeyboard = () => kb([...rowsOf(AGE_GROUPS.map(([a, b]) => [`${a}-${b}`, `reg:agegroup:${a}`]), 3), CANCEL_ROW]);
const hobbyKeyboard = picked => kb([...rowsOf(HOBBIES.map(x => [`${picked.includes(x) ? "✅ " : ""}${capital(x)}`, `reg:hobby:${x}`]), 2),
  [[picked.length ? `Done (${picked.length})` : "Skip", "reg:hobbies:done"]], CANCEL_ROW]);

export class BotModel {
  constructor(sql, env = {}, clock = Date.now) {
    this.sql = sql; this.env = env; this.clock = clock; this.admins = new Set(parseAdminIds(env.ADMIN_IDS));
    for (const statement of SCHEMA) sql.exec(statement);
  }
  rows(query, ...args) { return this.sql.exec(query, ...args).toArray(); }
  one(query, ...args) { return this.rows(query, ...args)[0] || null; }
  exec(query, ...args) { this.sql.exec(query, ...args); }
  now() { return this.clock(); }
  user(uid) { return this.one("SELECT * FROM users WHERE user_id=?", uid); }
  banned(uid) { return !!this.one("SELECT 1 FROM bans WHERE user_id=?", uid); }
  eligible(uid) { const u = this.user(uid); return !!u && u.age >= 18 && u.age <= 70 && !this.banned(uid); }
  send(uid, body, markup = BACK, meta = {}) {
    return this.effect("sendMessage", { chat_id: uid, text: body, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(markup ? { reply_markup: markup } : {}) }, meta);
  }
  effect(method, payload, meta = {}) {
    return this.one("INSERT INTO outbox(method,payload,meta,due_at,created_at) VALUES(?,?,?,?,?) RETURNING id", method, JSON.stringify(payload), JSON.stringify(meta), this.now(), this.now()).id;
  }
  event(type, uid = null) { this.exec("INSERT INTO security_events(event_type,user_id,created_at) VALUES(?,?,?)", type, uid, this.now()); }
  state(uid) { const row = this.one("SELECT * FROM states WHERE user_id=?", uid); return row ? { step: row.step, data: JSON.parse(row.data) } : null; }
  setState(uid, step, data = {}) { this.exec("INSERT INTO states VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET step=excluded.step,data=excluded.data,updated_at=excluded.updated_at", uid, step, JSON.stringify(data), this.now()); }
  clearState(uid) { this.exec("DELETE FROM states WHERE user_id=?", uid); }
  rate(bucket, limit, seconds) {
    const row = this.one("SELECT * FROM rates WHERE bucket=?", bucket);
    if (!row || row.until_at <= this.now()) {
      this.exec("INSERT INTO rates VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=1,until_at=excluded.until_at", bucket, this.now() + seconds * 1000); return true;
    }
    if (row.hits >= limit) return false;
    this.exec("UPDATE rates SET hits=hits+1 WHERE bucket=?", bucket); return true;
  }
  blocked(a, b) { return !!this.one("SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", a, b, b, a); }
  session(uid) { return this.one("SELECT s.* FROM active_members m JOIN sessions s ON s.id=m.session_id WHERE m.user_id=? AND s.ended_at IS NULL", uid); }
  partner(s, uid) { return s.user_a === uid ? s.user_b : s.user_a; }
  prefs(uid) { return this.one("SELECT * FROM preferences WHERE user_id=?", uid) || { ...defaultPrefs }; }
  touch(uid) {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const added = this.one("INSERT OR IGNORE INTO activity_days VALUES(?,?) RETURNING user_id", uid, day);
    this.exec("UPDATE users SET last_active=?,activity_score=activity_score+? WHERE user_id=?", this.now(), added ? 1 : 0, uid);
  }
  compatible(aid, bid) {
    if (aid === bid || !this.eligible(aid) || !this.eligible(bid) || this.blocked(aid, bid) || this.session(aid) || this.session(bid)) return false;
    const a = this.user(aid), b = this.user(bid);
    for (const [own, target] of [[a, b], [b, a]]) {
      const p = this.prefs(own.user_id);
      if (p.target_gender !== "any" && p.target_gender !== target.gender) return false;
      if (target.age < p.min_age || target.age > p.max_age) return false;
      if (p.same_hobby && !JSON.parse(own.hobbies).some(x => JSON.parse(target.hobbies).includes(x))) return false;
    }
    return true;
  }
  beginSession(a, b, kind, threadId = null) {
    if (!this.eligible(a) || !this.eligible(b) || this.blocked(a, b) || this.session(a) || this.session(b) || a === b) return null;
    const id = this.one("INSERT INTO sessions(user_a,user_b,kind,thread_id,created_at) VALUES(?,?,?,?,?) RETURNING id", a, b, kind, threadId, this.now()).id;
    for (const uid of [a, b]) {
      this.exec("INSERT INTO active_members VALUES(?,?)", uid, id);
      this.exec("DELETE FROM queue WHERE user_id=?", uid);
      this.clearState(uid);
      this.exec("UPDATE requests SET status='cancelled' WHERE status='pending' AND (owner_id=? OR sender_id=?)", uid, uid);
      this.send(uid, "🤝 Partner found. Be respectful; do not share personal information.", kind === "random" ? CHAT : personalControls(id));
    }
    if (threadId) this.exec("UPDATE threads SET status='active',updated_at=? WHERE id=?", this.now(), threadId);
    if (kind === "random") {
      for (const [owner, recipient] of [[a, b], [b, a]]) {
        const photo = this.user(owner)?.photo_file_id;
        if (photo) this.effect("sendPhoto", { chat_id: recipient, photo, caption: "Photo your partner chose to share." }, { guard: "photo", session: id, owner, recipient, file: photo });
      }
    }
    return id;
  }
  end(uid, reason = "Your partner has ended the conversation.") {
    this.exec("DELETE FROM queue WHERE user_id=?", uid);
    const s = this.session(uid);
    if (!s) return null;
    const other = this.partner(s, uid);
    this.exec("UPDATE sessions SET ended_at=? WHERE id=?", this.now(), s.id);
    this.exec("DELETE FROM active_members WHERE session_id=?", s.id);
    if (s.thread_id) this.exec("UPDATE threads SET status='ended',updated_at=? WHERE id=?", this.now(), s.thread_id);
    this.clearState(uid);
    // The other side must never be able to cancel a report by ending the chat first.
    const reporting = this.state(other)?.step === "report";
    if (!reporting) this.clearState(other);
    this.send(other, h(reason) + (reporting ? "\nYou can still send your screenshot to finish the report." : ""),
      reporting ? CANCEL : kb([[["Report that chat", `report:after:${s.id}`]], [["Menu", "menu:home"]]]));
    return other;
  }
  // A chat stays reportable by its members while active and for one hour after it ends.
  reportable(uid, sessionId) {
    const s = this.one("SELECT * FROM sessions WHERE id=?", sessionId);
    return s && [s.user_a, s.user_b].includes(uid) && (s.ended_at === null || this.now() - s.ended_at <= 3600000) ? s : null;
  }
  search(uid) {
    if (this.session(uid)) { this.send(uid, "Please end your active chat first.", this.session(uid).kind === "random" ? CHAT : personalControls(this.session(uid).id)); return; }
    this.clearState(uid);
    this.exec("DELETE FROM queue WHERE queued_at<? OR user_id=?", this.now() - 900000, uid);
    // Bound scans; one coordinator is intentionally aimed at small/medium bots.
    for (const candidate of this.rows("SELECT user_id FROM queue ORDER BY queued_at LIMIT 250")) {
      if (this.compatible(uid, candidate.user_id)) { this.beginSession(uid, candidate.user_id, "random"); return; }
    }
    this.exec("INSERT INTO queue VALUES(?,?)", uid, this.now());
    this.send(uid, "🔎 Looking for a partner. Press Stop to cancel. Your search expires after 15 minutes.", CHAT);
  }
  menu(uid) {
    const u = this.user(uid);
    this.send(uid, `👋 Hello, <b>${h(u?.nickname || "admin")}</b>. Please choose an option below.`, home(this.admins.has(uid)));
  }
  onboard(uid, token = null) {
    this.setState(uid, "register:consent", { token });
    this.send(uid, "👋 Welcome to Semut. No email or OTP is required. You must be between 18 and 70 years old to use this service. Your age is self-declared and is not independently verified. Please do not share personal information.", kb([[["I am 18 or older", "age:accept"]], [["Cancel", "age:decline"]]]));
  }
  newToken() {
    let code;
    do code = randomCode(); while (this.one("SELECT 1 FROM users WHERE personal_token=? UNION ALL SELECT 1 FROM link_aliases WHERE token=?", code, code));
    return code;
  }
  openLink(uid, token) {
    // link_aliases keeps previously shared long links working.
    const owner = this.one("SELECT * FROM users WHERE personal_enabled=1 AND (personal_token=? OR user_id=(SELECT user_id FROM link_aliases WHERE token=?))", token, token);
    if (!owner || owner.user_id === uid || !this.eligible(owner.user_id) || this.blocked(owner.user_id, uid)) { this.send(uid, "⚠️ This personal link is currently unavailable."); return; }
    if (!this.eligible(uid)) { this.onboard(uid, token); return; }
    if (this.session(uid)) { this.send(uid, "Please end your active chat before opening a personal link."); return; }
    this.exec("DELETE FROM queue WHERE user_id=?", uid);
    this.setState(uid, "personal:message", { owner: owner.user_id, token: owner.personal_token });
    this.send(uid, `Send a message to <b>${h(owner.nickname)}</b> (text only, up to 2,000 characters). Your nickname will be shown; your Telegram username will not.`, CANCEL);
  }
  usableThread(id, uid) {
    const t = this.one("SELECT * FROM threads WHERE id=?", id);
    return t && !t.removed && !["blocked", "skipped"].includes(t.status) && [t.owner_id, t.sender_id].includes(uid)
      && this.eligible(t.owner_id) && this.eligible(t.sender_id) && this.user(t.owner_id).personal_enabled && !this.blocked(t.owner_id, t.sender_id) ? t : null;
  }
  guard(meta) {
    if (!meta.guard) return true;
    if (meta.guard === "thread") return !!this.usableThread(meta.thread, meta.sender);
    const s = this.one("SELECT * FROM sessions WHERE id=? AND ended_at IS NULL", meta.session);
    if (!s || !this.eligible(s.user_a) || !this.eligible(s.user_b) || this.blocked(s.user_a, s.user_b)) return false;
    if (meta.guard === "photo") return this.user(meta.owner)?.photo_file_id === meta.file;
    return [s.user_a, s.user_b].includes(meta.sender) && this.partner(s, meta.sender) === meta.recipient;
  }
  copy(uid, recipient, message, meta, notice = null) {
    // Keep only Telegram message references, never the submitted message body.
    const success = [];
    if (notice) success.push({ uid: recipient, body: notice.body, markup: notice.markup });
    if (meta.confirm) success.push({ uid, body: "✅ Your message has been delivered.", markup: BACK });
    this.effect("copyMessage", { chat_id: recipient, from_chat_id: uid, message_id: message.message_id }, { ...meta, source: uid, success });
  }
  handle(update) {
    if (!validId(update.update_id + 1)) return false;
    if (this.one("SELECT 1 FROM updates WHERE update_id=?", update.update_id)) return false;
    this.exec("INSERT INTO updates VALUES(?,?)", update.update_id, this.now());
    if (update.my_chat_member) {
      const x = update.my_chat_member;
      if (x.chat?.type === "private" && ["kicked", "left"].includes(x.new_chat_member?.status)) {
        this.end(x.chat.id, "Your partner is no longer available."); this.clearState(x.chat.id);
      }
      return true;
    }
    if (update.poll_answer) { this.pollAnswer(update.poll_answer); return true; }
    const call = update.callback_query, message = update.message;
    const actor = call?.from || message?.from;
    const chat = call?.message?.chat || message?.chat;
    if (!actor || actor.is_bot || !validId(actor.id) || chat?.type !== "private" || chat.id !== actor.id) return true;
    const uid = actor.id;
    if (call) this.effect("answerCallbackQuery", { callback_query_id: call.id });
    if (!this.rate(`global:${uid}`, 20, 10)) { this.event("global_rate_limited", uid); return true; }
    if (this.banned(uid)) { this.send(uid, "⚠️ Your access has been restricted. Please contact the administrator."); return true; }
    if (this.user(uid)) this.touch(uid);
    this.tappedMessage = call?.message?.message_id;
    if (call) this.callback(uid, call.data || ""); else this.message(uid, message);
    return true;
  }
  message(uid, m) {
    const body = m.text?.trim() || "";
    if (body.startsWith("/")) {
      const [raw, ...args] = body.split(/\s+/), command = raw.split("@")[0].toLowerCase();
      if (command === "/myid") { this.send(uid, `Your Telegram numeric ID: <code>${uid}</code>`); return; }
      if (command === "/cancel") { this.clearState(uid); this.send(uid, "Cancelled. Active chats remain open; use /stop to end a chat."); return; }
      if (command === "/admin") { this.admin(uid, "admin:panel"); return; }
      if (command === "/start") {
        this.clearState(uid);
        if (args[0]?.startsWith("p_")) { this.openLink(uid, args[0].slice(2)); return; }
        if (!this.user(uid)) { this.onboard(uid); if (this.admins.has(uid)) this.send(uid, "Admin workspace is available before registration.", ADMIN); return; }
        this.menu(uid); return;
      }
      if (!this.eligible(uid)) { this.onboard(uid); return; }
      if (command === "/search") this.search(uid);
      else if (command === "/stop") { this.end(uid); this.clearState(uid); this.send(uid, "⏹️ Your chat or search has been stopped.", ANON); }
      else if (command === "/next") { if (this.session(uid)?.kind === "personal") { this.send(uid, "Please use /stop to end your personal chat first."); return; } this.end(uid, "Your partner has moved to another conversation."); this.search(uid); }
      else this.send(uid, "Unknown command. Available commands: /start, /search, /next, /stop, /cancel, /myid, and /admin.");
      return;
    }
    const state = this.state(uid);
    if (state?.step.startsWith("admin:")) { if (this.admins.has(uid)) this.adminInput(uid, m, state); else this.clearState(uid); return; }
    if (state?.step.startsWith("register:")) { this.registration(uid, m, state); return; }
    if (!this.eligible(uid)) { this.onboard(uid); return; }
    if (state) { this.input(uid, m, state); return; }
    const s = this.session(uid);
    if (!s) { this.send(uid, "To begin, open Anonymous chat and select Search.", ANON); return; }
    if (!this.rate(`relay:${uid}`, 8, 10)) { this.event("relay_rate_limited", uid); this.send(uid, "⏳ You are sending messages too quickly. Please try again in a few seconds."); return; }
    if (!this.supported(m)) { this.send(uid, "Please send text, a photo, video, voice message, audio, animation, sticker, or document. Contacts and locations are disabled to protect your identity."); return; }
    this.copy(uid, this.partner(s, uid), m, { guard: "session", session: s.id, sender: uid, recipient: this.partner(s, uid) });
  }
  supported(m) { return !m.contact && !m.location && !m.venue && !!(m.text || m.photo || m.video || m.voice || m.audio || m.animation || m.sticker || m.document || m.video_note); }
  registration(uid, m, state) {
    const v = m.text?.trim() || "", d = state.data;
    if (state.step === "register:consent") { this.send(uid, "Please confirm your age using the button above."); return; }
    if (state.step === "register:name") {
      const name = clean(v, 25);
      if (name.length < 2 || name.length > 24 || /@|https?:\/\//i.test(name)) { this.send(uid, "Please choose a nickname of 2-24 characters, without @ or links. It cannot be changed later.", CANCEL); return; }
      this.setState(uid, "register:gender", { ...d, nickname: name });
      this.send(uid, "Please select your gender: male, female, or other.", kb([[["Male", "reg:gender:male"], ["Female", "reg:gender:female"], ["Other", "reg:gender:other"]], [["Cancel", "prompt:cancel"]]])); return;
    }
    if (state.step === "register:gender") {
      const gender = v.toLowerCase();
      if (!["male", "female", "other"].includes(gender)) { this.send(uid, "Please enter male, female, or other.", CANCEL); return; }
      this.setState(uid, "register:age", { ...d, gender }); this.send(uid, "Please select your age group, or type your age (18-70). Your age is self-declared and not verified.", ageKeyboard()); return;
    }
    if (state.step === "register:age") {
      if (!/^\d{2}$/.test(v) || Number(v) < 18 || Number(v) > 70) { this.send(uid, "Registration is limited to users aged 18 to 70.", ageKeyboard()); return; }
      this.setState(uid, "register:region", { ...d, age: Number(v) }); this.send(uid, "Please type your city or region, or tap Skip. Do not enter a street address.", kb([[["Skip", "reg:region:skip"]], CANCEL_ROW])); return;
    }
    if (state.step === "register:region") {
      if (!v) { this.send(uid, "Please type a region, or tap Skip.", kb([[["Skip", "reg:region:skip"]], CANCEL_ROW])); return; }
      this.setState(uid, "register:hobbies", { ...d, region: /^(skip|-)$/i.test(v) ? "" : clean(v, 60) }); this.send(uid, "Tap your hobbies, then tap Done. You may also type other hobbies, separated by commas.", hobbyKeyboard([])); return;
    }
    if (state.step === "register:hobbies") {
      if (!v) { this.send(uid, "Please tap your hobbies or type them.", hobbyKeyboard(d.picked || [])); return; }
      const typed = /^(skip|-)$/i.test(v) ? [] : v.split(",").map(x => clean(x.toLowerCase(), 30)).filter(Boolean);
      const hobbies = [...new Set([...(d.picked || []), ...typed])].slice(0, 10);
      // INSERT OR IGNORE makes nickname immutable, even if an old registration button is replayed.
      this.exec("INSERT OR IGNORE INTO users(user_id,nickname,gender,age,region,hobbies,language,created_at,last_active) VALUES(?,?,?,?,?,?,?,?,?)", uid, d.nickname, d.gender, d.age, d.region, JSON.stringify(hobbies), "en", this.now(), this.now());
      this.exec("INSERT OR IGNORE INTO preferences(user_id) VALUES(?)", uid);
      this.clearState(uid); this.event("registration_completed", uid);
      this.send(uid, "✅ Your registration is complete.");
      if (d.token) this.openLink(uid, d.token); else this.menu(uid);
    }
  }
  registrationButton(uid, data) {
    const s = this.state(uid);
    const [, kind, value] = data.split(":");
    const stale = () => this.send(uid, "This button is no longer available. Please use /start.");
    if (kind === "agegroup" && s?.step === "register:age") {
      const group = AGE_GROUPS.find(([low]) => String(low) === value);
      if (!group) return stale();
      const ages = Array.from({ length: group[1] - group[0] + 1 }, (_, i) => String(group[0] + i));
      this.send(uid, "Please select your age.", kb([...rowsOf(ages.map(a => [a, `reg:age:${a}`]), 5), CANCEL_ROW]));
    } else if (kind === "age" && s?.step === "register:age") this.registration(uid, { text: value }, s);
    else if (kind === "region" && s?.step === "register:region") this.registration(uid, { text: "skip" }, s);
    else if (kind === "hobby" && s?.step === "register:hobbies" && HOBBIES.includes(value)) {
      const before = s.data.picked || [];
      const picked = before.includes(value) ? before.filter(x => x !== value) : [...before, value];
      this.setState(uid, s.step, { ...s.data, picked });
      // Update the tick marks in place instead of sending a new message for every tap.
      this.effect("editMessageReplyMarkup", { chat_id: uid, message_id: this.tappedMessage, reply_markup: hobbyKeyboard(picked) });
    } else if (kind === "hobbies" && s?.step === "register:hobbies") this.registration(uid, { text: "skip" }, s);
    else stale();
  }
  callback(uid, data) {
    if (data.length > 64) return;
    if (data.startsWith("admin:")) { this.admin(uid, data); return; }
    if (data === "prompt:cancel" || data === "report:cancel" || data === "anon:report_cancel" || data === "personal:reply_cancel") { this.clearState(uid); this.send(uid, "⏹️ The action has been cancelled."); return; }
    if (data === "age:decline") { this.clearState(uid); this.send(uid, "⏹️ Registration has been cancelled."); return; }
    if (data === "age:accept") {
      if (this.user(uid)) { this.menu(uid); return; }
      const s = this.state(uid);
      if (s?.step !== "register:consent") { this.onboard(uid); return; }
      this.setState(uid, "register:name", s.data); this.send(uid, "Please choose a nickname of 2-24 characters. It cannot be changed later.", CANCEL); return;
    }
    if (data.startsWith("reg:gender:")) {
      const s = this.state(uid);
      if (s?.step === "register:gender") this.registration(uid, { text: data.slice(11) }, s); return;
    }
    if (data.startsWith("reg:")) { this.registrationButton(uid, data); return; }
    if (!this.eligible(uid)) { this.onboard(uid); return; }
    if (data === "menu:home") { this.clearState(uid); this.menu(uid); return; }
    if (data === "menu:anon") { this.clearState(uid); this.send(uid, "💬 Anonymous chat. For your safety, please do not share personal information.", ANON); return; }
    if (data === "anon:search") { this.search(uid); return; }
    if (data === "anon:stop") { this.end(uid); this.clearState(uid); this.send(uid, "⏹️ Your chat or search has been stopped.", ANON); return; }
    if (data === "anon:next") { if (this.session(uid)?.kind === "personal") { this.send(uid, "Please end your personal chat first."); return; } this.end(uid, "Your partner has moved to another conversation."); this.search(uid); return; }
    if (data === "anon:block") {
      const s = this.session(uid);
      if (!s) { this.send(uid, "You do not have an active partner."); return; }
      this.block(uid, this.partner(s, uid)); this.send(uid, "🚫 Your partner has been blocked. You will not be matched with them again.", ANON); return;
    }
    if (data === "anon:report") {
      const s = this.session(uid);
      if (!s || s.kind !== "random") { this.send(uid, "You do not have an active anonymous chat."); return; }
      this.send(uid, "Please select a reason, then upload a screenshot as evidence.", kb([[["Spam", "report:spam"], ["Harassment", "report:harassment"]], [["Inappropriate", "report:inappropriate"], ["Other", "report:other"]], [["Cancel", "prompt:cancel"]]])); return;
    }
    if (/^report:(spam|harassment|inappropriate|other)$/.test(data)) {
      const s = this.session(uid);
      if (s?.kind === "random") this.reportPrompt(uid, this.partner(s, uid), "random", data.split(":")[1], { session: s.id }); return;
    }
    const past = /^report:(after|past_(spam|harassment|inappropriate|other)):([1-9]\d{0,14})$/.exec(data);
    if (past) {
      const s = this.reportable(uid, Number(past[3]));
      if (!s) { this.send(uid, "This chat can no longer be reported."); return; }
      if (this.session(uid)) { this.send(uid, "Please end your active chat before reporting an earlier one."); return; }
      if (past[1] === "after") {
        const button = (label, reason) => [label, `report:past_${reason}:${s.id}`];
        this.send(uid, "Please select a reason, then upload a screenshot as evidence.", kb([[button("Spam", "spam"), button("Harassment", "harassment")], [button("Inappropriate", "inappropriate"), button("Other", "other")], [["Cancel", "prompt:cancel"]]])); return;
      }
      this.reportPrompt(uid, this.partner(s, uid), s.kind, past[2], { session: s.id }); return;
    }
    if (data.startsWith("filter:") || data === "anon:filters") { this.filter(uid, data); return; }
    if (data.startsWith("anon:photo")) {
      if (data === "anon:photo:upload") {
        if (this.session(uid)) { this.send(uid, "Please end your chat before changing your shared photo."); return; }
        this.setState(uid, "photo"); this.send(uid, "Upload an optional photo to share with future chat partners. It will not appear as a public profile photo.", CANCEL);
      } else if (data === "anon:photo:clear") { this.exec("UPDATE users SET photo_file_id=NULL WHERE user_id=?", uid); this.send(uid, "Photo sharing has been disabled. Photos already delivered will not be deleted."); }
      else this.send(uid, this.user(uid).photo_file_id ? "Photo sharing is enabled." : "Photo sharing is disabled (default).", kb([[["Upload / replace", "anon:photo:upload"], ["Disable sharing", "anon:photo:clear"]], [["Back", "menu:anon"]]]));
      return;
    }
    if (data === "menu:personal" || data.startsWith("personal:")) { this.personal(uid, data); return; }
    if (data === "menu:profile") {
      const u = this.user(uid);
      this.send(uid, `👤 <b>Your profile</b>\nNickname: ${h(u.nickname)}\nGender: ${h(capital(u.gender))}\nSelf-declared age: ${u.age}\nRegion: ${h(u.region || "-")}\nHobbies: ${h(JSON.parse(u.hobbies).join(", ") || "-")}\n\nYour nickname cannot be changed. No email address is collected.`); return;
    }
    if (data === "menu:leaderboard") {
      const rows = this.rows("SELECT nickname,activity_score FROM users WHERE user_id NOT IN (SELECT user_id FROM bans) ORDER BY activity_score DESC,last_active DESC LIMIT 10");
      this.send(uid, "🏆 <b>Activity leaderboard</b>\n\n" + (rows.map((u, i) => `${i + 1}. ${h(u.nickname)} - ${u.activity_score} active days`).join("\n") || "No activity has been recorded yet.")); return;
    }
    if (data === "menu:donate") { this.send(uid, `🤝 <b>Support Semut</b>\n\n${h(this.env.DONATE_TEXT || "Contact the administrator.")}`); return; }
    if (data === "menu:privacy") {
      this.send(uid, "🔒 <b>Privacy</b>\nNo email address or OTP is collected. Chat and inbox messages are not stored as transcripts; only delivery references are kept temporarily. Telegram still processes your messages. The operator can access user IDs, profiles, quiz answers, and report evidence. Your nickname is shown through your personal link. Message content and media may identify you, so anonymity cannot be guaranteed. Reports require a screenshot, which is not independently verified. You may use Block, Report, or Stop at any time."); return;
    }
    if (data === "menu:suggest") { if (!this.promptAllowed(uid)) return; this.setState(uid, "feedback"); this.send(uid, "Please send your feedback (3-1,500 characters). It will be shared with the administrators along with your numeric ID.", CANCEL); return; }
    if (data === "menu:quiz" || data.startsWith("quiz:")) { this.quiz(uid, data); return; }
    this.send(uid, "This button is no longer available. Please use /start.");
  }
  promptAllowed(uid) {
    if (this.session(uid)) { this.send(uid, "Please end your active chat before starting another action."); return false; }
    this.exec("DELETE FROM queue WHERE user_id=?", uid); this.clearState(uid); return true;
  }
  filter(uid, data) {
    if (this.session(uid)) { this.send(uid, "Please end your chat before changing filters."); return; }
    const p = this.prefs(uid);
    if (data === "filter:gender") { this.send(uid, "Please select your preferred partner gender.", kb([[["Any", "filter:setgender:any"], ["Male", "filter:setgender:male"]], [["Female", "filter:setgender:female"], ["Other", "filter:setgender:other"]]])); return; }
    if (data === "filter:age") { this.send(uid, "Please select your preferred partner age range.", kb([[["18-24", "filter:setage:18:24"], ["25-34", "filter:setage:25:34"]], [["35-49", "filter:setage:35:49"], ["50-70", "filter:setage:50:70"]], [["18-70", "filter:setage:18:70"]]])); return; }
    if (/^filter:setgender:(any|male|female|other)$/.test(data)) p.target_gender = data.split(":")[2];
    else if (/^filter:setage:\d{2}:\d{2}$/.test(data)) {
      const [, , low, high] = data.split(":");
      if (+low < 18 || +high > 70 || +low > +high) { this.send(uid, "That age filter is not valid."); return; }
      p.min_age = +low; p.max_age = +high;
    } else if (data === "filter:hobby") p.same_hobby = p.same_hobby ? 0 : 1;
    else if (data === "filter:reset") Object.assign(p, defaultPrefs);
    else if (!["anon:filters", "filter:gender", "filter:age"].includes(data)) { this.send(uid, "That filter is not valid."); return; }
    this.exec("INSERT INTO preferences VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET target_gender=excluded.target_gender,min_age=excluded.min_age,max_age=excluded.max_age,same_hobby=excluded.same_hobby", uid, p.target_gender, p.min_age, p.max_age, p.same_hobby);
    this.send(uid, "Matches require both users' filters to agree. Changes apply to future matches.", filterControls(p));
  }
  block(uid, target) {
    this.exec("INSERT OR IGNORE INTO blocks VALUES(?,?,?)", uid, target, this.now());
    this.exec("UPDATE threads SET status='blocked',updated_at=? WHERE (owner_id=? AND sender_id=?) OR (owner_id=? AND sender_id=?)", this.now(), uid, target, target, uid);
    this.exec("UPDATE requests SET status='cancelled' WHERE status='pending' AND ((owner_id=? AND sender_id=?) OR (owner_id=? AND sender_id=?))", uid, target, target, uid);
    const s = this.session(uid); if (s && this.partner(s, uid) === target) this.end(uid, "The conversation has ended.");
    this.event("user_blocked", uid);
  }
  personal(uid, data) {
    if (data === "menu:personal") {
      let u = this.user(uid);
      if (!u.personal_token || u.personal_token.length > LINK_LENGTH) {
        if (u.personal_token) this.exec("INSERT OR IGNORE INTO link_aliases VALUES(?,?)", u.personal_token, uid);
        this.exec("UPDATE users SET personal_token=? WHERE user_id=?", this.newToken(), uid); u = this.user(uid);
      }
      // Bot username is fetched during delivery, never a required deployment variable.
      this.effect("sendMessage", { chat_id: uid, text: "", parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: kb([[[u.personal_enabled ? "Disable link" : "Enable link", "personal:toggle"]], [["Regenerate (max 2)", "personal:regen"], ["Inbox", "personal:history:0"]], [["Menu", "menu:home"]]]) }, { personalLink: u.personal_token, enabled: !!u.personal_enabled }); return;
    }
    if (data === "personal:toggle") {
      const u = this.user(uid), enabled = u.personal_enabled ? 0 : 1;
      this.exec("UPDATE users SET personal_enabled=? WHERE user_id=?", enabled, uid);
      if (!enabled) {
        this.exec("UPDATE requests SET status='cancelled' WHERE owner_id=? AND status='pending'", uid);
        const s = this.session(uid); if (s?.kind === "personal" && s.user_a === uid) this.end(uid, "The link owner has disabled their link.");
      }
      this.event("link_toggled", uid); this.send(uid, enabled ? "✅ Your link has been enabled." : "Your link has been disabled. Incoming messages and pending requests have been stopped."); return;
    }
    if (data === "personal:regen") {
      const u = this.user(uid);
      if (u.personal_regens >= 2) { this.send(uid, "You have already used both link regenerations."); return; }
      this.exec("DELETE FROM link_aliases WHERE user_id=?", uid);
      this.exec("UPDATE users SET personal_token=?,personal_regens=personal_regens+1 WHERE user_id=?", this.newToken(), uid);
      this.event("link_regenerated", uid); this.personal(uid, "menu:personal"); return;
    }
    if (data.startsWith("personal:history")) {
      const raw = data.split(":")[2], requested = raw && /^\d{1,6}$/.test(raw) ? Number(raw) : 0;
      const total = this.one("SELECT COUNT(*) n FROM threads WHERE owner_id=? AND removed=0", uid).n;
      const pages = Math.max(1, Math.ceil(total / 6)), page = Math.min(requested, pages - 1);
      const rows = this.rows("SELECT t.*,u.nickname FROM threads t JOIN users u ON u.user_id=t.sender_id WHERE t.owner_id=? AND t.removed=0 ORDER BY t.updated_at DESC LIMIT 6 OFFSET ?", uid, page * 6);
      this.send(uid, `📥 <b>Inbox ${page + 1}/${pages}</b>\n\n` + (rows.map(t => `#${t.id}: ${h(t.nickname)} - ${h(capital(t.status))}`).join("\n") || "Your inbox is currently empty."), kb([
        ...rows.map(t => [[`Open ${clean(t.nickname, 20)} #${t.id}`, `personal:open:${t.id}`]]),
        ...(page > 0 ? [[["Previous", `personal:history:${page - 1}`]]] : []),
        ...(page + 1 < pages ? [[["Next", `personal:history:${page + 1}`]]] : []), [["Menu", "menu:home"]]
      ])); return;
    }
    const match = /^personal:([a-z_]+):([1-9]\d{0,14})$/.exec(data);
    if (!match) { this.send(uid, "This button is no longer valid."); return; }
    const action = match[1], id = Number(match[2]);
    if (!Number.isSafeInteger(id)) return;
    if (action === "end" || action === "session_report") {
      const s = this.session(uid);
      if (!s || s.kind !== "personal" || s.id !== id) { this.send(uid, "That chat is no longer active."); return; }
      if (action === "end") { this.end(uid); this.send(uid, "⏹️ Your personal chat has ended. Your Telegram message history has not been deleted."); }
      else this.reportPrompt(uid, this.partner(s, uid), "personal", "Personal chat session", { session: s.id });
      return;
    }
    if (action === "req_accept" || action === "req_decline") { this.decide(uid, id, action === "req_accept"); return; }
    const t = this.one("SELECT * FROM threads WHERE id=?", id);
    const ownerAction = ["open", "reply", "request", "block", "skip", "remove", "report"].includes(action);
    if (!t || ![t.owner_id, t.sender_id].includes(uid) || (ownerAction ? uid !== t.owner_id : uid !== t.sender_id)) { this.send(uid, "You do not have access to this conversation."); return; }
    // Reporting comes before the availability checks: removing, blocking or disabling must not stop it.
    if (action === "report" || action === "sender_report") { this.reportPrompt(uid, uid === t.owner_id ? t.sender_id : t.owner_id, "personal", "Personal inbox message", { thread: id }); return; }
    if (t.removed) { this.send(uid, "This conversation has been removed."); return; }
    if (action === "open") { this.send(uid, `Conversation #${id} with <b>${h(this.user(t.sender_id)?.nickname)}</b> - ${h(capital(t.status))}. Message contents are not stored.`, threadControls(id)); return; }
    if (action === "block") { this.block(uid, t.sender_id); this.send(uid, "🚫 The sender has been blocked."); return; }
    if (action === "skip" || action === "remove") {
      const s = this.session(uid); if (s?.thread_id === id) this.end(uid, "The link owner has closed this conversation.");
      this.exec("UPDATE requests SET status='cancelled' WHERE thread_id=? AND status='pending'", id);
      this.exec("UPDATE threads SET status=?,removed=?,updated_at=? WHERE id=?", action === "skip" ? "skipped" : "ended", action === "remove" ? 1 : 0, this.now(), id);
      this.send(uid, action === "remove" ? "The conversation has been removed from your inbox. Your link remains active, and delivered messages are not deleted." : "The conversation has been skipped. Pending requests have been cancelled."); return;
    }
    if (!this.usableThread(id, uid)) { this.send(uid, "This conversation is unavailable."); return; }
    if (action === "reply" || action === "sender_reply") {
      if (!this.promptAllowed(uid)) return;
      this.setState(uid, "personal:reply", { thread: id }); this.send(uid, "Please send your reply (text or supported media). It will be delivered to this conversation only.", CANCEL); return;
    }
    if (action === "request") {
      if (!this.rate(`request:${uid}:${t.sender_id}`, 3, 3600)) { this.send(uid, "⏳ Too many requests. Please try again later."); return; }
      if (this.session(uid) || this.session(t.sender_id)) { this.send(uid, "One of you is already in an active chat."); return; }
      if (this.one("SELECT 1 FROM requests WHERE thread_id=? AND status='pending' AND expires_at>?", id, this.now())) { this.send(uid, "A chat request is already pending."); return; }
      const rid = this.one("INSERT INTO requests(thread_id,owner_id,sender_id,expires_at) VALUES(?,?,?,?) RETURNING id", id, uid, t.sender_id, this.now() + 300000).id;
      this.send(t.sender_id, `<b>${h(this.user(uid).nickname)}</b> has invited you to chat. The request expires in 5 minutes. Telegram usernames remain private.`, kb([[["Accept", `personal:req_accept:${rid}`], ["Decline", `personal:req_decline:${rid}`]]]), { guard: "thread", thread: id, sender: uid });
      this.send(uid, "✅ Your invitation has been sent. The chat will begin once it is accepted."); return;
    }
    this.send(uid, "This action is no longer available.");
  }
  decide(uid, id, accept) {
    const r = this.one("SELECT * FROM requests WHERE id=?", id);
    if (!r || r.sender_id !== uid || r.status !== "pending") { this.send(uid, "This request is not available to you."); return; }
    if (r.expires_at <= this.now()) { this.exec("UPDATE requests SET status='expired' WHERE id=?", id); this.send(uid, "This request has expired."); return; }
    if (!this.usableThread(r.thread_id, uid)) { this.exec("UPDATE requests SET status='cancelled' WHERE id=?", id); this.send(uid, "This conversation is unavailable."); return; }
    if (!accept) { this.exec("UPDATE requests SET status='declined' WHERE id=?", id); this.send(r.owner_id, "Your chat request was declined."); this.send(uid, "You have declined the request."); return; }
    if (this.session(uid) || this.session(r.owner_id)) { this.send(uid, "One of you is already in an active chat. Please end it first."); return; }
    // The owner's explicit request and the recipient's acceptance constitute both sides' consent.
    this.exec("UPDATE requests SET status='accepted' WHERE id=?", id);
    this.beginSession(r.owner_id, uid, "personal", r.thread_id);
  }
  reportPrompt(uid, target, kind, reason, context) {
    if (this.admins.size === 0) { this.send(uid, "Moderation is not currently configured. Please contact the operator."); return; }
    this.exec("DELETE FROM queue WHERE user_id=?", uid);
    this.setState(uid, "report", { target, kind, reason, ...context });
    this.send(uid, "Please upload a screenshot as a photo or image file. The image and your numeric ID will be sent to the administrators, who cannot independently verify its authenticity.", CANCEL);
  }
  input(uid, m, state) {
    const { step, data: d } = state, v = m.text?.trim() || "";
    if (step === "photo") {
      if (!m.photo?.length) { this.send(uid, "Please send a photo, not text or a document.", CANCEL); return; }
      this.exec("UPDATE users SET photo_file_id=? WHERE user_id=?", m.photo.at(-1).file_id, uid); this.clearState(uid); this.send(uid, "✅ Your photo has been saved. It will be shared with future chat partners until you disable it."); return;
    }
    if (step === "feedback") {
      if (v.length < 3 || v.length > 1500) { this.send(uid, "Feedback must be between 3 and 1,500 characters.", CANCEL); return; }
      if (!this.rate(`feedback:${uid}`, 3, 3600)) { this.send(uid, "⏳ You have reached the feedback limit. Please try again later."); return; }
      // Copy by reference; do not retain feedback message text in SQLite.
      for (const admin of this.admins) this.copy(uid, admin, m, {}, { body: `Feedback from user <code>${uid}</code>`, markup: ADMIN });
      this.clearState(uid); this.send(uid, "✅ Thank you. Your feedback has been sent to the administrators."); return;
    }
    if (step === "personal:message") {
      const owner = this.user(d.owner);
      if (!owner || !owner.personal_enabled || owner.personal_token !== d.token || !this.eligible(d.owner) || this.blocked(uid, d.owner) || this.session(uid)) { this.clearState(uid); this.send(uid, "⚠️ This link is no longer available."); return; }
      if (!v || v.length > 2000) { this.send(uid, "Please send a text message of 1 to 2,000 characters.", CANCEL); return; }
      if (!this.rate(`personal:${uid}`, 3, 60) || !this.rate(`target:${d.owner}:${uid}`, 5, 3600)) { this.send(uid, "⏳ You have reached the message limit. Please try again later."); return; }
      let t = this.one("SELECT * FROM threads WHERE owner_id=? AND sender_id=?", d.owner, uid);
      if (t?.status === "blocked") { this.clearState(uid); this.send(uid, "This conversation is unavailable."); return; }
      if (t) this.exec("UPDATE threads SET removed=0,status=CASE WHEN status='active' THEN status ELSE 'inbox' END,updated_at=? WHERE id=?", this.now(), t.id);
      else t = this.one("INSERT INTO threads(owner_id,sender_id,updated_at) VALUES(?,?,?) RETURNING *", d.owner, uid, this.now());
      this.copy(uid, d.owner, m, { guard: "thread", thread: t.id, sender: uid, confirm: true }, { body: `Message from <b>${h(this.user(uid).nickname)}</b>`, markup: threadControls(t.id) });
      this.clearState(uid); return;
    }
    if (step === "personal:reply") {
      const t = this.usableThread(d.thread, uid);
      if (!t || this.session(uid)) { this.clearState(uid); this.send(uid, "This conversation is unavailable, or you are already in a chat."); return; }
      if (!this.supported(m)) { this.send(uid, "Please send text or supported media. Contacts and locations cannot be forwarded.", CANCEL); return; }
      if (!this.rate(`reply:${uid}`, 6, 60) || !this.rate(`replypair:${t.id}`, 12, 3600)) { this.send(uid, "⏳ You have reached the reply limit. Please try again later."); return; }
      const recipient = uid === t.owner_id ? t.sender_id : t.owner_id;
      this.copy(uid, recipient, m, { guard: "thread", thread: t.id, sender: uid, confirm: true }, { body: `New reply from <b>${h(this.user(uid).nickname)}</b>`, markup: threadControls(t.id, recipient === t.owner_id) });
      this.exec("UPDATE threads SET updated_at=? WHERE id=?", this.now(), t.id); this.clearState(uid); return;
    }
    if (step === "report") {
      const evidence = m.photo?.at(-1)?.file_id || (m.document?.mime_type?.startsWith("image/") ? m.document.file_id : null);
      if (!evidence) { this.send(uid, "Please upload a photo or image file as evidence.", CANCEL); return; }
      const current = this.session(uid);
      const thread = d.thread && this.one("SELECT * FROM threads WHERE id=?", d.thread);
      if (d.session && (!this.reportable(uid, d.session) || current && current.id !== d.session) || d.thread && ![thread?.owner_id, thread?.sender_id].includes(uid)) { this.clearState(uid); this.send(uid, "This report has expired. Please start a new one."); return; }
      if (!this.rate(`report:${uid}`, 5, 3600)) { this.clearState(uid); this.send(uid, "⏳ You have reached the report limit. Please try again later."); return; }
      const id = this.one("INSERT INTO reports(reporter_id,reported_id,kind,reason,evidence_file_id,evidence_kind,created_at) VALUES(?,?,?,?,?,?,?) RETURNING id", uid, d.target, d.kind, d.reason, evidence, m.photo ? "photo" : "document", this.now()).id;
      if (this.session(uid) && this.partner(this.session(uid), uid) === d.target) this.end(uid, "The chat ended after a report was submitted.");
      for (const admin of this.admins) {
        this.effect(m.photo ? "sendPhoto" : "sendDocument", { chat_id: admin, [m.photo ? "photo" : "document"]: evidence, caption: `Report #${id}\nReporter ID: ${uid}\nReported ID: ${d.target}\nType: ${d.kind}\nReason: ${capital(d.reason)}` });
      }
      this.event("report_submitted", uid); this.clearState(uid); this.send(uid, `✅ Report #${id} has been submitted to the administrators. Thank you.`); return;
    }
    this.clearState(uid); this.send(uid, "This action has expired. Please use /start.");
  }
  admin(uid, data) {
    if (!this.admins.has(uid)) { this.send(uid, "⚠️ Access denied. This area is restricted to administrators."); return; }
    if (data === "admin:panel" || data === "admin:moderation") { this.clearState(uid); this.send(uid, "🛠️ <b>Admin panel</b>\nPlease choose an option below.", ADMIN); return; }
    if (data === "admin:stats") {
      const stats = [["users", "Registered users"], ["queue", "Waiting in queue"], ["reports", "Reports"], ["quizzes", "Quizzes"], ["bans", "Restricted users"], ["outbox", "Pending deliveries"]].map(([table, name]) => `${name}: ${this.one(`SELECT COUNT(*) n FROM ${table}`).n}`);
      this.send(uid, `📊 <b>Bot statistics</b>\n${stats.join("\n")}\nActive chats: ${this.one("SELECT COUNT(*) n FROM sessions WHERE ended_at IS NULL").n}`, ADMIN); return;
    }
    if (data === "admin:security") {
      const rows = this.rows("SELECT event_type,COUNT(*) n FROM security_events WHERE created_at>? GROUP BY event_type ORDER BY n DESC LIMIT 20", this.now() - 86400000);
      this.send(uid, "🛡️ <b>Security events (24h)</b>\n" + (rows.map(x => `${h(x.event_type)}: ${x.n}`).join("\n") || "No events recorded."), ADMIN); return;
    }
    if (data === "admin:reports") {
      const rows = this.rows("SELECT * FROM reports ORDER BY id DESC LIMIT 10");
      this.send(uid, "🚩 <b>Recent reports</b>\n" + (rows.map(r => `#${r.id}: ${r.reporter_id} reported ${r.reported_id} (${h(r.reason)})`).join("\n") || "No reports received."), ADMIN);
      for (const r of rows.slice(0, 3)) this.effect(r.evidence_kind === "photo" ? "sendPhoto" : "sendDocument", { chat_id: uid, [r.evidence_kind === "photo" ? "photo" : "document"]: r.evidence_file_id, caption: `Evidence for report #${r.id}` });
      return;
    }
    if (data === "admin:backup") { this.send(uid, "💾 <b>Backup guidance</b>\nThe database is protected by Cloudflare point-in-time recovery. Please refer to the backup section of the README. This option does not create a separate copy or send any data through Telegram.", ADMIN); return; }
    const pick = /^admin:(correct|reason):([a-z0-9]{1,13})$/.exec(data);
    if (pick) {
      const state = this.state(uid), expected = pick[1] === "correct" ? "admin:quiz_correct" : "admin:ban_reason";
      const value = pick[1] === "correct" ? pick[2] : Object.hasOwn(BAN_REASONS, pick[2]) && BAN_REASONS[pick[2]];
      if (state?.step !== expected || !value) { this.send(uid, "This button is no longer available.", ADMIN); return; }
      this.adminInput(uid, { text: value }, state); return;
    }
    if (data === "admin:ban" || data === "admin:unban") {
      if (!this.promptAllowed(uid)) return;
      this.setState(uid, data, {}); this.send(uid, "Please send the user's numeric Telegram ID.", CANCEL); return;
    }
    if (/^admin:newquiz:(poll|custom)$/.test(data)) {
      if (!this.promptAllowed(uid)) return;
      this.setState(uid, "admin:quiz_question", { mode: data.split(":")[2] }); this.send(uid, "Please send a quiz question (5-250 characters).", CANCEL); return;
    }
    if (data === "admin:quizzes") {
      const qs = this.rows("SELECT * FROM quizzes ORDER BY id DESC LIMIT 30");
      this.send(uid, "Select a quiz to enable or disable it.", kb([...qs.map(q => [[`${q.active ? "ON" : "OFF"}: ${clean(q.question, 30)}`, `admin:togglequiz:${q.id}`]]), [["Admin", "admin:panel"]]])); return;
    }
    if (/^admin:togglequiz:[1-9]\d{0,10}$/.test(data)) { this.exec("UPDATE quizzes SET active=1-active WHERE id=?", Number(data.split(":")[2])); this.admin(uid, "admin:quizzes"); return; }
    this.send(uid, "That administrator action is unavailable.", ADMIN);
  }
  adminInput(uid, m, state) {
    if (!this.admins.has(uid)) { this.clearState(uid); return; }
    const v = m.text?.trim() || "", d = state.data;
    if (state.step === "admin:ban" || state.step === "admin:unban") {
      if (!/^[1-9]\d{0,15}$/.test(v) || !validId(Number(v))) { this.send(uid, "Please send a valid numeric user ID.", CANCEL); return; }
      const target = Number(v);
      if (!this.user(target)) { this.send(uid, "This user is not registered.", CANCEL); return; }
      if (this.admins.has(target)) { this.send(uid, "Administrators cannot be banned.", CANCEL); return; }
      if (state.step === "admin:unban") { this.exec("DELETE FROM bans WHERE user_id=?", target); this.event("user_unbanned", target); this.clearState(uid); this.send(uid, "✅ The user's access has been restored.", ADMIN); this.send(target, "✅ Your access has been restored."); return; }
      this.setState(uid, "admin:ban_reason", { target }); this.send(uid, "Please select a reason, or type your own (3-200 characters).", kb([...rowsOf(Object.entries(BAN_REASONS).map(([key, label]) => [label, `admin:reason:${key}`]), 2), CANCEL_ROW])); return;
    }
    if (state.step === "admin:ban_reason") {
      if (v.length < 3 || v.length > 200) { this.send(uid, "The reason must be between 3 and 200 characters.", CANCEL); return; }
      this.exec("INSERT INTO bans VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET admin_id=excluded.admin_id,reason=excluded.reason,created_at=excluded.created_at", d.target, uid, clean(v, 200), this.now());
      this.end(d.target, "This chat was ended by a moderator."); this.clearState(d.target);
      this.exec("UPDATE requests SET status='cancelled' WHERE status='pending' AND (owner_id=? OR sender_id=?)", d.target, d.target);
      this.clearState(uid); this.event("user_banned", d.target); this.send(uid, `User ${d.target} has been restricted.`, ADMIN); this.send(d.target, `⚠️ Your access has been restricted. Reason: ${h(clean(v, 200))}`); return;
    }
    if (state.step === "admin:quiz_question") {
      if (v.length < 5 || v.length > 250) { this.send(uid, "The question must be between 5 and 250 characters.", CANCEL); return; }
      this.setState(uid, "admin:quiz_options", { ...d, question: clean(v, 250) }); this.send(uid, "Please send 2 to 10 choices, one per line, each up to 100 characters.", CANCEL); return;
    }
    if (state.step === "admin:quiz_options") {
      const options = v.split("\n").map(x => x.trim()).filter(Boolean);
      if (options.length < 2 || options.length > 10 || options.some(x => x.length > 100)) { this.send(uid, "Please provide 2 to 10 choices, each up to 100 characters.", CANCEL); return; }
      this.setState(uid, "admin:quiz_correct", { ...d, options }); const numbers = options.map((o, i) => [`${i + 1}. ${clean(o, 30)}`, `admin:correct:${i + 1}`]);
      this.send(uid, "Please select the correct choice.", kb([...numbers.map(x => [x]), ...(d.mode === "custom" ? [[["No answer key", "admin:correct:0"]]] : []), CANCEL_ROW])); return;
    }
    if (state.step === "admin:quiz_correct") {
      if (!/^\d{1,2}$/.test(v) || +v > d.options.length || +v < (d.mode === "poll" ? 1 : 0)) { this.send(uid, "That is not a valid choice number.", CANCEL); return; }
      const id = this.one("INSERT INTO quizzes(mode,question,options,correct_index,created_by) VALUES(?,?,?,?,?) RETURNING id", d.mode, d.question, JSON.stringify(d.options), +v === 0 ? null : +v - 1, uid).id;
      this.clearState(uid); this.send(uid, `✅ Quiz #${id} has been created and enabled.`, ADMIN); return;
    }
    this.clearState(uid);
  }
  quiz(uid, data) {
    if (this.session(uid)) { this.send(uid, "Please end your active chat before taking a quiz."); return; }
    if (data === "menu:quiz") {
      const qs = this.rows("SELECT * FROM quizzes WHERE active=1 ORDER BY id DESC LIMIT 30");
      this.send(uid, "📝 <b>Quizzes</b>\nYour answers and numeric ID are shared with the administrators. Continue only if you agree.", kb([...qs.map(q => [[clean(q.question, 40), `quiz:open:${q.id}`]]), [["Menu", "menu:home"]]])); return;
    }
    const match = /^quiz:(open|answer):([1-9]\d{0,10})(?::(\d{1,2}))?$/.exec(data);
    if (!match) { this.send(uid, "This quiz button is no longer valid."); return; }
    const q = this.one("SELECT * FROM quizzes WHERE id=? AND active=1", Number(match[2]));
    if (!q) { this.send(uid, "This quiz is unavailable."); return; }
    const options = JSON.parse(q.options);
    if (match[1] === "open") {
      if (!this.rate(`quizopen:${uid}`, 5, 60)) { this.send(uid, "⏳ You have reached the quiz limit. Please try again shortly."); return; }
      if (q.mode === "poll") this.effect("sendPoll", { chat_id: uid, question: q.question, options: options.map(value => ({ text: value })), type: "quiz", is_anonymous: false, correct_option_ids: [q.correct_index] }, { pollQuiz: q.id, pollUser: uid });
      else this.send(uid, `${h(q.question)}\n\nYour answer will be shared with the administrators.`, kb(options.map((o, i) => [[clean(o, 40), `quiz:answer:${q.id}:${i}`]])));
      return;
    }
    const index = Number(match[3]);
    if (match[3] === undefined || index >= options.length || q.mode !== "custom") { this.send(uid, "That answer is not valid."); return; }
    this.recordAnswer(uid, q, index); this.send(uid, "✅ Your answer has been recorded.");
  }
  recordAnswer(uid, q, index) {
    if (!this.eligible(uid) || !this.rate(`quizanswer:${uid}`, 10, 60)) return;
    const options = JSON.parse(q.options), correct = q.correct_index === null ? null : Number(index === q.correct_index);
    this.exec("INSERT INTO quiz_answers VALUES(?,?,?,?) ON CONFLICT(quiz_id,user_id) DO UPDATE SET option_index=excluded.option_index,is_correct=excluded.is_correct", q.id, uid, index, correct);
    for (const admin of this.admins) this.send(admin, `Quiz #${q.id}\nUser ID: <code>${uid}</code>\nQuestion: ${h(q.question)}\nAnswer: ${h(index === null ? "Vote withdrawn" : options[index])}`, ADMIN);
  }
  pollAnswer(answer) {
    const uid = answer.user?.id;
    if (!validId(uid) || !this.eligible(uid)) return;
    const mapping = this.one("SELECT * FROM polls WHERE poll_id=? AND user_id=?", answer.poll_id, uid);
    if (!mapping) return;
    const q = this.one("SELECT * FROM quizzes WHERE id=? AND active=1", mapping.quiz_id);
    if (!q) return;
    const index = answer.option_ids?.[0] ?? null;
    if (index !== null && (!Number.isInteger(index) || index < 0 || index >= JSON.parse(q.options).length)) return;
    this.recordAnswer(uid, q, index);
  }
  maintenance() {
    this.exec("DELETE FROM queue WHERE queued_at<?", this.now() - 900000);
    this.exec("DELETE FROM rates WHERE until_at<?", this.now() - 900000);
    this.exec("DELETE FROM states WHERE updated_at<?", this.now() - 14 * 86400000);
    this.exec("UPDATE requests SET status='expired' WHERE status='pending' AND expires_at<=?", this.now());
    this.exec("DELETE FROM updates WHERE created_at<?", this.now() - 2 * 86400000);
    this.exec("DELETE FROM security_events WHERE created_at<?", this.now() - 30 * 86400000);
  }
}
