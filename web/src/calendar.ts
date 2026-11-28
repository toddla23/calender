import type { Holiday } from '../../server/src/protocol';
import type { SyncEngine } from './sync/engine';
import { addMonthsClamped, monthCells, rangeTitle, rollingCells, todayStr } from './dates';

/**
 * 월간 그리드. 달을 바꿀 때만 42칸을 새로 만들고,
 * 메모가 바뀌면 해당 칸만 다시 그린다. 화면이 가려져 있으면 그리지 않고 모아 뒀다가 보일 때 그린다.
 *
 * 보기 두 가지 (F21, D-028)
 * - 달 기준(todayRow = null): 그 달 1일이 든 주가 첫 줄, 다른 달 칸은 흐리게
 * - 오늘 기준(todayRow = 0~5): 기준일(오늘 ± monthOffset달)이 든 주가 그 줄에 온다.
 *   흐린 칸 없이 각 달 1일 칸에 "12월 1일"처럼 월을 적는다
 */
export class CalendarView {
  year: number;
  month0: number;
  private todayRow: number | null = null;
  /** 오늘 기준 보기에서 오늘로부터 몇 달 옮겼는지 (‹ › 로 바뀜) */
  private monthOffset = 0;
  private cells = new Map<string, HTMLElement>();
  private holidayMap = new Map<string, string[]>();
  private dirty = new Set<string>();
  private today = todayStr();

