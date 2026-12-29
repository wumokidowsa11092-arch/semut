import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { BotModel, parseAdminIds } from "../src/model.js";
import { toRich, toClassic } from "../src/rich.js";

function fixture() {
  const db = new DatabaseSync(":memory:");
  const sql = { exec(query, ...params) { const rows = db.prepare(query).all(...params); return { toArray: () => rows }; } };
  let time = Date.now(), id = 100;
  const bot = new BotModel(sql, { ADMIN_IDS: "999" }, () => time);
  const atomic = fn => { db.exec("BEGIN IMMEDIATE"); try { const result = fn(); db.exec("COMMIT"); return result; } catch (e) { db.exec("ROLLBACK"); throw e; } };
  const process = update => atomic(() => bot.handle(update));
  const message = (uid, body, extra = {}) => { time += 1000; return process({ update_id: ++id, message: { message_id: id, from: { id: uid }, chat: { id: uid, type: "private" }, ...(body !== null ? { text: body } : {}), ...extra } }); };
  const click = (uid, data) => { time += 1000; return process({ update_id: ++id, callback_query: { id: `c${id}`, from: { id: uid }, message: { message_id: id, chat: { id: uid, type: "private" } }, data } }); };
  const user = (uid, opts = {}) => {
    bot.exec("INSERT INTO users(user_id,nickname,gender,age,hobbies,created_at,last_active) VALUES(?,?,?,?,?,?,?)", uid, opts.nickname || `User ${uid}`, opts.gender || "other", opts.age || 25, JSON.stringify(opts.hobbies || []), time, time);
    bot.exec("INSERT INTO preferences(user_id) VALUES(?)", uid);
  };
  const effects = () => bot.rows("SELECT * FROM outbox ORDER BY id").map(r => ({ ...r, payload: JSON.parse(r.payload), meta: JSON.parse(r.meta) }));
  const pair = (a = 1, b = 2) => { user(a); user(b); message(a, "/search"); message(b, "/search"); return bot.session(a); };
  const thread = () => { user(1); user(2); bot.exec("UPDATE users SET personal_token='testtoken' WHERE user_id=1"); message(2, "/start p_testtoken"); message(2, "Private inbox message"); return bot.one("SELECT * FROM threads"); };
  return { bot, db, process, message, click, user, effects, pair, thread, atomic, advance: ms => { time += ms; } };
}

test("admin ID parser accepts numeric comma-separated IDs only", () => {
  assert.deepEqual(parseAdminIds(" 999,1001 "), [999, 1001]);
  assert.deepEqual(parseAdminIds("0,-1,@name,wat"), []);
});

test("new users register without email or OTP, preserving adult consent and nickname", () => {
  const f = fixture(); f.message(1, "/start");
  assert.equal(f.bot.state(1).step, "register:consent");
  f.click(1, "age:accept"); f.message(1, "Semut"); f.click(1, "reg:gender:male"); f.message(1, "23"); f.message(1, "skip"); f.message(1, "gaming, music, gaming");
  assert.equal(f.bot.user(1).nickname, "Semut"); assert.equal(f.bot.user(1).age, 23);
  assert.deepEqual(JSON.parse(f.bot.user(1).hobbies), ["gaming", "music"]); assert.equal(f.bot.state(1), null);
  const columns = f.bot.rows("PRAGMA table_info(users)").map(x => x.name);
  assert.ok(!columns.some(x => /email|otp|verified/i.test(x)));
  assert.ok(!f.bot.rows("SELECT name FROM sqlite_master WHERE type='table'").some(x => /email|otp/i.test(x.name)));
});

test("registration cannot skip explicit adult consent", () => {
  const f = fixture(); f.message(1, "/start"); f.message(1, "23"); assert.equal(f.bot.state(1).step, "register:consent"); assert.equal(f.bot.user(1), null);
});

test("self-declared ages outside 18-70 rejected", () => {
  const f = fixture(); f.message(1, "/start"); f.click(1, "age:accept"); f.message(1, "Semut"); f.message(1, "other");
  for (const age of ["17", "71", "-1", "18abc", "018"]) { f.message(1, age); assert.equal(f.bot.state(1).step, "register:age"); }
});

test("SQLite constraints independently reject underage profiles", () => {
  const f = fixture(); assert.throws(() => f.user(1, { age: 17 }), /CHECK/);
});

