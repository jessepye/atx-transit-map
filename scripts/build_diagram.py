#!/usr/bin/env python3
"""Draw the subway-style diagrams: src/diagram.json by day, src/diagram-night.json for Night Owl.

The layout is designed by hand on a grid (LINES and STATIONS below), because clarity is a
judgement call. This script does the fiddly parts: ordering lines that run side by side so they
cross as little as possible, spacing them, rounding corners, and finding where each station
really is so live vehicles can be placed on the diagram.

Run after changing the layout, or when a route is redrawn:  python3 scripts/build_diagram.py
Needs public/data/network.json (npm run data). The output is committed.
"""
import json, math, subprocess, sys
from itertools import combinations
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NET = json.loads((ROOT / "public/data/network.json").read_text())

# One grid unit is drawn as 800 m, with Republic Square sitting on its true location, so the
# diagram can share the map's camera.
UNIT, ORIGIN, AT = 800, (-97.7470, 30.2676), (10, 16)
KX, KY = 111320 * math.cos(math.radians(30.27)), 110850
GAP = 0.36       # between the centres of neighbouring lines
RADIUS = 0.55    # corners

# id: (colour, corner points). Points are (x east, y north); every leg is straight or at 45 degrees.
LINES = {
    "550": ("#d6213a", [(5, 48), (10, 43), (10, 36), (12, 34), (16, 34), (18, 32), (18, 31), (19, 30), (19, 17), (18, 16), (16, 16)]),
    "801": ("#7b2cbf", [(15, 43.5), (15, 37), (12, 34), (12, 29), (10, 27), (10, -2)]),
    "803": ("#e0007a", [(7, 40.5), (7, 30), (10, 27), (10, 16), (8, 16), (4, 12), (4, 5)]),
    "800": ("#00897b", [(22, 28), (22, 11), (21, 10), (20, 10), (20, 2), (22, 0), (24, 0)]),
    "837": ("#f07c00", [(33, 29), (31, 29), (30, 28), (22, 28), (22, 25), (17.5, 25), (16, 23.5), (16, 16), (10, 16)]),
    "2": ("#6a9c1f", [(26, 16), (26, 20.5), (25, 21.5), (17.5, 21.5), (16, 20), (16, 18), (10, 18), (10, 14.5), (24.5, 14.5), (26, 16)]),
    "4": ("#8d6748", [(4, 18), (26, 18), (26, 16)]),
    "7": ("#1e88e5", [(12, 34), (16, 34), (18, 32), (18, 31), (16, 29), (16, 18), (10, 18), (10, 13), (19, 13), (20, 12), (20, 10), (19, 10), (18, 9), (18, 6), (19, 5), (20, 5), (20, 2), (17, 2)]),
    "10": ("#00a5c4", [(21, 36), (21, 34), (22, 33), (22, 28), (18, 28), (16, 26), (16, 18), (10, 18), (10, 13), (7, 10), (7, -1), (8, -2), (10, -2)]),
    "20": ("#e0a800", [(12, 24.5), (10, 24.5), (10, 13), (27, 13), (31, 9)]),
    "300": ("#2c3e94", [(12, 34), (21, 34), (20, 33), (20, 30), (22, 28), (25, 28), (25, 21.5), (23.5, 20), (22, 20), (22, 11), (21, 10), (4, 10), (4, 5)]),
    "311": ("#a3a300", [(25, 13), (25, 7), (23, 5), (4, 5)]),
    "325": ("#ef6fa0", [(15, 43.5), (13, 43.5), (13, 38), (20, 38), (21, 37), (21, 36)]),
    "333": ("#2e7d4f", [(1, 2), (20, 2), (22, 0), (24, 0)]),
    "337": ("#8a93d8", [(5, 32), (25, 32), (26, 31), (29, 31), (31, 29), (33, 29)]),
}

