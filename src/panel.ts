import type { TripUpdate } from './feed';
import { inDiagram, isNight, LINE_COLOR, STATIONS, stationStops } from './diagram';
import { addDays, dayName, type Hours, type Moment, now, pace, say, shortDate, time } from './hours';
import type { LngLat } from './geo';
import { byKind, COLOR, KINDS, tier, type Network, type Route, type Stop } from './network';
import { STALE_S, type Fleet, type Vehicle } from './vehicles';

export type View =
  | { at: 'home' }
  | { at: 'route'; id: string }
  | { at: 'vehicle'; id: string }
  | { at: 'stop'; ix: number }
  | { at: 'station'; ix: number }
  | { at: 'choose'; routes: string[] };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' });
const isHead = (h: string) => (h ? `to ${esc(h)}` : '');

export function when(time: number, now: number): string {
  const min = Math.floor((time - now) / 60);
  return min < 1 ? 'Now' : min < 60 ? `${min} min` : clock.format(time * 1000);
}

export function ago(s: number): string {
  return s < 90 ? `${Math.max(0, Math.round(s))} seconds ago` : `${Math.round(s / 60)} minutes ago`;
}

const tomorrow = (date: string) => addDays(date, 1);

/**
 * What to search for so Google Maps opens a stop's own page. Google has the same stop names, from
 * the same schedule, but no way to link by stop ID. A bare "Riverside/Burton" finds the street
 * instead, so those need "bus stop" in front; names like "Mueller Tower Station SB" do better without.
 */
export function googleName(name: string, id: string, shared: boolean): string {
  const distinct = /\b(Station|NB|SB|EB|WB|Transit Center|Park & Ride)\b/i.test(name);
  return `${distinct ? '' : 'bus stop '}${name}${shared ? ` Stop ID: ${id}` : ''}, Austin, TX`;
}

/** Links out to Google, for what this map can't do: photos of the street, and what's around. */
function elsewhere([lon, lat]: LngLat, search: string): string {
  const at = `${lat.toFixed(5)}%2C${lon.toFixed(5)}`;
  const link = (href: string, text: string) => `<a href="https://www.google.com/maps/${href}" target="_blank" rel="noopener">${text}</a>`;
  return `<p class="out">${link(`search/?api=1&amp;query=${esc(encodeURIComponent(search))}`, 'Google Maps')}${link(`@?api=1&amp;map_action=pano&amp;viewpoint=${at}`, 'Street View')}</p>`;
}

export class Panel {
  view: View = { at: 'home' };
  query = '';
  updates: TripUpdate[] | null = null;
  updatesFailed = false;
  /** The time being looked at. Usually the present. */
  service: { moment: Moment; picked: boolean; night: boolean; on: Set<string> | null } = { moment: now(), picked: false, night: false, on: null };

  constructor(private readonly sign: HTMLElement, private readonly body: HTMLElement, private readonly net: Network, private readonly fleet: Fleet, private readonly hours: Hours, private readonly go: (v: View) => void) {
    const click = (e: Event) => {
      const el = (e.target as Element).closest<HTMLElement>('[data-go]');
      if (el) this.go(JSON.parse(el.dataset.go!));
    };
    sign.addEventListener('click', (e) => {
      if ((e.target as Element).id === 'toggle') this.setOpen(!document.body.classList.contains('open'));
      else click(e);
    });
    body.addEventListener('click', click);
    sign.addEventListener('input', (e) => {
      this.query = (e.target as HTMLInputElement).value;
      this.renderBody();
    });
    sign.addEventListener('focusin', (e) => {
      if ((e.target as Element).id === 'search') this.setOpen(true);
    });
  }

  /** Closed, only the search bar (or the name of what's selected) shows, and the map gets the room. */
  setOpen(open: boolean) {
    document.body.classList.toggle('open', open);
    const button = document.getElementById('toggle');
    if (!button) return;
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Hide' : this.view.at === 'home' ? 'Routes' : 'Show';
  }

  render() {
    document.body.dataset.view = this.view.at;
    this.sign.innerHTML = this.header();
    this.setOpen(document.body.classList.contains('open'));
    this.renderBody();
  }

  renderBody() {
    // Live data re-renders this often, so keep keyboard focus on the same item.
    const key = (document.activeElement as HTMLElement | null)?.dataset?.go;
    const html = this[this.view.at]();
    if (this.body.innerHTML !== html) this.body.innerHTML = html;
    if (key) this.body.querySelector<HTMLElement>(`[data-go='${CSS.escape(key)}']`)?.focus({ preventScroll: true });
    this.tick();
  }