test("nickname remains immutable when old registration button is pressed", () => {
  const f = fixture(); f.user(1, { nickname: "Original" }); f.click(1, "age:accept"); assert.equal(f.bot.user(1).nickname, "Original"); assert.equal(f.bot.state(1), null);
});

test("Telegram /myid works before registration", () => {
  const f = fixture(); f.message(123, "/myid"); assert.ok(f.effects().some(x => x.payload.text?.includes("123"))); assert.equal(f.bot.user(123), null);
});

test("duplicates do not enqueue duplicate responses or apply state twice", () => {
  const f = fixture(); const u = { update_id: 1, message: { message_id: 1, text: "/start", from: { id: 1 }, chat: { id: 1, type: "private" } } };
  assert.equal(f.process(u), true); const count = f.effects().length; assert.equal(f.process(u), false); assert.equal(f.effects().length, count);
});

test("group messages and callbacks cannot operate private user state", () => {
  const f = fixture(); f.user(1);
  f.process({ update_id: 1, message: { message_id: 1, text: "/search", from: { id: 1 }, chat: { id: -10, type: "group" } } });
  f.process({ update_id: 2, callback_query: { id: "x", data: "anon:search", from: { id: 1 }, message: { chat: { id: -10, type: "group" } } } });
  assert.equal(f.bot.one("SELECT COUNT(*) n FROM queue").n, 0);
});

test("two users match exactly once with unique active membership", () => {
  const f = fixture(); const s = f.pair(); assert.equal(s.id, f.bot.session(2).id); assert.equal(f.bot.one("SELECT COUNT(*) n FROM active_members").n, 2);
  f.message(1, "/search"); assert.equal(f.bot.one("SELECT COUNT(*) n FROM sessions").n, 1);
  f.user(3); f.message(3, "/search"); assert.equal(f.bot.session(3), null);
});

test("matching respects both users' gender filters", () => {
  const f = fixture(); f.user(1, { gender: "male" }); f.user(2, { gender: "female" });
  f.bot.exec("UPDATE preferences SET target_gender='female' WHERE user_id=2"); f.message(1, "/search"); f.message(2, "/search"); assert.equal(f.bot.session(1), null);
  f.click(2, "filter:setgender:male"); f.message(2, "/search"); assert.ok(f.bot.session(1));
});

test("same-hobby filter is mutual and optional", () => {
  const f = fixture(); f.user(1, { hobbies: ["gaming"] }); f.user(2, { hobbies: ["music"] }); f.click(1, "filter:hobby");
  f.message(1, "/search"); f.message(2, "/search"); assert.equal(f.bot.session(1), null);
  f.click(1, "filter:reset"); f.message(1, "/search"); assert.ok(f.bot.session(1));
});

test("invalid filter ranges do not reach preferences", () => {
  const f = fixture(); f.user(1);
  for (const data of ["filter:setage:17:70", "filter:setage:70:18", "filter:setage:18:99", "filter:setage:no:70"]) f.click(1, data);
  assert.equal(f.bot.prefs(1).min_age, 18); assert.equal(f.bot.prefs(1).max_age, 70);
});

test("stop removes both active memberships and cancels queue", () => {
  const f = fixture(); f.pair(); f.message(1, "/stop"); assert.equal(f.bot.session(1), null); assert.equal(f.bot.session(2), null);
  assert.equal(f.bot.one("SELECT COUNT(*) n FROM active_members").n, 0);
});

test("next ends old session before matching new partner", () => {
  const f = fixture(); const old = f.pair(); f.user(3); f.message(3, "/search"); f.message(1, "/next");
  assert.equal(f.bot.session(2), null); assert.equal(f.bot.partner(f.bot.session(1), 1), 3); assert.notEqual(f.bot.session(1).id, old.id);
});

test("blocked users cannot be paired again in either direction", () => {
  const f = fixture(); f.pair(); f.click(1, "anon:block"); f.message(1, "/search"); f.message(2, "/search"); assert.equal(f.bot.session(1), null); assert.ok(f.bot.blocked(2, 1));
});

test("stale queue entries expire after 15 minutes", () => {
  const f = fixture(); f.user(1); f.user(2); f.message(1, "/search"); f.advance(901000); f.message(2, "/search"); assert.equal(f.bot.session(2), null);
});

test("relay uses copyMessage references, never stores chat text", () => {
  const f = fixture(); f.pair(); f.message(1, "secret transcript content");
  const relay = f.effects().find(x => x.method === "copyMessage"); assert.equal(relay.payload.chat_id, 2); assert.equal(relay.payload.from_chat_id, 1);
  assert.ok(!JSON.stringify(f.effects()).includes("secret transcript content")); assert.ok(!f.bot.rows("SELECT name FROM sqlite_master").some(x => /transcript/i.test(x.name)));
});

