export const CALENDAR = "https://airrsv.net/psaloungetokyo/calendar";
export const STOP_AT = Date.parse("2026-12-19T19:00:00+09:00");
const windows = {
  "20261217": ["1700", "2400"],
  "20261218": ["0000", "1200"],
  "20261219": ["0000", "2400"],
};
export const DAYS = Object.keys(windows);
export const MENUS = ["s0000C8547", "s0000C91AE"];
const ENDPOINT = "https://airrsv.net/psaloungetokyo/stateful/calendar/staff/searchStaffMenuResrc";
const localClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "medium",
});

export const localTime = (date) => localClock.format(date);
export const digits = (date) => localTime(date).replace(/\D/g, "");
export function inTargetWindow(stamp) {
  const window = windows[stamp.slice(0, 8)];
  const time = stamp.slice(8, 12);
  return Boolean(window && window[0] <= time && time < window[1]);
}

export class CalendarError extends Error {
  constructor(kind, reason, retryAfter = 0) {
    super(reason);
    this.kind = kind;
    this.retryAfter = retryAfter;
  }
}

const structure = (reason) => new CalendarError("サイト構造変更", reason);
const validStamp = (s) => typeof s === "string" && /^\d{14}$/.test(s);

export function parseCalendar(dto, menu, current) {
  if (!dto || !Array.isArray(dto.menuItemList)) throw structure("menuItemList");
  const listing = dto.menuItemList.find((entry) => entry?.menuId === menu);
  if (!listing) throw new CalendarError("予約メニュー取得不能", menu);
  const info = dto.menuInfoDto;
  const from = info?.bookingAvailableFrom;
  const to = info?.bookingAvailableTo;
  if (info?.menuId !== menu || !listing.menuNm) throw structure("menuInfoDto");
  if (!validStamp(from) || !validStamp(to)) throw structure("booking bounds");
  if (info.bookingDtRoundingKbn !== "KeyMIN_30") throw structure("booking grid");
  const calendar = dto.calendar;
  if (!Array.isArray(calendar?.listModalIsActive) ||
      !Array.isArray(calendar?.listHourlyAvailabilityMark)) throw structure("calendar arrays");

  const modal = new Map(calendar.listModalIsActive.map((slot) => [slot?.modalTime, slot?.isActive]));
  const hour = new Map(calendar.listHourlyAvailabilityMark.map((slot) => [slot?.frameTime, slot?.availabilityKbnCd]));
  if (modal.size !== calendar.listModalIsActive.length ||
      hour.size !== calendar.listHourlyAvailabilityMark.length) throw structure("duplicate calendar keys");
  const slots = [];
  const status = {};
  for (const day of DAYS) {
    const dayInfo = dto.expTermList?.[`${day.slice(0,4)}/${day.slice(4,6)}/${day.slice(6)}`];
    if (!dayInfo?.bizOpenCloseKbn) throw structure("business day missing");
    let available = 0;
    let covered = 0;
    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, "0");
      const mark = hour.get(day + hh + "0000");
      if (!["1", "2", "3"].includes(mark)) throw structure("hour mark");
      for (const mm of ["00", "30"]) {
        const stamp = day + hh + mm + "00";
        const active = modal.get(stamp);
        if (typeof active !== "boolean") throw structure("start time");
        if (!inTargetWindow(stamp) || stamp < from || stamp > to || stamp <= current ||
            dayInfo.bizOpenCloseKbn === "KeyHOLIDAY") continue;
        covered++;
        if (!active) continue;
        if (mark === "3") throw structure("hour and start time disagree");
        const time = hh + ":" + mm;
        slots.push({id: menu + ":" + stamp, menu, name: listing.menuNm, day, time});
        available++;
      }
    }
    status[day] = available ? "予約可能" :
      dayInfo.bizOpenCloseKbn === "KeyHOLIDAY" ? "休業" :
      !covered ? "予約受付期間外" : "満席";
  }
  return {menu, name: listing.menuNm, from, to, status, slots};
}

async function readCalendar(menu, fetcher) {
  const url = new URL(ENDPOINT);
  url.search = new URLSearchParams({
    menuId: menu, bookingFromDt: "20261214000000", bookingToDt: "20261220240000", refineRange: "", _: String(Date.now()),
  });
  let response;
  try {
    response = await fetcher(url, {
      headers: {Accept: "application/json", "X-Requested-With": "XMLHttpRequest", "Cache-Control": "no-cache"},
      cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(7_000),
    });
  } catch {
    throw new CalendarError("通信エラー", "request timeout or connection");
  }
  if (!response.ok) {
    const raw = response.headers.get("Retry-After");
    const delay = raw && /^\d+$/.test(raw) ? Number(raw) * 1000 :
      raw ? Math.max(0, Date.parse(raw) - Date.now()) || 0 : 0;
    const blocked = [401, 403, 429].includes(response.status);
    if (!blocked && response.status >= 300 && response.status < 400) throw structure("unexpected redirect");
    throw new CalendarError(blocked ? "アクセス制限" : "通信エラー", `HTTP ${response.status}`,
      blocked ? Math.max(delay, 30 * 60_000) : delay);
  }
  const type = response.headers.get("Content-Type") || "";
  if (!type.includes("application/json")) throw structure("content type");
  let data;
  try { data = await response.json(); }
  catch { throw structure("invalid JSON"); }
  if (data?.responseCode?.success !== true) throw new CalendarError("予約メニュー取得不能", "calendar response unsuccessful");
  return data.dto;
}

export async function observe(menu, now, fetcher = fetch) {
  for (let attempt = 0; ; attempt++) {
    try { return parseCalendar(await readCalendar(menu, fetcher), menu, digits(now)); }
    catch (error) {
      if (attempt || error.kind !== "通信エラー" || error.retryAfter) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  }
}
