import '@fontsource/barlow-semi-condensed/latin-400.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/noto-sans/latin-400.css';
import '@fontsource/noto-sans/latin-700.css';
import 'maplibre-gl/dist/maplibre-gl.css';
import './app.css';
import { fetchFeed, parseTripUpdates, parseVehicles, TRIP_UPDATES, VEHICLES } from './feed';
import { inDiagram, isNight, LINES, STATIONS, stationStops } from './diagram';
import { loadHours } from './hours';
import { loadNetwork } from './network';
import { motionOk, TransitMap, type Mode } from './map';
import { Panel, type View } from './panel';
import { Fleet, STALE_S } from './vehicles';
import { When } from './when';

const $ = (id: string) => document.getElementById(id)!;
const status = (text: string) => { $('status').textContent = text; };

async function main() {
  status('Loading the map…');
  const [net, hours] = await Promise.all([loadNetwork(), loadHours(), document.fonts.load('600 27px "Barlow Semi Condensed"')]);
  const fleet = new Fleet(net);
  const map = new TransitMap($('map'), net, (hit) => {
    if (when.isOpen) when.setOpen(false);
    if (!hit) show({ at: 'home' }, false);
    else if ('vehicle' in hit) show({ at: 'vehicle', id: hit.vehicle });
    else if ('stop' in hit) show({ at: 'stop', ix: hit.stop });
    else if ('station' in hit) show({ at: 'station', ix: hit.station });
    else show(hit.routes.length === 1 ? { at: 'route', id: hit.routes[0] } : { at: 'choose', routes: hit.routes }, false);
  }, (mode: Mode) => {
    document.body.dataset.mode = mode;
    panel.lineColors = mode === 'diagram';
    panel.render();
    for (const b of document.querySelectorAll<HTMLElement>('#modes button')) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
  });
  const panel = new Panel($('sign'), $('body'), net, fleet, hours, show);
  const when = new When($('when'), hours, net, updateService);

  /** Bring everything into line with the time being looked at, which is usually now. */
  function updateService() {
    const { moment, picked } = when;
    const due = hours.running(moment);
    const on = due && new Set(due.keys());
    // The night sheet takes over once Night Owl is out and the day's last few trips are winding down
    const night = !!on && [...on].some(isNight) && LINES.filter((l) => !l.night && on.has(l.id)).length <= 5;
    // A late bus is still running, whatever the timetable says
    if (on && !picked) for (const v of fleet.all()) if (Date.now() / 1000 - v.fix.time < STALE_S) on.add(v.route.id);
    panel.service = { moment, picked: picked !== null, night, on };
    document.body.dataset.sheet = night ? 'night' : 'day';
    map.setService(on && [...on].sort(), night, picked === null);
    when.refresh();
    panel.renderBody();
  }

  function show(view: View, move = true) {
    // Some things only exist on one of the views, so switch when they're opened from the other.
    const route = view.at === 'route' ? view.id : view.at === 'vehicle' ? fleet.get(view.id)?.v.route.id : undefined;
    if (map.mode === 'diagram' && (view.at === 'stop' || (route && !map.covers(route)))) map.setMode('map', false);
    // Whole routes read best from above; single vehicles and stops are worth seeing up close.
    if (view.at === 'route' && move && map.tilted) map.setMode('map', false);
    else if (view.at !== 'home' && map.mode === 'orbit') map.setMode('3d', false);
    const was = panel.view.at;
    panel.view = view;
    document.body.classList.toggle('open', view.at !== 'home');
    if (view.at !== 'home') (document.activeElement as HTMLElement | null)?.blur();
    panel.render();
    $('body').scrollTop = 0;
    if (view.at === 'home') {
      map.highlight(null);
      if (move && was !== 'home' && map.mode === 'diagram') map.fitDiagram();
    }
    if (view.at === 'choose') map.highlight(view.routes);
    if (view.at === 'route') {
      const main = net.mainPatterns(view.id);
      map.highlight([view.id], main.flatMap((p) => p.st.map((i) => net.stops[i])));
      if (move && map.mode === 'diagram') map.fitDiagram([view.id]);
      else if (move) map.fit(main);
    }
    if (view.at === 'station') {
      map.highlight(STATIONS[view.ix].lines, stationStops(net, STATIONS[view.ix]), null, null, view.ix);
      if (move) map.goStation(view.ix);
    }
    if (view.at === 'stop') {
      const s = net.stops[view.ix];
      map.highlight([...s.routes], [s], s.ix);
      if (move) map.go(s.pos);
    }
    if (view.at === 'vehicle') {
      const t = fleet.get(view.id);
      if (t) {
        map.highlight([t.v.route.id], t.v.pattern?.st.slice(t.v.nextStop).map((i) => net.stops[i]) ?? [], t.v.pattern ? t.v.pattern.st[t.v.nextStop] : null, view.id);
        if (map.mode !== 'diagram') map.follow(view.id, t.shown.pos, map.tilted ? 17.2 : 14.5);
      }
    }
    const hash = view.at === 'route' ? `#route=${view.id}` : view.at === 'stop' ? `#stop=${net.stops[view.ix].id}` : '';
    history.replaceState(null, '', hash || location.pathname + location.search);
    if (view.at === 'stop' || view.at === 'station' || view.at === 'vehicle') void refreshArrivals();
  }

  /* Live positions: every 15 s, and only while someone is looking. */
  let good = 0;
  async function refreshVehicles() {
    try {
      const { vehicles, time } = parseVehicles(await fetchFeed(VEHICLES));
      fleet.update(vehicles, performance.now());
      good = time;
      updateService();
    } catch (e) {
      console.warn('Vehicle feed', e);
    }
    const age = Date.now() / 1000 - good;
    status(!good ? 'Live positions aren’t loading. Trying again every 15 seconds.' : age > 120 ? `Live positions stopped updating ${Math.round(age / 60)} minutes ago.` : '');
  }

  /* Arrival predictions are ~15x bigger, so only fetch them when a stop or vehicle is open. */
  let arrivalsAt = 0, loading = false;
  async function refreshArrivals() {
    if (loading || Date.now() - arrivalsAt < 25_000) return;
    loading = true;
    try {
      panel.updates = parseTripUpdates(await fetchFeed(TRIP_UPDATES));
      panel.updatesFailed = false;
      arrivalsAt = Date.now();
    } catch (e) {
      console.warn('Arrivals feed', e);
      panel.updatesFailed = true;
      if (Date.now() - arrivalsAt > 180_000) panel.updates = null; // Better no times than old ones.
    }
    loading = false;
    panel.renderBody();
  }

  if (import.meta.env.DEV) Object.assign(window, { map, fleet, net });
  panel.render();
  await map.ready();
  // The morph paints station names itself, so it needs their font
  void Promise.all([400, 700].map((w) => document.fonts.load(`${w} 34px "Noto Sans"`))).then(() => { if (motionOk()) setTimeout(() => map.prepare(), 2500); });
  map.highlight(null);
  updateService();
  map.setMode('diagram');
  status('Finding buses…');
  await refreshVehicles();

  const [key, value] = location.hash.slice(1).split('=');
  if (key === 'route' && net.routes.has(value)) show({ at: 'route', id: value });
  else if (key === 'stop' && net.stopById.has(value)) show({ at: 'stop', ix: net.stopById.get(value)!.ix });

  setInterval(() => {
    if (document.hidden) return;
    void refreshVehicles();
    if (panel.view.at === 'stop' || panel.view.at === 'station' || panel.view.at === 'vehicle') void refreshArrivals();
  }, 15_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshVehicles(); });
  setInterval(() => panel.tick(), 1000);
  setInterval(updateService, 20_000);

  // On phones the credits cover the map, so fold them behind the (i) after a moment.
  if (innerWidth < 1000) setTimeout(() => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'), 6000);

  // Unfolding a phone or turning it reshapes the screen, so frame the diagram again. Height alone
  // changes whenever the browser's address bar slides away, which isn't a reason to move the map.
  let width = innerWidth;
  addEventListener('resize', () => {
    if (innerWidth === width) return;
    width = innerWidth;
    if (map.mode === 'diagram' && panel.view.at === 'home') map.fitDiagram();
  });

  let last = 0;
  const every = motionOk() ? 50 : 1000;
  const frame = (now: number) => {
    map.turn(now);
    if (now - last >= every || map.busy) {
      last = now;
      map.draw(fleet, now);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  $('modes').addEventListener('click', (e) => {
    const mode = (e.target as HTMLElement).closest('button')?.dataset.mode as Mode | undefined;
    if (!mode) return;
    // Keep whatever is selected when switching, unless the new view can't show it.
    const v = panel.view;
    if (mode === 'diagram' && v.at === 'stop') {
      const s = net.stops[v.ix], at = (night: boolean) => STATIONS.findIndex((st) => st.night === night && stationStops(net, st).includes(s));
      const { night } = panel.service, ix = at(night) >= 0 ? at(night) : at(!night);
      show(ix >= 0 ? { at: 'station', ix } : { at: 'home' }, false);
    }
    const route = v.at === 'route' ? v.id : v.at === 'vehicle' ? fleet.get(v.id)?.v.route.id : undefined;
    if (v.at !== 'home' && (mode === 'orbit' || (mode === 'diagram' && (v.at === 'choose' || (route && !inDiagram(route)))))) show({ at: 'home' }, false);
    map.setMode(mode);
  });
  $('locate').addEventListener('click', () => {
    if (map.mode === 'orbit') map.setMode('3d', false);
    if (map.mode === 'diagram') map.setMode('map', false); // the diagram isn't to scale
    navigator.geolocation.getCurrentPosition(
      (p) => map.go([p.coords.longitude, p.coords.latitude], 15.5),
      () => { status('Location is off for this site. Turn it on in your browser to use Near me.'); setTimeout(() => status(''), 6000); },
      { maximumAge: 60_000, timeout: 10_000 },
    );
  });
  addEventListener('keydown', (e) => { if (e.key !== 'Escape') return;
    if (when.isOpen) when.setOpen(false);
    else show({ at: 'home' });
  });
}

main().catch((e) => {
  console.error(e);
  status('The map couldn’t start. Reload the page to try again.');
});