test("pending relay becomes invalid after session ends and cannot cross over", () => {
  const f = fixture(); f.pair(); f.message(1, "old content"); const copy = f.effects().find(x => x.method === "copyMessage"); assert.equal(f.bot.guard(copy.meta), true);
  f.message(1, "/stop"); f.user(3); f.message(3, "/search"); f.message(1, "/search"); assert.equal(f.bot.guard(copy.meta), false);
});

test("contacts and locations are not relayed accidentally", () => {
  const f = fixture(); f.pair(); f.message(1, null, { contact: { phone_number: "123" } }); f.message(1, null, { location: { latitude: 1, longitude: 1 } }); assert.equal(f.effects().filter(x => x.method === "copyMessage").length, 0);
});

test("per-user relay limiter persists across model reconstruction", () => {
  const f = fixture(); f.pair();
  for (let i = 0; i < 10; i++) f.message(1, `Message ${i}`);
  assert.equal(f.effects().filter(x => x.method === "copyMessage").length, 8);
  const rebuilt = new BotModel(f.bot.sql, { ADMIN_IDS: "999" }, () => f.bot.now()); assert.equal(rebuilt.rate("relay:1", 8, 10), false);
});

test("optional photo sharing starts off and stale cleared photo is not sent", () => {
  const f = fixture(); f.user(1); f.user(2); assert.equal(f.bot.user(1).photo_file_id, null);
  f.click(1, "anon:photo:upload"); f.message(1, null, { photo: [{ file_id: "photo-id" }] }); f.message(1, "/search"); f.message(2, "/search");
  const p = f.effects().find(x => x.method === "sendPhoto"); assert.ok(p); assert.equal(f.bot.guard(p.meta), true);
  f.click(1, "anon:photo:clear"); assert.equal(f.bot.guard(p.meta), false);
});

test("personal deep link continues automatically after no-OTP onboarding", () => {
  const f = fixture(); f.user(1); f.bot.exec("UPDATE users SET personal_token='abc' WHERE user_id=1"); f.message(2, "/start p_abc");
  f.click(2, "age:accept"); f.message(2, "Visitor"); f.message(2, "other"); f.message(2, "25"); f.message(2, "skip"); f.message(2, "skip");
  assert.equal(f.bot.state(2).step, "personal:message"); assert.equal(f.bot.state(2).data.owner, 1);
});

test("personal inbox sender identity is registered nickname and text not stored", () => {
  const f = fixture(); const t = f.thread(); const copy = f.effects().find(x => x.method === "copyMessage");
  assert.equal(t.owner_id, 1); assert.equal(t.sender_id, 2); assert.equal(copy.meta.success[0].body, "Message from <b>User 2</b>");
  assert.ok(!JSON.stringify(f.effects()).includes("Private inbox message")); assert.equal(f.bot.session(1), null);
});

test("different Telegram users with same nickname have separate inbox threads", () => {
  const f = fixture(); f.thread(); f.user(3, { nickname: "User 2" }); f.message(3, "/start p_testtoken"); f.message(3, "hello");
  assert.equal(f.bot.one("SELECT COUNT(*) n FROM threads WHERE owner_id=1").n, 2);
});

test("forged thread callbacks and sender using owner buttons are denied", () => {
  const f = fixture(); const t = f.thread(); f.user(3); f.click(3, `personal:reply:${t.id}`); f.click(2, `personal:block:${t.id}`);
  assert.equal(f.bot.state(3), null); assert.equal(f.bot.blocked(1, 2), false);
});

test("sender can reply without a two-way session", () => {
  const f = fixture(); const t = f.thread(); f.click(2, `personal:sender_reply:${t.id}`); f.message(2, "reply text");
  assert.equal(f.bot.session(2), null); assert.equal(f.effects().filter(x => x.method === "copyMessage").length, 2);
});

test("personal chatting starts only after recipient accepts valid invitation", () => {
  const f = fixture(); const t = f.thread(); f.click(1, `personal:request:${t.id}`); const r = f.bot.one("SELECT * FROM requests");
  assert.equal(f.bot.session(1), null); f.click(1, `personal:req_accept:${r.id}`); assert.equal(f.bot.session(1), null);
  f.click(2, `personal:req_accept:${r.id}`); assert.equal(f.bot.session(1).kind, "personal"); assert.equal(f.bot.session(1).id, f.bot.session(2).id);
});