# name: (x, y, lines, words from the real stop's name). Interchanges list every line that stops.
S = [
    ("Leander", 5, 48, "550", "Leander"), ("Lakeline", 7.5, 45.5, "550", "Lakeline"), ("Howard", 10, 43, "550", "Howard"),
    ("Kramer", 10, 40, "550", "Kramer"), ("McKalla", 10, 38, "550", "McKalla"),
    ("Crestview", 12, 34, "550 801 7 300", "Crestview Station"), ("Highland", 18, 32, "550 7 337", "Highland Station"),
    ("MLK Jr", 19, 23.2, "550", "M L King Jr"), ("Plaza Saltillo", 18, 16, "550", "Plaza Saltillo"), ("Downtown", 16, 16, "550 837", "Downtown Station"),
    ("Tech Ridge", 15, 43.5, "801 325", "Tech Ridge Bay"), ("Parmer", 15, 42.2, "801", "Parmer Rapid"), ("Chinatown", 15, 41, "801", "Chinatown"),
    ("Masterson", 15, 39.5, "801", "Masterson"), ("Rundberg", 15, 38, "801 325", "Rundberg Station (NB)"), ("Fairfield", 14.6, 36.6, "801", "Fairfield"),
    ("North Lamar", 13.3, 35.3, "801", "North Lamar Transit"), ("Brentwood", 12, 32, "801 337", "Brentwood"), ("North Loop East", 12, 30.5, "801", "North Loop East"),
    ("Triangle", 12, 29, "801", "Triangle"), ("Hyde Park", 11, 28, "801", "Hyde Park Station (NB)"),
    ("31st Street", 10, 26, "801 803", "31st Street"), ("Dean Keeton", 10, 24.5, "801 803 20", "UT Dean Keeton"), ("UT West Mall", 10, 23, "801 803 20", "UT West Mall"),
    ("Museum", 10, 21.5, "801 803 20", "Museum"), ("Capitol", 10, 20, "801 803 20", "Capitol Station (NB)"),
    ("Austin History Center", 10, 18, "801 803 20 2 4 7 10", "Austin History Center"), ("Republic Square", 10, 16, "801 803 20 2 7 10 837", "Republic Square"),
    ("Auditorium Shores", 10, 13, "801 20 7 10", "Auditorium Shores"), ("SoCo", 10, 11.5, "801", "Soco"), ("Oltorf", 10, 10, "801 300", "Oltorf Station (NB)"),
    ("St Edwards", 10, 8.8, "801", "St Edwards"), ("South Congress", 10, 7.6, "801", "South Congress"), ("St Elmo", 10, 6.3, "801", "St Elmo Station (NB)"),
    ("Stassney", 10, 5, "801 311", "Stassney NB Rapid"), ("Little Texas", 10, 3.5, "801", "Little Texas"), ("Pleasant Hill", 10, 2, "801 333", "Pleasant Hill Station (NB)"),
    ("Slaughter", 10, 0, "801", "Slaughter Station (NB)"), ("Southpark Meadows", 10, -2, "801 10", "Southpark Meadows"),
    ("Domain", 7, 40.5, "803", "Domain"), ("Braker / Stadium", 7, 39.4, "803", "Braker Stadium"), ("UT Research Campus", 7, 38.3, "803", "UT Research"), ("Rutland", 7, 37.2, "803", "Rutland Rapid"),
    ("Crossroads", 7, 36.1, "803", "Crossroads"), ("Ohlen", 7, 35, "803", "Ohlen"), ("Northcross", 7, 34, "803", "Northcross"), ("Justin", 7, 33, "803", "Justin"),
    ("Allandale", 7, 32, "803 337", "Allandale"), ("North Loop", 7, 31.2, "803", "North Loop Station (NB)"), ("Sunshine", 7, 30.4, "803", "Sunshine"), ("Rosedale", 7.6, 29.4, "803", "Rosedale"), ("West 38th", 8.5, 28.5, "803", "West 38th"),
    ("Seaholm", 8, 16, "803", "Seaholm"), ("Barton Springs", 5.2, 13.2, "803", "Barton Springs Station (NB)"), ("Lamar Square", 4, 11.5, "803", "Lamar Square"),
    ("Oltorf West", 4, 10, "803 300", "Oltorf West"), ("Bluebonnet", 4, 8.7, "803 300", "Bluebonnet"), ("Broken Spoke", 4, 7.4, "803 300", "Broken Spoke"), ("Westgate", 4, 5, "803 300 311", "Westgate Transit Center"),
    ("Mueller", 22, 28, "800 837 10 300", "Barbara Jordan SB"), ("Manor / Airport", 22, 25, "800 837", "Airport Blvd NB"), ("Oak Springs", 22, 21.5, "800 2", "Oak Springs NB"),
    ("ACC Eastview", 22, 20, "800 300", "ACC Eastview"), ("7th / Pleasant Valley", 22, 18, "800 300 4", "7th Street NB"), ("Cesar Chavez", 22, 14.5, "800 300 2", "Cesar Chavez NB"),
    ("Riverside", 22, 13, "800 300 20", "Riverside NB"), ("Burton", 20, 10, "800 300 7", "Oltorf at Burton NB"), ("Mission Hill", 20, 8, "800", "Mission Hill"), ("Franklin Park", 20, 6.5, "800", "Franklin Park"),
    ("Dove Springs", 20, 5, "800 7 311", "Dove Springs NB"), ("Village Square", 20, 3.5, "800 7", "Village Square NB"), ("Onion Creek", 20, 2, "800 7 333", "Onion Creek NB"), ("Goodnight Ranch", 24, 0, "800 333", "Goodnight Ranch Bay A"),
    ("Expo Center", 33, 29, "837 337", "Expo Center"), ("Colony Park", 31, 29, "837 337", "Colony Park SB"), ("LBJ High School", 29, 28, "837", "LBJ High School"), ("University Hills", 27, 28, "837", "University Hills"),
    ("51st / Manor", 25, 28, "837 300", "51st/Manor SB"), ("Cherrywood", 19.9, 25, "837", "Cherrywood"), ("UT Stadium", 16, 23.5, "837 7 10", "UT Stadium SB"),
    ("Medical School", 16, 22, "837 7 10", "Medical School SB"), ("Capitol / Waterloo", 16, 20, "837 7 10 2", "Capitol/Waterloo SB"), ("8th Street", 16, 18, "837 7 10 2 4", "8th Street SB"),
    ("Eastside Bus Plaza", 26, 16, "2 4", "Eastside Bus Plaza"), ("7th / Springdale", 26, 18, "2 4", "7th/Springdale"), ("Springdale", 25, 21.5, "2 300", "Springdale/Prock"),
    ("Chicon", 20.6, 21.5, "2", "Rosewood/Chicon"), ("Comal", 18.5, 14.5, "2", "Cesar Chavez/Comal"), ("Trinity", 12.7, 14.5, "2", "Cesar Chavez/Trinity"),
    ("Mopac", 4, 18, "4", "Campbell/5th"), ("West Lynn", 6, 18, "4", "6th/West Lynn"), ("7th / Chicon", 20.5, 18, "4", "7th/Chicon"), ("7th / Waller", 17.6, 18, "4", "7th/Waller"),
    ("Duval / 45th", 16, 28, "7", "Duval/45th"), ("Travis Heights", 16, 13, "7 20", "Riverside/Travis Heights"), ("Town Creek", 19, 13, "7 20", "Riverside/Burton"),
    ("Woodward", 18, 8, "7", "Parker/Woodward"), ("Teri", 18, 6, "7", "Freidrich/Teri"), ("Bluff Springs", 17, 2, "7 333", "Bluff Springs/William Cannon"),
    ("Norwood", 21, 36, "10 325", "Norwood Transit Center"), ("St Johns", 21, 34, "10 300", "Johns/Cameron"), ("Berkman", 22, 32, "10 337", "Briarcliff/Berkman"),
    ("Red River / 45th", 18, 28, "10", "45th / Bennett"), ("Oltorf / 1st", 7, 10, "10 300", "S 1st/Oltorf"), ("Ben White", 7, 7.6, "10", "S 1st/Ben White"),
    ("Stassney / 1st", 7, 5, "10 311", "S 1st/Stassney"), ("William Cannon / 1st", 7, 2, "10 333", "1st/William Cannon"),
    ("Speedway", 12, 24.5, "20", "Dean Keeton/Speedway"), ("Grove", 25, 13, "20 311", "Grove at Riverside"), ("Airport", 31, 9, "20", "Abia Lower"),
    ("Cameron", 20, 32, "300 337", "Cameron/Glencrest"), ("Springdale / MLK", 25, 25, "300", "Springdale/Martin Luther"),
    ("Montopolis", 25, 10, "311", "Montopolis/Oltorf"), ("Ponciana", 17, 5, "311", "Stassney/Ponciana"),
    ("Howard / Metric", 13, 43, "325", "Metric/Howard"), ("Metric / Braker", 13, 40.5, "325", "Metric/Braker"), ("Metric / Rundberg", 13, 38.4, "325", "Metric/Rundberg"),
    ("Brush Country", 1, 2, "333", "Brush Country/William"), ("West Gate", 4, 2, "333", "William Cannon/West Gate"),
    ("Loyola / Manor", 27.5, 31, "337", "Loyola/Manor"), ("Balcones", 5, 32, "337", "Northland/Balcones"),
]

