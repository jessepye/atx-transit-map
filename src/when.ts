import { addDays, DAY_STARTS, dayName, type Hours, type Moment, now, shortDate, time } from './hours';
import type { Kind, Network } from './network';

/*
 * The clock in the corner. It says what's running now, and opens into a way to look at any other
 * hour of the coming week.
 */
const END = DAY_STARTS + 1440, STEP = 15;

export class When {
  /** Null follows the real clock. */
  picked: Moment | null = null;
  private open = false;

  constructor(private readonly el: HTMLElement, private readonly hours: Hours, private readonly net: Network, private readonly changed: () => void) {
    el.addEventListener('click', (e) => {
      const b = (e.target as Element).closest('button');
      if (!b) return;
      if (b.id === 'clock') this.setOpen(!this.open);
      else this.pick(b.dataset.date ? { date: b.dataset.date, minute: this.moment.minute } : null);
    });
    el.addEventListener('input', (e) => this.pick({ date: this.moment.date, minute: Number((e.target as HTMLInputElement).value) }));
    this.build();
  }

  get moment(): Moment {
    return this.picked ?? now();
  }

  get isOpen() {
    return this.open;
  }

  setOpen(open: boolean) {
    this.open = open;
    this.build();
  }

  private pick(m: Moment | null) {
    this.picked = m;
    this.changed();
  }

  private kind(id: string): Kind | undefined {
    return this.net.routes.get(id)?.kind;
  }

  private summary(): string {
    const m = this.moment, on = this.hours.running(m);
    if (!on) return 'No schedule for this date';
    const kinds = [...on.keys()].map((r) => this.kind(r)), owls = kinds.filter((k) => k === 'night').length;
    if (!on.size) {
      const first = [...this.net.routes.keys()].map((r) => this.hours.next(r, m)).filter((x) => x !== null).sort((a, b) => a.date.localeCompare(b.date) || a.minute - b.minute)[0];
      return first ? `Nothing running until ${time(first.minute)}` : 'Nothing running';
    }
    if (owls && owls === on.size) return 'Night Owl buses only';
    return `${on.size} ${on.size === 1 ? 'route' : 'routes'} running${kinds.includes('rail') ? '' : ', no trains'}`;
  }

  /** The skeleton. Kept separate from refresh() so dragging the slider never replaces the slider. */
  private build() {
    const today = now().date;
    const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
    this.el.innerHTML = `${this.open ? `<div id="when-card">
      <div id="days" role="group" aria-label="Day">${days.map((d, i) => `<button type="button" data-date="${d}" aria-label="${shortDate(d)}">${i ? dayName(d).slice(0, 3) : 'Today'}</button>`).join('')}</div>
      <p id="when-note"></p>
      <svg id="busy" viewBox="0 0 96 30" preserveAspectRatio="none" aria-hidden="true"></svg>
      <input id="hour" type="range" min="${DAY_STARTS}" max="${END}" step="${STEP}" aria-label="Time of day">
      <div id="ticks" aria-hidden="true"><span>4 AM</span><span>10 AM</span><span>4 PM</span><span>10 PM</span><span>4 AM</span></div>
      </div>` : ''}<div id="when-bar"><button type="button" id="clock" aria-expanded="${this.open}" aria-label="Choose a time"><b></b><small></small></button>${'<button type="button" id="to-now">Back to now</button>'}</div>`;
    this.refresh();
  }

  refresh() {
    const m = this.moment, $ = <T extends Element>(q: string) => this.el.querySelector<T>(q);
    const late = m.minute >= 1440 ? `${dayName(m.date).slice(0, 3)} night, ` : `${dayName(m.date).slice(0, 3)} `;
    $('#clock b')!.textContent = `${this.picked ? late : ''}${time(m.minute)}`;
    $('#clock small')!.textContent = this.summary();
    $<HTMLElement>('#to-now')!.hidden = !this.picked;
    this.el.classList.toggle('picked', this.picked !== null);
    if (!this.open) return;
    for (const b of this.el.querySelectorAll<HTMLElement>('#days button')) b.setAttribute('aria-pressed', String(b.dataset.date === m.date));
    const hour = $<HTMLInputElement>('#hour')!;
    if (document.activeElement !== hour || !this.picked) hour.value = String(m.minute);
    hour.setAttribute('aria-valuetext', `${time(m.minute)}, ${this.summary()}`);
    $('#when-note')!.textContent = `${shortDate(m.date)}${this.hours.reduced(m.date) ? ': reduced service all day' : ''}`;
    const counts = Array.from({ length: 96 }, (_, i) => {
      const on = [...(this.hours.running({ date: m.date, minute: DAY_STARTS + i * STEP })?.keys() ?? [])];
      return { n: on.length, owl: on.length > 0 && on.every((r) => this.kind(r) === 'night') };
    });
    const most = 62; // about the busiest hour of an ordinary weekday, so days compare fairly
    const here = (m.minute - DAY_STARTS) / STEP;
    $('#busy')!.innerHTML = counts.map(({ n, owl }, i) => {
      const h = n ? Math.max(1.5, Math.min(30, (30 * n) / most)) : 0;
      return `<rect x="${i}" y="${30 - h}" width="1.03" height="${h}" class="${owl ? 'owl' : ''}${i <= here && here < i + 1 ? ' here' : ''}"/>`;
    }).join('');
  }
}