test("expired and declined invitations cannot create personal sessions", () => {
  const f = fixture(); const t = f.thread(); f.click(1, `personal:request:${t.id}`); const r = f.bot.one("SELECT * FROM requests"); f.advance(301000); f.click(2, `personal:req_accept:${r.id}`); assert.equal(f.bot.session(1), null);
  f.click(1, `personal:request:${t.id}`); const r2 = f.bot.one("SELECT * FROM requests ORDER BY id DESC"); f.click(2, `personal:req_decline:${r2.id}`); f.click(2, `personal:req_accept:${r2.id}`); assert.equal(f.bot.session(1), null);
});

test("busy recipient cannot accept overlapping sessions", () => {
  const f = fixture(); const t = f.thread(); f.click(1, `personal:request:${t.id}`); const r = f.bot.one("SELECT * FROM requests"); f.user(3);
  f.message(2, "/search"); f.message(3, "/search"); f.click(2, `personal:req_accept:${r.id}`);
  assert.equal(f.bot.session(1), null); assert.equal(f.bot.session(2).kind, "random");
});

test("disabling a personal link stops its owner's active session and queued copies", () => {
  const f = fixture(); const t = f.thread(); const copy = f.effects().find(x => x.method === "copyMessage");
  f.click(1, `personal:request:${t.id}`); const r = f.bot.one("SELECT * FROM requests"); f.click(2, `personal:req_accept:${r.id}`); f.click(1, "personal:toggle");
  assert.equal(f.bot.session(1), null); assert.equal(f.bot.session(2), null); assert.equal(f.bot.guard(copy.meta), false);
});

test("removed and skipped threads cancel outstanding invitations", () => {
  for (const action of ["remove", "skip"]) {
    const f = fixture(); const t = f.thread(); f.click(1, `personal:request:${t.id}`); f.click(1, `personal:${action}:${t.id}`);
    assert.equal(f.bot.one("SELECT * FROM requests").status, "cancelled"); assert.equal(f.bot.usableThread(t.id, 2), null);
  }
});

test("personal link can regenerate twice and old token stops resolving", () => {
  const f = fixture(); f.user(1); f.user(2); f.click(1, "menu:personal"); const token = f.bot.user(1).personal_token;
  f.click(1, "personal:regen"); f.click(1, "personal:regen"); const last = f.bot.user(1).personal_token; f.click(1, "personal:regen");
  assert.equal(f.bot.user(1).personal_regens, 2); assert.equal(f.bot.user(1).personal_token, last);
  f.message(2, `/start p_${token}`); assert.equal(f.bot.state(2), null);
});

test("reports require evidence before creating report or ending chat", () => {
  const f = fixture(); f.pair(); f.click(1, "report:spam"); f.message(1, "no image"); assert.equal(f.bot.one("SELECT COUNT(*) n FROM reports").n, 0); assert.ok(f.bot.session(1));
  f.message(1, null, { photo: [{ file_id: "evidence" }] }); assert.equal(f.bot.one("SELECT COUNT(*) n FROM reports").n, 1); assert.equal(f.bot.session(1), null);
  assert.ok(f.effects().some(x => x.method === "sendPhoto" && x.payload.chat_id === 999));
});

test("stale screenshot report cannot report a newly matched partner", () => {
  const f = fixture(); f.pair(); f.click(1, "report:spam"); const old = f.bot.state(1); f.message(1, "/stop");
  f.user(3); f.message(3, "/search"); f.message(1, "/search"); f.bot.setState(1, old.step, old.data); f.message(1, null, { photo: [{ file_id: "evidence" }] }); assert.equal(f.bot.one("SELECT COUNT(*) n FROM reports").n, 0);
});

test("admin commands and forged admin state are checked independently", () => {
  const f = fixture(); f.user(1); f.user(2); f.click(1, "admin:ban"); assert.equal(f.bot.state(1), null);
  f.bot.setState(1, "admin:ban_reason", { target: 2 }); f.message(1, "forged ban"); assert.equal(f.bot.banned(2), false);
  f.message(999, "/admin"); assert.ok(f.effects().some(x => x.payload.chat_id === 999 && x.payload.text?.includes("Admin panel")));
});