# Night Owl routes run out one way and back another at their far ends, so those have a second path
# marked with "~". Both belong to the same line and share a lane wherever they overlap.
NIGHT_LINES = {
    "481": ("#a56de2", [(10, 16), (10, 27), (12, 29), (12, 34), (13, 35), (11, 37), (11, 39), (15, 39)]),
    "481~": ("#a56de2", [(15, 39), (15, 37), (13, 35), (12, 34), (12, 29), (10, 27), (10, 16)]),
    "483": ("#f2b90c", [(10, 16), (10, 13), (19, 13), (19, 10), (22, 10), (22, 13), (27, 13), (31, 9)]),
    "484": ("#ff4f9a", [(10, 16), (8, 16), (4, 12), (4, 8), (5, 7), (5, 5), (3, 5)]),
    "484~": ("#ff4f9a", [(3, 5), (3, 7), (4, 8), (4, 12), (8, 16), (10, 16)]),
    "485": ("#2bbf9f", [(10, 16), (12, 18), (25, 18), (26, 19), (26, 20), (22, 24), (22, 28), (20, 30), (20, 33), (21, 34), (21, 36)]),
    "486": ("#4aa3ff", [(10, 16), (10, 2), (20, 2)]),
    "486~": ("#4aa3ff", [(20, 2), (20, 5), (10, 5), (10, 16)]),
}
NIGHT_S = [
    ("6th / Lavaca", 10, 16, "481 483 484 485 486", "517 Lavaca/6th"),
    ("Capitol", 10, 20, "481", "Capitol Station"), ("UT West Mall", 10, 23, "481", "West Mall"), ("Dean Keeton", 10, 24.5, "481", "UT Dean Keeton"),
    ("31st Street", 10, 26, "481", "31st Street"), ("Hyde Park", 11, 28, "481", "Hyde Park Station"), ("Triangle", 12, 29, "481", "Triangle Station"),
    ("North Loop East", 12, 30.5, "481", "North Loop East"), ("Brentwood", 12, 32, "481", "Brentwood Station"), ("Crestview", 12, 34, "481", "Crestview Station"),
    ("North Lamar", 13, 35, "481", "North Lamar Transit"), ("Fairfield", 14.3, 36.3, "481", "Fairfield Rapid"), ("Ohlen", 11, 37.6, "481", "Research/Ohlen"),
    ("Northgate", 11, 39, "481", "Rundberg/Northgate"), ("Rundberg", 15, 39, "481", "9302 Lamar/Rundberg"),
    ("Auditorium Shores", 10, 13, "483 486", "Auditorium Shores"), ("Travis Heights", 14, 13, "483", "Riverside/Travis Heights"), ("Town Creek", 19, 13, "483", "Riverside/Town Creek"),
    ("Burton", 19, 10, "483", "Burton/Oltorf"), ("Oltorf East", 22, 10, "483", "Oltorf East"), ("Riverside", 22, 13, "483", "Riverside/Pleasant Valley"),
    ("Grove", 25, 13, "483", "Riverside/Grove"), ("Montopolis", 27.3, 12.7, "483", "Riverside/Montopolis"), ("Airport", 31, 9, "483", "Abia Lower"),
    ("5th / Lamar", 8, 16, "484", "500 Lamar/5th"), ("Barton Springs", 5.2, 13.2, "484", "Barton Springs Station"), ("Lamar Square", 4, 11.5, "484", "Lamar Square"),
    ("Oltorf West", 4, 10, "484", "Oltorf West"), ("Bluebonnet", 4, 8.7, "484", "Bluebonnet"), ("Broken Spoke", 3, 6.5, "484", "Broken Spoke"),
    ("Menchaca", 5, 6.2, "484", "Menchaca/Larchmont"), ("Victory", 3, 5, "484", "4205 Victory"),
    ("7th / Red River", 14, 18, "485", "7th/Red River"), ("7th / Chicon", 18.5, 18, "485", "Chicon"), ("7th / Pleasant Valley", 22, 18, "485", "7th/Pleasant Valley"),
    ("7th / Springdale", 25, 18, "485", "7th/Springdale"), ("Oak Springs", 24.5, 21.5, "485", "Airport/Oak Springs"), ("MLK", 23, 23, "485", "Airport/Martin Luther"),
    ("Manor / Airport", 22, 24.6, "485", "Airport/Manor"), ("Mueller", 22, 28, "485", "Barbara Jordan/Mueller"), ("51st / Cameron", 20.7, 29.3, "485", "Cameron/52nd"),
    ("Cameron", 20, 31.6, "485", "Cameron/Glencrest"), ("St Johns", 21, 34, "485", "Cameron/St Johns"), ("Norwood", 21, 36, "485", "Norwood Transit"),
    ("SoCo", 10, 11.5, "486", "Soco Station"), ("Oltorf", 10, 10, "486", "Oltorf Station"), ("St Edwards", 10, 8.5, "486", "St Edwards Station"),
    ("St Elmo", 10, 6.6, "486", "St Elmo Station"), ("Stassney", 10, 5, "486", "Congress/Mockingbird"), ("Little Texas", 10, 3.5, "486", "Little Texas"),
    ("Bluff Springs", 14.5, 2, "486", "1626 William Cannon"), ("Stassney / I-35", 14.5, 5, "486", "1706 Stassney"), ("Dove Springs", 18, 5, "486", "Stassney/Chaparral"),
    ("Village Square", 20, 3.5, "486", "Village Square"), ("Nuckols Crossing", 20, 2, "486", "5201 William Cannon"),
]
if len(sys.argv) < 2:
    for which in ("day", "night"):
        subprocess.run([sys.executable, __file__, which], check=True)
    sys.exit()
