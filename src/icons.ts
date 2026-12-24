import type { Kind } from './network';

/*
 * Vehicle icons for the flat map: side-view buses and trains with the route number on the body.
 * Drawn at 3x so they stay crisp. All coordinates below are in screen pixels.
 */
export const ICON_RATIO = 3;

export function vehicleIcon(text: string, kind: Kind, color: string, facing: 'left' | 'right', selected: boolean): ImageData {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const font = '600 13.5px "Barlow Semi Condensed", sans-serif';
  c.font = font;
  const rail = kind === 'rail', long = kind === 'rapid';
  const body = Math.max(rail ? 52 : long ? 48 : 36, Math.ceil(c.measureText(text).width) + 16);
  const W = body + 8, H = 36, x0 = 4, y0 = 4, h = 25;
  c.canvas.width = W * ICON_RATIO;
  c.canvas.height = H * ICON_RATIO;
  c.scale(ICON_RATIO, ICON_RATIO);
  // Draw facing right; mirror everything but the number for left.
  c.save();
  if (facing === 'left') c.transform(-1, 0, 0, 1, W, 0);

  const paint = selected ? '#202124' : color, glass = selected ? '#ffb938' : '#ffffff';
  const outline = () => {
    c.beginPath();
    if (rail) {
      // Raked at both ends, since trains run either way round
      c.moveTo(x0 + 9, y0);
      c.lineTo(x0 + body - 9, y0);
      c.quadraticCurveTo(x0 + body - 5, y0, x0 + body - 3.5, y0 + 4);
      c.lineTo(x0 + body, y0 + 15);
      c.lineTo(x0 + body, y0 + h - 4);
      c.quadraticCurveTo(x0 + body, y0 + h, x0 + body - 4, y0 + h);
      c.lineTo(x0 + 4, y0 + h);
      c.quadraticCurveTo(x0, y0 + h, x0, y0 + h - 4);
      c.lineTo(x0, y0 + 15);
      c.lineTo(x0 + 3.5, y0 + 4);
      c.quadraticCurveTo(x0 + 5, y0, x0 + 9, y0);
      c.closePath();
    } else c.roundRect(x0, y0, body, h, [5, 7, 3.5, 3.5]);
  };
  const wheels = rail ? [10, 16.5, body - 16.5, body - 10] : long ? [9, body * 0.52, body - 9.5] : [9, body - 9.5];
  const wheel = (r: number) => {
    for (const w of wheels) {
      c.beginPath();
      c.arc(x0 + w, y0 + h, r, 0, 7);
      c.fill();
    }
  };
  const R = rail ? 2.6 : 3.8;

  // One white edge around body and wheels lifts the icon off a line of the same colour.
  c.fillStyle = c.strokeStyle = '#ffffff';
  c.lineWidth = 4.4;
  c.lineJoin = 'round';
  c.shadowColor = 'rgba(32,33,36,.45)';
  c.shadowBlur = 2.2 * ICON_RATIO;
  c.shadowOffsetY = 1 * ICON_RATIO;
  outline();
  c.stroke();
  c.shadowColor = 'transparent';
  wheel(R + 2);

  c.fillStyle = paint;
  outline();
  c.fill();
  // Windows, with the windscreen wrapping the front edge
  c.fillStyle = glass;
  const top = y0 + 3, tall = 5.6, left = x0 + (rail ? 9.5 : 4), right = x0 + body - (rail ? 9.5 : 8.5);
  const n = Math.max(2, Math.round((right - left) / 7.2)), pane = (right - left + 1.4) / n;
  for (let i = 0; i < n; i++) {
    c.globalAlpha = 0.92;
    c.beginPath();
    c.roundRect(left + i * pane, top, pane - 1.4, tall, 1);
    c.fill();
  }
  c.beginPath();
  if (rail) {
    c.moveTo(x0 + body - 8, top);
    c.lineTo(x0 + body - 5.6, top);
    c.lineTo(x0 + body - 3, top + tall + 2);
    c.lineTo(x0 + body - 8, top + tall + 2);
    c.closePath();
  } else c.roundRect(x0 + body - 7, top, 5.2, tall + 3, [1, 3, 1, 1]);
  c.fill();
  c.globalAlpha = 1;
  if (long) {
    // The bendy bit
    c.fillStyle = 'rgba(0,0,0,.28)';
    c.fillRect(x0 + body * 0.42, y0, 1.1, 10.5);
    c.fillRect(x0 + body * 0.42 + 2.2, y0, 1.1, 10.5);
  }
  c.fillStyle = '#202124';
  wheel(R);
  c.fillStyle = '#ffffff';
  if (!rail) wheel(1.3);
  c.fillStyle = selected ? '#ffb938' : '#ffe08a'; // headlight
  c.beginPath();
  c.arc(x0 + body - 1.9, y0 + h - 5.4, 1.3, 0, 7);
  c.fill();
  c.restore();

  c.font = font;
  c.fillStyle = selected ? '#ffb938' : '#ffffff';
  c.textAlign = 'center';
  c.textBaseline = 'alphabetic';
  c.fillText(text, W / 2, y0 + h - 4.2);
  return c.getImageData(0, 0, c.canvas.width, c.canvas.height);
}

/** Points the way a vehicle is heading; the map rotates it around the icon. */
export function pointer(color: string): ImageData {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  c.canvas.width = 14 * ICON_RATIO;
  c.canvas.height = 11 * ICON_RATIO;
  c.scale(ICON_RATIO, ICON_RATIO);
  c.beginPath();
  c.moveTo(7, 2);
  c.lineTo(11.4, 8.6);
  c.lineTo(2.6, 8.6);
  c.closePath();
  c.lineJoin = 'round';
  c.lineWidth = 3;
  c.strokeStyle = '#fff';
  c.stroke();
  c.fillStyle = color;
  c.fill();
  return c.getImageData(0, 0, c.canvas.width, c.canvas.height);
}
