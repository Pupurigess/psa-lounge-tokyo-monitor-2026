import { CALENDAR, MENUS, STOP_AT, inTargetWindow, localTime, observe } from "./calendar.js";

export const initialState = () => ({version: 1, menus: {}, pending: {}, nextPoll: 0});

export function resultTransition(state, menu, result, now) {
  const previous = state.menus[menu] || {open: [], failures: 0};
  if (result.status === "rejected") {
    const err = result.reason;
    const kind = err.kind || "通信エラー";
    const failures = previous.error === kind ? previous.failures + 1 : 1;
    const delay = 30 * (2 ** Math.min(failures - 1, 2)) * 60_000;
    const alertId = "error:" + menu;
    if (failures === 3 || kind === "アクセス制限" && failures === 1) {
      state.pending[alertId] = {priority: 0, title: "PSA予約監視の異常", message:
        `${kind}（${menu}）\n検知時刻 ${localTime(now)} JST\n公式予約ページ ${CALENDAR}`};
    }
    state.menus[menu] = {...previous, error: kind, failures, retryAt: +now + Math.max(delay, err.retryAfter || 0)};
    return;
  }
  const {slots, status, name} = result.value;
  const open = slots.map((slot) => slot.id);
  delete state.pending["error:" + menu];
  for (const id of previous.open) {
    if (!open.includes(id)) delete state.pending[id];
  }
  for (const slot of slots) {
    if (previous.open.includes(slot.id)) continue;
    const {day, time} = slot;
    const date = `${day.slice(4,6)}月${day.slice(6)}日`;
    state.pending[slot.id] = {
      priority: 2, expiresAt: Date.parse(`${day.slice(0,4)}-${day.slice(4,6)}-${day.slice(6)}T${time}:00+09:00`),
      title: "【PSA予約空き発生】",
      message: `${date} ${time}\n${name}\n検知時刻 ${localTime(now)} JST\n${CALENDAR}`,
    };
  }
  state.menus[menu] = {name, open, status, checkedAt: now.toISOString(), failures: 0};
}

export async function publish(topic, notification, fetcher = fetch) {
  const setting = (topic || "").trim();
  if (!setting) throw Error("NTFY_TOPIC is missing from GitHub Actions Secrets");
  const destination = setting.match(/^(?:(?:https|ntfy):\/\/ntfy\.sh\/)?(psa-[a-f0-9]{56})\/?$/)?.[1];
  if (!destination) throw Error("NTFY_TOPIC has an unexpected format");

  let response;
  try {
    response = await fetcher("https://ntfy.sh", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({...notification, topic: destination, click: CALENDAR, priority: notification.priority === 1 ? 5 : 3}),
      redirect: "error", signal: AbortSignal.timeout(7_000),
    });
  } catch { throw Error("ntfy delivery failed"); }
  if (!response.ok) throw Error("ntfy HTTP " + response.status);
  await response.body?.cancel();
}

export async function poll({store, topic, now = new Date(), observeMenu = observe, send = publish}) {
  const state = await store.load() || initialState();
  if (+now >= STOP_AT) {
    if (!state.stoppedAt) {
      state.stoppedAt = now.toISOString();
      state.pending = {};
      await store.save(state);
    }
    console.log(JSON.stringify({event: "expired", stoppedAt: state.stoppedAt, menus: state.menus}));
    return "expired";
  }
  if (state.nextPoll && +now < state.nextPoll) return "skipped";
  for (const [id, entry] of Object.entries(state.pending)) {
    if (entry.expiresAt && !inTargetWindow(id.split(":")[1])) delete state.pending[id];
  }
  const ready = MENUS.filter((menu) => (state.menus[menu]?.retryAt || 0) <= +now);
  const results = await Promise.allSettled(ready.map((menu) => observeMenu(menu, now)));
  ready.forEach((menu, i) => resultTransition(state, menu, results[i], now));
  state.polledAt = now.toISOString();
  delete state.watchdogAlerted;
  // A short guard prevents bursts from delayed jobs or repeated manual starts.
  state.nextPoll = +now + 4 * 60_000;
  await store.save(state);
  console.log(JSON.stringify({event: "poll", detectedAtJst: localTime(now), menus: state.menus}));
  const pending = Object.entries(state.pending);
  // Group simultaneous openings by priority to stay within the push provider's request limits.
  for (const level of [1, 2, 3, 4, 0]) {
    const entries = pending.filter(([, entry]) => entry.priority === level);
    const live = entries.filter(([id, entry]) =>
      (!entry.expiresAt || entry.expiresAt > +now) &&
      (!entry.expiresAt || !state.menus[id.split(":")[0]]?.error));
    for (const [id, entry] of entries) {
      if (entry.expiresAt && entry.expiresAt <= +now) delete state.pending[id];
    }
    if (!live.length) continue;
    const {priority, title} = live[0][1];
    const message = live.map(([, entry]) => entry.message).join("\n\n");
    for (let start = 0; start < live.length; start += 8) {
      const chunk = live.slice(start, start + 8);
      await send(topic, {priority, title, message: live.length <= 8 ? message :
        chunk.map(([, entry]) => entry.message).join("\n\n")});
      chunk.forEach(([id]) => delete state.pending[id]);
      await store.save(state);
    }
  }
  if (pending.some(([, entry]) => entry.expiresAt && entry.expiresAt <= +now)) await store.save(state);
  return "polled";
}