NIGHT = sys.argv[1] == "night"
if NIGHT:
    LINES, S = NIGHT_LINES, NIGHT_S
base = lambda k: k.rstrip("~")
LAKE = [(-1, 13.75), (27.8, 13.75), (34, 7.55)]


def steps(points):
    """Cut a line into small equal pieces, so shared stretches match exactly."""
    out = [points[0]]
    for (ax, ay), (bx, by) in zip(points, points[1:]):
        dx, dy = bx - ax, by - ay
        assert dx == 0 or dy == 0 or abs(dx) == abs(dy), f"not octilinear: {(ax, ay)} {(bx, by)}"
        n = round(max(abs(dx), abs(dy)) * 2)
        out += [(ax + dx * i / n, ay + dy * i / n) for i in range(1, n + 1)]
    return out


PATHS = {k: steps(p) for k, (_, p) in LINES.items()}
edge = lambda a, b: (a, b) if a < b else (b, a)
sharing = {}
for k, p in PATHS.items():
    for a, b in zip(p, p[1:]):
        sharing.setdefault(edge(a, b), set()).add(base(k))
order = {e: sorted(ls) for e, ls in sharing.items()}
wants = []  # (edge, left line, right line): how lines should sit, seen along the edge's own direction


def shared_runs(p, q):
    """Maximal stretches of p that q also uses, as index ranges into p."""
    used = {edge(a, b) for a, b in zip(q, q[1:])}
    run = None
    for i, (a, b) in enumerate(zip(p, p[1:])):
        if edge(a, b) in used:
            run = (run[0], i + 1) if run else (i, i + 1)
        elif run:
            yield run
            run = None
    if run:
        yield run


