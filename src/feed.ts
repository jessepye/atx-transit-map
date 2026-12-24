import { PbfReader } from 'pbf';
import type { LngLat } from './geo';

const PORTAL = 'https://data.texas.gov/api/views';
export const VEHICLES = 'eiei-9rpf';
export const TRIP_UPDATES = 'rmk2-acnw';

export interface VehicleFix { id: string; tripId?: string; routeId?: string; stopSeq?: number; stopId?: string; pos: LngLat; bearing?: number; speed?: number; time: number }
export interface TripUpdate { tripId: string; routeId: string; canceled: boolean; stops: { stopId: string; time: number; skipped: boolean }[] }

/**
 * Read a realtime file from the Texas Open Data Portal, straight from the browser.
 *
 * Two quirks make this work without a server of our own:
 *  1. The public download link redirects without CORS headers, so browsers refuse it. The
 *     metadata endpoint does allow cross-origin reads and names the current file (blobId).
 *  2. Asking for that file normally redirects to S3, again without CORS headers. Asking for
 *     a byte range makes the portal serve it directly, with them.
 *
 * This is undocumented behaviour. If it stops working, put a small caching proxy in front of
 * the feed and set VITE_FEED_PROXY to its URL; nothing else needs to change.
 */
export async function fetchFeed(dataset: string): Promise<Uint8Array> {
  const signal = AbortSignal.timeout(12_000);
  const proxy = import.meta.env.VITE_FEED_PROXY as string | undefined;
  if (proxy) return bytes(await fetch(`${proxy}/${dataset}`, { signal }));
  for (let attempt = 0; ; attempt++) {
    const meta = await fetch(`${PORTAL}/${dataset}.json`, { signal, cache: 'no-store' });
    if (!meta.ok) throw new Error(`Feed metadata: ${meta.status}`);
    const { blobId } = await meta.json();
    try {
      return await bytes(await fetch(`${PORTAL}/${dataset}/files/${blobId}`, { signal, headers: { Range: 'bytes=0-' } }));
    } catch (e) {
      // The file is replaced every ~15 s, so the id can expire between the two requests.
      if (attempt >= 1) throw e;
    }
  }
}

async function bytes(r: Response) {
  if (!r.ok) throw new Error(`Feed: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

/* Only the GTFS-realtime fields we use, by protobuf field number:
   https://gtfs.org/documentation/realtime/proto/ */
type Read<T> = (tag: number, out: T, pbf: PbfReader) => void;
const message = <T>(pbf: PbfReader, read: Read<T>, init: T): T => pbf.readMessage(read, init);

function entities(buf: Uint8Array, onEntity: (tag: number, pbf: PbfReader) => void): number {
  let time = 0;
  new PbfReader(buf).readFields((tag: number, _: null, pbf: PbfReader) => {
    if (tag === 1) message(pbf, (t, __, p) => { if (t === 3) time = p.readVarint(); }, null);
    if (tag === 2) message(pbf, (t, __, p) => onEntity(t, p), null);
  }, null);
  return time;
}

interface Trip { tripId?: string; routeId?: string; rel: number }
const readTrip: Read<Trip> = (tag, t, p) => {
  if (tag === 1) t.tripId = p.readString();
  else if (tag === 4) t.rel = p.readVarint();
  else if (tag === 5) t.routeId = p.readString();
};

export function parseVehicles(buf: Uint8Array): { time: number; vehicles: VehicleFix[] } {
  const vehicles: VehicleFix[] = [];
  const time = entities(buf, (tag, pbf) => {
    if (tag !== 4) return;
    const v = message<VehicleFix>(pbf, (t, o, p) => {
      if (t === 1) {
        const trip = message<Trip>(p, readTrip, { rel: 0 });
        o.tripId = trip.tripId;
        o.routeId = trip.routeId;
      } else if (t === 2) {
        message(p, (f, _, q) => {
          if (f === 1) o.pos[1] = q.readFloat();
          else if (f === 2) o.pos[0] = q.readFloat();
          else if (f === 3) o.bearing = q.readFloat();
          else if (f === 5) o.speed = q.readFloat();
        }, null);
      } else if (t === 3) o.stopSeq = p.readVarint();
      else if (t === 5) o.time = p.readVarint();
      else if (t === 7) o.stopId = p.readString();
      else if (t === 8) message(p, (f, _, q) => { if (f === 1) o.id = q.readString(); }, null);
    }, { id: '', pos: [0, 0], time: 0 });
    if (v.id && v.pos[0] && v.pos[1]) vehicles.push(v);
  });
  return { time, vehicles };
}

export function parseTripUpdates(buf: Uint8Array): TripUpdate[] {
  const out: TripUpdate[] = [];
  entities(buf, (tag, pbf) => {
    if (tag !== 3) return;
    const trip: Trip = { rel: 0 };
    const stops: TripUpdate['stops'] = [];
    message(pbf, (t, _, p) => {
      if (t === 1) message(p, readTrip, trip);
      else if (t === 2) {
        const s = message(p, (f, o, q) => {
          if (f === 2 || f === 3) {
            const time = message(q, (g, e, r) => { if (g === 2) e.time = r.readVarint(true); }, { time: 0 }).time;
            if (time > 0 && (f === 3 || !o.time)) o.time = time;
          } else if (f === 4) o.stopId = q.readString();
          else if (f === 5) o.skipped = q.readVarint() === 1;
        }, { stopId: '', time: 0, skipped: false });
        stops.push(s);
      }
    }, null);
    // 3 = CANCELED, 7 = DELETED
    if (trip.tripId) out.push({ tripId: trip.tripId, routeId: trip.routeId ?? '', canceled: trip.rel === 3 || trip.rel === 7, stops });
  });
  return out;
}
