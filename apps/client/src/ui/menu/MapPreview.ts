import type { ArenaMap, MapBox } from '@nitro-clash/shared';

// Hazard tints matching ArenaLoader's in-world colors.
const DOT_COLOR = 'rgba(255,119,34,0.75)';
const KILL_COLOR = 'rgba(34,153,255,0.75)';

/**
 * Draws a top-down minimap of an arena onto a canvas, straight from the map
 * JSON — walls, obstacles, ramps, hazards, spawn and pickup points — using the
 * map's own theme colors. The same data drives the real arena, so the preview
 * is always truthful.
 */
export function renderMapPreview(map: ArenaMap, canvas: HTMLCanvasElement, cssSize: number): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = cssSize * dpr;
  canvas.height = cssSize * dpr;
  canvas.style.width = `${cssSize}px`;
  canvas.style.height = `${cssSize}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  const theme = map.theme ?? {};
  const [w, h] = map.size;
  const pad = 6;
  const scale = (cssSize - pad * 2) / Math.max(w, h);
  const cx = cssSize / 2;
  const cy = cssSize / 2;
  const toX = (x: number) => cx + x * scale;
  const toY = (z: number) => cy + z * scale;

  // Ground
  ctx.fillStyle = theme.ground ?? '#3a3f4b';
  roundRect(ctx, toX(-w / 2), toY(-h / 2), w * scale, h * scale, 4);
  ctx.fill();

  // Faint grid every 10 world units
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  for (let g = -Math.floor(w / 20) * 10; g <= w / 2; g += 10) {
    line(ctx, toX(g), toY(-h / 2), toX(g), toY(h / 2));
    line(ctx, toX(-w / 2), toY(g), toX(w / 2), toY(g));
  }

  // Hazards under the geometry so ramps/blocks read on top
  for (const hz of map.hazards ?? []) {
    ctx.fillStyle = hz.kind === 'dot' ? DOT_COLOR : KILL_COLOR;
    fillBox(ctx, hz.position, hz.size, toX, toY, scale);
  }

  // Walls + obstacles
  ctx.fillStyle = theme.wall ?? '#8a5a44';
  for (const b of map.walls) fillBox(ctx, b.position, b.size, toX, toY, scale);
  for (const b of map.obstacles) {
    ctx.fillStyle = boxColor(b, theme);
    fillBox(ctx, b.position, b.size, toX, toY, scale);
  }

  // Scenery (soft dots: greens for foliage, wall-tone for rocks/pillars,
  // warm for lamps, accent for crystals) so the preview shows the dressing.
  for (const d of map.decor ?? []) {
    const kind = d.kind;
    ctx.fillStyle =
      kind === 'lamp'
        ? 'rgba(255,200,132,0.8)'
        : kind === 'crystal'
          ? (theme.accent ?? '#44ff88')
          : kind === 'rock' || kind === 'pillar'
            ? 'rgba(255,255,255,0.25)'
            : 'rgba(96,180,110,0.7)';
    ctx.beginPath();
    ctx.arc(toX(d.position[0]), toY(d.position[1]), kind === 'lamp' ? 1.2 : 1.6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Pickup spawns (accent dots)
  ctx.fillStyle = theme.accent ?? '#44ff88';
  for (const p of map.pickupSpawns) {
    ctx.beginPath();
    ctx.arc(toX(p.x), toY(p.z), 1.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // Spawn points (white ticks pointing at their facing angle)
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 1.5;
  for (const s of map.spawnPoints) {
    // Facing matches the kart's yaw convention (kartPhysics.forwardFromRotation):
    // forward = (-sin a, -cos a) in world XZ, and canvas y runs with +z.
    const a = (s.angle * Math.PI) / 180;
    const x = toX(s.x);
    const y = toY(s.z);
    line(ctx, x, y, x - Math.sin(a) * 5, y - Math.cos(a) * 5);
  }
}

function boxColor(b: MapBox, theme: NonNullable<ArenaMap['theme']>): string {
  return b.type === 'ramp' ? (theme.ramp ?? '#b08d57') : (theme.obstacle ?? '#5a7d9a');
}

function fillBox(
  ctx: CanvasRenderingContext2D,
  position: [number, number, number],
  size: [number, number, number],
  toX: (x: number) => number,
  toY: (z: number) => number,
  scale: number,
): void {
  const [px, , pz] = position;
  const [sx, , sz] = size;
  ctx.fillRect(toX(px - sx / 2), toY(pz - sz / 2), sx * scale, sz * scale);
}

function line(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}