def side(q, at, came, ahead_p):
    """At a parting point: +1 if q leaves to the left of p, -1 right, 0 if either ends."""
    opts = [n for a, b in zip(q, q[1:]) for n in ([b] if a == at else [a] if b == at else []) if n != came]
    if not opts or ahead_p is None:
        return 0
    turn = lambda n: math.atan2((at[0] - came[0]) * (n[1] - at[1]) - (at[1] - came[1]) * (n[0] - at[0]), (at[0] - came[0]) * (n[0] - at[0]) + (at[1] - came[1]) * (n[1] - at[1]))
    d = turn(opts[0]) - turn(ahead_p)
    return 0 if abs(d) < 1e-6 else 1 if d > 0 else -1


pairs = []
for a, b in combinations(PATHS, 2):
    if base(a) == base(b):
        continue
    p, q = PATHS[a], PATHS[b]
    for i, j in shared_runs(p, q):
        run = p[i:j + 1]
        end = side(q, run[-1], run[-2], p[j + 1] if j + 1 < len(p) else None)
        start = -side(q, run[0], run[1], p[i - 1] if i else None)
        pairs.append((base(a), base(b), run, start, end))


def is_left(e, forward, b, a):
    """Is b to the left of a, travelling along this edge?"""
    o = order[e]
    return (o.index(b) < o.index(a)) == forward


