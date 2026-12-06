import { MENUS, localTime, observe } from "./calendar.js";

const now = new Date();
const results = await Promise.allSettled(MENUS.map((menu) => observe(menu, now)));
console.log(JSON.stringify({
  observedAt: localTime(now),
  menus: results.map((entry) => entry.status === "fulfilled" ? entry.value :
    {error: entry.reason.kind, reason: entry.reason.message}),
}, null, 2));
if (results.some((entry) => entry.status === "rejected")) process.exitCode = 1;
