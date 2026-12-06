import * as THREE from 'three';
import { SeededRandom } from '@/core/SeededRandom';

export interface TextureBundle {
  readonly map: THREE.Texture;
  readonly roughnessMap?: THREE.Texture;
  readonly bumpMap?: THREE.Texture;
  readonly metalnessMap?: THREE.Texture;
  readonly emissiveMap?: THREE.Texture;
  readonly alphaMap?: THREE.Texture;
}

export interface DynamicDepartureBoard {
  readonly texture: THREE.CanvasTexture;
  update(elapsedTime: number): void;
  dispose(): void;
}

function createCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

function fallbackTexture(hex: string): THREE.DataTexture {
  const color = new THREE.Color(hex);
  const data = new Uint8Array([
    Math.round(color.r * 255),
    Math.round(color.g * 255),
    Math.round(color.b * 255),
    255,
  ]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

function configureTexture(
  canvas: HTMLCanvasElement,
  isSRGB: boolean,
  repeatX = 1,
  repeatY = 1,
  anisotropy = 8
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Rich dark espresso-walnut wood grain with fine organic streaks & pore roughness.
 */
export function createWalnutWoodTextures(seed = 101): TextureBundle {
  const w = 1024;
  const h = 1024;
  const albedoC = createCanvas(w, h);
  const roughC = createCanvas(w, h);
  const bumpC = createCanvas(w, h);
  if (!albedoC || !roughC || !bumpC) {
    return { map: fallbackTexture('#2c1d14') };
  }

  const rng = new SeededRandom(seed);
  const { ctx } = albedoC;
  const { ctx: rCtx } = roughC;
  const { ctx: bCtx } = bumpC;

  // Base warm dark walnut gradient
  const baseGrad = ctx.createLinearGradient(0, 0, 0, h);
  baseGrad.addColorStop(0, '#2a1a11');
  baseGrad.addColorStop(0.35, '#352217');
  baseGrad.addColorStop(0.7, '#27170f');
  baseGrad.addColorStop(1, '#2f1d13');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, w, h);

  rCtx.fillStyle = '#5a5a5a';
  rCtx.fillRect(0, 0, w, h);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, w, h);

  // Subtle wood plank seams
  const plankCount = 5;
  for (let p = 0; p < plankCount; p++) {
    const py = (p / plankCount) * h;
    const toneShift = rng.range(-10, 10);
    ctx.fillStyle =
      toneShift > 0
        ? `rgba(88, 56, 34, ${Math.abs(toneShift) * 0.012})`
        : `rgba(14, 7, 4, ${Math.abs(toneShift) * 0.015})`;
    ctx.fillRect(0, py, w, h / plankCount);

    ctx.fillStyle = 'rgba(10, 5, 3, 0.55)';
    ctx.fillRect(0, py, w, 2);
    bCtx.fillStyle = '#303030';
    bCtx.fillRect(0, py, w, 2);
  }

  // Flowing horizontal cathedral grain fibers
  for (let i = 0; i < 420; i++) {
    const y0 = rng.range(0, h);
    const amp = rng.range(2, 16);
    const freq = rng.range(0.002, 0.009);
    const phase = rng.range(0, Math.PI * 2);
    const dark = rng.chance(0.58);
    const lw = rng.range(0.8, 3.8);

    ctx.beginPath();
    rCtx.beginPath();
    bCtx.beginPath();
    for (let x = 0; x <= w; x += 24) {
      const y = y0 + Math.sin(x * freq + phase) * amp + Math.sin(x * freq * 2.7) * (amp * 0.25);
      if (x === 0) {
        ctx.moveTo(x, y);
        rCtx.moveTo(x, y);
        bCtx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
        rCtx.lineTo(x, y);
        bCtx.lineTo(x, y);
      }
    }
    ctx.strokeStyle = dark
      ? `rgba(18, 10, 6, ${rng.range(0.14, 0.42)})`
      : `rgba(102, 66, 39, ${rng.range(0.08, 0.24)})`;
    ctx.lineWidth = lw;
    ctx.stroke();

    rCtx.strokeStyle = dark ? 'rgba(130,130,130,0.22)' : 'rgba(65,65,65,0.18)';
    rCtx.lineWidth = lw;
    rCtx.stroke();

    bCtx.strokeStyle = dark ? 'rgba(95,95,95,0.3)' : 'rgba(155,155,155,0.25)';
    bCtx.lineWidth = lw;
    bCtx.stroke();
  }

  // Fine pore ticks
  for (let i = 0; i < 1600; i++) {
    const x = rng.range(0, w);
    const y = rng.range(0, h);
    const len = rng.range(4, 20);
    ctx.fillStyle = 'rgba(12, 6, 3, 0.26)';
    ctx.fillRect(x, y, len, 1);
    rCtx.fillStyle = 'rgba(150, 150, 150, 0.22)';
    rCtx.fillRect(x, y, len, 1);
    bCtx.fillStyle = 'rgba(60, 60, 60, 0.35)';
    bCtx.fillRect(x, y, len, 1);
  }

  return {
    map: configureTexture(albedoC.canvas, true, 2.2, 1.4, 8),
    roughnessMap: configureTexture(roughC.canvas, false, 2.2, 1.4, 8),
    bumpMap: configureTexture(bumpC.canvas, false, 2.2, 1.4, 8),
  };
}

/**
 * Brushed metal anisotropic streak maps for graphite aluminum, silver, brass, and copper.
 */
export function createBrushedMetalTextures(seed = 202, vertical = false): TextureBundle {
  const w = 512;
  const h = 512;
  const roughC = createCanvas(w, h);
  const bumpC = createCanvas(w, h);
  if (!roughC || !bumpC) {
    return { map: fallbackTexture('#888888') };
  }

  const rng = new SeededRandom(seed);
  const { ctx: rCtx } = roughC;
  const { ctx: bCtx } = bumpC;

  // Material roughness is multiplied by green. Keep most of the authored
  // value and let the texture vary the finish, rather than turning it glossy.
  rCtx.fillStyle = '#c5c5c5';
  rCtx.fillRect(0, 0, w, h);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, w, h);

  for (let i = 0; i < 1100; i++) {
    const pos = rng.range(0, 512);
    const span = rng.range(60, 512);
    const start = rng.range(0, 512);
    const shade = rng.int(148, 228);
    const bumpShade = rng.int(113, 143);
    rCtx.fillStyle = `rgba(${shade}, ${shade}, ${shade}, ${rng.range(0.08, 0.24)})`;
    bCtx.fillStyle = `rgba(${bumpShade}, ${bumpShade}, ${bumpShade}, ${rng.range(0.12, 0.3)})`;

    if (vertical) {
      rCtx.fillRect(pos, start, 1.2, span);
      bCtx.fillRect(pos, start, 1.2, span);
    } else {
      rCtx.fillRect(start, pos, span, 1.2);
      bCtx.fillRect(start, pos, span, 1.2);
    }
  }

  const roughTex = configureTexture(roughC.canvas, false, 2, 2, 8);
  const bumpTex = configureTexture(bumpC.canvas, false, 2, 2, 8);
  return {
    map: roughTex,
    roughnessMap: roughTex,
    bumpMap: bumpTex,
  };
}

