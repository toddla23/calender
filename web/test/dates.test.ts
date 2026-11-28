import { describe, expect, it } from 'vitest';
import { addMonthsClamped, monthCells, rangeTitle, rollingCells, ymd } from '../src/dates';

describe('오늘 기준 보기 (F21)', () => {
  // 2026-11-29 는 일요일
  const today = new Date(2026, 10, 29);

  it('오늘이 든 주가 고른 줄에 온다', () => {
    for (let row = 0; row < 6; row++) {
      const cells = rollingCells(today, row);
      expect(cells).toHaveLength(42);
      expect(cells.indexOf('2026-11-29')).toBe(row * 7);
    }
  });

  it('주 중간인 날도 일요일부터 시작한다', () => {
    const cells = rollingCells(new Date(2026, 11, 2), 1); // 수요일
    expect(cells[7]).toBe('2026-11-29');
    expect(cells.indexOf('2026-12-02')).toBe(10);
    expect(new Date(cells[0]).getUTCDay()).toBe(0);
  });

  it('해가 바뀌어도 날짜가 이어진다', () => {
    const cells = rollingCells(new Date(2026, 11, 30), 0);
    expect(cells.slice(0, 7)).toEqual(['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });

  it('달을 옮기면 같은 날, 없는 날이면 말일', () => {
    expect(ymd(addMonthsClamped(today, 1))).toBe('2026-12-29');
    expect(ymd(addMonthsClamped(today, -11))).toBe('2025-12-29');
    expect(ymd(addMonthsClamped(new Date(2027, 0, 31), 1))).toBe('2027-02-28');
    expect(ymd(addMonthsClamped(new Date(2027, 0, 31), 13))).toBe('2028-02-29');
    // 오늘에서 몇 달 옮겼는지로 계산하므로 말일에 걸려도 날짜가 줄어들지 않는다
    expect(ymd(addMonthsClamped(new Date(2027, 0, 31), 2))).toBe('2027-03-31');
  });

  it('제목은 걸친 달을 보여 준다', () => {
    expect(rangeTitle('2026-11-22', '2027-01-02')).toBe('2026년 11월 ~ 2027년 1월');
    expect(rangeTitle('2026-11-01', '2026-12-12')).toBe('2026년 11월 ~ 12월');
    expect(rangeTitle('2026-11-01', '2026-11-30')).toBe('2026년 11월');
  });

  it('달 기준 보기는 그대로 1일이 든 주부터', () => {
    const cells = monthCells(2026, 11);
    expect(cells[0]).toBe('2026-11-29');
    expect(cells.indexOf('2026-12-01')).toBe(2);
  });
});