test("ban ends sessions, invalidates relays, and blocks bot access until unban", () => {
  const f = fixture(); f.pair(); f.message(1, "queued"); const copy = f.effects().find(x => x.method === "copyMessage");
  f.click(999, "admin:ban"); f.message(999, "1"); f.message(999, "repeated harassment"); assert.equal(f.bot.banned(1), true); assert.equal(f.bot.session(2), null); assert.equal(f.bot.guard(copy.meta), false);
  f.message(1, "/search"); assert.equal(f.bot.one("SELECT * FROM queue WHERE user_id=1"), null);
  f.click(999, "admin:unban"); f.message(999, "1"); assert.equal(f.bot.banned(1), false);
});

test("HTML injection in profile nickname is escaped", () => {
  const f = fixture(); f.user(1, { nickname: "<b>bad</b>" }); f.click(1, "menu:profile"); const body = f.effects().find(x => x.payload.text?.includes("Your profile")).payload.text;
  assert.ok(body.includes("&lt;b&gt;bad&lt;/b&gt;"));
});

test("quiz creation, answers and negative answer indices are validated", () => {
  const f = fixture(); f.user(1); f.click(999, "admin:newquiz:custom"); f.message(999, "What is two plus two?"); f.message(999, "Four\nFive"); f.message(999, "1");
  const q = f.bot.one("SELECT * FROM quizzes"); assert.equal(q.correct_index, 0);
  f.click(1, `quiz:answer:${q.id}:-1`); assert.equal(f.bot.one("SELECT COUNT(*) n FROM quiz_answers").n, 0);
  f.click(1, `quiz:answer:${q.id}:0`); assert.equal(f.bot.one("SELECT * FROM quiz_answers").is_correct, 1);
});

test("poll answers are bound to the intended user and validated", () => {
  const f = fixture(); f.user(1); f.user(2); f.bot.exec("INSERT INTO quizzes(mode,question,options,correct_index,created_by) VALUES('poll','Question','[\"A\",\"B\"]',0,999)");
  f.bot.exec("INSERT INTO polls VALUES('p',1,1)"); f.bot.pollAnswer({ poll_id: "p", user: { id: 2 }, option_ids: [0] }); assert.equal(f.bot.one("SELECT COUNT(*) n FROM quiz_answers").n, 0);
  f.bot.pollAnswer({ poll_id: "p", user: { id: 1 }, option_ids: [0] }); assert.equal(f.bot.one("SELECT * FROM quiz_answers").is_correct, 1);
});

test("workflow state survives reconstruction", () => {
  const f = fixture(); f.user(1); f.click(1, "menu:suggest"); const bot = new BotModel(f.bot.sql, { ADMIN_IDS: "999" }); assert.equal(bot.state(1).step, "feedback");
});

test("atomic rollback does not leave partial state, dedupe markers or delivery intents", () => {
  const f = fixture(); assert.throws(() => f.atomic(() => { f.bot.handle({ update_id: 1, message: { message_id: 1, text: "/start", from: { id: 1 }, chat: { id: 1, type: "private" } } }); throw new Error("crash"); }), /crash/);
  assert.equal(f.bot.one("SELECT COUNT(*) n FROM updates").n, 0); assert.equal(f.effects().length, 0); assert.equal(f.bot.state(1), null);
});

const reports = f => f.bot.one("SELECT COUNT(*) n FROM reports").n;
const proof = { photo: [{ file_id: "evidence" }] };

test("partner stopping does not cancel a report in progress", () => {
  const f = fixture(); f.pair(); f.click(1, "report:harassment"); f.message(2, "/stop");
  f.message(1, null, proof); assert.equal(reports(f), 1); assert.equal(f.bot.one("SELECT reported_id FROM reports").reported_id, 2);
});

test("an ended chat can still be reported for one hour by its members only", () => {
  const f = fixture(); const s = f.pair(); f.message(2, "/stop");
  assert.ok(f.effects().some(x => x.payload.chat_id === 1 && JSON.stringify(x.payload.reply_markup).includes(`report:after:${s.id}`)));
  f.user(3); f.click(3, `report:past_spam:${s.id}`); assert.equal(f.bot.state(3), null);
  f.click(1, `report:after:${s.id}`); f.click(1, `report:past_spam:${s.id}`); f.message(1, null, proof); assert.equal(reports(f), 1);
  f.advance(3600001); f.click(1, `report:past_spam:${s.id}`); assert.equal(f.bot.state(1), null);
});

test("removing or blocking a thread does not prevent reporting it", () => {
  const f = fixture(); const t = f.thread(); f.click(1, `personal:remove:${t.id}`);
  f.click(2, `personal:sender_report:${t.id}`); f.message(2, null, proof); assert.equal(reports(f), 1);
  f.click(1, `personal:report:${t.id}`); f.message(1, null, proof); assert.equal(reports(f), 2);
});

