/*
 * When each route runs, for every date in the published schedule. Real dates rather than
 * "weekday" and "weekend", so holidays come out right.
 *
 * Times are minutes into a service day, which runs past midnight: 1500 on Friday is 1 AM Saturday.
 */
export type Window = [start: number, end: number, every: number];
export interface Moment { date: string; minute: number }
interface Day { trips: number; routes: Record<string, Window[]> }

export const DAY_STARTS = 240; // 4 AM: Night Owl is finishing and the first buses are leaving
const DAY = 1440;
const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const austin = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const utc = (date: string) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6)));
export const addDays = (date: string, n: number) => new Date(utc(date) + n * 864e5).toISOString().slice(0, 10).replaceAll('-', '');
export const weekday = (date: string) => new Date(utc(date)).getUTCDay();
export const dayName = (date: string) => NAMES[weekday(date)];
export const shortDate = (date: string) => new Date(utc(date)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });

export function time(minute: number): string {
  const m = Math.round(minute) % DAY, h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

export function now(at = Date.now()): Moment {
  const p = Object.fromEntries(austin.formatToParts(at).map((x) => [x.type, x.value]));
  const date = `${p.year}${p.month}${p.day}`, minute = Number(p.hour) * 60 + Number(p.minute);
  return minute < DAY_STARTS ? { date: addDays(date, -1), minute: minute + DAY } : { date, minute };
}

/** "Weekdays", "Monday to Thursday", "Friday and Saturday" */
function span(days: number[]): string {
  const full = (d: number) => NAMES[d % 7];
  if (days.length === 7) return 'Every day';
  if (days.join() === '1,2,3,4,5') return 'Weekdays';
  if (days.join() === '6,7') return 'Weekends';
  if (days.length > 2 && days[days.length - 1] - days[0] === days.length - 1) return `${full(days[0])} to ${full(days[days.length - 1])}`;
  return days.map(full).join(days.length === 2 ? ' and ' : ', ');
}

/** Same hours, give or take. */
const near = (a: Window[], b: Window[]) => a.length === b.length && a.every((w, i) => Math.abs(w[0] - b[i][0]) <= 20 && Math.abs(w[1] - b[i][1]) <= 30 && Math.abs(w[2] - b[i][2]) <= 5);

/** Timetables drift by a minute or two, so don't sound more exact than they are. */
export const pace = (every: number) => `every ${every < 20 ? every : Math.round(every / 5) * 5} min`;

export const say = (ws: Window[]) => (ws.length ? ws.map(([a, b, every]) => `${time(a)} to ${time(b)}${every ? `, about ${pace(every)}` : ''}`) : ['Not running']);

export class Hours {
  constructor(private readonly raw: { days: Day[]; dates: Record<string, number> }) {}

  private day(date: string): Day | undefined {
    return this.raw.days[this.raw.dates[date]];
  }

  windows(route: string, date: string): Window[] {
    return this.day(date)?.routes[route] ?? [];
  }

  /** Routes with a trip under way, and how often each runs. Null if the schedule doesn't cover the date. */
  running({ date, minute }: Moment): Map<string, Window> | null {
    if (!this.day(date)) return null;
    const on = new Map<string, Window>();
    // Yesterday's last trips and tomorrow's first ones can overlap either end of a service day
    for (const [d, m] of [[date, minute], [addDays(date, -1), minute + DAY], [addDays(date, 1), minute - DAY]] as const) {
      for (const [r, ws] of Object.entries(this.day(d)?.routes ?? {})) {
        const w = ws.find((x) => x[0] <= m && m <= x[1]);
        if (w && !on.has(r)) on.set(r, w);
      }
    }
    return on;
  }

  /** The next time a route starts up, looking a week ahead. */
  next(route: string, { date, minute }: Moment): Moment | null {
    for (let i = -1; i < 8; i++) {
      const d = addDays(date, i), w = this.windows(route, d).find((x) => x[0] > minute - i * DAY);
      if (w) return { date: d, minute: w[0] };
    }
    return null;
  }

  /** Far fewer trips than that day of the week usually has, as on a holiday. */
  reduced(date: string): boolean {
    const like = Object.keys(this.raw.dates).filter((d) => weekday(d) === weekday(date)).map((d) => this.day(d)!.trips).sort((a, b) => a - b);
    return (this.day(date)?.trips ?? 0) < 0.85 * (like[like.length >> 1] ?? 0);
  }

  /** The timetable people mean by "usually", one line per run of days that match. */
  usual(route: string, from: string): { days: string; windows: Window[] }[] {
    const groups: { days: number[]; windows: Window[] }[] = [];
    for (const d of [1, 2, 3, 4, 5, 6, 7]) {
      const windows = this.typical(route, d % 7, from), same = groups.find((g) => near(g.windows, windows));
      if (same) same.days.push(d);
      else groups.push({ days: [d], windows });
    }
    return groups.map((g) => ({ days: span(g.days) + (g.windows[0]?.[0] >= DAY - 30 ? ' nights' : ''), windows: g.windows })).map((g) => ({ ...g, days: g.days.replace('Every day nights', 'Every night') }));
  }

  /** Days in the coming week when this route keeps different hours. */
  exceptions(route: string, from: string): { date: string; windows: Window[] }[] {
    return Array.from({ length: 8 }, (_, i) => addDays(from, i)).filter((d) => this.day(d)).map((date) => ({ date, windows: this.windows(route, date) })).filter((x) => !near(x.windows, this.typical(route, weekday(x.date), from)));
  }

  private typical(route: string, day: number, from: string): Window[] {
    const seen = new Map<string, number>();
    // The next few weeks, since timetables change with the seasons, but not the holidays among them
    for (let i = 0; i < 28; i++) {
      const d = addDays(from, i);
      if (weekday(d) !== day || !this.day(d) || this.reduced(d)) continue;
      const key = JSON.stringify(this.windows(route, d));
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    const [best] = [...seen].sort((a, b) => b[1] - a[1]);
    return best ? JSON.parse(best[0]) : [];
  }
}

export async function loadHours(): Promise<Hours> {
  const r = await fetch('./data/hours.json');
  if (!r.ok) throw new Error(`hours.json: ${r.status}`);
  return new Hours(await r.json());
}