  constructor(
    private grid: HTMLElement,
    private title: HTMLElement,
    private engine: SyncEngine,
    private onOpen: (date: string, cell: HTMLElement) => void,
  ) {
    const now = new Date();
    this.year = now.getFullYear();
    this.month0 = now.getMonth();
    this.buildHolidayMap(engine.holidays);

    // 이벤트 위임: 칸마다 리스너를 달지 않는다
    grid.addEventListener('dblclick', (e) => {
      if (isTouchUI()) return;
      const cell = (e.target as HTMLElement).closest<HTMLElement>('.cell');
      if (cell) this.onOpen(cell.dataset.date!, cell);
    });
    grid.addEventListener('click', (e) => {
      if (!isTouchUI()) return;
      const cell = (e.target as HTMLElement).closest<HTMLElement>('.cell');
      if (cell) this.onOpen(cell.dataset.date!, cell);
    });
    grid.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const cell = (e.target as HTMLElement).closest<HTMLElement>('.cell');
      if (cell) {
        e.preventDefault();
        this.onOpen(cell.dataset.date!, cell);
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.flushDirty();
    });
  }

  setHolidays(list: Holiday[]) {
    this.buildHolidayMap(list);
    for (const d of this.cells.keys()) this.markDirty(d);
  }

  private buildHolidayMap(list: Holiday[]) {
    this.holidayMap.clear();
    for (const h of list) {
      const a = this.holidayMap.get(h.date) ?? [];
      a.push(h.name);
      this.holidayMap.set(h.date, a);
    }
  }

  /** 보기를 바꾼다. null = 달 기준, 0~5 = 오늘이 든 주를 그 줄에. 바꾸면 오늘로 돌아간다 */
  setTodayRow(row: number | null) {
    this.todayRow = row === null ? null : Math.min(5, Math.max(0, Math.trunc(row)));
    this.goToday();
  }

  go(delta: number) {
    if (this.todayRow !== null) {
      this.monthOffset += delta;
      this.build();
      return;
    }
    const d = new Date(this.year, this.month0 + delta, 1);
    this.setMonth(d.getFullYear(), d.getMonth());
  }

  goToday() {
    const d = new Date();
    this.setMonth(d.getFullYear(), d.getMonth());
  }

  setMonth(year: number, month0: number) {
    const now = new Date();
    this.monthOffset = year * 12 + month0 - (now.getFullYear() * 12 + now.getMonth());
    this.year = year;
    this.month0 = month0;
    this.build();
  }

  /** 지금 보기의 42칸 날짜 */
  private dates(): string[] {
    if (this.todayRow === null) return monthCells(this.year, this.month0);
    const anchor = addMonthsClamped(new Date(), this.monthOffset);
    this.year = anchor.getFullYear();
    this.month0 = anchor.getMonth();
    return rollingCells(anchor, this.todayRow);
  }

  /** 달 전체를 만든다 (달을 바꿀 때만) */
  build() {
    const dates = this.dates();
    const rolling = this.todayRow !== null;
    this.title.textContent = rolling ? rangeTitle(dates[0], dates[41]) : `${this.year}년 ${this.month0 + 1}월`;
    this.cells.clear();
    this.dirty.clear();
    const frag = document.createDocumentFragment();
    dates.forEach((date, i) => {
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.dataset.date = date;
      cell.tabIndex = 0;
      cell.setAttribute('role', 'gridcell');
      const head = document.createElement('div');
      head.className = 'cell-head';
      const day = document.createElement('span');
      day.className = 'day';
      const dayNum = Number(date.slice(8));
      day.textContent = String(dayNum);
      const hol = document.createElement('span');
      hol.className = 'hol';
      const flag = document.createElement('span');
      flag.className = 'flag';
      // 오늘 기준 보기는 흐린 칸이 없으므로 1일에 월 배지를 붙인다
      if (rolling && dayNum === 1) {
        const mon = document.createElement('span');
        mon.className = 'mon';
        mon.textContent = `${Number(date.slice(5, 7))}월`;
        head.append(mon);
      }
      head.append(day, hol, flag);
      const body = document.createElement('div');
      body.className = 'cell-body';
      cell.append(head, body);
      const dow = i % 7;
      if (dow === 0) cell.classList.add('sun');
      if (dow === 6) cell.classList.add('sat');
      if (rolling) {
        // 달 경계선: 아래 칸·오른쪽 칸이 다른 달이면 그쪽 테두리를 굵게 해서 계단 모양으로 나눈다
        const month = date.slice(0, 7);
        if (i < 35 && dates[i + 7].slice(0, 7) !== month) cell.classList.add('mb-bottom');
        if (dow !== 6 && dates[i + 1].slice(0, 7) !== month) cell.classList.add('mb-right');
      } else if (Number(date.slice(5, 7)) - 1 !== this.month0) cell.classList.add('out');
      this.cells.set(date, cell);
      this.paint(date, cell);
      frag.append(cell);
    });
    this.grid.replaceChildren(frag);
  }

  /** 바뀐 날짜만 다시 그린다 */
  update(dates: string[]) {
    for (const d of dates) if (this.cells.has(d)) this.markDirty(d);
  }

  private markDirty(date: string) {
    if (document.hidden) {
      this.dirty.add(date);
      return;
    }
    const c = this.cells.get(date);
    if (c) this.paint(date, c);
  }

  private flushDirty() {
    for (const d of this.dirty) {
      const c = this.cells.get(d);
      if (c) this.paint(d, c);
    }
    this.dirty.clear();
  }

  /** 자정이 지나면 오늘 표시만 옮긴다 */
  refreshToday() {
    const prev = this.today;
    this.today = todayStr();
    // 오늘 기준 보기에서 주가 바뀌면(일요일 0시) 줄이 한 칸씩 올라가야 한다
    if (this.todayRow !== null && this.dates()[0] !== this.cells.keys().next().value) {
      this.build();
      return;
    }
    for (const d of [prev, this.today]) {
      const c = this.cells.get(d);
      if (c) c.classList.toggle('today', d === this.today);
    }
  }

  private paint(date: string, cell: HTMLElement) {
    const v = this.engine.view(date);
    const hol = this.holidayMap.get(date);
    cell.classList.toggle('today', date === this.today);
    cell.classList.toggle('holiday', !!hol);
    cell.classList.toggle('conflict', v.conflict);
    cell.classList.toggle('pending', v.pending);
    cell.dataset.color = v.color ?? '';
    // 머리 줄: [월 배지], 날짜, 공휴일, 충돌 표시
    const head = cell.firstElementChild!.children;
    const holEl = head[head.length - 2] as HTMLElement;
    const flagEl = head[head.length - 1] as HTMLElement;
    holEl.textContent = hol ? hol.join(', ') : '';
    holEl.title = holEl.textContent;
    flagEl.textContent = v.conflict ? '충돌' : '';
    (cell.lastElementChild as HTMLElement).textContent = v.content;
    cell.setAttribute('aria-label', `${date}${hol ? ' ' + hol.join(', ') : ''}${v.content ? ', 메모: ' + v.content.slice(0, 100) : ''}`);
  }

  cellEl(date: string) {
    return this.cells.get(date);
  }
}

export function isTouchUI(): boolean {
  return matchMedia('(max-width: 640px), (pointer: coarse)').matches;
}