  /** Cheap once-a-second refresh of the "seen ... ago" text. */
  tick() {
    const el = document.getElementById('age');
    const v = this.view.at === 'vehicle' ? this.fleet.get(this.view.id)?.v : undefined;
    if (!el || !v) return;
    const s = Date.now() / 1000 - v.fix.time;
    el.textContent = `Last seen ${ago(s)}`;
    el.classList.toggle('stale', s > STALE_S);
  }

  /** Set while the diagram is showing, where every line has a colour of its own. */
  lineColors = false;

  private badge(r: Route) {
    const color = (this.lineColors && LINE_COLOR.get(r.id)) || COLOR[r.kind];
    return `<b class="badge" style="background:${color}${this.lineColors && isNight(r.id) ? ';color:#171a21' : ''}">${esc(r.short)}</b>`;
  }

  private link(v: View, inner: string, cls = 'row') {
    return `<button type="button" class="${cls}" data-go='${esc(JSON.stringify(v))}'>${inner}</button>`;
  }

  private header(): string {
    const v = this.view;
    const toggle = '<button type="button" id="toggle" aria-controls="body"></button>';
    if (v.at === 'home') {
      return `<h1>Austin, by transit</h1><div class="bar">${toggle}<input id="search" type="search" placeholder="Find a route or stop" aria-label="Find a route or stop" autocomplete="off" value="${esc(this.query)}"></div>`;
    }
    const back = this.link({ at: 'home' }, 'All routes', 'back');
    const sign = (n: string, text: string) => `<div class="bar">${back}${toggle}</div><h1 class="blind">${n ? `<span>${esc(n)}</span> ` : ''}${esc(text)}</h1>`;
    if (v.at === 'route') {
      const r = this.net.routes.get(v.id)!;
      return sign(r.short, r.name);
    }
    if (v.at === 'vehicle') {
      const t = this.fleet.get(v.id)?.v;
      return t ? sign(t.route.short, t.pattern?.h || t.route.name) : sign('', 'Trip ended');
    }
    if (v.at === 'stop') return sign('', this.net.stops[v.ix].name);
    if (v.at === 'station') return sign('', STATIONS[v.ix].name);
    return sign('', 'Which route?');
  }

  private routeRow(r: Route, live: Map<string, number>) {
    const n = live.get(r.id) ?? 0;
    return this.link({ at: 'route', id: r.id }, `${this.badge(r)}<span>${esc(r.name)}</span><small>${this.state(r, n)}</small>`, this.isOn(r) ? 'row' : 'row idle');
  }

  private isOn(r: Route) {
    return this.service.on?.has(r.id) ?? true;
  }

  /** A few words on a route at the time being looked at. */
  private state(r: Route, live: number): string {
    const { moment, picked } = this.service;
    if (live) return `${live} live`;
    const w = this.hours.running(moment)?.get(r.id);
    if (w) return w[2] && picked ? pace(w[2]) : '';
    const next = this.hours.next(r.id, moment);
    if (!next) return 'not running';
    return `from ${next.minute - moment.minute + (next.date > moment.date ? 1440 : 0) < 1440 && next.date <= tomorrow(moment.date) ? time(next.minute) : dayName(next.date)}`;
  }

  private live() {
    const n = new Map<string, number>();
    if (this.service.picked) return n; // positions are only known for the present
    for (const v of this.fleet.all()) n.set(v.route.id, (n.get(v.route.id) ?? 0) + 1);
    return n;
  }

