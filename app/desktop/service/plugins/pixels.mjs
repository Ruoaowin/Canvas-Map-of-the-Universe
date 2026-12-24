import sharp from 'sharp';
import { setImmediate as pause } from 'node:timers/promises';
import { describeImage } from './perspective.mjs';

function check(ok, code = 'INVALID_ARGUMENT') {
  if (!ok) throw Object.assign(new Error(code), { code });
}
function fields(value, names) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => names.includes(k)));
}
const token = s => typeof s === 'string' && /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,191}$/u.test(s);
function rectangle(r, size) {
  fields(r, ['x','y','width','height']);
  const { x,y,width,height } = r;
  check([x,y,width,height].every(Number.isSafeInteger) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
    x + width <= size.width && y + height <= size.height);
}
async function decode(buffer, size, pngOnly, region, signal) {
  signal?.throwIfAborted();
  check(Buffer.isBuffer(buffer), 'CONTENT_MISMATCH');
  const { width, height, mime } = await describeImage(buffer);
  check(width <= 8192 && height <= 8192 && width * height <= 32_000_000, 'LIMIT_EXCEEDED');
  check(!pngOnly || mime === 'image/png', 'CONTENT_MISMATCH');
  check(!size || (width === size.width && height === size.height));
  const image = sharp(buffer, { limitInputPixels: 32_000_000 }).autoOrient();
  if (region) {
    rectangle(region, { width, height });
    check(region.width * region.height * 4 <= 1048576, 'LIMIT_EXCEEDED');
    image.extract({ left: region.x, top: region.y, width: region.width, height: region.height });
  }
  signal?.throwIfAborted();
  const data = await image.toColourspace('srgb').ensureAlpha().raw().toBuffer();
  signal?.throwIfAborted();
  return { width, height, data };
}
export async function readPixels(buffer, region) {
  fields(region, ['assetRef','x','y','width','height']);
  const { assetRef, x, y, width, height } = region;
  check(assetRef === undefined || token(assetRef));
  const { data } = await decode(buffer, null, false, { x,y,width,height });
  return { bytes: new Uint8Array(data), width, height, stride: width * 4, format: 'rgba8' };
}

// Transparent mask: alpha coverage. Fully opaque mask: grayscale coverage.
function coverage(mask) {
  if (!mask) return () => true;
  const { data } = mask;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) return p => data[p+3] > 0;
  }
  return p => !!(data[p] || data[p+1] || data[p+2]);
}
async function rows({ width, height }, signal, visit) {
  const step = Math.max(1, Math.floor(262144 / width));
  for (let y = 0; y < height; y++) {
    if (y % step === 0) { await pause(); signal?.throwIfAborted(); }
    visit(y, y * width * 4);
  }
}
async function detect(image, mask, threshold, signal) {
  const { width, height, data } = image;
  const selected = coverage(mask);
  let left = width, top = height, right = 0, bottom = 0, count = 0;
  await rows(image, signal, (y, i) => {
    for (let x = 0; x < width; x++, i += 4) {
      if (data[i+3] <= threshold || !selected(i)) continue;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x+1); bottom = y+1; count++;
    }
  });
  if (!count) return { bounds: null, points: [], matrix: null, confidence: 0 };
  const bounds = { x: left, y: top, width: right-left, height: bottom-top };
  const points = [{x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom}];
  function mark(x,y) { data.writeUInt32BE(0xff3050ff, (y * width + x) * 4); }
  for (let x = left; x < right; x++) { mark(x, top); mark(x, bottom-1); }
  for (let y = top; y < bottom; y++) { mark(left, y); mark(right-1, y); }
  return { bounds, points, matrix: [1,0,0-left,0,1,0-top,0,0,1], confidence: count / (bounds.width * bounds.height) };
}

// Reuse the before canvas for the diagnostic after its PNG is encoded.
async function difference(size, a, b, threshold, mask, rects, signal) {
  const ignored = mask ? coverage(mask) : () => false;
  const { width } = size;
  const skip = new Uint8Array(width);
  let changedPixels = 0, alphaChangedPixels = 0, ignoredPixels = 0;
  await rows(size, signal, (y, i) => {
    skip.fill(0);
    for (const r of rects) if (y >= r.y && y < r.y+r.height) skip.fill(1, r.x, r.x+r.width);
    for (let x = 0; x < width; x++, i += 4) {
      let color = 0;
      if (skip[x] || ignored(i)) ignoredPixels++;
      else {
        const alpha = Math.abs(a[i+3]-b[i+3]) > threshold;
        const rgb = (a[i+3] || b[i+3]) && Math.max(Math.abs(a[i]-b[i]), Math.abs(a[i+1]-b[i+1]), Math.abs(a[i+2]-b[i+2])) > threshold;
        if (alpha) alphaChangedPixels++;
        if (alpha || rgb) { changedPixels++; color = alpha ? 0xff00ffff : 0xff6000ff; }
      }
      a.writeUInt32BE(color, i);
    }
  });
  return { changedPixels, alphaChangedPixels, ignoredPixels };
}

