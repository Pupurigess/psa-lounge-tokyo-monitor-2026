import {CALENDAR, STOP_AT, localTime} from "./calendar.js";
import {githubClient, githubState} from "./github.js";
import {poll, publish} from "./monitor.js";

const now = new Date();
const mode = process.argv[2] || "poll";
const staleMinutes = 65;
const topic = process.env.NTFY_TOPIC;
if (mode === "notification-test") {
  await publish(topic, {priority: 1, title: "【テスト】PSA予約監視", message:
    `Androidの受信確認用です。\n送信時刻 ${localTime(now)} JST\n${CALENDAR}`});
  console.log("ntfy accepted the test notification");
} else {
  const request = githubClient(process.env);
  const store = githubState(request);
  if (mode === "watchdog") {
    const state = await store.load();
    const lastActivity = state?.polledAt || state?.operatingSince;
    if (+now >= STOP_AT) {
      if (!state?.stoppedAt) await poll({store, topic, now});
      await request("actions/workflows/monitor.yml/disable", {method: "PUT"});
      await request("actions/workflows/watchdog.yml/disable", {method: "PUT"});
      console.log("Both schedules disabled");
    } else if (lastActivity && +now - Date.parse(lastActivity) >= staleMinutes * 60_000 && !state.watchdogAlerted) {
      await publish(topic, {priority: 1, title: "PSA予約監視の停止を検知", message:
        `${staleMinutes}分以上、監視の記録が更新されていません。\n検知時刻 ${localTime(now)} JST\n${CALENDAR}`});
      state.watchdogAlerted = now.toISOString();
      await store.save(state);
    }
  } else if (mode === "poll") {
    const result = await poll({store, topic, now});
    if (result === "expired") {
      await request("actions/workflows/monitor.yml/disable", {method: "PUT"});
      console.log("Monitor schedule disabled");
    }
  } else {
    throw Error("Unrecognized operation");
  }
}