  private home(): string {
    const live = this.live();
    const q = this.query.trim().toLowerCase();
    if (q) {
      const words = q.split(/\s+/);
      const has = (s: string) => words.every((w) => s.toLowerCase().includes(w));
      const routes = [...this.net.routes.values()].filter((r) => has(`${r.short} ${r.name}`)).sort((a, b) => Number(b.short === q) - Number(a.short === q) || byKind(a, b));
      const exact = routes.some((r) => r.short === q); // "801" means the route, not 1801 S 1st
      const stops = this.net.stops.filter((s) => s.id === q || (!exact && has(s.name))).slice(0, 25);
      if (!routes.length && !stops.length) return `<p class="note">Nothing matches “${esc(this.query.trim())}”. Try a route number, a street, or the stop ID printed on the sign.</p>`;
      return routes.map((r) => this.routeRow(r, live)).join('') + (stops.length ? `<h2>Stops</h2>${stops.map((s) => this.stopRow(s)).join('')}` : '');
    }
    const all = [...this.net.routes.values()].sort((a, b) => Number(this.isOn(b)) - Number(this.isOn(a)) || byKind(a, b));
    if (this.lineColors) {
      const row = (r: Route) => this.routeRow(r, live);
      const here = (r: Route) => inDiagram(r.id) && isNight(r.id) === this.service.night;
      return `<h2>On this diagram</h2>${all.filter(here).map(row).join('')}<h2>Other routes</h2>${all.filter((r) => !here(r)).map(row).join('')}`;
    }
    return KINDS.flatMap((k) => {
      const rs = all.filter((r) => r.kind === k.kind);
      if (k.kind !== 'local') return [{ label: k.label, rs }];
      return [{ label: 'Frequent local', rs: rs.filter((r) => tier(r) === 'frequent') }, { label: 'Local', rs: rs.filter((r) => tier(r) !== 'frequent') }];
    }).filter((g) => g.rs.length).map((g) => `<h2>${g.label}</h2>${g.rs.map((r) => this.routeRow(r, live)).join('')}`).join('');
  }

  private stopRow(s: Stop) {
    return this.link({ at: 'stop', ix: s.ix }, `<span>${esc(s.name)}<small>Stop ${esc(s.id)}, routes ${this.net.routesAt(s.routes).map((r) => esc(r.short)).join(', ')}</small></span>`);
  }

  private choose(): string {
    const live = this.live();
    const v = this.view as Extract<View, { at: 'choose' }>;
    return `<p class="note">These all run along the line you tapped.</p>${this.net.routesAt(v.routes).map((r) => this.routeRow(r, live)).join('')}`;
  }

  private route(): string {
    const { id } = this.view as Extract<View, { at: 'route' }>;
    const vs = this.fleet.all().filter((v) => v.route.id === id);
    const list = vs.sort((a, b) => (a.pattern?.d ?? 0) - (b.pattern?.d ?? 0) || a.nextStop - b.nextStop).map((v) => this.vehicleRow(v)).join('');
    const dirs = this.net.mainPatterns(id).map((p) => `<details><summary>Stops ${isHead(p.h)}</summary>${p.st.map((ix) => this.link({ at: 'stop', ix }, esc(this.net.stops[ix].name), 'stopline')).join('')}</details>`).join('');
    return `<h2>Out right now</h2>${list || `<p class="note">${this.quiet(id)}</p>`}${this.timetable(id)}<h2>Stops</h2>${dirs}`;
  }

  /** Why there's nothing to see on a route at the moment. */
  private quiet(id: string): string {
    const at = now();
    if (this.hours.running(at)?.has(id) ?? true) return 'Nothing on this route is reporting a location right now.';
    const next = this.hours.next(id, at);
    if (!next) return 'This route isn’t scheduled in the coming week.';
    const late = next.minute >= 1440;
    return `Not running now. Starts again ${next.date === at.date ? (late ? 'tonight' : 'today') : `${dayName(next.date)}${late ? ' night' : ''}`} at ${time(next.minute)}.`;
  }

  private timetable(id: string): string {
    const today = now().date;
    const row = (label: string, ws: Parameters<typeof say>[0], cls = '') => `<tr class="${cls}"><th scope="row">${label}</th><td>${say(ws).join('<br>')}</td></tr>`;
    const usual = this.hours.usual(id, today).filter((g) => g.windows.length || g.days !== 'Every day');
    return `<h2>Hours</h2><table>${usual.map((g) => row(g.days, g.windows)).join('')}${this.hours.exceptions(id, today).map((x) => row(shortDate(x.date), x.windows, 'special')).join('')}</table>`;
  }

  private vehicleRow(v: Vehicle) {
    const next = v.pattern && this.net.stops[v.pattern.st[v.nextStop]];
    return this.link({ at: 'vehicle', id: v.id }, `<span>${v.pattern?.h ? `To ${esc(v.pattern.h)}` : `Vehicle ${esc(v.id)}`}${next ? `<small>Next stop ${esc(next.name)}</small>` : ''}</span>`);
  }

  private waiting() {
    return this.updatesFailed ? '<p class="note">Arrival times aren’t loading. Trying again shortly.</p>' : '<p class="note">Loading arrival times…</p>';
  }

