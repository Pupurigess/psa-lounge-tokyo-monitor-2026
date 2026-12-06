import {readFile, rename, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {STOP_AT, localTime} from "./calendar.js";
import {poll} from "./monitor.js";

const directory = process.env.PSA_MONITOR_DIR;
if (!directory) throw Error("PSA_MONITOR_DIR is required");
const statePath = join(directory, "state.json");
const topicPath = join(directory, "topic");
const interval = 30 * 60_000;
const offset = 18 * 60_000;

const store = {
  async load() {
    try {
      const state = JSON.parse(await readFile(statePath, "utf8"));
      if (state.version !== 1) throw Error("Unrecognized state version");
      return state;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return null;
    }
  },
  async save(state) {
    const temporaryPath = statePath + ".tmp";
    await writeFile(temporaryPath, JSON.stringify(state, null, 2) + "\n", {mode: 0o600});
    await rename(temporaryPath, statePath);
  },
};

const previous = await store.load();
const now = Date.now();
// A restart can be followed by a scheduled check in the same half hour.
let due = previous?.polledAt && now - Date.parse(previous.polledAt) < 25 * 60_000
  ? Math.min(STOP_AT, Math.floor((now - offset) / interval + 1) * interval + offset)
  : Math.min(STOP_AT, now);

for (;;) {
  console.log(JSON.stringify({event: "scheduled", atJst: localTime(new Date(due))}));
  await delay(Math.max(0, due - Date.now()));
  try {
    const topic = Date.now() < STOP_AT ? await readFile(topicPath, "utf8") : "";
    const result = await poll({store, topic});
    if (result === "expired") break;
  } catch (error) {
    // The monitor retains pending notifications on delivery failure.
    console.error(JSON.stringify({event: "runner-error", message: error.message}));
    if (Date.now() >= STOP_AT) process.exitCode = 1;
    if (process.exitCode) break;
  }
  due = Math.min(STOP_AT, Math.floor((Date.now() - offset) / interval + 1) * interval + offset);
}