const MICROFINISH_PROFILES = {
  copper: { roughness: 0.84, grain: 0.09, mottling: 0.14 },
  paint: { roughness: 0.82, grain: 0.12, mottling: 0.035 },
  rubber: { roughness: 0.97, grain: 0.15, mottling: 0.02 },
  ceramic: { roughness: 0.92, grain: 0.025, mottling: 0.045 },
} as const;

/** Packs tileable microrelief, roughness and exposed metal into RGB. */
export function createMicrofinishTexture(finish: keyof typeof MICROFINISH_PROFILES): THREE.CanvasTexture | null {
  const size = 64;
  const surface = createCanvas(size, size);
  if (!surface) return null;

  const { ctx, canvas } = surface;
  const image = ctx.createImageData(size, size);
  const profile = MICROFINISH_PROFILES[finish];
  const random = new SeededRandom(finish);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x * Math.PI * 2) / size;
      const v = (y * Math.PI * 2) / size;
      const mottle = 0.5 + 0.31 * Math.sin(u * 3 + v * 5) + 0.19 * Math.cos(u * 7 - v * 2);
      const grain = (random.next() - 0.5) * profile.grain;
      const i = (y * size + x) * 4;
      image.data[i] = (0.5 + grain + (mottle - 0.5) * profile.mottling) * 255;
      image.data[i + 1] = (profile.roughness + grain * 0.35 + mottle * profile.mottling) * 255;
      image.data[i + 2] = (1 - mottle * profile.mottling * 1.4) * 255;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return configureTexture(canvas, false, 2, 2);
}

export function createPackageMarkingTexture(partNumber: string, legend: readonly [string, string]): THREE.CanvasTexture | null {
  const width = 256;
  const height = 192;
  const surface = createCanvas(width, height);
  if (!surface) return null;

  const { ctx, canvas } = surface;
  const grain = new SeededRandom(partNumber);
  ctx.fillStyle = '#222223';
  ctx.fillRect(0, 0, width, height);
  for (let i = 0; i < 8000; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(192,181,159,0.085)' : 'rgba(7,9,10,0.21)';
    ctx.fillRect(grain.range(0, width), grain.range(0, height), 1.2, 1.2);
  }
  ctx.fillStyle = '#80776b';
  ctx.font = 'bold 27px monospace';
  ctx.fillText(partNumber, 38, 75);
  ctx.font = '17px monospace';
  ctx.fillText(legend[0], 38, 111);
  ctx.fillText(legend[1], 38, 140);
  const markings = new THREE.CanvasTexture(canvas);
  markings.colorSpace = THREE.SRGBColorSpace;
  markings.anisotropy = 8;
  return markings;
}

/**
 * Neutral rolling-stock finish shared by the passenger shells. Following the
 * longitudinal U direction leaves the broad reflections readable on roofs.
 */
export function createStainlessSteelTextures(): TextureBundle {
  const width = 512;
  const height = 256;
  const albedo = createCanvas(width, height);
  const finish = createCanvas(width, height);
  if (!albedo || !finish) return { map: fallbackTexture('#ffffff') };

  const random = new SeededRandom('rolled stainless steel');
  const color = albedo.ctx.createImageData(width, height);
  const detail = finish.ctx.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    const brushing = random.range(-1, 1);
    const channel = y / height * 2 * Math.PI;
    const slowStreak = Math.sin(channel * 6) * 0.52 + Math.cos(channel * 11) * 0.3;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const longitudinal = Math.sin(x / width * 2 * Math.PI + channel * 3);
      const grain = random.range(-1, 1);
      const colorByte = Math.round(247 + brushing * 2.2 + slowStreak * 2.3 + longitudinal + grain);
      color.data.set([colorByte, colorByte, colorByte, 255], i);
      detail.data.set([
        127 + brushing * 6.2 + longitudinal * 2 + grain * 1.4,
        211 + brushing * 8.5 + slowStreak * 11 + longitudinal * 5,
        255, 255,
      ], i);
    }
  }
  albedo.ctx.putImageData(color, 0, 0);
  finish.ctx.putImageData(detail, 0, 0);

  // Scratches modulate reflectance and finish together; high-frequency detail
  // averages naturally through standard mipmaps at a distance.
  for (let i = 0; i < 148; i++) {
    const x = random.range(0, width);
    const y = random.range(0, height);
    const length = random.range(9, 105);
    albedo.ctx.fillStyle = i % 4 ? 'rgba(51,45,39,0.032)' : 'rgba(255,255,255,0.27)';
    finish.ctx.fillStyle = i % 4 ? 'rgba(108,163,255,0.18)' : 'rgba(138,224,255,0.15)';
    albedo.ctx.fillRect(x, y, length, 0.65);
    finish.ctx.fillRect(x, y, length, 0.65);
  }

  const finishMap = configureTexture(finish.canvas, false);
  return {
    map: configureTexture(albedo.canvas, true),
    bumpMap: finishMap,
    roughnessMap: finishMap,
  };
}

