import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { kstYear, normalizeServiceKey, parseHolidayResponse, syncHolidays } from '../src/holidays.js';
import { startTestServer, testEnv, type TestCtx } from './helpers.js';

// 공휴일 API (F20, D-027): 특일 정보 API 를 받아 연도별로 내장 JSON 을 대신한다

const item = (locdate: number, dateName: string, isHoliday = 'Y') => ({ dateKind: '01', dateName, isHoliday, locdate, seq: 1 });
const ok = (items: unknown) => ({
  response: { header: { resultCode: '00', resultMsg: 'NORMAL SERVICE.' }, body: { items, numOfRows: 100, pageNo: 1, totalCount: 0 } },
});

/** 2027년 실제 응답 (2026-11-29 받음) */
const Y2027 = [
  item(20270101, '1월1일'),
  item(20270206, '설날'),
  item(20270207, '설날'),
  item(20270208, '설날'),
  item(20270209, '대체공휴일(설날)'),
  item(20270301, '삼일절'),
  item(20270501, '노동절'),
  item(20270503, '대체공휴일(노동절)'),
  item(20270505, '어린이날'),
  item(20270513, '부처님오신날'),
  item(20270606, '현충일'),
  item(20270717, '제헌절'),
  item(20270719, '대체공휴일(제헌절)'),
  item(20270815, '광복절'),
  item(20270816, '대체공휴일(광복절)'),
  item(20270914, '추석'),
  item(20270915, '추석'),
  item(20270916, '추석'),
  item(20271003, '개천절'),
  item(20271004, '대체공휴일(개천절)'),
  item(20271009, '한글날'),
  item(20271011, '대체공휴일(한글날)'),
  item(20271225, '기독탄신일'),
  item(20271227, '대체공휴일(기독탄신일)'),
];