test("poll quizzes send correct_option_ids", () => {
  const f = fixture(); f.user(1);
  f.bot.exec("INSERT INTO quizzes(mode,question,options,correct_index,created_by) VALUES('poll','Question','[\"A\",\"B\"]',1,999)");
  f.click(1, "quiz:open:1");
  const poll = f.effects().find(x => x.method === "sendPoll").payload;
  assert.deepEqual(poll.correct_option_ids, [1]); assert.ok(!("correct_option_id" in poll));
});

const buttons = f => f.effects().flatMap(e => e.payload.reply_markup?.inline_keyboard?.flat() || []).map(b => b.callback_data);

test("registration can be completed with buttons after the nickname", () => {
  const f = fixture(); f.message(1, "/start"); f.click(1, "age:accept"); f.message(1, "Tapper"); f.click(1, "reg:gender:other");
  f.click(1, "reg:agegroup:25"); f.click(1, "reg:age:27"); f.click(1, "reg:region:skip");
  f.click(1, "reg:hobby:music"); f.click(1, "reg:hobby:art"); f.click(1, "reg:hobby:art"); f.click(1, "reg:hobby:gaming"); f.click(1, "reg:hobbies:done");
  const u = f.bot.one("SELECT * FROM users WHERE user_id=1");
  assert.equal(u.age, 27); assert.equal(u.region, ""); assert.deepEqual(JSON.parse(u.hobbies), ["music", "gaming"]);
  assert.ok(f.effects().some(e => e.method === "editMessageText"));
  assert.ok(buttons(f).every(data => data.length <= 64));
});

test("stale or forged registration buttons change nothing", () => {
  const f = fixture(); f.user(1); f.click(1, "reg:age:30"); f.click(1, "reg:hobby:music"); assert.equal(f.bot.state(1), null);
  f.message(2, "/start"); f.click(2, "age:accept"); f.click(2, "reg:age:30"); assert.equal(f.bot.state(2).step, "register:name");
});

test("admins can pick the correct answer and ban reason with buttons", () => {
  const f = fixture(); f.user(1);
  f.click(999, "admin:newquiz:custom"); f.message(999, "Pick one please"); f.message(999, "A\nB"); f.click(999, "admin:correct:2");
  assert.equal(f.bot.one("SELECT correct_index FROM quizzes").correct_index, 1);
  f.click(999, "admin:ban"); f.message(999, "1"); f.click(999, "admin:reason:spam");
  assert.equal(f.bot.one("SELECT reason FROM bans WHERE user_id=1").reason, "Spam");
  f.click(1, "admin:reason:spam"); assert.equal(f.bot.one("SELECT COUNT(*) n FROM bans").n, 1);
});

test("rich messages place buttons inside sentences and lose none", () => {
  const f = fixture(); f.message(1, "/start"); f.click(1, "age:accept"); f.message(1, "Semut");
  f.click(1, "reg:gender:male"); f.click(1, "reg:age:23"); f.click(1, "reg:region:skip"); f.click(1, "reg:hobbies:done");
  f.message(1, "/search"); f.message(1, "/stop");
  const sent = f.effects().filter(e => toRich(e.method, e.payload));
  assert.ok(sent.length > 5);
  for (const e of sent) {
    const html = toRich(e.method, e.payload).payload.rich_message.html;
    assert.ok(!html.includes("\uE000"));
    for (const b of e.payload.reply_markup?.inline_keyboard.flat() || []) assert.equal(html.split(`data="${b.callback_data}"`).length, 2, b.callback_data);
    assert.equal(toClassic(e.payload).reply_markup?.after, undefined);
  }
  const gender = toRich("sendMessage", sent.find(e => e.payload.text.includes("gender")).payload);
  assert.equal(gender.method, "sendRichMessage");
  assert.match(gender.payload.rich_message.html, /<p>Are you <tg-button [^>]*style="link">Male<\/tg-button>, /);
});

test("user text cannot inject buttons into a rich message", () => {
  const f = fixture(); f.user(1, { nickname: "<tg-button>" }); f.click(1, "menu:profile");
  const e = f.effects().find(x => x.payload.text?.includes("Your profile"));
  assert.ok(toRich(e.method, e.payload).payload.rich_message.html.includes("&lt;tg-button&gt;"));
});
