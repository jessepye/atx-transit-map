import '@fontsource/barlow-semi-condensed/latin-400.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import 'maplibre-gl/dist/maplibre-gl.css';
import './app.css';
import { fetchFeed, parseTripUpdates, parseVehicles, TRIP_UPDATES, VEHICLES } from './feed';
import { loadNetwork } from './network';
import { motionOk, TransitMap } from './map';
import { Panel, type View } from './panel';
import { Fleet } from './vehicles';

const $ = (id: string) => document.getElementById(id)!;
const status = (text: string) => { $('status').textContent = text; };

async function main() {
  status('Loading the map…');
  const [net] = await Promise.all([loadNetwork(), document.fonts.load('600 27px "Barlow Semi Condensed"')]);
  const fleet = new Fleet(net);
  const map = new TransitMap($('map'), net, (hit) => {
    document.body.classList.remove('searching');
    if (!hit) show({ at: 'home' });
    else if ('vehicle' in hit) show({ at: 'vehicle', id: hit.vehicle });
    else if ('stop' in hit) show({ at: 'stop', ix: hit.stop });
    else show(hit.routes.length === 1 ? { at: 'route', id: hit.routes[0] } : { at: 'choose', routes: hit.routes }, false);
  });
  const panel = new Panel($('sign'), $('body'), net, fleet, show);

  function show(view: View, move = true) {
    const before = panel.view.at;
    panel.view = view;
    document.body.classList.remove('searching');
    if (view.at !== 'home') (document.activeElement as HTMLElement | null)?.blur();
    panel.render();
    $('body').scrollTop = 0;
    if (view.at === 'home') map.highlight(null);
    if (view.at === 'choose') map.highlight(view.routes);
    if (view.at === 'route') {
      const main = net.mainPatterns(view.id);
      map.highlight([view.id], main.flatMap((p) => p.st.map((i) => net.stops[i])));
      if (move) map.fit(main);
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
        if (move && before !== 'home') map.go(t.shown.pos, 14);
      }
    }
    const hash = view.at === 'route' ? `#route=${view.id}` : view.at === 'stop' ? `#stop=${net.stops[view.ix].id}` : '';
    history.replaceState(null, '', hash || location.pathname + location.search);
    if (view.at === 'stop' || view.at === 'vehicle') void refreshArrivals();
  }

  /* Live positions: every 15 s, and only while someone is looking. */
  let good = 0;
  async function refreshVehicles() {
    try {
      const { vehicles, time } = parseVehicles(await fetchFeed(VEHICLES));
      fleet.update(vehicles, performance.now());
      good = time;
      panel.renderBody();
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

  panel.render();
  await map.ready();
  map.highlight(null);
  status('Finding buses…');
  await refreshVehicles();

  const [key, value] = location.hash.slice(1).split('=');
  if (key === 'route' && net.routes.has(value)) show({ at: 'route', id: value });
  else if (key === 'stop' && net.stopById.has(value)) show({ at: 'stop', ix: net.stopById.get(value)!.ix });

  setInterval(() => {
    if (document.hidden) return;
    void refreshVehicles();
    if (panel.view.at === 'stop' || panel.view.at === 'vehicle') void refreshArrivals();
  }, 15_000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshVehicles(); });
  setInterval(() => panel.tick(), 1000);

  let last = 0;
  const every = motionOk() ? 50 : 1000;
  const frame = (now: number) => {
    if (now - last >= every) {
      last = now;
      map.draw(fleet, now);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  $('tilt').addEventListener('click', () => {
    map.setTilt(!map.tilted);
    $('tilt').setAttribute('aria-pressed', String(map.tilted));
  });
  $('locate').addEventListener('click', () => {
    navigator.geolocation.getCurrentPosition(
      (p) => map.go([p.coords.longitude, p.coords.latitude], 15.5),
      () => { status('Location is off for this site. Turn it on in your browser to use Near me.'); setTimeout(() => status(''), 6000); },
      { maximumAge: 60_000, timeout: 10_000 },
    );
  });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') show({ at: 'home' }); });
}

main().catch((e) => {
  console.error(e);
  status('The map couldn’t start. Reload the page to try again.');
});
