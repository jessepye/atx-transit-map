#!/usr/bin/env python3
"""Turn the published GTFS schedule (~48 MB zip) into three small files for the browser.

public/data/network.json  routes, stops, simplified shapes, and stop patterns
public/data/trips.json    trip id -> pattern index, to place live vehicles on a line
public/data/hours.json    when each route runs, for every date in the schedule

Standard library only. Run with: npm run data
"""
import csv, io, json, math, re, sys, time, urllib.request, zipfile
from datetime import date
from statistics import median
from collections import Counter, defaultdict
from pathlib import Path

URL = "https://data.texas.gov/download/r4v4-vz24/application%2Fzip"
ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "gtfs.zip"
OUT = ROOT / "public" / "data"
TOLERANCE_M = 3.0
KX, KY = 111320 * math.cos(math.radians(30.27)), 110850  # metres per degree near Austin


def download():
    CACHE.parent.mkdir(exist_ok=True)
    if CACHE.exists() and time.time() - CACHE.stat().st_mtime < 12 * 3600:
        return
    tmp = CACHE.with_suffix(".part")
    with urllib.request.urlopen(URL, timeout=120) as r, open(tmp, "wb") as f:
        while chunk := r.read(1 << 20):
            f.write(chunk)
    tmp.replace(CACHE)


def rows(z, name):
    with z.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig"))


def simplify(pts, tol):
    """Douglas-Peucker on (x, y) metres. Returns the indexes to keep."""
    keep, stack = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = pts[a], pts[b]
        dx, dy = bx - ax, by - ay
        l2, worst, at = dx * dx + dy * dy, tol, None
        for i in range(a + 1, b):
            px, py = pts[i][0] - ax, pts[i][1] - ay
            t = max(0, min(1, (px * dx + py * dy) / l2)) if l2 else 0
            d = math.hypot(px - t * dx, py - t * dy)
            if d > worst:
                worst, at = d, i
        if at is not None:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return sorted(keep)