function over(dst, src, offset, end) {
  for (let i = offset; i < end; i += 4) {
    const alpha = src[i+3];
    if (!alpha) continue;
    const under = dst[i+3] * (1-alpha/255), sum = alpha + under;
    for (let c = i; c < i+3; c++) dst[c] = Math.round((src[c]*alpha + dst[c]*under)/sum);
    dst[i+3] = Math.round(sum);
  }
}
async function compose({ layers, approvedIds = [] }, load, png, signal) {
  check(Array.isArray(layers) && layers.length && layers.length <= 64);
  check(Array.isArray(approvedIds) && approvedIds.length <= layers.length);
  const ids = new Set();
  for (const layer of layers) {
    fields(layer, ['id','assetRef','locked','dx','dy']);
    const { id, assetRef, locked = false, dx = 0, dy = 0 } = layer;
    check(token(id) && !ids.has(id) && token(assetRef) && typeof locked === 'boolean');
    check([dx,dy].every(n => Number.isInteger(n) && Math.abs(n) <= 8192));
    ids.add(id);
  }
  check(approvedIds.every(id => ids.has(id)) && new Set(approvedIds).size === approvedIds.length);
  let before, after, size;
  const changes = [];
  for (const { id, assetRef, locked = false, dx = 0, dy = 0 } of layers) {
    const { width, height, data } = await load(assetRef, size, true);
    if (!size) {
      size = { width, height };
      before = Buffer.alloc(data.length); after = Buffer.alloc(data.length);
    }
    const approved = approvedIds.includes(id), apply = approved && !locked;
    const moved = apply && (dx || dy) ? Buffer.alloc(data.length) : data;
    const stride = width * 4;
    await rows(size, signal, (y, i) => {
      over(before, data, i, i+stride);
      if (moved !== data && y-dy >= 0 && y-dy < height && Math.abs(dx) < width) {
        const start = (y-dy)*stride + Math.max(0,-dx)*4;
        data.copy(moved, i + Math.max(0,dx)*4, start, start+(width-Math.abs(dx))*4);
      }
      over(after, moved, i, i+stride);
    });
    const name = `layer-${changes.length+1}.png`;
    await png(name, 'reference', size, moved, [assetRef]);
    changes.push({ id, assetRef, locked, approved, requested: { dx,dy }, dx: apply ? dx : 0, dy: apply ? dy : 0, name });
  }
  await png('before.png', 'reference', size, before);
  await png('after.png', 'preview', size, after);
  const stats = await difference(size, before, after, 0, null, [], signal);
  await png('diff.png', 'reference', size, before);
  return { ...size, changes, ...stats };
}

export async function runImageOperator(id, args, read, signal) {
  signal?.throwIfAborted();
  const files = [], refs = new Set();
  let bytes = 0;
  function add(name, role, buffer, parentRefs = [...refs]) {
    signal?.throwIfAborted();
    check(buffer.length <= (role === 'metadata' ? 8 : 48) * 1048576, 'LIMIT_EXCEEDED');
    bytes += buffer.length;
    check(bytes <= 64 * 1048576, 'LIMIT_EXCEEDED');
    files.push({ name, role, buffer, parentRefs, mime: role === 'metadata' ? 'application/json' : 'image/png' });
  }
  async function png(name, role, { width,height }, data, parents) {
    signal?.throwIfAborted();
    add(name, role, await sharp(data, { raw: { width,height,channels:4 } }).png().toBuffer(), parents);
  }
  async function load(ref, size, pngOnly) {
    check(token(ref));
    signal?.throwIfAborted();
    refs.add(ref);
    return decode(await read(ref), size, pngOnly, null, signal);
  }
  const { version = 1, threshold = 0 } = args || {};
  check(version === 1 && Number.isInteger(threshold) && threshold >= 0 && threshold <= 255);
  let output;
  if (id === 'image.detectBounds') {
    fields(args, ['version','assetRef','maskRef','threshold']);
    const image = await load(args.assetRef);
    const mask = args.maskRef === undefined ? null : await load(args.maskRef, image);
    output = { width: image.width, height: image.height, ...await detect(image, mask, threshold, signal) };
    await png('bounds.png', 'preview', image, image.data);
  } else if (id === 'image.compare') {
    fields(args, ['version','beforeRef','afterRef','ignoreRef','ignoreRects','threshold']);
    const { ignoreRects = [] } = args;
    check(Array.isArray(ignoreRects) && ignoreRects.length <= 64);
    const a = await load(args.beforeRef);
    for (const rect of ignoreRects) rectangle(rect, a);
    const b = await load(args.afterRef, a);
    const mask = args.ignoreRef === undefined ? null : await load(args.ignoreRef, a);
    output = { width: a.width, height: a.height, ...await difference(a,a.data,b.data,threshold,mask,ignoreRects,signal) };
    await png('diff.png', 'preview', a, a.data);
  } else {
    check(id === 'image.composeLayers');
    fields(args, ['version','layers','approvedIds']);
    output = await compose(args, load, png, signal);
    files.unshift(...files.splice(-3));
    add('changes.json', 'metadata', Buffer.from(JSON.stringify({ version, ...output })));
  }
  output = { version, ...output };
  check(bytes + Buffer.byteLength(JSON.stringify(output)) <= 64 * 1048576, 'LIMIT_EXCEEDED');
  return { output, files };
}
