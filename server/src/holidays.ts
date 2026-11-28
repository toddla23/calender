import fs from 'node:fs';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import type { Holiday } from './protocol.js';

const API_URL = 'https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo';
/** 한 해 공휴일은 15개가 넘는다. 이보다 적게 오면 덜 채워진 응답으로 보고 쓰지 않는다 */
const MIN_PER_YEAR = 10;
const DAY_MS = 24 * 3600_000;

type DateName = { date: string; name: string };

/**
 * 공휴일 = API에서 받은 연도는 api_holidays, 나머지 연도는 data/holidays-kr.json (내장)
 *        + DB 의 임시공휴일(custom_holidays)
 */
export class HolidayService {
  private builtin: DateName[];
  constructor(
    private pool: Pool,
    file: string,
  ) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { years: Record<string, Record<string, string>> };
    this.builtin = Object.values(raw.years).flatMap((y) => Object.entries(y).map(([date, name]) => ({ date, name })));
  }

  async list(): Promise<Holiday[]> {
    const fetched = await this.apiList();
    const apiYears = new Set(fetched.map((h) => h.date.slice(0, 4)));
    const fixed = [...this.builtin.filter((h) => !apiYears.has(h.date.slice(0, 4))), ...fetched].sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
    );
    return [...fixed, ...(await this.customList())];
  }

  private async apiList(): Promise<DateName[]> {
    const [rows] = await this.pool.query<RowDataPacket[]>('SELECT date, name FROM api_holidays ORDER BY date, name');
    return rows.map((r) => ({ date: r.date as string, name: r.name as string }));
  }

  async customList(): Promise<Holiday[]> {
    const [rows] = await this.pool.query<RowDataPacket[]>('SELECT date, name FROM custom_holidays ORDER BY date');
    return rows.map((r) => ({ date: r.date, name: r.name, custom: true }));
  }

  async addCustom(date: string, name: string) {
    await this.pool.query(
      'INSERT INTO custom_holidays (date, name, created_at) VALUES (?, ?, NOW(3)) ON DUPLICATE KEY UPDATE name = VALUES(name)',
      [date, name],
    );
  }

  async removeCustom(date: string): Promise<boolean> {
    const [r] = await this.pool.query<any>('DELETE FROM custom_holidays WHERE date = ?', [date]);
    return r.affectedRows > 0;
  }

  /**
   * 한 해의 API 공휴일을 바꾼다. 내용이 같으면 아무것도 하지 않고 false.
   * 너무 적게(빈 응답 포함) 오면 아직 발표 전이거나 잘못된 응답이므로 기존 값을 그대로 둔다.
   */
  async replaceYear(year: number, list: DateName[]): Promise<boolean> {
    const inYear = list.filter((h) => h.date.startsWith(`${year}-`));
    if (inYear.length < MIN_PER_YEAR) return false;
    const key = (l: DateName[]) =>
      l
        .map((h) => `${h.date} ${h.name}`)
        .sort()
        .join('\n');
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT date, name FROM api_holidays WHERE date BETWEEN ? AND ?',
      [`${year}-01-01`, `${year}-12-31`],
    );
    if (key(rows as DateName[]) === key(inYear)) return false;
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query('DELETE FROM api_holidays WHERE date BETWEEN ? AND ?', [`${year}-01-01`, `${year}-12-31`]);
      await conn.query('INSERT IGNORE INTO api_holidays (date, name, fetched_at) VALUES ?', [
        inYear.map((h) => [h.date, h.name, new Date()]),
      ]);
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
    return true;
  }
}

/** 공공데이터포털에서 받은 인증키는 URL 인코딩된 것(Encoding)과 아닌 것(Decoding) 두 가지다. 둘 다 받는다 */
export function normalizeServiceKey(key: string): string {
  const k = key.trim();
  if (!/%[0-9A-Fa-f]{2}/.test(k)) return k;
  try {
    return decodeURIComponent(k);
  } catch {
    return k;
  }
}

/** 내장 JSON 과 같은 이름으로 맞춘다: "1월1일" → "신정", "대체공휴일(삼일절)" → "대체공휴일" */
export function holidayName(apiName: string): string {
  const n = apiName.trim();
  if (n === '1월1일') return '신정';
  if (n.startsWith('대체공휴일')) return '대체공휴일';
  return n;
}

/** 특일 정보 API 응답(JSON)을 공휴일 목록으로. 오류 응답이면 예외 */
export function parseHolidayResponse(body: unknown): DateName[] {
  const res = (body as any)?.response;
  if (!res) {
    const err = (body as any)?.OpenAPI_ServiceResponse?.cmmMsgHeader;
    throw new Error(`공휴일 API 오류: ${err?.errMsg ?? '알 수 없는 응답'}`);
  }
  if (res.header?.resultCode !== '00') throw new Error(`공휴일 API 오류: ${res.header?.resultCode} ${res.header?.resultMsg}`);
  const item = res.body?.items?.item;
  const items: any[] = Array.isArray(item) ? item : item ? [item] : [];
  const out: DateName[] = [];
  for (const it of items) {
    if (it.isHoliday !== 'Y') continue;
    const d = String(it.locdate);
    if (!/^\d{8}$/.test(d) || typeof it.dateName !== 'string') continue;
    out.push({ date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, name: holidayName(it.dateName).slice(0, 100) });
  }
  return out;
}

/** 한 해 공휴일을 받는다. 인증키는 로그에 남지 않도록 오류 메시지에 URL 을 넣지 않는다 */
export async function fetchHolidays(serviceKey: string, year: number, fetchFn: typeof fetch = fetch): Promise<DateName[]> {
  const q = new URLSearchParams({ serviceKey, solYear: String(year), numOfRows: '100', _type: 'json' });
  const r = await fetchFn(`${API_URL}?${q}`, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`공휴일 API HTTP ${r.status}`);
  const text = await r.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('공휴일 API 응답이 JSON 이 아닙니다');
  }
  return parseHolidayResponse(body);
}

/** 한국 시각 기준 올해 */
export function kstYear(now = Date.now()): number {
  return new Date(now + 9 * 3600_000).getUTCFullYear();
}

interface Log {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
}

/** 올해·내년 공휴일을 받아 저장한다. 바뀐 연도가 있으면 true */
export async function syncHolidays(
  service: HolidayService,
  serviceKey: string,
  log: Log,
  fetchFn: typeof fetch = fetch,
  now = Date.now(),
): Promise<boolean> {
  const y = kstYear(now);
  let changed = false;
  for (const year of [y, y + 1]) {
    try {
      const list = await fetchHolidays(serviceKey, year, fetchFn);
      const c = await service.replaceYear(year, list);
      if (c) log.info({ year, count: list.length }, '공휴일 API: 바뀐 공휴일 저장');
      changed ||= c;
    } catch (e) {
      log.warn({ year, err: (e as Error).message }, '공휴일 API: 받기 실패, 기존 값 유지');
    }
  }
  return changed;
}

/** 서버 시작 직후 한 번, 그 뒤 하루 한 번 받는다. 바뀌면 onChange (→ WebSocket holidays 이벤트) */
export function startHolidaySync(service: HolidayService, serviceKey: string, log: Log, onChange: () => void): () => void {
  const run = () =>
    syncHolidays(service, serviceKey, log)
      .then((c) => c && onChange())
      .catch((e) => log.warn({ err: (e as Error).message }, '공휴일 API: 동기화 실패'));
  const first = setTimeout(run, 10_000);
  const timer = setInterval(run, DAY_MS);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