def cost():
    c = 0
    for a, b, run, start, end in pairs:
        s = [1 if is_left(edge(u, v), u < v, b, a) else -1 for u, v in zip(run, run[1:])]
        c += 3 * sum(x != y for x, y in zip(s, s[1:])) + (start and s[0] != start) * 2 + (end and s[-1] != end) * 2
    return c


# Edges in a straight chain with the same lines move together; swap neighbours while it helps.
chains, seen = [], set()
nodes = {}
for e in order:
    for n in e:
        nodes.setdefault(n, []).append(e)
for e in order:
    if e in seen or len(order[e]) < 2:
        continue
    todo, chain = [e], []
    while todo:
        x = todo.pop()
        if x in seen:
            continue
        seen.add(x)
        chain.append(x)
        todo += [y for n in x for y in nodes[n] if y not in seen and sharing[y] == sharing[x]]
    chains.append(chain)


def oriented(chain):
    """Which way each edge of a chain faces relative to one line's travel, so swaps agree."""
    k = sorted(sharing[chain[0]])[0] if NIGHT else next(iter(sharing[chain[0]]))
    way = {}
    for p in (PATHS[k], PATHS.get(k + "~", [])[::-1]):
        for a, b in zip(p, p[1:]):
            way.setdefault(edge(a, b), a < b)
    return {e: way[e] for e in chain}


ways = [oriented(c) for c in chains]
def put(i, seq):
    for e, fwd in ways[i].items():
        order[e] = list(seq) if fwd else list(reversed(seq))

current = [sorted(sharing[c[0]]) for c in chains]
for i, s in enumerate(current):
    put(i, s)
best = cost()
from random import Random
rnd = Random(4)
for attempt in range(60):
    trial = [s[:] for s in current]
    if attempt:
        for s in trial:
            if rnd.random() < 0.5:
                rnd.shuffle(s)
    for i, s in enumerate(trial):
        put(i, s)
    c, improved = cost(), True
    while improved:
        improved = False
        for i, s in enumerate(trial):
            for x, y in combinations(range(len(s)), 2):
                s[x], s[y] = s[y], s[x]
                put(i, s)
                n = cost()
                if n < c:
                    c, improved = n, True
                else:
                    s[x], s[y] = s[y], s[x]
                    put(i, s)
    if c < best or not attempt:
        best, current = c, [s[:] for s in trial]
for i, s in enumerate(current):
    put(i, s)


def shifted(k):
    """One line's own path, moved into its lane, with rounded corners. Also where each grid point lands."""
    p = PATHS[k]
    legs = []
    for a, b in zip(p, p[1:]):
        o = order[edge(a, b)]
        lane = (o.index(base(k)) - (len(o) - 1) / 2) * GAP * (1 if a < b else -1)  # + is right of travel
        d = math.hypot(b[0] - a[0], b[1] - a[1])
        u = ((b[0] - a[0]) / d, (b[1] - a[1]) / d)
        legs.append((a, b, u, lane))
    at = lambda q, u, lane: (q[0] + u[1] * lane, q[1] - u[0] * lane)
    pts = [(at(legs[0][0], legs[0][2], legs[0][3]), 0)]
    for (a, b, u, l), (_, c, v, m) in zip(legs, legs[1:]):
        turn = u[0] * v[1] - u[1] * v[0]
        if abs(turn) < 1e-9:
            if abs(l - m) < 1e-9:
                pts.append((at(b, u, l), 1))
            else:  # change lanes gently, centred on the station
                r = min(0.24, 0.24)
                pts += [((at(b, u, l)[0] - u[0] * r, at(b, u, l)[1] - u[1] * r), 0), ((at(b, u, m)[0] + u[0] * r, at(b, u, m)[1] + u[1] * r), 0)]
        else:
            P, Q = at(b, u, l), at(b, v, m)
            t = ((Q[0] - P[0]) * v[1] - (Q[1] - P[1]) * v[0]) / turn
            pts.append(((P[0] + u[0] * t, P[1] + u[1] * t), 2))
    pts.append((at(legs[-1][1], legs[-1][2], legs[-1][3]), 0))
    pts = [x for i, x in enumerate(pts) if i in (0, len(pts) - 1) or x[1] != 1]
    out = [pts[0][0]]
    for (a, _), (b, bend), (c, _) in zip(pts, pts[1:], pts[2:]):
        la, lc = math.dist(a, b), math.dist(b, c)
        r = min(RADIUS if bend == 2 else 0.12, la * 0.48, lc * 0.48)
        A = (b[0] + (a[0] - b[0]) * r / la, b[1] + (a[1] - b[1]) * r / la)
        C = (b[0] + (c[0] - b[0]) * r / lc, b[1] + (c[1] - b[1]) * r / lc)
        out += [tuple((1 - t) ** 2 * A[i] + 2 * t * (1 - t) * b[i] + t * t * C[i] for i in (0, 1)) for t in (0, 0.2, 0.4, 0.6, 0.8, 1)]
    out.append(pts[-1][0])
    return out


