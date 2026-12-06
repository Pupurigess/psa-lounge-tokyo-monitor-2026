import assert from "node:assert/strict";
import test from "node:test";
import {DAYS, MENUS, STOP_AT, CalendarError, observe, parseCalendar} from "./calendar.js";
import {poll, publish} from "./monitor.js";

function fixture({
  open = false, end = "20261219235959", menu = MENUS[0],
  activeTimes = open ? ["20261219113000"] : [],
} = {}) {
  const hours = DAYS.flatMap((day) => Array.from({length: 24}, (_, h) => day + String(h).padStart(2, "0")));
  return {
    expTermList: Object.fromEntries(DAYS.map((day) => [day.replace(/^(....)(..)(..)$/, "$1/$2/$3"),
      {bizOpenCloseKbn: "KeyBIZDAY_02"}])),
    menuItemList: [{menuId: menu, menuNm: "提出"}],
    menuInfoDto: {menuId: menu, bookingDtRoundingKbn: "KeyMIN_30",
      bookingAvailableFrom: "20261207000000", bookingAvailableTo: end},
    calendar: {
      listHourlyAvailabilityMark: hours.map((h) => ({frameTime: h + "0000", availabilityKbnCd: activeTimes.some((time) => time.startsWith(h)) ? "2" : "3"})),
      listModalIsActive: hours.flatMap((h) => ["00", "30"].map((min) => ({
        modalTime: h + min + "00", isActive: activeTimes.includes(h + min + "00"),
      }))),
    },
  };
}

test("exact starts, full dates and dates outside booking range", () => {
  const observation = parseCalendar(fixture({open: true, end: "20261219235959"}), MENUS[0], "20261206124500");
  assert.deepEqual(observation.status, {"20261217": "満席", "20261218": "満席", "20261219": "予約可能"});
  assert.deepEqual(observation.slots.map(({time}) => time), ["11:30"]);
});

test("excludes starts before 17:00, from noon onward, and outside the three days", () => {
  const activeTimes = ["20261217163000", "20261217170000", "20261218113000",
    "20261218120000", "20261219180000", "20261220110000"];
  const dto = fixture({activeTimes});
  dto.calendar.listModalIsActive.push({modalTime: "20261220110000", isActive: true});
  const observation = parseCalendar(dto, MENUS[0], "20261206124500");
  assert.deepEqual(observation.slots.map(({id}) => id.split(":")[1]),
    ["20261217170000", "20261218113000", "20261219180000"]);

  const outside = parseCalendar(fixture({end: "20261217160000"}), MENUS[0], "20261206124500");
  assert.equal(outside.status["20261217"], "予約受付期間外");
});

test("menu removal, missing data and contradictions are never treated as full", () => {
  const dto = fixture({open: true});
  dto.calendar.listModalIsActive.pop();
  assert.throws(() => parseCalendar(dto, MENUS[0], ""), {kind: "サイト構造変更"});
  assert.throws(() => parseCalendar(dto, MENUS[1], ""), {kind: "予約メニュー取得不能"});
  const bad = fixture({open: true});
  bad.calendar.listHourlyAvailabilityMark.find((h) => h.availabilityKbnCd === "2").availabilityKbnCd = "3";
  assert.throws(() => parseCalendar(bad, MENUS[0], ""), {kind: "サイト構造変更"});
});

test("429 honors Retry-After and makes one request", async () => {
  let calls = 0;
  await assert.rejects(observe(MENUS[0], new Date(), async () => {
    calls++;
    return new Response("", {status: 429, headers: {"Retry-After": "3600"}});
  }), {kind: "アクセス制限", retryAfter: 3_600_000});
  assert.equal(calls, 1);
});

