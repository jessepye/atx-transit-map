# atx-transit-map

A live map of Austin that puts buses and trains first. Tap a vehicle to see where it's going, tap a stop to see what's coming, tap a street to see every route that runs along it.

## Run it

Needs Node 22+ and Python 3.10+ (standard library only).

```sh
npm install
npm run data   # downloads the schedule (~48 MB) and writes public/data/
npm run dev
```

`npm test` runs the unit tests. `npm run build` type-checks and builds to `dist/`.

## How it works

There is no server. GitHub Pages hosts everything except the live data, which the browser fetches itself.

| Piece | Where | Updates |
|---|---|---|
| Routes, stops, trips | `scripts/build_data.py` boils the GTFS schedule down to ~300 KB gzipped | On every deploy, and daily |
| Vehicle positions | `src/feed.ts`, from the Texas Open Data Portal | Every 15 s while the tab is visible |
| Arrival times | Same, but only while a stop or vehicle is open (~430 KB each) | Every 30 s |
| Base map | OpenFreeMap tiles, styled in `src/style.ts` | |

The site opens on **Diagram**, a subway-style map of rail, Rapid and the frequent local routes. **Map** shows every route on real streets, **3D** adds buildings and vehicles, and **Orbit** circles downtown by itself. Switching between the diagram and the others slides every line from its drawn shape to its real one, keeping whatever you've selected in view.

That morph is `src/morph.ts`. Each line, station, name, badge and bus is one object holding two positions, drawn and real, and a shader blends them all with a single number. At either end it matches the ordinary layers to the pixel, so the swap to and from them doesn't show. The two directions of a route, and its branches, travel as one line and part only near the end, where they use different streets.

The diagram's layout is designed by hand in `scripts/build_diagram.py` (grid coordinates for lines and stations). The script orders and spaces lines that share a street, rounds the corners, finds clear spots for names, and writes `src/diagram.json` and `src/diagram-night.json`, which are committed. The night one is for the Night Owl routes, on dark paper. Rerun it after changing the layout or when a route is redrawn; it stops if a station no longer matches a real stop. `src/diagram.ts` places live vehicles by working out which two stations they're between.

`src/hours.ts` knows when every route runs on every date in the schedule, holidays included. Routes that aren't running go grey, and once the day's routes wind down after midnight the diagram switches to its night sheet. The clock in the corner (`src/when.ts`) opens a slider for looking at any hour of the coming week; live vehicles are hidden while you do.

`src/vehicles.ts` does the animation. Vehicles report about every 18 s, so each one glides along its route line to its latest reported position. The map therefore runs about one update behind, but never invents a place a bus hasn't been.

The 3D vehicles are built in code in `src/models.ts` and drawn by three.js inside the map (`src/scene.ts`). The flat map uses drawn icons instead (`src/icons.ts`), seen from above with the route number on the roof. Arrows (ahead of the vehicle, or on its number label from a distance) are solid when a vehicle is moving and hollow when it's stopped. Orbit leaves the arrows out. The models are a fixed 5x real size (`SCALE` in `src/map.ts`). Zoomed out, vehicles become dots, except on a route you've picked.

**Map** is for reading routes, so it stays quiet: rail and Rapid are boldest, then local routes with 100+ trips on a typical weekday, then the rest in a lighter shade. Outlined numbers name lines; solid ones are vehicles.

### Things to know

- **The live feed relies on undocumented behavior.** Browsers can only read it through the portal's metadata endpoint plus a byte-range request (details in `fetchFeed`). If that breaks, put a small caching proxy in front and build with `VITE_FEED_PROXY` set to its URL.
- **Some published route shapes have holes.** `repair()` in the data script fills them from other trips on the same streets.
- **Vehicles without a trip are hidden.** That's about a third of them: parked or running empty.
- **GitHub pauses scheduled workflows** after 60 days without repo activity in public repos. If the schedule goes stale, buses on new trips lose their route line. Re-run the workflow to fix it.
- The transit agency's [data terms](https://capmetro.org/metrolabs) don't allow its trademarks to be used with the data, so keep its name and logo out of the interface.

## Deploy

In the repo: **Settings → Pages → Source → GitHub Actions**. Every push to `main` then deploys.

## Ideas for later

- Trip planning (RAPTOR in a web worker), and "how far can I get in 30 minutes?"
- Red Line single and double track, with a timetable simulation
- Side-by-side lines where routes share a street
- Service alerts