def nearest(line, q):
    """All places the line passes closest to q: (distance off, distance along, point)."""
    hits, run = [], 0
    for a, b in zip(line, line[1:]):
        L = math.dist(a, b)
        if L:
            t = max(0, min(1, ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / L ** 2))
            x = (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))
            hits.append((math.dist(x, q), run + t * L, x))
        run += L
    hits.sort()
    out = []
    for h in hits:
        if h[0] < hits[0][0] + 0.5 and all(abs(h[1] - o[1]) > 2 for o in out):
            out.append(h)
    return out


geo = lambda q: [round(ORIGIN[0] + (q[0] - AT[0]) * UNIT / KX, 6), round(ORIGIN[1] + (q[1] - AT[1]) * UNIT / KY, 6)]
drawn = {k: shifted(k) for k in LINES}
stops_of = {}
for p in NET["patterns"]:
    if p["r"] in LINES:  # the "~" paths use the same stops
        stops_of.setdefault(p["r"], set()).update(p["st"])

stations, stopping, missing = [], {k: [] for k in LINES}, []
for i, (name, x, y, ks, words) in enumerate(S):
    ks = ks.split()
    found = [NET["stops"][s] for k in ks for s in stops_of[k] if words.lower() in NET["stops"][s][1].lower()]
    if not found:
        missing.append(f"{name}: {words}")
        continue
    lat, lon = sum(s[2] for s in found) / len(found), sum(s[3] for s in found) / len(found)
    spread = max(math.hypot((s[2] - lat) * KY, (s[3] - lon) * KX) for s in found)
    if spread > 500:
        missing.append(f"{name}: '{words}' matches stops {spread:.0f} m apart: {sorted({s[1] for s in found})}")
    spots = []
    single = {k for k in ks if k + "~" not in LINES}
    for k in ks + [k + "~" for k in ks if k not in single]:
        for off, along, q in nearest(drawn[k], (x, y)):
            if off > 0.6 and k not in single:
                continue
            if off > 1.6:
                missing.append(f"{name}: line {k} passes {off:.1f} units away")
            stopping[k].append([round(along * UNIT), i])
            spots.append(q)
    a, b = max(((p, q) for p in spots for q in spots), key=lambda pq: math.dist(*pq))
    stations.append({"name": name, "at": [round(lon, 5), round(lat, 5)], "lines": ks, "bar": [geo(a), geo(b)]})
if missing:
    sys.exit("Fix these:\n" + "\n".join(missing))

# --- Names and route badges: try each side, keep the one that covers least. ---
SIZE = 0.66  # text height in grid units
ink = [q for k in drawn for a, b in zip(drawn[k], drawn[k][1:]) for n in [max(1, int(math.dist(a, b) / 0.12))]
       for q in [(a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n) for t in range(n)]]
bars = [(st, [((p[0] - ORIGIN[0]) * KX / UNIT + AT[0], (p[1] - ORIGIN[1]) * KY / UNIT + AT[1]) for p in st["bar"]]) for st in stations]
taken = []


def covered(box, own=()):
    x0, y0, x1, y1 = box
    hit = sum(x0 - 0.2 < x < x1 + 0.2 and y0 - 0.16 < y < y1 + 0.16 for x, y in ink)
    hit += 40 * sum(x0 < b[2] and b[0] < x1 and y0 < b[3] and b[1] < y1 for b in taken)
    for st, bar in bars:
        if st["name"] not in own:
            hit += 25 * any(x0 - 0.25 < x < x1 + 0.25 and y0 - 0.25 < y < y1 + 0.25 for x, y in bar)
    return hit