/** Mineral mottling and sparse aggregate in a cast, lightly trafficked slab. */
export function createCastConcreteTextures(seed = 54619): TextureBundle {
  const size = 256;
  const albedo = createCanvas(size, size);
  const finish = createCanvas(size, size);
  if (!albedo || !finish) return { map: fallbackTexture('#858277') };

  const random = new SeededRandom(seed);
  const color = albedo.ctx.createImageData(size, size);
  const detail = finish.ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    const row = y / size * 2 * Math.PI;
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const column = x / size * 2 * Math.PI;
      const mottling = Math.sin(column * 2 + Math.sin(row)) * Math.sin(row * 2 + column)
        + 0.44 * Math.cos(5 * column - 4 * row);
      const pores = random.range(-1, 1);
      const shade = 137 + mottling * 7 + pores * 5;
      color.data.set([shade + 3, shade + 1, shade - 6, 255], i);
      detail.data.set([127 + mottling * 8 + pores * 8, 226 + mottling * 10, 255, 255], i);
    }
  }
  albedo.ctx.putImageData(color, 0, 0);
  finish.ctx.putImageData(detail, 0, 0);
  for (let i = 0; i < 1500; i++) {
    const x = random.range(0, size);
    const y = random.range(0, size);
    const radius = random.range(0.5, 1.65);
    const brightness = random.int(74, 174);
    albedo.ctx.fillStyle = `rgba(${brightness + 7},${brightness + 6},${brightness},0.48)`;
    finish.ctx.fillStyle = brightness > 135 ? 'rgba(156,228,255,0.65)' : 'rgba(107,222,255,0.65)';
    for (const ctx of [albedo.ctx, finish.ctx]) {
      ctx.beginPath();
      ctx.ellipse(x, y, radius, radius * 0.68, i, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const finishMap = configureTexture(finish.canvas, false, 1.4, 1.4);
  return {
    map: configureTexture(albedo.canvas, true, 1.4, 1.4),
    bumpMap: finishMap,
    roughnessMap: finishMap,
  };
}

/**
 * High-resolution procedural PCB motherboard surface with dark slate-green solder mask,
 * crisp 45-degree golden/copper traces, solder pads, warm glowing micro-vias,
 * and technical silkscreen markings.
 */
export function createMotherboardTextures(
  variant: 'deck' | 'backplane',
  seed = 303
): TextureBundle {
  const w = 2048;
  const h = 1024;
  const albedoC = createCanvas(w, h);
  const emissiveC = createCanvas(w, h);
  const roughC = createCanvas(w, h);
  const bumpC = createCanvas(w, h);

  if (!albedoC || !emissiveC || !roughC || !bumpC) {
    return { map: fallbackTexture('#0d221c') };
  }

  const rng = new SeededRandom(seed + (variant === 'backplane' ? 99 : 0));
  const { ctx } = albedoC;
  const { ctx: eCtx } = emissiveC;
  const { ctx: rCtx } = roughC;
  const { ctx: bCtx } = bumpC;

  // Base dark emerald-slate PCB solder mask
  const isDeck = variant === 'deck';
  const bg = ctx.createLinearGradient(0, 0, w, h);
  if (isDeck) {
    bg.addColorStop(0, '#17332d');
    bg.addColorStop(0.5, '#143128');
    bg.addColorStop(1, '#102923');
  } else {
    bg.addColorStop(0, '#0a1413');
    bg.addColorStop(0.5, '#0e1a18');
    bg.addColorStop(1, '#091212');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);

  // Solder mask matte-satin base roughness
  rCtx.fillStyle = '#a4a4a4';
  rCtx.fillRect(0, 0, w, h);
  bCtx.fillStyle = '#707070';
  bCtx.fillRect(0, 0, w, h);

  if (isDeck) {
    const surface = rng.fork('solder_mask_texture');
    for (let i = 0; i < 19_000; i++) {
      const x = surface.range(0, w);
      const y = surface.range(0, h);
      ctx.fillStyle = i % 2 ? 'rgba(97,126,109,0.062)' : 'rgba(10,22,17,0.19)';
      ctx.fillRect(x, y, surface.range(0.6, 2.7), surface.range(0.5, 1.8));
      if (i % 3 === 0) {
        rCtx.fillStyle = i % 2 ? 'rgba(234,234,234,0.21)' : 'rgba(119,119,119,0.23)';
        bCtx.fillStyle = i % 2 ? 'rgba(149,149,149,0.31)' : 'rgba(81,81,81,0.26)';
        rCtx.fillRect(x, y, 2, 1.8);
        bCtx.fillRect(x, y, 1.5, 1.5);
      }
    }
  }

  // Subtle dark-emerald ground-plane copper pour islands (no bright cyan!)
  for (let i = 0; i < 36; i++) {
    const px = rng.int(1, 60) * 32;
    const py = rng.int(1, 28) * 32;
    const pw = rng.int(2, 8) * 32;
    const ph = rng.int(2, 5) * 32;
    ctx.fillStyle = 'rgba(13, 30, 24, 0.55)';
    ctx.fillRect(px, py, pw, ph);
    ctx.strokeStyle = 'rgba(34, 62, 50, 0.32)';
    ctx.lineWidth = 1;
    ctx.strokeRect(px, py, pw, ph);
    rCtx.fillStyle = 'rgba(116, 116, 116, 0.4)';
    rCtx.fillRect(px, py, pw, ph);
  }

  // Draw dense multi-lane 45-degree golden/copper PCB trace buses
  const drawTrace = (
    x0: number,
    y0: number,
    dx: number,
    dy: number,
    width: number,
    isCopper: boolean,
    glow: boolean
  ) => {
    const midX = x0 + dx * rng.range(0.28, 0.72);
    const diag = Math.min(Math.abs(dx * 0.25), Math.abs(dy));
    const sx = dx >= 0 ? 1 : -1;
    const sy = dy >= 0 ? 1 : -1;

    const pts: [number, number][] = [
      [x0, y0],
      [midX, y0],
      [midX + sx * diag, y0 + sy * diag],
      [midX + sx * diag, y0 + dy],
      [x0 + dx, y0 + dy],
    ];

    const traceStroke = isDeck ? (isCopper ? '#795543' : '#5f6045') : (isCopper ? '#a96a38' : '#c69848');
    const traceHighlight = isDeck ? '#ad8c64' : (isCopper ? '#d0884a' : '#e6bc68');

    ctx.beginPath();
    rCtx.beginPath();
    bCtx.beginPath();
    pts.forEach(([x, y], idx) => {
      if (idx === 0) {
        ctx.moveTo(x, y);
        rCtx.moveTo(x, y);
        bCtx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
        rCtx.lineTo(x, y);
        bCtx.lineTo(x, y);
      }
    });

    ctx.strokeStyle = traceStroke;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Mask-covered tracks are satin. The bare pads and vias stay metallic.
    rCtx.strokeStyle = isDeck ? '#878787' : '#818181';
    rCtx.lineWidth = width + (isDeck ? 0.3 : 1);
    rCtx.stroke();

    bCtx.strokeStyle = '#9d9d9d';
    bCtx.lineWidth = width + 0.8;
    bCtx.stroke();

    // Terminal gold via rings at start and end
    for (const [vx, vy] of [pts[0], pts[pts.length - 1]]) {
      ctx.beginPath();
      ctx.arc(vx, vy, width * 1.45 + (isDeck ? 0.7 : 1.5), 0, Math.PI * 2);
      ctx.fillStyle = traceHighlight;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(vx, vy, width * 0.65, 0, Math.PI * 2);
      ctx.fillStyle = '#08120f';
      ctx.fill();

      rCtx.beginPath();
      rCtx.arc(vx, vy, width * 1.45 + 1.5, 0, Math.PI * 2);
      rCtx.fillStyle = '#282828';
      rCtx.fill();

      bCtx.beginPath();
      bCtx.arc(vx, vy, width * 1.45 + 1.5, 0, Math.PI * 2);
      bCtx.fillStyle = '#e0e0e0';
      bCtx.fill();

      if (glow && rng.chance(0.45)) {
        const g = eCtx.createRadialGradient(vx, vy, 0.5, vx, vy, width * 3.2);
        g.addColorStop(0, 'rgba(255, 206, 118, 0.92)');
        g.addColorStop(0.5, 'rgba(255, 166, 68, 0.38)');
        g.addColorStop(1, 'rgba(255, 150, 40, 0)');
        eCtx.fillStyle = g;
        eCtx.beginPath();
        eCtx.arc(vx, vy, width * 3.2, 0, Math.PI * 2);
        eCtx.fill();
      }
    }
  };

  // Parallel fine-pitch gold/copper data bus bundles
  const busCount = isDeck ? 119 : 72;
  for (let b = 0; b < busCount; b++) {
    const lanes = rng.int(4, 10);
    const spacing = isDeck ? rng.range(2.9, 4.5) : rng.range(4.0, 6.8);
    const horizontal = rng.chance(0.62);
    const startX = rng.range(30, w - 30);
    const startY = rng.range(30, h - 30);
    const spanX = horizontal ? rng.range(120, 420) * (rng.chance(0.5) ? 1 : -1) : rng.range(-90, 90);
    const spanY = horizontal ? rng.range(-85, 85) : rng.range(110, 340) * (rng.chance(0.5) ? 1 : -1);
    const isCopper = rng.chance(0.38);
    const glowBus = !isDeck && rng.chance(0.2);

    for (let l = 0; l < lanes; l++) {
      const ox = horizontal ? 0 : l * spacing;
      const oy = horizontal ? l * spacing : 0;
      drawTrace(
        startX + ox,
        startY + oy,
        spanX,
        spanY,
        isDeck ? rng.range(0.72, 1.47) : rng.range(1.0, 1.85),
        isCopper,
        glowBus && l % 3 === 0
      );
    }
  }

  // Fine-pitch QFN & SMD pad fanout footprints
  for (let i = 0; i < 64; i++) {
    const cx = rng.range(60, w - 60);
    const cy = rng.range(60, h - 60);
    const size = rng.range(20, 52);

    // Subtle chip silkscreen outline
    ctx.strokeStyle = 'rgba(205, 212, 198, 0.22)';
    ctx.lineWidth = 1.0;
    ctx.strokeRect(cx - size / 2, cy - size / 2, size, size);

    // Fine gold SMD pin pads around perimeter
    const pins = Math.max(4, Math.floor(size / 6));
    for (let p = 0; p < pins; p++) {
      const frac = -0.42 + (p / Math.max(1, pins - 1)) * 0.84;
      const offset = frac * size;
      ctx.fillStyle = isDeck ? '#a68d64' : '#bf9e68';
      ctx.fillRect(cx + offset - 1.5, cy - size / 2 - 4, 3, 4);
      ctx.fillRect(cx + offset - 1.5, cy + size / 2, 3, 4);
      ctx.fillRect(cx - size / 2 - 4, cy + offset - 1.5, 4, 3);
      ctx.fillRect(cx + size / 2, cy + offset - 1.5, 4, 3);

      rCtx.fillStyle = '#303030';
      rCtx.fillRect(cx + offset - 1.5, cy - size / 2 - 4, 3, 4);
      rCtx.fillRect(cx + offset - 1.5, cy + size / 2, 3, 4);
      rCtx.fillRect(cx - size / 2 - 4, cy + offset - 1.5, 4, 3);
      rCtx.fillRect(cx + size / 2, cy + offset - 1.5, 4, 3);
    }
  }

  // Scattered warm micro-via LEDs for subtle living circuit shimmer
  for (let i = 0; i < 160; i++) {
    const vx = rng.range(30, w - 30);
    const vy = rng.range(30, h - 30);
    const rad = isDeck ? rng.range(1.2, 2.9) : rng.range(2.2, 4.4);
    ctx.beginPath();
    ctx.arc(vx, vy, rad, 0, Math.PI * 2);
    ctx.fillStyle = isDeck ? '#927853' : '#dfb563';
    ctx.fill();
    rCtx.beginPath();
    rCtx.arc(vx, vy, rad, 0, Math.PI * 2);
    rCtx.fillStyle = '#424242';
    rCtx.fill();

    if (rng.chance(isDeck ? 0.1 : 0.45)) {
      const glowRad = rad * rng.range(2.4, 4.2);
      const grad = eCtx.createRadialGradient(vx, vy, 0.5, vx, vy, glowRad);
      grad.addColorStop(0, 'rgba(255, 214, 138, 0.95)');
      grad.addColorStop(0.45, 'rgba(255, 174, 78, 0.45)');
      grad.addColorStop(1, 'rgba(255, 150, 40, 0)');
      eCtx.fillStyle = grad;
      eCtx.beginPath();
      eCtx.arc(vx, vy, glowRad, 0, Math.PI * 2);
      eCtx.fill();
    }
  }

  // Crisp silkscreen technical markings
  ctx.font = isDeck ? '10px monospace' : 'bold 13px monospace';
  ctx.fillStyle = 'rgba(222, 228, 218, 0.34)';
  const labels =
    variant === 'deck'
      ? [
          'SILICON EXPRESS // DECK REV 4.2',
          'BUS_SOUTH_HERO_01',
          'COPPER_JCT_SW1',
          'CENTRAL_HALL_CLK',
          'PROC_SQ_RAIL_W',
          'MEM_GDN_BUS_E',
          'CAP_BANK_SE04',
          'GND_PLANE_A0',
          'TRACE_12V_RAIL',
        ]
      : [
          'MAINBOARD BACKPLANE // ATX-S4',
          'CPU_MONUMENT_LGA',
          'VRM_PHASE_16X',
          'DRAM_TOWER_A1..D1',
          'ATX_24PIN_FEED',
          'FAN_EXHAUST_PWM',
          'HEATPIPE_THERM_0',
          'TUNNEL_SHROUD_E',
        ];

  for (let i = 0; i < 28; i++) {
    const lx = rng.range(60, w - 260);
    const ly = rng.range(40, h - 30);
    const text = i < labels.length ? labels[i] : `R${rng.int(100, 999)} · C${rng.int(10, 499)}`;
    ctx.fillText(text, lx, ly);
  }

  // R holds height, G roughness and B the exposed solder/copper mask. Sampling
  // one linear texture keeps the dielectric solder mask distinct from bare metal.
  const finish = bCtx.getImageData(0, 0, w, h);
  const roughness = rCtx.getImageData(0, 0, w, h).data;
  for (let i = 0; i < finish.data.length; i += 4) {
    const smoothMetal = THREE.MathUtils.clamp((123 - roughness[i]) / 75, 0, 1);
    finish.data[i + 1] = roughness[i];
    finish.data[i + 2] = Math.round(smoothMetal * smoothMetal * 255);
  }
  bCtx.putImageData(finish, 0, 0);
  const finishMap = configureTexture(bumpC.canvas, false);
  return {
    map: configureTexture(albedoC.canvas, true, 1, 1, 12),
    emissiveMap: configureTexture(emissiveC.canvas, true, 1, 1, 8),
    roughnessMap: finishMap,
    bumpMap: finishMap,
    metalnessMap: finishMap,
  };
}

/**
 * Miniature dark slate flagstone / station platform stone paving texture.
 */
export function createPlatformStoneTextures(seed = 404): TextureBundle {
  const w = 512;
  const h = 512;
  const albedoC = createCanvas(w, h);
  const roughC = createCanvas(w, h);
  const bumpC = createCanvas(w, h);
  if (!albedoC || !roughC || !bumpC) {
    return { map: fallbackTexture('#33363c') };
  }

  const rng = new SeededRandom(seed);
  const { ctx } = albedoC;
  const { ctx: rCtx } = roughC;
  const { ctx: bCtx } = bumpC;

  // Mortar background
  ctx.fillStyle = '#1b1d22';
  ctx.fillRect(0, 0, w, h);
  rCtx.fillStyle = '#c8c8c8';
  rCtx.fillRect(0, 0, w, h);
  bCtx.fillStyle = '#404040';
  bCtx.fillRect(0, 0, w, h);

  const rows = 8;
  const cols = 8;
  const tileW = w / cols;
  const tileH = h / rows;

  for (let r = 0; r < rows; r++) {
    const offset = r % 2 === 0 ? 0 : tileW * 0.5;
    for (let c = -1; c <= cols; c++) {
      const x = c * tileW + offset;
      const y = r * tileH;
      const v = rng.int(44, 64);
      const warm = rng.int(-3, 5);
      ctx.fillStyle = `rgb(${v + warm}, ${v + Math.floor(warm * 0.6)}, ${v + 4})`;
      ctx.fillRect(x + 2, y + 2, tileW - 4, tileH - 4);

      const rv = rng.int(105, 155);
      rCtx.fillStyle = `rgb(${rv}, ${rv}, ${rv})`;
      rCtx.fillRect(x + 2, y + 2, tileW - 4, tileH - 4);

      const bv = rng.int(138, 178);
      bCtx.fillStyle = `rgb(${bv}, ${bv}, ${bv})`;
      bCtx.fillRect(x + 2, y + 2, tileW - 4, tileH - 4);
    }
  }

  return {
    map: configureTexture(albedoC.canvas, true, 4, 2, 8),
    roughnessMap: configureTexture(roughC.canvas, false, 4, 2, 8),
    bumpMap: configureTexture(bumpC.canvas, false, 4, 2, 8),
  };
}

/**
 * Honeycomb ventilation grille alpha/bump map for PC case side panel.
 */
export function createHoneycombTextures(): TextureBundle {
  const w = 512;
  const h = 512;
  const alphaC = createCanvas(w, h);
  const bumpC = createCanvas(w, h);
  if (!alphaC || !bumpC) {
    return { map: fallbackTexture('#1f242c') };
  }

  const { ctx } = alphaC;
  const { ctx: bCtx } = bumpC;

  // Solid metal web (white in alpha = opaque)
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  bCtx.fillStyle = '#d8d8d8';
  bCtx.fillRect(0, 0, w, h);

  const radius = 14;
  const dx = radius * 1.85;
  const dy = radius * 1.6;

  for (let row = -1; row < h / dy + 2; row++) {
    for (let col = -1; col < w / dx + 2; col++) {
      const cx = col * dx + (row % 2 === 0 ? 0 : dx * 0.5);
      const cy = row * dy;

      const drawHex = (c: CanvasRenderingContext2D, r: number) => {
        c.beginPath();
        for (let i = 0; i < 6; i++) {
          const ang = (Math.PI / 3) * i + Math.PI / 6;
          const px = cx + Math.cos(ang) * r;
          const py = cy + Math.sin(ang) * r;
          if (i === 0) c.moveTo(px, py);
          else c.lineTo(px, py);
        }
        c.closePath();
      };

      drawHex(ctx, radius * 0.78);
      ctx.fillStyle = '#181818';
      ctx.fill();

      drawHex(bCtx, radius * 0.84);
      bCtx.fillStyle = '#242424';
      bCtx.fill();
    }
  }

  return {
    map: configureTexture(alphaC.canvas, false, 3, 5, 8),
    alphaMap: configureTexture(alphaC.canvas, false, 3, 5, 8),
    bumpMap: configureTexture(bumpC.canvas, false, 3, 5, 8),
  };
}

/**
 * Rainy evening studio window with warm golden out-of-focus city bokeh lights (ref-b back-left).
 */
export function createRainyWindowTexture(seed = 505): TextureBundle {
  const w = 1024;
  const h = 1024;
  const c = createCanvas(w, h);
  if (!c) return { map: fallbackTexture('#161f2d') };

  const rng = new SeededRandom(seed);
  const { ctx } = c;

  // Deep rainy twilight sky
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#131d2c');
  grad.addColorStop(0.55, '#192638');
  grad.addColorStop(1, '#0d131c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Blurred distant architectural silhouettes
  for (let i = 0; i < 14; i++) {
    const bx = rng.range(-40, w);
    const bw = rng.range(60, 170);
    const bh = rng.range(220, 620);
    ctx.fillStyle = `rgba(9, 14, 22, ${rng.range(0.35, 0.7)})`;
    ctx.fillRect(bx, h - bh, bw, bh);
  }

  // Soft warm golden city bokeh orbs
  for (let i = 0; i < 65; i++) {
    const x = rng.range(30, w - 30);
    const y = rng.range(h * 0.28, h * 0.92);
    const r = rng.range(16, 62);
    const warm = rng.chance(0.82);
    const g = ctx.createRadialGradient(x, y, 2, x, y, r);
    if (warm) {
      g.addColorStop(0, `rgba(255, 214, 140, ${rng.range(0.38, 0.78)})`);
      g.addColorStop(0.55, `rgba(245, 168, 72, ${rng.range(0.18, 0.36)})`);
      g.addColorStop(1, 'rgba(245, 150, 50, 0)');
    } else {
      g.addColorStop(0, `rgba(170, 204, 238, ${rng.range(0.2, 0.45)})`);
      g.addColorStop(1, 'rgba(130, 170, 210, 0)');
    }
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Raindrop beads & subtle vertical glass streaks
  for (let i = 0; i < 240; i++) {
    const rx = rng.range(0, w);
    const ry = rng.range(0, h);
    const rr = rng.range(2.2, 6.5);
    const rg = ctx.createRadialGradient(rx - rr * 0.25, ry - rr * 0.25, 0.5, rx, ry, rr);
    rg.addColorStop(0, 'rgba(235, 245, 255, 0.45)');
    rg.addColorStop(0.7, 'rgba(120, 148, 180, 0.14)');
    rg.addColorStop(1, 'rgba(20, 30, 44, 0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(rx, ry, rr, 0, Math.PI * 2);
    ctx.fill();

    if (rng.chance(0.25)) {
      ctx.strokeStyle = 'rgba(190, 214, 240, 0.12)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx + rng.range(-3, 3), ry + rng.range(18, 70));
      ctx.stroke();
    }
  }

  const tex = configureTexture(c.canvas, true, 1, 1, 4);
  return { map: tex, emissiveMap: tex };
}

/**
 * Warm illuminated vintage globe texture for the studio shelf (ref-b back-right).
 */
export function createAntiqueGlobeTexture(seed = 606): TextureBundle {
  const w = 512;
  const h = 256;
  const c = createCanvas(w, h);
  if (!c) return { map: fallbackTexture('#e4bd7a') };

  const rng = new SeededRandom(seed);
  const { ctx } = c;

  const ocean = ctx.createLinearGradient(0, 0, 0, h);
  ocean.addColorStop(0, '#c89b56');
  ocean.addColorStop(0.5, '#f2cf8d');
  ocean.addColorStop(1, '#ba8b48');
  ctx.fillStyle = ocean;
  ctx.fillRect(0, 0, w, h);

  // Stylized vintage parchment landmass blobs
  for (let i = 0; i < 16; i++) {
    const cx = rng.range(20, w - 20);
    const cy = rng.range(36, h - 36);
    const rx = rng.range(24, 68);
    const ry = rng.range(14, 38);
    ctx.fillStyle = `rgba(98, 66, 34, ${rng.range(0.32, 0.55)})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, rng.range(-0.5, 0.5), 0, Math.PI * 2);
    ctx.fill();
  }

  // Fine graticule latitude / longitude lines
  ctx.strokeStyle = 'rgba(72, 46, 22, 0.36)';
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const tex = configureTexture(c.canvas, true, 1, 1, 4);
  return { map: tex, emissiveMap: tex };
}

/**
 * Refined architectural building facade window grid: ~65% dark reflective glass
 * and ~35% softly lit warm amber/honey/cream rooms with crisp dark-bronze mullions.
 */
export function createArchitecturalWindowTexture(seed = 707): TextureBundle {
  const w = 512;
  const h = 512;
  const albedoC = createCanvas(w, h);
  const emissiveC = createCanvas(w, h);
  if (!albedoC || !emissiveC) {
    return { map: fallbackTexture('#242830') };
  }

  const rng = new SeededRandom(seed);
  const { ctx } = albedoC;
  const { ctx: eCtx } = emissiveC;

  // Dark brushed graphite/bronze architectural facade wall
  ctx.fillStyle = '#1b1f26';
  ctx.fillRect(0, 0, w, h);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);

  const cols = 8;
  const rows = 6;
  const cw = w / cols;
  const ch = h / rows;

  // Horizontal brushed stone/metal spandrel bands between floors
  for (let r = 0; r < rows; r++) {
    ctx.fillStyle = '#252a33';
    ctx.fillRect(0, r * ch, w, 9);
  }

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      // Only ~35% softly lit; ~65% dark reflective glass for believable high-rise rhythm
      const lit = rng.chance(0.36);
      const x = c * cw + 7;
      const y = r * ch + 11;
      const pw = cw - 14;
      const ph = ch - 18;

      if (lit) {
        const warmth = rng.range(0.55, 0.92);
        const hueShift = rng.next();
        const grad = ctx.createLinearGradient(x, y, x, y + ph);
        if (hueShift < 0.5) {
          grad.addColorStop(0, `rgba(248, 210, 142, ${warmth})`);
          grad.addColorStop(0.65, `rgba(225, 162, 82, ${warmth * 0.88})`);
          grad.addColorStop(1, `rgba(165, 102, 42, ${warmth * 0.78})`);
        } else {
          grad.addColorStop(0, `rgba(252, 228, 178, ${warmth * 0.92})`);
          grad.addColorStop(0.65, `rgba(232, 184, 108, ${warmth * 0.82})`);
          grad.addColorStop(1, `rgba(176, 124, 58, ${warmth * 0.75})`);
        }
        ctx.fillStyle = grad;
        ctx.fillRect(x, y, pw, ph);

        eCtx.fillStyle = grad;
        eCtx.fillRect(x, y, pw, ph);

        // Interior venetian blind / desk silhouette for depth
        if (rng.chance(0.5)) {
          ctx.fillStyle = 'rgba(28, 20, 14, 0.34)';
          ctx.fillRect(x, y, pw, ph * rng.range(0.18, 0.36));
          eCtx.fillStyle = 'rgba(0, 0, 0, 0.42)';
          eCtx.fillRect(x, y, pw, ph * 0.25);
        }
        ctx.fillStyle = 'rgba(30, 20, 12, 0.28)';
        ctx.fillRect(x, y + ph * 0.74, pw, ph * 0.26);
        eCtx.fillStyle = 'rgba(0, 0, 0, 0.38)';
        eCtx.fillRect(x, y + ph * 0.74, pw, ph * 0.26);
      } else {
        // Dark reflective twilight architectural glass
        const dGrad = ctx.createLinearGradient(x, y, x + pw, y + ph);
        dGrad.addColorStop(0, '#242c37');
        dGrad.addColorStop(0.55, '#192029');
        dGrad.addColorStop(1, '#12171e');
        ctx.fillStyle = dGrad;
        ctx.fillRect(x, y, pw, ph);
      }

      // Crisp dark aged-brass window mullion surround + center crossbar
      ctx.strokeStyle = '#6f552b';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, pw, ph);
      ctx.fillStyle = '#30271a';
      ctx.fillRect(x + pw * 0.48, y, 2, ph);
    }
  }

  return {
    map: configureTexture(albedoC.canvas, true, 1, 1, 8),
    emissiveMap: configureTexture(emissiveC.canvas, true, 1, 1, 8),
  };
}

/**
 * Ultra-subtle soft feathered alpha-gradient reflection texture for the front
 * tempered PC case glass — zero hard polygon edges!
 */
export function createGlassReflectionTexture(): TextureBundle {
  const w = 512;
  const h = 512;
  const c = createCanvas(w, h);
  if (!c) return { map: fallbackTexture('#000000') };

  const { ctx } = c;
  ctx.clearRect(0, 0, w, h);

  // Diagonal soft feathered studio window sheen across upper-left of glass
  const grad = ctx.createLinearGradient(0, 0, w * 0.85, h * 0.65);
  grad.addColorStop(0.0, 'rgba(195, 218, 240, 0.0)');
  grad.addColorStop(0.14, 'rgba(195, 218, 240, 0.14)');
  grad.addColorStop(0.26, 'rgba(220, 234, 248, 0.34)');
  grad.addColorStop(0.38, 'rgba(195, 218, 240, 0.12)');
  grad.addColorStop(0.52, 'rgba(195, 218, 240, 0.0)');
  grad.addColorStop(0.68, 'rgba(255, 224, 178, 0.08)');
  grad.addColorStop(0.78, 'rgba(255, 224, 178, 0.14)');
  grad.addColorStop(0.92, 'rgba(255, 224, 178, 0.0)');
  grad.addColorStop(1.0, 'rgba(195, 218, 240, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle vertical fade so top/bottom edges dissolve invisibly
  const vMask = ctx.createLinearGradient(0, 0, 0, h);
  vMask.addColorStop(0, 'rgba(0, 0, 0, 0.45)');
  vMask.addColorStop(0.15, 'rgba(0, 0, 0, 0.0)');
  vMask.addColorStop(0.85, 'rgba(0, 0, 0, 0.0)');
  vMask.addColorStop(1, 'rgba(0, 0, 0, 0.6)');
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = vMask;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(c.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return { map: tex };
}

/**
 * Animated canvas texture for Silicon Central Grand Station departure board & live station clock.
 */
export function createDynamicDepartureBoard(): DynamicDepartureBoard {
  const w = 512;
  const h = 256;
  const pair = createCanvas(w, h);
  if (!pair) {
    const dummyCanvas = { width: 1, height: 1 } as HTMLCanvasElement;
    const texture = new THREE.CanvasTexture(dummyCanvas);
    return {
      texture,
      update: () => undefined,
      dispose: () => texture.dispose(),
    };
  }

  const { canvas, ctx } = pair;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;

  let lastDrawSecond = -1;

  const rows = [
    { code: 'EXP-01', dest: 'MEMORY GARDENS', plat: 'U1', status: 'ON TIME' },
    { code: 'LOC-02', dest: 'COPPER JUNCTION', plat: 'A2', status: 'BOARDING' },
    { code: 'CTR-03', dest: 'SILICON CENTRAL', plat: 'B1', status: 'ARRIVING' },
    { code: 'EXP-04', dest: 'CACHE EXPRESS', plat: 'U2', status: 'ON TIME' },
  ];

  const draw = (elapsedTime: number) => {
    // Background brushed obsidian brass-bordered board
    ctx.fillStyle = '#12100d';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#cfa04a';
    ctx.lineWidth = 6;
    ctx.strokeRect(5, 5, w - 10, h - 10);

    // Header bar
    ctx.fillStyle = '#241b11';
    ctx.fillRect(10, 10, w - 20, 44);

    ctx.fillStyle = '#ffda96';
    ctx.font = 'bold 20px Georgia, serif';
    ctx.fillText('SILICON CENTRAL GRAND', 22, 39);

    // Live analog clock on right side of header
    const cx = w - 42;
    const cy = 32;
    const cr = 17;
    ctx.beginPath();
    ctx.arc(cx, cy, cr, 0, Math.PI * 2);
    ctx.fillStyle = '#fff0cc';
    ctx.fill();
    ctx.strokeStyle = '#cfa04a';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    const simMinutes = 9 * 60 + 42 + elapsedTime * 0.5;
    const minAngle = ((simMinutes % 60) / 60) * Math.PI * 2 - Math.PI / 2;
    const hrAngle = (((simMinutes / 60) % 12) / 12) * Math.PI * 2 - Math.PI / 2;

    ctx.strokeStyle = '#1d1610';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(hrAngle) * 9, cy + Math.sin(hrAngle) * 9);
    ctx.stroke();

    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(minAngle) * 13, cy + Math.sin(minAngle) * 13);
    ctx.stroke();

    // Departure rows with subtle live minute countdown
    ctx.font = 'bold 15px monospace';
    rows.forEach((row, idx) => {
      const y = 84 + idx * 42;
      ctx.fillStyle = idx % 2 === 0 ? '#1b1610' : '#16120d';
      ctx.fillRect(16, y - 22, w - 32, 34);

      const eta = Math.max(1, Math.round(1 + ((idx * 3 + 12 - (elapsedTime * 0.12)) % 12 + 12) % 12));
      ctx.fillStyle = '#e5b860';
      ctx.fillText(row.code, 26, y);

      ctx.fillStyle = '#ffe9bd';
      ctx.fillText(row.dest, 108, y);

      ctx.fillStyle = '#c88c48';
      ctx.fillText(`P${row.plat}`, 308, y);

      const blink = Math.floor(elapsedTime * 2) % 2 === 0;
      ctx.fillStyle =
        row.status === 'BOARDING' && blink ? '#ffd478' : '#f2be68';
      ctx.fillText(`${eta}m ${row.status}`, 362, y);
    });

    texture.needsUpdate = true;
  };

  draw(0);

  return {
    texture,
    update(elapsedTime: number) {
      const sec = Math.floor(elapsedTime * 2);
      if (sec !== lastDrawSecond) {
        lastDrawSecond = sec;
        draw(elapsedTime);
      }
    },
    dispose() {
      texture.dispose();
    },
  };
}
