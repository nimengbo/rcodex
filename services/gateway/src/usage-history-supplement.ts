export const USAGE_HISTORY_SUPPLEMENT_VERSION = 1 as const;
export const USAGE_HISTORY_SUPPLEMENT_MAX_SESSIONS = 20_000;
export const USAGE_HISTORY_SUPPLEMENT_MAX_DAYS = 3650;
export const USAGE_HISTORY_SUPPLEMENT_MAX_FILE_BYTES = 16 * 1024 * 1024;

export interface UsageHistorySupplementSession {
  rawTokens: number;
}

export interface UsageHistorySupplementDay {
  rawTokens: number;
  effectiveTokens: number;
  sessionCount: number;
}

export interface UsageHistorySupplementSnapshot {
  version: typeof USAGE_HISTORY_SUPPLEMENT_VERSION;
  generatedAt: string;
  sourceDatabaseSha256: string;
  sessions: Record<string, UsageHistorySupplementSession>;
  daily: Record<string, UsageHistorySupplementDay>;
}

/**
 * 补充快照采用全有或全无校验，避免损坏文件只影响部分日期而造成统计口径不一致。
 */
export function normalizeUsageHistorySupplement(
  value: unknown,
): UsageHistorySupplementSnapshot | undefined {
  if (!isRecord(value) || value.version !== USAGE_HISTORY_SUPPLEMENT_VERSION) {
    return undefined;
  }
  if (
    typeof value.generatedAt !== "string"
    || !Number.isFinite(Date.parse(value.generatedAt))
    || typeof value.sourceDatabaseSha256 !== "string"
    || !/^[a-f0-9]{64}$/i.test(value.sourceDatabaseSha256)
    || !isRecord(value.sessions)
    || !isRecord(value.daily)
  ) {
    return undefined;
  }

  const sessionEntries = Object.entries(value.sessions);
  const dailyEntries = Object.entries(value.daily);
  if (
    sessionEntries.length > USAGE_HISTORY_SUPPLEMENT_MAX_SESSIONS
    || dailyEntries.length > USAGE_HISTORY_SUPPLEMENT_MAX_DAYS
  ) {
    return undefined;
  }

  const sessions: Record<string, UsageHistorySupplementSession> = {};
  for (const [sessionId, session] of sessionEntries) {
    if (
      sessionId.length === 0
      || sessionId.length > 1_024
      || !isRecord(session)
      || !isTokenCount(session.rawTokens)
    ) {
      return undefined;
    }
    sessions[sessionId] = { rawTokens: session.rawTokens };
  }

  const daily: Record<string, UsageHistorySupplementDay> = {};
  for (const [day, item] of dailyEntries) {
    if (
      !isValidDayKey(day)
      || !isRecord(item)
      || !isTokenCount(item.rawTokens)
      || !isTokenCount(item.effectiveTokens)
      || !isTokenCount(item.sessionCount)
    ) {
      return undefined;
    }
    daily[day] = {
      rawTokens: item.rawTokens,
      effectiveTokens: item.effectiveTokens,
      sessionCount: item.sessionCount,
    };
  }

  return {
    version: USAGE_HISTORY_SUPPLEMENT_VERSION,
    generatedAt: new Date(value.generatedAt).toISOString(),
    sourceDatabaseSha256: value.sourceDatabaseSha256.toLowerCase(),
    sessions,
    daily,
  };
}

function isTokenCount(value: unknown): value is number {
  return typeof value === "number"
    && Number.isSafeInteger(value)
    && value >= 0;
}

function isValidDayKey(value: string): boolean {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!matched) {
    return false;
  }
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  const normalized = new Date(Date.UTC(year, month - 1, day));
  return normalized.getUTCFullYear() === year
    && normalized.getUTCMonth() === month - 1
    && normalized.getUTCDate() === day;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