def wrap(name):
    if len(name) < 13 or " " not in name:
        return [name]
    cuts = [i for i, ch in enumerate(name) if ch == " "]
    cut = min(cuts, key=lambda i: abs(i - len(name) / 2))
    return [name[:cut], name[cut + 1:]]


SIDES = [("left", 1, 0, 0), ("right", -1, 0, 0), ("bottom-left", 1, 1, 1), ("top-left", 1, -1, 1), ("bottom-right", -1, 1, 1), ("top-right", -1, -1, 1), ("bottom", 0, 1, 2), ("top", 0, -1, 2)]


def name_station(st, bar):
    options = []
    for text in ([st["name"]], wrap(st["name"])):
        w, h = max(map(len, text)) * SIZE * (0.60 if len(st["lines"]) > 1 else 0.55), SIZE * 1.12 * len(text)
        for side, sx, sy, dislike in SIDES:
            gap = 0.38 if not (sx and sy) else 0.26
            # measure from whichever part of the marker sticks out furthest that way
            px = max(bar, key=lambda q: q[0] * sx)[0] if sx else (bar[0][0] + bar[1][0]) / 2
            py = max(bar, key=lambda q: q[1] * sy)[1] if sy else (bar[0][1] + bar[1][1]) / 2
            x, y = px + sx * gap, py + sy * gap
            x0 = x if sx > 0 else x - w if sx < 0 else x - w / 2
            y0 = y if sy > 0 else y - h if sy < 0 else y - h / 2
            box = (x0, y0, x0 + w, y0 + h)
            options.append((covered(box, (st["name"],)) + dislike + (0.5 if len(text) > 1 else 0), side, "\n".join(text), geo((x, y)), box))
    score, side, text, at, box = min(options, key=lambda o: o[0])
    if score > 12:
        print(f"  crowded: {st['name']} ({score:.0f})")
    taken.append(box)
    st["label"] = {"text": text, "side": side, "at": at}


ends = []


def add_badges():
    for k in LINES:
        if k != base(k):
            continue
        for tip, inner in ((drawn[k][0], drawn[k][1]), (drawn[k][-1], drawn[k][-2])):
            if any(e["r"] == k and math.dist(e["tip"], tip) < 1.5 for e in ends) or (NIGHT and tip == drawn[k][0]):
                continue  # a loop that ends where it began, or the downtown stop that every Night Owl route shares
            d = math.dist(tip, inner)
            out = math.atan2(tip[1] - inner[1], tip[0] - inner[0])
            w, h = 0.34 + 0.42 * len(k), 0.95
            best_spot = None
            for reach in (1.15, 1.5, 1.9, 2.4):
                for turn in range(-10, 11):
                    a = out + turn * math.pi / 12
                    x, y = tip[0] + math.cos(a) * reach * (1 + 0.25 * abs(math.cos(a))), tip[1] + math.sin(a) * reach
                    score = covered((x - w / 2, y - h / 2, x + w / 2, y + h / 2)) * 3 + abs(turn) * 0.7 + reach * 4
                    if best_spot is None or score < best_spot[0]:
                        best_spot = (score, x, y)
            _, x, y = best_spot
            taken.append((x - w / 2, y - h / 2, x + w / 2, y + h / 2))
            ends.append({"r": k, "at": geo((x, y)), "tip": tip})


tips = [tip for k in drawn for tip in (drawn[k][0], drawn[k][-1])]
for st, bar in bars:
    st["main"] = len(st["lines"]) > 1 or any(math.dist(q, t) < 0.6 for q in bar for t in tips)
hubs = sorted((b for b in bars if b[0]["main"]), key=lambda b: -len(b[0]["lines"]))
for b in hubs:
    name_station(*b)
add_badges()
for b in bars:
    if not b[0]["main"]:
        name_station(*b)
for e in ends:
    del e["tip"]

(ROOT / ("src/diagram-night.json" if NIGHT else "src/diagram.json")).write_text(json.dumps({
    "lines": [{"id": base(k), "color": LINES[k][0], "path": [geo(q) for q in drawn[k]], "stops": sorted(stopping[k])} for k in LINES],
    "stations": stations, "lake": [geo(q) for q in LAKE], "ends": ends, "unit": UNIT, "size": SIZE,
}, separators=(",", ":")))
print(f"{len(LINES)} lines, {len(stations)} stations, crossing score {best}")
