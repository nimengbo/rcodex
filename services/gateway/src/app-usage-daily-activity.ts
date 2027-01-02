import type { UsageLedgerSnapshot } from "./usage-ledger.js";
import type { UsageHistorySupplementSnapshot } from "./usage-history-supplement.js";

export interface AppUsageDailyActivityDay {
  /** 本地日期 YYYY-MM-DD */
  date: string;
  /** 当日原始 Token 总量（非负整数） */
  tokens: number;
  /** 当日活跃会话数（老账本无 detailedHourlyBuckets 时为 0） */
  sessionCount: number;
}

export interface AppUsageDailyActivity {
  /** 固定 84 天（12 周，含今日），按 date 升序 */
  windowDays: 84;
  days: AppUsageDailyActivityDay[];
  /** 全部可验证历史的连续活跃天数（tokens > 0；今日为 0 但昨日 > 0 时从昨日起算，避免清早归零） */
  currentStreak: number;
  /** 84 天窗口内最长全部可验证历史的连续活跃天数 */
  longestStreak: number;
  /** 84 天窗口内 tokens > 0 的天数 */
  activeDays: number;
  /** 84 天窗口内单日峰值（全为 0 时 null；同值取较新日期） */
  peakDay: { date: string; tokens: number } | null;
}

export function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function hasTokens(tokens: number | undefined): boolean {
  return typeof tokens === "number" && Number.isFinite(tokens) && tokens >= 1;
}

/** 固定聚合近 84 天（12 周含今日）每日活跃热力图与连续活跃统计，窗口独立于所选 period */
export function buildAppDailyActivity(
  snapshot: UsageLedgerSnapshot,
  rawBuckets: Array<[string, number]>,
  now: Date,
  localDays: Map<string, { tokens: number; sessions: Set<string> }>,
  supplement?: UsageHistorySupplementSnapshot,
): AppUsageDailyActivity {
  const WINDOW_DAYS = 84 as const;
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const nowMs = now.getTime();

  const days: AppUsageDailyActivityDay[] = [];
  const dayMap = new Map<string, AppUsageDailyActivityDay>();
  for (let offset = WINDOW_DAYS - 1; offset >= 0; offset -= 1) {
    const date = new Date(todayStart);
    date.setDate(date.getDate() - offset);
    const key = localDayKey(date);
    const day: AppUsageDailyActivityDay = { date: key, tokens: 0, sessionCount: 0 };
    days.push(day);
    dayMap.set(key, day);
  }

  // 连续天数按可验证的本地活跃日去重，独立于热图。旧账本升级后可能同时存在三种桶。
  const activeDates = new Set<string>();
  const raw = snapshot.rawHourlyBuckets;
  const detailedBuckets = Object.entries(snapshot.detailedHourlyBuckets ?? {});
  if (raw) {
    // 原始桶有缺口时，旧版有效用量仍可证明当日活跃，不与原始用量相加。
    for (const hour in snapshot.hourlyBuckets) {
      if (!Object.hasOwn(snapshot.hourlyBuckets, hour) || hasTokens(raw[hour]) ||
          !hasTokens(snapshot.hourlyBuckets[hour])) continue;
      const time = Date.parse(hour);
      if (time <= nowMs) activeDates.add(localDayKey(new Date(time)));
    }
  }
  for (const [date, value] of Object.entries(supplement?.daily ?? {})) {
    if (hasTokens(value.rawTokens)) activeDates.add(date);
  }

  if (detailedBuckets.length > 0) {
    // 仅补明细缺失的日期。本机历史已按日汇总，无需重复解析每条本机记录。
    const buckets = raw ?? snapshot.hourlyBuckets;
    for (const hour in buckets) {
      if (!Object.hasOwn(buckets, hour) || !hasTokens(buckets[hour])) continue;
      const time = Date.parse(hour);
      if (time <= nowMs) activeDates.add(localDayKey(new Date(time)));
    }
    const dailySessionIds = new Map<string, Set<string>>();
    for (const [hour, sessionBreakdowns] of detailedBuckets) {
      const time = Date.parse(hour);
      if (!Number.isFinite(time) || time > nowMs) continue;
      const key = localDayKey(new Date(time));
      const day = dayMap.get(key);
      if (!day) {
        // 窗口外仅确认存在正用量，避免展开历史会话和分配每日会话集合。
        if (!activeDates.has(key)) {
          for (const id in sessionBreakdowns) {
            if (Object.hasOwn(sessionBreakdowns, id) && hasTokens(sessionBreakdowns[id]?.totalTokens)) {
              activeDates.add(key);
              break;
            }
          }
        }
        continue;
      }
      for (const [sessionId, bd] of Object.entries(sessionBreakdowns)) {
        const tokens = Math.max(0, Math.trunc(bd.totalTokens ?? 0));
        day.tokens += tokens;
        if (hasTokens(tokens)) {
          activeDates.add(key);
          let ids = dailySessionIds.get(key);
          if (!ids) {
            ids = new Set();
            dailySessionIds.set(key, ids);
          }
          ids.add(sessionId);
        }
      }
    }
    for (const day of days) {
      day.sessionCount = dailySessionIds.get(day.date)?.size ?? 0;
    }
  } else {
    // 老账本无会话级小时桶时回退全局小时桶，不猜测每日活跃会话数
    for (const [hour, tokens] of rawBuckets) {
      const time = Date.parse(hour);
      if (!Number.isFinite(time) || time > nowMs) continue;
      const key = localDayKey(new Date(time));
      if (hasTokens(tokens)) activeDates.add(key);
      const day = dayMap.get(key);
      if (!day) continue;
      day.tokens += Math.max(0, Math.trunc(tokens));
    }
  }

  for (const [key, local] of localDays) {
    if (hasTokens(local.tokens)) activeDates.add(key);
    const day = dayMap.get(key);
    if (!day) continue;
    // 旧账本回退的 rawBuckets 已含本机增量。
    if (detailedBuckets.length) day.tokens += local.tokens;
    day.sessionCount += local.sessions.size;
  }
  let activeDays = 0;
  let longestStreak = 0;
  let run = 0;
  let peakDay: { date: string; tokens: number } | null = null;
  for (const day of days) {
    if (day.tokens > 0) {
      activeDays += 1;
      run += 1;
      if (run > longestStreak) longestStreak = run;
      // 同值取较新日期（>= 判断）
      if (!peakDay || day.tokens >= peakDay.tokens) {
        peakDay = { date: day.date, tokens: day.tokens };
      }
    } else {
      run = 0;
    }
  }

  // 今日为 0 但昨日 > 0 时从昨日起算，避免清早尚未对话即误归零
  let currentStreak = 0;
  const cursor = new Date(todayStart);
  if (!activeDates.has(localDayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  while (activeDates.has(localDayKey(cursor))) {
    currentStreak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  return {
    windowDays: WINDOW_DAYS,
    days,
    currentStreak,
    longestStreak,
    activeDays,
    peakDay,
  };
}