describe('응답 해석', () => {
  it('목록·한 개·빈 응답을 모두 읽고 이름을 내장 JSON 과 맞춘다', () => {
    const list = parseHolidayResponse(ok({ item: Y2027 }));
    expect(list).toHaveLength(24);
    expect(list[0]).toEqual({ date: '2027-01-01', name: '신정' });
    expect(list.find((h) => h.date === '2027-02-09')!.name).toBe('대체공휴일');
    expect(parseHolidayResponse(ok({ item: item(20261225, '기독탄신일') }))).toEqual([{ date: '2026-12-25', name: '기독탄신일' }]);
    expect(parseHolidayResponse(ok(''))).toEqual([]);
  });

  it('쉬는 날이 아닌 항목은 뺀다', () => {
    expect(parseHolidayResponse(ok({ item: [item(20270101, '1월1일'), item(20270405, '식목일', 'N')] }))).toHaveLength(1);
  });

  it('오류 응답은 예외', () => {
    const badKey = { OpenAPI_ServiceResponse: { cmmMsgHeader: { errMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR', returnReasonCode: '30' } } };
    expect(() => parseHolidayResponse(badKey)).toThrow(/SERVICE_KEY_IS_NOT_REGISTERED_ERROR/);
    expect(() => parseHolidayResponse({ response: { header: { resultCode: '22', resultMsg: 'LIMITED' } } })).toThrow(/22/);
  });

  it('인증키는 URL 인코딩된 것과 아닌 것 둘 다 받는다', () => {
    expect(normalizeServiceKey('ab%2Fcd%3D%3D')).toBe('ab/cd==');
    expect(normalizeServiceKey(' ab/cd== ')).toBe('ab/cd==');
    expect(loadConfig({ ...testEnv, HOLIDAY_API_KEY: 'x%2By' }).holidayApiKey).toBe('x+y');
    expect(loadConfig(testEnv).holidayApiKey).toBe('');
  });

  it('올해는 한국 시각 기준', () => {
    expect(kstYear(Date.parse('2026-12-31T15:00:00Z'))).toBe(2027);
    expect(kstYear(Date.parse('2026-12-31T14:59:59Z'))).toBe(2026);
  });
});

describe('받아서 저장', () => {
  let t: TestCtx;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => t?.close());

  const log = { info: () => {}, warn: () => {} };
  const NOW = Date.parse('2026-11-29T00:00:00Z');
  /** 연도별 가짜 응답. 받은 URL 을 남긴다 */
  function fakeFetch(byYear: Record<string, unknown>, urls: string[] = []) {
    return (async (url: string) => {
      urls.push(url);
      const y = new URL(url).searchParams.get('solYear')!;
      const body = y in byYear ? byYear[y] : ok('');
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
  }
  const names = async (prefix: string) =>
    (await t.holidays.list()).filter((h) => h.date.startsWith(prefix)).map((h) => `${h.date} ${h.name}`);

  it('키가 없으면 내장 JSON 그대로', async () => {
    expect(await names('2027-02-07')).toEqual(['2027-02-07 설날']);
    expect(await names('2027-02-06')).toEqual(['2027-02-06 설날 연휴']);
  });

  it('올해·내년을 받고, 받은 연도는 API 값으로 바뀐다', async () => {
    const urls: string[] = [];
    const changed = await syncHolidays(t.holidays, 'k/ey==', log, fakeFetch({ '2027': ok({ item: Y2027 }) }, urls), NOW);
    expect(changed).toBe(true);
    expect(urls.map((u) => new URL(u).searchParams.get('solYear'))).toEqual(['2026', '2027']);
    // 인증키는 한 번만 인코딩된다
    expect(new URL(urls[0]).searchParams.get('serviceKey')).toBe('k/ey==');
    expect(await names('2027-02-06')).toEqual(['2027-02-06 설날']);
    expect((await names('2027-')).length).toBe(24);
    // 2026 은 빈 응답이었으므로 내장 JSON 유지
    expect(await names('2026-02-16')).toEqual(['2026-02-16 설날 연휴']);
  });

  it('같은 내용이면 바뀌지 않음 → 알림 없음', async () => {
    expect(await syncHolidays(t.holidays, 'k', log, fakeFetch({ '2027': ok({ item: Y2027 }) }), NOW)).toBe(false);
  });

  it('같은 날 공휴일 두 개를 모두 남긴다', async () => {
    const y2028 = [...Y2027.map((i) => ({ ...i, locdate: i.locdate + 10000 })), item(20281003, '추석')];
    await syncHolidays(t.holidays, 'k', log, fakeFetch({ '2028': ok({ item: y2028 }) }), Date.parse('2027-06-01T00:00:00Z'));
    expect(await names('2028-10-03')).toEqual(['2028-10-03 개천절', '2028-10-03 추석']);
  });

  it('실패·빈 응답·너무 적은 응답이면 기존 값을 지킨다', async () => {
    const before = await names('2027-');
    const fail = (async () => new Response('Bad', { status: 500 })) as unknown as typeof fetch;
    expect(await syncHolidays(t.holidays, 'k', log, fail, NOW)).toBe(false);
    expect(await syncHolidays(t.holidays, 'k', log, fakeFetch({ '2027': ok('') }), NOW)).toBe(false);
    expect(await syncHolidays(t.holidays, 'k', log, fakeFetch({ '2027': ok({ item: Y2027.slice(0, 3) }) }), NOW)).toBe(false);
    expect(await syncHolidays(t.holidays, 'k', log, fakeFetch({ '2027': 'not json' }), NOW)).toBe(false);
    expect(await names('2027-')).toEqual(before);
  });

  it('바뀐 내용은 그 해 전체를 바꾸고, 임시공휴일은 그대로 붙는다', async () => {
    await t.holidays.addCustom('2027-06-03', '임시공휴일');
    const moved = Y2027.filter((i) => i.locdate !== 20271227);
    expect(await syncHolidays(t.holidays, 'k', log, fakeFetch({ '2027': ok({ item: moved }) }), NOW)).toBe(true);
    expect(await names('2027-12-27')).toEqual([]);
    const june = (await t.holidays.list()).filter((h) => h.date === '2027-06-03');
    expect(june).toEqual([{ date: '2027-06-03', name: '임시공휴일', custom: true }]);
  });

  it('GET /api/holidays 와 위젯도 같은 목록을 쓴다', async () => {
    const tok = await t.token();
    const r = await t.app.inject({ method: 'GET', url: '/api/holidays', headers: { authorization: `Bearer ${tok}` } });
    const list = r.json().holidays as { date: string; name: string }[];
    expect(list.filter((h) => h.date === '2027-02-06').map((h) => h.name)).toEqual(['설날']);
    const w = await t.app.inject({ method: 'GET', url: '/api/widget?from=2027-02-01&to=2027-02-28', headers: { authorization: `Bearer ${tok}` } });
    expect(w.json().holidays.map((h: { date: string }) => h.date)).toEqual(['2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09']);
  });
});