def repair(lines, route_of):
    """Fill holes in published shapes with geometry borrowed from other shapes.

    Some shapes are missing long runs of points (route 3 southbound once jumped 9.7 km), which
    draws a straight line across the city. Usually another trip, or the other direction, covers
    the same streets intact. Where nothing matches we leave the gap alone: plenty of long
    segments are real straight track or freeway.

    lines: list of [(x, y, dist)] in metres. Returns the number of holes filled.
    """
    GAP, NEAR, CELL = 400, 90, 90
    dist = lambda a, b: math.hypot(a[0] - b[0], a[1] - b[1])
    grid = defaultdict(list)
    for li, line in enumerate(lines):
        for i, p in enumerate(line):
            grid[int(p[0] // CELL), int(p[1] // CELL)].append((li, i))

    def near(p):
        """Nearest point of each shape that passes within NEAR of p."""
        cx, cy, best = int(p[0] // CELL), int(p[1] // CELL), {}
        for gx in range(cx - 1, cx + 2):
            for gy in range(cy - 1, cy + 2):
                for li, i in grid[gx, gy]:
                    d = dist(lines[li][i], p)
                    if d <= NEAR and d < best.get(li, (NEAR + 1,))[0]:
                        best[li] = (d, i)
        return best

    fixes = defaultdict(list)
    for li, line in enumerate(lines):
        for i in range(1, len(line)):
            a, b = line[i - 1], line[i]
            gap = dist(a, b)
            if gap <= GAP:
                continue
            na, nb, options = near(a), near(b), []
            for o in na.keys() & nb.keys():
                if o == li and abs(na[o][1] - nb[o][1]) <= 1:
                    continue
                ia, ib = na[o][1], nb[o][1]
                run = lines[o][min(ia, ib):max(ia, ib) + 1]
                if ia > ib:
                    run = run[::-1]
                steps = [dist(p, q) for p, q in zip(run, run[1:])]
                if len(run) > 2 and sum(steps) < gap * (2.5 if route_of[o] == route_of[li] else 1.7) and max(steps) < gap * 0.6:
                    options.append((route_of[o] != route_of[li], max(steps) > GAP, sum(steps), run))
            if options:
                run = min(options, key=lambda x: x[:3])[3]
                cum = [0]
                for p, q in zip([a, *run], [*run, b]):
                    cum.append(cum[-1] + dist(p, q))
                fixes[li].append((i, [(p[0], p[1], a[2] + (b[2] - a[2]) * c / cum[-1]) for p, c in zip(run, cum[1:])]))
    for li, todo in fixes.items():
        for i, run in reversed(todo):
            lines[li][i:i] = run
    return sum(map(len, fixes.values()))


def tidy(s):
    """The feed mixes ALL CAPS and Title Case; settle on one, keeping '27th' and 'UT'."""
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"[A-Za-z']+", lambda m: m[0].capitalize() if len(m[0]) > 3 and m[0].isupper() else m[0], s)
    s = s.replace("Willaim", "William")  # misspelled in the feed
    return re.sub(r"(\d)(St|Nd|Rd|Th|ST|ND|RD|TH)\b", lambda m: m[1] + m[2].lower(), s)


def kind(r):
    n = int(r["route_short_name"]) if r["route_short_name"].isdigit() else 0
    if r["route_type"] != "3": return "rail"
    if 800 <= n < 900: return "rapid"
    if 900 <= n < 1000: return "express"
    if 640 <= n < 700: return "campus"
    if 480 <= n < 490: return "night"
    return "local"


def minutes(t):
    h, m, _ = t.split(":")
    return int(h) * 60 + int(m)


def windows(trips):
    """[(start, end, direction)] in minutes -> stretches of steady service: [start, end, minutes between trips].

    A break of over 75 minutes splits the day, as with commuter routes that skip midday. Times past
    midnight keep counting (1500 is 1 AM), so a late trip stays with the day it started on.
    """
    groups = []
    for t in sorted(trips):
        if groups and t[0] - max(x[1] for x in groups[-1]) <= 75:
            groups[-1].append(t)
        else:
            groups.append([t])
    out = []
    for g in groups:
        starts = max(([t[0] for t in g if t[2] == d] for d in {t[2] for t in g}), key=len)
        gaps = [b - a for a, b in zip(starts, starts[1:]) if b > a]
        out.append([g[0][0], max(t[1] for t in g), round(median(gaps)) if len(gaps) > 1 else 0])
    return out


def main():
    download()
    z = zipfile.ZipFile(CACHE)
    routes = {}
    for r in rows(z, "routes.txt"):
        short = r["route_short_name"]
        name = tidy(re.sub(rf"^{re.escape(short)}\s*-?\s*", "", r["route_long_name"]))
        routes[r["route_id"]] = {"id": r["route_id"], "short": short, "name": name, "kind": kind(r)}
    trips = {t["trip_id"]: t for t in rows(z, "trips.txt")}

    stop_times, span = defaultdict(list), {}
    for s in rows(z, "stop_times.txt"):
        if s["departure_time"]:
            m, was = minutes(s["departure_time"]), span.get(s["trip_id"])
            span[s["trip_id"]] = (min(was[0], m), max(was[1], m)) if was else (m, m)
        stop_times[s["trip_id"]].append((int(s["stop_sequence"]), s["stop_id"], float(s["shape_dist_traveled"] or 0)))
    raw = defaultdict(list)
    for s in rows(z, "shapes.txt"):
        raw[s["shape_id"]].append((int(s["shape_pt_sequence"]), float(s["shape_pt_lat"]), float(s["shape_pt_lon"]), float(s["shape_dist_traveled"] or 0)))

    # Thousands of shape ids share a few hundred distinct lines.
    lines, line_ix, shape_of, route_of = [], {}, {}, {}
    route_by_shape = {t["shape_id"]: t["route_id"] for t in trips.values()}
    for sid, pts in raw.items():
        pts.sort()
        key = tuple(p[1:3] for p in pts)
        if key not in line_ix:
            line_ix[key] = len(lines)
            route_of[len(lines)] = route_by_shape.get(sid)
            lines.append([(p[2] * KX, p[1] * KY, p[3]) for p in pts])
        shape_of[sid] = line_ix[key]
    filled = 0
    while n := repair(lines, route_of):  # a filled line can go on to fix others
        filled += n
        if filled > 2000:
            sys.exit("Shape repair isn't settling; the schedule data may have changed.")

    shapes = []
    for pts in lines:
        line = [pts[i] for i in simplify([p[:2] for p in pts], TOLERANCE_M)]
        cum = [0.0]
        for a, b in zip(line, line[1:]):
            cum.append(cum[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
        shapes.append({"line": [(p[1] / KY, p[0] / KX) for p in line], "dists": [p[2] for p in line], "cum": cum})

    def along(sid, dist):
        """Feed distance -> metres along the simplified line."""
        ds, cum = shapes[shape_of[sid]]["dists"], shapes[shape_of[sid]]["cum"]
        for i in range(1, len(ds)):
            if dist <= ds[i]:
                span = ds[i] - ds[i - 1]
                t = (dist - ds[i - 1]) / span if span else 0
                return cum[i - 1] + max(0, t) * (cum[i] - cum[i - 1])
        return cum[-1]

    stop_ix, stops, stop_rows = {}, [], {s["stop_id"]: s for s in rows(z, "stops.txt")}
    def stop(sid):
        if sid not in stop_ix:
            s = stop_rows[sid]
            stop_ix[sid] = len(stops)
            stops.append([sid, tidy(s["stop_name"]), round(float(s["stop_lat"]), 5), round(float(s["stop_lon"]), 5)])
        return stop_ix[sid]

    patterns, pat_ix, trip_pat, uses = [], {}, {}, Counter()
    for tid, t in trips.items():
        st = sorted(stop_times.get(tid, []))
        if len(st) < 2 or t["shape_id"] not in shape_of:
            continue
        ids = tuple(s[1] for s in st)
        key = (t["route_id"], t["direction_id"], t["trip_headsign"], shape_of[t["shape_id"]], ids)
        if key not in pat_ix:
            pat_ix[key] = len(patterns)
            short = routes[t["route_id"]]["short"]
            head = re.sub(rf"^{re.escape(short)}\s*-?\s*", "", t["trip_headsign"])
            patterns.append({"r": t["route_id"], "d": int(t["direction_id"] or 0), "h": tidy(re.sub(r"\s+[NSEWCIOK]B$", "", head)),
                             "s": key[3], "st": [stop(i) for i in ids], "sd": [round(along(t["shape_id"], s[2])) for s in st]})
        trip_pat[tid] = pat_ix[key]
        uses[pat_ix[key]] += 1
    for i, p in enumerate(patterns):
        p["n"] = uses[i]

    # Trips on a typical weekday, both directions: how the map decides which lines to draw boldly.
    services = defaultdict(set)
    for r in rows(z, "calendar_dates.txt"):
        d = r["date"]
        if r["exception_type"] == "1" and date(int(d[:4]), int(d[4:6]), int(d[6:])).weekday() < 5:
            services[d].add(r["service_id"])
    per_service = Counter((t["route_id"], t["service_id"]) for t in trips.values())
    for r in routes.values():
        r["daily"] = round(median([sum(per_service[r["id"], s] for s in on) for on in services.values()] or [0]))

    # Many dates share the same timetable, so store each one once.
    on = defaultdict(set)
    for r in rows(z, "calendar_dates.txt"):
        if r["exception_type"] == "1":
            on[r["date"]].add(r["service_id"])
    by_service = defaultdict(list)
    for tid, t in trips.items():
        if tid in span:
            by_service[t["service_id"]].append((t["route_id"], (*span[tid], t["direction_id"])))
    days, dates = [], {}
    for d in sorted(on):
        by_route = defaultdict(list)
        for s in on[d]:
            for r, t in by_service[s]:
                by_route[r].append(t)
        day = {"trips": sum(map(len, by_route.values())), "routes": {r: windows(ts) for r, ts in sorted(by_route.items())}}
        if day not in days:
            days.append(day)
        dates[d] = days.index(day)

    def delta(line):
        out, la, lo = [], 0, 0
        for a, b in line:
            a, b = round(a * 1e5), round(b * 1e5)
            out += [a - la, b - lo]
            la, lo = a, b
        return out

    info = next(rows(z, "feed_info.txt"))
    OUT.mkdir(parents=True, exist_ok=True)
    dump = lambda n, o: (OUT / n).write_text(json.dumps(o, separators=(",", ":")))
    dump("network.json", {"version": info["feed_version"], "routes": list(routes.values()), "stops": stops,
                          "shapes": [delta(s["line"]) for s in shapes], "patterns": patterns})
    dump("trips.json", trip_pat)
    dump("hours.json", {"days": days, "dates": dates})
    if len(routes) < 20 or len(trip_pat) < 1000:
        sys.exit("Schedule looks truncated; refusing to publish it.")
    print(f"{len(routes)} routes, {len(stops)} stops, {len(shapes)} shapes ({sum(len(s['line']) for s in shapes):,} points), "
          f"{len(patterns)} patterns, {len(trip_pat):,} trips; {filled} holes filled")


if __name__ == "__main__":
    main()
