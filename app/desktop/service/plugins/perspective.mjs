import sharp from 'sharp';
import { setImmediate as yieldHost } from 'node:timers/promises';

const maxPixels = 32_000_000;
const decoder = buffer => sharp(buffer, { limitInputPixels: maxPixels, failOn: 'error' });
function check(condition, code = 'INVALID_ARGUMENT') {
  if (!condition) throw Object.assign(new Error(code), { code });
}

export async function describeImage(buffer) {
  const { width: w, height: h, orientation = 1, format, pages = 1 } = await decoder(buffer).metadata();
  check(['jpeg', 'png', 'webp'].includes(format) && pages === 1 && orientation >= 1 && orientation <= 8, 'CONTENT_MISMATCH');
  const swap = orientation >= 5;
  return { width: swap ? h : w, height: swap ? w : h, orientation, mime: `image/${format}` };
}

// Map the unit square to the source quad, then scale the first two
// columns to accept output pixel-boundary coordinates instead of fractions.
function matrices(points, width, height) {
  for (let k = 0; k < 4; k++) {
    const p = points[k], q = points[(k + 1) % 4], r = points[(k + 2) % 4];
    check((q.x-p.x)*(r.y-q.y) - (q.y-p.y)*(r.x-q.x) > 1e-6);
  }
  const [p, q, r, s] = points;
  check(q.x+r.x > p.x+s.x && s.y+r.y > p.y+q.y);
  const dx = q.x-r.x, dy = q.y-r.y, ex = s.x-r.x, ey = s.y-r.y;
  const sx = p.x-q.x+r.x-s.x, sy = p.y-q.y+r.y-s.y;
  const det = dx*ey-ex*dy;
  const u = (sx*ey-sy*ex)/det, v = (dx*sy-dy*sx)/det;
  check(Math.min(1+u, 1+v, 1+u+v) > 1e-10);
  const inverse = [
    ((1+u)*q.x-p.x)/width, ((1+v)*s.x-p.x)/height, p.x,
    ((1+u)*q.y-p.y)/width, ((1+v)*s.y-p.y)/height, p.y,
    u/width, v/height, 1,
  ];
  const [a,b,c,d,e,f,g,h] = inverse;
  const adj = [e-f*h, c*h-b, b*f-c*e, f*g-d, a-c*g, c*d-a*f, d*h-e*g, b*g-a*h, a*e-b*d];
  // A valid projectivity may send the source origin to infinity.
  const scale = adj[8] || Math.max(...adj.map(Math.abs));
  const forward = adj.map(x => x/scale);
  check(inverse.every(Number.isFinite) && forward.every(Number.isFinite));
  return { inverse, forward };
}

export async function warpPerspective(buffer, args) {
  const { width, height, interpolation, background, sourceQuad } = args ?? {};
  check([width, height].every(n => Number.isInteger(n) && n > 0 && n <= 8192) && width*height <= maxPixels);
  check(['linear', 'nearest'].includes(interpolation) && ['transparent', 'white'].includes(background));
  check(Array.isArray(sourceQuad) && sourceQuad.length === 4);
  const { width: sw, height: sh, orientation } = await describeImage(buffer);
  for (const point of sourceQuad) {
    check(Number.isFinite(point?.x) && point.x >= 0 && point.x <= sw &&
          Number.isFinite(point?.y) && point.y >= 0 && point.y <= sh);
  }
  const { inverse, forward } = matrices(sourceQuad, width, height);
  const { data, info } = await decoder(buffer).autoOrient().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  check(info.width === sw && info.height === sh && info.channels === 4, 'CONTENT_MISMATCH');
  const out = Buffer.alloc(width*height*4);
  const [a,b,c,d,e,f,g,h] = inverse;
  const nearest = interpolation === 'nearest', white = background === 'white';
  let offset = 0;
  for (let row = 0; row < height; row++) {
    if (row && row % 64 === 0) await yieldHost();
    const y = row + 0.5;
    for (let x = 0.5; x < width; x++, offset += 4) {
      const z = g*x+h*y+1;
      const px = (a*x+b*y+c)/z, py = (d*x+e*y+f)/z;
      const left = Math.floor(nearest ? px : px-0.5), top = Math.floor(nearest ? py : py-0.5);
      const fx = px-0.5-left, fy = py-0.5-top;
      // Accumulate premultiplied colours to avoid dark halos at alpha edges.
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (let k = 0; k < (nearest ? 1 : 4); k++) {
        const ix = left+(k&1), iy = top+(k>>1);
        const weight = nearest ? 1 : (k&1 ? fx : 1-fx)*(k&2 ? fy : 1-fy);
        if (ix < 0 || ix >= sw || iy < 0 || iy >= sh) continue;
        const i = (iy*sw+ix)*4, amount = weight*data[i+3];
        alpha += amount;
        red += amount*data[i]; green += amount*data[i+1]; blue += amount*data[i+2];
      }
      if (white) {
        const fill = (255-alpha)*255;
        red += fill; green += fill; blue += fill; alpha = 255;
      }
      if (alpha > 0) {
        out[offset] = Math.round(red/alpha);
        out[offset+1] = Math.round(green/alpha);
        out[offset+2] = Math.round(blue/alpha);
        out[offset+3] = Math.round(alpha);
      }
    }
  }
  const png = await sharp(out, { raw: { width, height, channels: 4 } }).png().toBuffer();
  check(png.length <= 48 * 1024 ** 2, 'LIMIT_EXCEEDED');
  return { png, metadata: { sourceWidth: sw, sourceHeight: sh, width, height, orientation, forward, inverse } };
}