  private vehicle(): string {
    const { id } = this.view as Extract<View, { at: 'vehicle' }>;
    const v = this.fleet.get(id)?.v;
    if (!v) return '<p class="note">This vehicle is no longer reporting a trip. It may have reached the end of the line.</p>';
    const route = this.link({ at: 'route', id: v.route.id }, `${this.badge(v.route)}<span>${esc(v.route.name)}<small>Show the whole route</small></span>`);
    const head = `<p id="age" class="age"></p>${v.pattern && !v.onRoute ? '<p class="note">It’s away from its usual route, so it may be on a detour.</p>' : ''}${route}`;
    if (!v.pattern) return head;
    if (!this.updates) return head + this.waiting();
    const now = Date.now() / 1000;
    const times = new Map(this.updates.find((u) => u.tripId === v.fix.tripId)?.stops.filter((s) => !s.skipped).map((s) => [s.stopId, s.time]));
    const rows = v.pattern.st.slice(v.nextStop).map((ix) => {
      const s = this.net.stops[ix], t = times.get(s.id);
      return this.link({ at: 'stop', ix }, `<span>${esc(s.name)}</span><time>${t && t > now - 60 ? when(t, now) : ''}</time>`, 'stopline');
    });
    return `${head}<h2>Next stops</h2>${rows.join('')}`;
  }

  private google(s: Stop) {
    return googleName(s.name, s.id, this.net.stops.some((x) => x !== s && x.name === s.name));
  }

  private stop(): string {
    const s = this.net.stops[(this.view as Extract<View, { at: 'stop' }>).ix];
    const routes = `<h2>Routes here</h2>${this.net.routesAt(s.routes).map((r) => this.routeRow(r, this.live())).join('')}<p class="note">Stop ID ${esc(s.id)}</p>`;
    return elsewhere(s.pos, this.google(s)) + (this.updates ? this.departures([s.ix], 10) : this.waiting()) + routes;
  }

  /** A station on the diagram stands for every stop around it that its lines use. */
  private station(): string {
    const st = STATIONS[(this.view as Extract<View, { at: 'station' }>).ix];
    const stops = stationStops(this.net, st);
    const lines = `<h2>Lines here</h2>${this.net.routesAt(st.lines).map((r) => this.routeRow(r, this.live())).join('')}`;
    const list = stops.length ? `<h2>Stops</h2>${stops.map((s) => this.stopRow(s)).join('')}` : '';
    // Google has a page per stop, not per station, so use the stop with the most of its lines
    const busiest = [...stops].sort((a, b) => st.lines.filter((r) => b.routes.has(r)).length - st.lines.filter((r) => a.routes.has(r)).length)[0];
    return elsewhere(st.at, busiest ? this.google(busiest) : `${st.at[1]},${st.at[0]}`) + (this.updates ? this.departures(stops.map((s) => s.ix), 12, st.lines) : this.waiting()) + lines + list;
  }

  private departures(stops: number[], limit: number, only?: string[]): string {
    const now = Date.now() / 1000;
    const byTrip = new Map(this.fleet.all().map((v) => [v.fix.tripId, v]));
    const ids = new Map(stops.map((ix) => [this.net.stops[ix].id, ix]));
    const seen = new Set<string>();
    const due = this.updates!
      .filter((u) => !u.canceled)
      .flatMap((u) => u.stops.filter((x) => ids.has(x.stopId) && !x.skipped && x.time > now - 30).map((x) => ({ u, time: x.time, ix: ids.get(x.stopId)! })))
      // The last stop of a trip is only useful for getting off.
      .filter(({ u, ix }) => { const p = this.net.patternFor(u.tripId); return (!p || p.st[p.st.length - 1] !== ix) && (!only || only.includes(p?.r ?? u.routeId)); })
      .sort((a, b) => a.time - b.time)
      .filter(({ u }) => !seen.has(u.tripId) && seen.add(u.tripId))
      .slice(0, limit);
    const rows = due.map(({ u, time }) => {
      const p = this.net.patternFor(u.tripId), r = this.net.routes.get(p?.r ?? u.routeId), v = byTrip.get(u.tripId);
      if (!r) return '';
      const inner = `${this.badge(r)}<span>${p?.h ? `To ${esc(p.h)}` : esc(r.name)}<small>${v ? 'On its way' : 'Not started yet'}</small></span><time>${when(time, now)}</time>`;
      return this.link(v ? { at: 'vehicle', id: v.id } : { at: 'route', id: r.id }, inner, v ? 'row' : 'row idle');
    });
    return `${this.service.picked ? '<p class="note">Arrival times are for right now, not the time you picked.</p>' : ''}<h2>Leaving next</h2>${rows.join('') || '<p class="note">Nothing due here in the next few hours.</p>'}`;
  }
}
