const p2 = (n: number) => String(n).padStart(2, '0');

export const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
export const todayStr = () => ymd(new Date());

/** 일요일 시작 6주(42칸) 날짜 목록 */
export function monthCells(year: number, month0: number): string[] {
  const first = new Date(year, month0, 1);
  const start = new Date(year, month0, 1 - first.getDay());
  const out: string[] = [];
  for (let i = 0; i < 42; i++) out.push(ymd(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)));
  return out;
}

/** n달 뒤 같은 날. 그 달에 없는 날이면 말일 (1월 31일 + 1달 → 2월 28일) */
export function addMonthsClamped(d: Date, n: number): Date {
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last));
}

/**
 * 오늘 기준 보기: anchor가 든 주가 row번째 줄(0부터)에 오는 일요일 시작 6주(42칸) 날짜 목록
 */
export function rollingCells(anchor: Date, row: number): string[] {
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay() - row * 7);
  const out: string[] = [];
  for (let i = 0; i < 42; i++) out.push(ymd(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)));
  return out;
}

/** 42칸이 걸친 달로 만든 제목: "2026년 11월 ~ 12월", 해가 바뀌면 "2026년 12월 ~ 2027년 1월" */
export function rangeTitle(first: string, last: string): string {
  const [y1, m1] = first.split('-').map(Number);
  const [y2, m2] = last.split('-').map(Number);
  if (y1 === y2 && m1 === m2) return `${y1}년 ${m1}월`;
  return y1 === y2 ? `${y1}년 ${m1}월 ~ ${m2}월` : `${y1}년 ${m1}월 ~ ${y2}년 ${m2}월`;
}

export function msUntilMidnight(): number {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  return next.getTime() - now.getTime();
}

export function formatDateKo(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dow = '일월화수목금토'[new Date(y, m - 1, d).getDay()];
  return `${y}년 ${m}월 ${d}일 (${dow})`;
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}.${p2(d.getMonth() + 1)}.${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