test("transient request error retries and then returns a normal result", async () => {
  let requests = 0;
  const result = await observe(MENUS[0], new Date("2026-12-06T12:55:00+09:00"), async () => {
    requests++;
    if (requests === 1) throw Error("connection");
    return Response.json({responseCode: {success: true}, dto: fixture()});
  });
  assert.equal(requests, 2);
  assert.equal(result.status["20261219"], "満席");
});

function session() {
  let state;
  const sent = [];
  const store = {load: async () => structuredClone(state), save: async (value) => {state = structuredClone(value);}};
  const run = (minute, {open = false, failure, send, now} = {}) => poll({
    store, now: now || new Date(Date.parse("2026-12-06T12:45:00+09:00") + minute * 60_000),
    observeMenu: async (menu, time) => {
      if (failure && menu === MENUS[0]) throw failure;
      return parseCalendar(fixture({open: open && menu === MENUS[0], menu}), menu, time.toISOString().slice(0,10).replaceAll("-", "") + "000000");
    },
    send: send || (async (_, event) => {sent.push(event);}),
  });
  return {run, sent, store};
}

test("opening, suppression, closure and reopening survive state reloads", async () => {
  const {run, sent} = session();
  for (const [minute, open] of [[0,false],[5,true],[10,true],[15,false],[20,true]]) await run(minute, {open});
  assert.equal(sent.length, 2);
  assert.match(sent[0].message, /12月19日 11:30/);
});

test("backoff and a single alert per continuing error preserve the last observation", async () => {
  const {run, sent, store} = session();
  await run(0, {open: true});
  for (const minute of [30, 60, 90, 120, 150, 180, 240, 360]) {
    await run(minute, {failure: new CalendarError("通信エラー", "offline")});
  }
  assert.deepEqual(sent.map(({priority}) => priority), [2, 0]);
  assert.equal((await store.load()).menus[MENUS[0]].status["20261219"], "予約可能");
});

test("failed delivery remains pending and is sent on the next confirmed observation", async () => {
  const {run, sent, store} = session();
  await assert.rejects(run(0, {open: true, send: async () => {throw Error("ntfy down");}}));
  assert.equal(Object.keys((await store.load()).pending).length, 1);
  await run(5, {open: true});
  assert.equal(sent.length, 1);
  assert.deepEqual((await store.load()).pending, {});
});

test("pending notices outside the changed windows are removed", async () => {
  const {run, sent, store} = session();
  await run(0);
  const state = await store.load();
  state.pending[MENUS[0] + ":20261220110000"] = {
    priority: 1, message: "previous dates", expiresAt: Date.parse("2026-12-20T11:00:00+09:00"),
  };
  await store.save(state);
  await run(5);
  assert.deepEqual(sent, []);
  assert.deepEqual((await store.load()).pending, {});
});

test("closing time saves final status and avoids all external operations", async () => {
  const {run, store} = session();
  await run(0, {open: true});
  const before = await store.load();
  assert.equal(await run(0, {now: new Date(STOP_AT), send: assert.fail}), "expired");
  const after = await store.load();
  assert.equal(after.stoppedAt, new Date(STOP_AT).toISOString());
  assert.deepEqual(after.menus, before.menus);
});

test("notification gives urgent priority and opens the official calendar", async () => {
  const secret = "psa-" + "f".repeat(56);
  await publish("  https://ntfy.sh/" + secret + "\n", {title: "PSA予約", priority: 1, message: "test"}, async (url, options) => {
    const data = JSON.parse(options.body);
    assert.equal(url, "https://ntfy.sh");
    assert.equal(data.click, "https://airrsv.net/psaloungetokyo/calendar");
    assert.equal(data.priority, 5);
    assert.equal(data.topic, secret);
    return new Response(null, {status: 200});
  });
});

test("missing and invalid notification settings are diagnosed without exposing their contents", async () => {
  await assert.rejects(publish("", {}, assert.fail), /NTFY_TOPIC is missing/);
  await assert.rejects(publish("unexpected-value", {}, assert.fail), /NTFY_TOPIC has an unexpected format/);
});
