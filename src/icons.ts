import type { Kind } from './network';

/*
 * Vehicle icons for the flat map, seen from above with the route number on the roof. Drawn at 3x
 * so they stay crisp. They're drawn facing right; the map turns them to match the vehicle.
 */
export const ICON_RATIO = 3;
const INK = '#202124', AMBER = '#ffb938', GLASS = '#bfe3f7';

/** Length of each icon on screen, in pixels, bumper to bumper. */
export const iconLength = (kind: Kind) => (kind === 'rail' ? 80 : kind === 'rapid' ? 64 : 46);

/** `flipped` turns only the number upside down, for vehicles heading left on screen. */
export function vehicleIcon(text: string, kind: Kind, color: string, flipped: boolean, selected: boolean): ImageData {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const L = iconLength(kind), w = 20, pad = 5, W = L + pad * 2, H = w + pad * 2, mid = H / 2, top = mid - w / 2;
  c.canvas.width = W * ICON_RATIO;
  c.canvas.height = H * ICON_RATIO;
  c.scale(ICON_RATIO, ICON_RATIO);
  const rail = kind === 'rail', paint = selected ? INK : color, glass = selected ? AMBER : GLASS;

  // Sections, back to front, as [start, end]. The number goes on the roomiest one.
  const at = (x: number) => pad + x;
  const sections: [number, number][] = rail ? [[0, 24], [25.5, 54.5], [56, 80]] : kind === 'rapid' ? [[0, 23], [25.5, 64]] : [[0, L]];
  const label = rail ? at(40) : kind === 'rapid' ? at(41.5) : at(22);

  const shape = ([a, b]: [number, number], grow: number) => {
    const x0 = at(a) - grow, x1 = at(b) + grow, y0 = top - grow, y1 = top + w + grow, nose = rail ? 11 : 5, tail = rail ? 11 : 3.5;
    const front = b === L ? nose : 1.5, back = a === 0 ? tail : 1.5;
    c.beginPath();
    if (rail) {
      // Tapered at both ends
      c.moveTo(x0 + back, y0);
      c.lineTo(x1 - front, y0);
      c.quadraticCurveTo(x1 - 1, y0 + (front > 2 ? 3 : 0), x1, front > 2 ? mid : y0 + 1.5);
      c.quadraticCurveTo(x1 - 1, y1 - (front > 2 ? 3 : 0), x1 - front, y1);
      c.lineTo(x0 + back, y1);
      c.quadraticCurveTo(x0 + 1, y1 - (back > 2 ? 3 : 0), x0, back > 2 ? mid : y1 - 1.5);
      c.quadraticCurveTo(x0 + 1, y0 + (back > 2 ? 3 : 0), x0 + back, y0);
    } else c.roundRect(x0, y0, x1 - x0, y1 - y0, [back, front, front, back]);
    c.closePath();
  };

  // White edge and soft shadow, to lift it off a line of its own colour
  c.save();
  c.shadowColor = 'rgba(32,33,36,.5)';
  c.shadowBlur = 2.4 * ICON_RATIO;
  c.fillStyle = '#ffffff';
  c.beginPath();
  c.roundRect(at(0) - 2, top - 2, L + 4, w + 4, rail ? 11 : 6);
  c.fill();
  c.restore();
  if (!rail) {
    // Mirrors
    c.fillStyle = INK;
    for (const y of [top - 2.6, top + w - 0.4]) {
      c.beginPath();
      c.roundRect(at(L) - 6.5, y, 2.4, 3, 1);
      c.fill();
    }
  }
  if (sections.length > 1) {
    c.fillStyle = '#5f6368'; // the bendy joints between sections
    c.fillRect(at(sections[0][1]) - 1, top + 2, at(sections.at(-1)![0]) - at(sections[0][1]) + 2, w - 4);
  }
  for (const s of sections) {
    c.fillStyle = paint;
    shape(s, 0);
    c.fill();
    c.save();
    c.clip();
    // Windows show as a thin light line down each side
    c.fillStyle = glass;
    c.globalAlpha = 0.75;
    for (let x = at(s[0]) + 4.5; x < at(s[1]) - 7; x += 6) for (const y of [top + 1.1, top + w - 2.5]) c.fillRect(x, y, 4.6, 1.4);
    c.globalAlpha = 1;
    c.restore();
  }
  // Windscreen: the clearest sign of which end is the front
  const f = at(L);
  c.fillStyle = glass;
  c.beginPath();
  if (rail) {
    c.moveTo(f - 9.5, top + 3.2);
    c.quadraticCurveTo(f - 2, top + 5, f - 2, mid);
    c.quadraticCurveTo(f - 2, top + w - 5, f - 9.5, top + w - 3.2);
    c.quadraticCurveTo(f - 7, mid, f - 9.5, top + 3.2);
  } else {
    c.moveTo(f - 6.4, top + 3.4);
    c.lineTo(f - 2.6, top + 2.4);
    c.quadraticCurveTo(f - 1.2, mid, f - 2.6, top + w - 2.4);
    c.lineTo(f - 6.4, top + w - 3.4);
  }
  c.closePath();
  c.fill();
  // Roof units
  c.fillStyle = 'rgba(255,255,255,.28)';
  for (const x of rail ? [13, 60] : kind === 'rapid' ? [6] : [3.2]) {
    c.beginPath();
    c.roundRect(at(x), mid - 5, rail || kind === 'rapid' ? 9 : 5, 10, 1.6);
    c.fill();
  }

  c.font = '600 14px "Barlow Semi Condensed", sans-serif';
  c.fillStyle = selected ? AMBER : '#ffffff';
  c.textAlign = 'center';
  c.textBaseline = 'alphabetic';
  c.translate(label + (kind === 'rail' || kind === 'rapid' ? 0 : 1.5), mid);
  if (flipped) c.rotate(Math.PI);
  c.fillText(text, 0, 4.9);
  return c.getImageData(0, 0, c.canvas.width, c.canvas.height);
}

/** The arrow ahead of each vehicle: solid when it's moving, hollow when it's stopped. Points up. */
export function arrowIcon(moving: boolean): ImageData {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const W = 26, H = 20;
  c.canvas.width = W * ICON_RATIO;
  c.canvas.height = H * ICON_RATIO;
  c.scale(ICON_RATIO, ICON_RATIO);
  const path = () => {
    c.beginPath();
    c.moveTo(W / 2, 4);
    c.lineTo(W - 5, 15.5);
    c.lineTo(W / 2, 12.2);
    c.lineTo(5, 15.5);
    c.closePath();
  };
  c.lineJoin = 'round';
  c.strokeStyle = '#ffffff';
  c.lineWidth = 6;
  path();
  c.stroke();
  c.strokeStyle = INK;
  c.lineWidth = 2.2;
  path();
  c.stroke();
  c.fillStyle = moving ? INK : '#ffffff';
  c.fill();
  return c.getImageData(0, 0, c.canvas.width, c.canvas.height);
}
