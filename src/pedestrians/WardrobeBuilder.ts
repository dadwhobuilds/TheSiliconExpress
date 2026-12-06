import * as THREE from 'three';
import {
  ANATOMY_CANON,
  type CharacterAppearance,
} from './CharacterTypes';
import {
  paintGeometryVertexColors,
  type ShadeGradientOptions,
} from './CharacterMaterials';
import {
  TORSO_LOCAL_ANCHORS,
  buildLoftedTube,
  buildSculptedForearm,
  buildSculptedShin,
  buildSculptedThigh,
  buildSculptedUpperArm,
  getCombinedBodyProfile,
  type LoftRing,
} from './AnatomySculptor';

/**
 * Separated material part lists returned by WardrobeBuilder.
 * `fabric` parts merge into the character bone's matte acrylic-painted mesh (`fabricMatte`);
 * `satin` parts merge into the optional subtle satin accent mesh (`satinDetail` — buttons, buckles, zippers, trim).
 */
export interface WardrobeParts {
  readonly fabric: THREE.BufferGeometry[];
  readonly satin: THREE.BufferGeometry[];
}

export type GarmentCategory =
  | 'business_suit'
  | 'long_overcoat'
  | 'casual_jacket'
  | 'dress_skirt'
  | 'maintenance_workwear'
  | 'supervisor_uniform';

interface DrapedRing extends LoftRing {
  /** Radial fabric-fold amplitude (world units) */
  readonly foldAmp?: number;
  /** Primary circumferential fold count (e.g. 5..10) */
  readonly foldFreq?: number;
  /** Phase offset in radians for organic fold asymmetry */
  readonly foldPhase?: number;
  /** Optional center-front (+Z) coat placket/vent recess depth */
  readonly frontVentDepth?: number;
  /** Angular width of front vent recess in radians */
  readonly frontVentWidth?: number;
}

interface InterpolatedRingParams {
  rx: number;
  rz: number;
  offsetZ: number;
  frontScale: number;
  backScale: number;
}

const TMP_MAT = new THREE.Matrix4();
const TMP_POS = new THREE.Vector3();
const TMP_QUAT = new THREE.Quaternion();
const TMP_EULER = new THREE.Euler();
const TMP_SCALE = new THREE.Vector3();

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function signedPow(v: number, exp: number): number {
  const a = Math.abs(v);
  if (a < 1e-8) return 0;
  return v < 0 ? -Math.pow(a, exp) : Math.pow(a, exp);
}

function applyTransformInPlace(
  geom: THREE.BufferGeometry,
  posX = 0,
  posY = 0,
  posZ = 0,
  rotX = 0,
  rotY = 0,
  rotZ = 0,
  scaleX = 1,
  scaleY = 1,
  scaleZ = 1
): THREE.BufferGeometry {
  TMP_POS.set(posX, posY, posZ);
  TMP_EULER.set(rotX, rotY, rotZ);
  TMP_QUAT.setFromEuler(TMP_EULER);
  TMP_SCALE.set(scaleX, scaleY, scaleZ);
  TMP_MAT.compose(TMP_POS, TMP_QUAT, TMP_SCALE);
  geom.applyMatrix4(TMP_MAT);
  return geom;
}

function paintAndDispose(
  raw: THREE.BufferGeometry,
  hexColor: string | number | THREE.Color,
  shadeGrad?: ShadeGradientOptions
): THREE.BufferGeometry {
  const painted = paintGeometryVertexColors(raw, hexColor, shadeGrad);
  raw.dispose();
  return painted;
}

function shadeHex(hex: string, factor: number): THREE.Color {
  return new THREE.Color(hex).multiplyScalar(clamp(factor, 0.15, 1.5));
}

/**
 * Interpolates cross-section geometry parameters from an ascending `DrapedRing[]` stack at height `y`.
 */
function interpolateRingAtY(rings: readonly DrapedRing[], y: number): InterpolatedRingParams {
  const n = rings.length;
  if (y <= rings[0].y) {
    const r = rings[0];
    return {
      rx: r.radiusX,
      rz: r.radiusZ,
      offsetZ: r.offsetZ ?? 0,
      frontScale: r.frontScale ?? 1,
      backScale: r.backScale ?? 1,
    };
  }
  if (y >= rings[n - 1].y) {
    const r = rings[n - 1];
    return {
      rx: r.radiusX,
      rz: r.radiusZ,
      offsetZ: r.offsetZ ?? 0,
      frontScale: r.frontScale ?? 1,
      backScale: r.backScale ?? 1,
    };
  }
  for (let i = 0; i < n - 1; i++) {
    const a = rings[i];
    const b = rings[i + 1];
    if (y >= a.y && y <= b.y) {
      const span = Math.max(1e-6, b.y - a.y);
      const t = (y - a.y) / span;
      return {
        rx: a.radiusX + (b.radiusX - a.radiusX) * t,
        rz: a.radiusZ + (b.radiusZ - a.radiusZ) * t,
        offsetZ: (a.offsetZ ?? 0) + ((b.offsetZ ?? 0) - (a.offsetZ ?? 0)) * t,
        frontScale: (a.frontScale ?? 1) + ((b.frontScale ?? 1) - (a.frontScale ?? 1)) * t,
        backScale: (a.backScale ?? 1) + ((b.backScale ?? 1) - (a.backScale ?? 1)) * t,
      };
    }
  }
  const last = rings[n - 1];
  return {
    rx: last.radiusX,
    rz: last.radiusZ,
    offsetZ: last.offsetZ ?? 0,
    frontScale: last.frontScale ?? 1,
    backScale: last.backScale ?? 1,
  };
}

/**
 * Samples the exact front (+Z) or back (-Z) surface Z coordinate of a garment loft at `(x, y)`.
 * Guarantees shirts, neckties, lapels, buttons, pockets, zippers, and straps conform strictly flush
 * to the 3D chest contour with ZERO air gaps from side or 3/4 views.
 */
function sampleShellSurfaceZ(
  rings: readonly DrapedRing[],
  y: number,
  x = 0,
  isBack = false
): number {
  const p = interpolateRingAtY(rings, y);
  const ratio = clamp(x / Math.max(1e-5, p.rx), -0.96, 0.96);
  const cosApprox = Math.sqrt(Math.max(0.04, 1 - ratio * ratio));
  if (isBack) {
    return p.offsetZ - p.rz * p.backScale * cosApprox;
  }
  return p.offsetZ + p.rz * p.frontScale * cosApprox;
}

/**
 * Maps every vertex `(x, y, z)` of an extruded 2D detail onto the curved front surface of `rings`,
 * preserving thickness along +Z while curving organically over the chest & collarbone slope.
 */
function conformGeometryToFrontSurface(
  geom: THREE.BufferGeometry,
  rings: readonly DrapedRing[],
  surfaceOffsetZ: number
): THREE.BufferGeometry {
  const pos = geom.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const zLocal = pos.getZ(i);
    const surfZ = sampleShellSurfaceZ(rings, y, x, false);
    pos.setZ(i, surfZ + surfaceOffsetZ + zLocal);
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds a clean solid 3D curved ribbon panel conforming directly to the garment front or back surface.
 * Used for recessed V-shirts, sculpted neckties, front coat plackets, and workwear shoulder straps.
 */
function buildSurfaceConformingRibbon(
  rings: readonly DrapedRing[],
  yMin: number,
  yMax: number,
  halfWidthFn: (t: number) => number,
  thickness: number,
  surfaceOffsetZ: number,
  hexColor: string | number | THREE.Color,
  rows = 7,
  cols = 6,
  centerX = 0,
  isBack = false,
  shadeGrad?: ShadeGradientOptions
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const rCount = Math.max(2, rows);
  const cCount = Math.max(2, cols);
  const stride = cCount + 1;
  const dirZ = isBack ? -1 : 1;

  // Build front outer face + inner back face + perimeter side walls for crisp closed 3D relief
  const pushGrid = (zExtra: number): number => {
    const base = positions.length / 3;
    for (let r = 0; r <= rCount; r++) {
      const t = r / rCount;
      const y = yMin + (yMax - yMin) * t;
      const hw = Math.max(0.0004, halfWidthFn(t));
      for (let c = 0; c <= cCount; c++) {
        const u = c / cCount;
        const x = centerX + (u * 2 - 1) * hw;
        const surfZ = sampleShellSurfaceZ(rings, y, x, isBack);
        const z = surfZ + dirZ * (surfaceOffsetZ + zExtra);
        positions.push(x, y, z);
        uvs.push(u, t);
      }
    }
    return base;
  };

  const outerBase = pushGrid(thickness);
  const innerBase = pushGrid(0);

  // Outer face
  for (let r = 0; r < rCount; r++) {
    for (let c = 0; c < cCount; c++) {
      const a = outerBase + r * stride + c;
      const b = a + 1;
      const d = outerBase + (r + 1) * stride + c;
      const e = d + 1;
      if (!isBack) {
        indices.push(a, b, e, a, e, d);
      } else {
        indices.push(a, e, b, a, d, e);
      }
    }
  }

  // Side edges (left, right, top, bottom) so ribbon reads as real 3D fabric thickness from side view
  const stitchEdge = (o0: number, o1: number, i0: number, i1: number): void => {
    if (!isBack) {
      indices.push(o0, i0, i1, o0, i1, o1);
    } else {
      indices.push(o0, i1, i0, o0, o1, i1);
    }
  };
  for (let r = 0; r < rCount; r++) {
    // Left edge (c = 0)
    const ol0 = outerBase + r * stride;
    const ol1 = outerBase + (r + 1) * stride;
    const il0 = innerBase + r * stride;
    const il1 = innerBase + (r + 1) * stride;
    stitchEdge(ol1, ol0, il1, il0);

    // Right edge (c = cCount)
    const or0 = outerBase + r * stride + cCount;
    const or1 = outerBase + (r + 1) * stride + cCount;
    const ir0 = innerBase + r * stride + cCount;
    const ir1 = innerBase + (r + 1) * stride + cCount;
    stitchEdge(or0, or1, ir0, ir1);
  }
  for (let c = 0; c < cCount; c++) {
    // Bottom edge (r = 0)
    const ob0 = outerBase + c;
    const ob1 = outerBase + c + 1;
    const ib0 = innerBase + c;
    const ib1 = innerBase + c + 1;
    stitchEdge(ob0, ob1, ib0, ib1);

    // Top edge (r = rCount)
    const ot0 = outerBase + rCount * stride + c;
    const ot1 = outerBase + rCount * stride + c + 1;
    const it0 = innerBase + rCount * stride + c;
    const it1 = innerBase + rCount * stride + c + 1;
    stitchEdge(ot1, ot0, it1, it0);
  }

  const raw = new THREE.BufferGeometry();
  raw.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  raw.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  raw.setIndex(indices);
  raw.computeVertexNormals();
  return paintAndDispose(raw, hexColor, shadeGrad);
}

/**
 * Maps any of the 12 canonical character archetypes to its tailored 3D garment family.
 */
export function getGarmentCategory(appearance: CharacterAppearance): GarmentCategory {
  switch (appearance.archetype) {
    case 'business_commuter':
    case 'train_watcher':
      return 'business_suit';
    case 'woman_long_coat':
    case 'rolling_luggage_traveler':
    case 'elderly_commuter':
      return 'long_overcoat';
    case 'casual_commuter':
    case 'phone_commuter':
    case 'shoulder_bag_commuter':
      return 'casual_jacket';
    case 'seated_passenger':
      return appearance.gender === 'feminine' ? 'dress_skirt' : 'casual_jacket';
    case 'maintenance_engineer':
    case 'console_technician':
      return 'maintenance_workwear';
    case 'station_supervisor':
      return 'supervisor_uniform';
  }
}

/**
 * Returns true when this character's lower legs should display bare sculpted calves
 * (emerging beneath a skirt or tailored long wool coat, like classic Preiser figures).
 */
export function usesBareCalves(appearance: CharacterAppearance): boolean {
  if (appearance.archetype === 'seated_passenger' && appearance.gender === 'feminine') {
    return true;
  }
  if (appearance.archetype === 'woman_long_coat' && appearance.gender === 'feminine') {
    return appearance.shoeStyle === 'heel' || appearance.shoeStyle === 'loafer';
  }
  return false;
}

/**
 * Evaluates a cross-section point on a `DrapedRing` with controlled radial fabric-fold ripples
 * and optional center-front coat vent/overlap crease.
 */
function sampleDrapedRingPoint(
  ring: DrapedRing,
  theta: number,
  out: [number, number, number]
): number {
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);

  const superPower = ring.superPower ?? 2.0;
  const invExp = 2.0 / superPower;
  const baseSin = superPower === 2.0 ? sinT : signedPow(sinT, invExp);
  const baseCos = superPower === 2.0 ? cosT : signedPow(cosT, invExp);

  let x = baseSin * ring.radiusX;
  let z = baseCos * ring.radiusZ;

  if (z > 0 && ring.frontScale !== undefined) {
    z *= ring.frontScale;
  } else if (z < 0 && ring.backScale !== undefined) {
    z *= ring.backScale;
  }

  if (cosT > 0 && ring.frontTaperX !== undefined) {
    x *= clamp(1.0 - ring.frontTaperX * cosT, 0.15, 1.8);
  } else if (cosT < 0 && ring.backTaperX !== undefined) {
    x *= clamp(1.0 - ring.backTaperX * -cosT, 0.15, 1.8);
  }

  if (cosT > 0 && ring.frontRidge !== undefined && ring.frontRidge !== 0) {
    const p = ring.frontRidgePower ?? 10;
    z += ring.frontRidge * Math.pow(cosT, p);
  }

  if (ring.twinBump !== undefined && ring.twinBump !== 0) {
    const lobeAngle = ring.twinBumpAngle ?? 0.50;
    const lobePower = ring.twinBumpPower ?? 6;
    const cLeft = Math.max(0, Math.cos(theta - lobeAngle));
    const cRight = Math.max(0, Math.cos(theta + lobeAngle));
    const lobe = Math.pow(cLeft, lobePower) + Math.pow(cRight, lobePower);
    if (lobe > 1e-4) {
      x += sinT * ring.twinBump * lobe * 0.52;
      z += cosT * ring.twinBump * lobe;
    }
  }

  let foldSignal = 0;
  if (ring.foldAmp && ring.foldAmp > 0) {
    const freq = ring.foldFreq ?? 6;
    const phase = ring.foldPhase ?? 0.35;
    foldSignal =
      0.66 * Math.sin(theta * freq + phase) +
      0.34 * Math.cos(theta * (freq + 2) - phase * 0.8);
    const dr = ring.foldAmp * foldSignal;
    x += sinT * dr;
    z += cosT * dr;
  }

  if (ring.frontVentDepth && ring.frontVentDepth > 0 && cosT > 0.7) {
    const wrapped = theta > Math.PI ? theta - Math.PI * 2 : theta;
    const w = ring.frontVentWidth ?? 0.22;
    const u = wrapped / w;
    if (Math.abs(u) < 1.8) {
      const notch = Math.exp(-u * u * 2.2);
      z -= ring.frontVentDepth * notch;
      foldSignal -= notch * 1.15;
    }
  }

  let y = ring.y;
  if (ring.tiltX !== undefined && ring.tiltX !== 0) {
    y -= z * Math.sin(ring.tiltX);
  }

  out[0] = x + (ring.offsetX ?? 0);
  out[1] = y;
  out[2] = z + (ring.offsetZ ?? 0);
  return foldSignal;
}

/**
 * Builds a draped, fabric-rippled lofted garment shell with baked fold-valley ambient occlusion
 * and seam-welded normals. Returns a ready-to-merge painted BufferGeometry.
 */
function buildDrapedGarmentShell(
  rings: readonly DrapedRing[],
  hexColor: string | number | THREE.Color,
  radialSegments = 20,
  capBottom = true,
  capTop = true,
  shadeGrad?: ShadeGradientOptions
): THREE.BufferGeometry {
  const segs = Math.max(8, Math.floor(radialSegments));
  const ordered = rings[rings.length - 1].y >= rings[0].y ? rings : [...rings].reverse();
  const ringCount = ordered.length;
  const cols = segs + 1;

  const positions: number[] = [];
  const uvs: number[] = [];
  const foldSignals: number[] = [];
  const indices: number[] = [];
  const pt: [number, number, number] = [0, 0, 0];

  const minY = ordered[0].y;
  const maxY = ordered[ringCount - 1].y;
  const spanY = Math.max(1e-5, maxY - minY);

  for (let r = 0; r < ringCount; r++) {
    const ring = ordered[r];
    const v = (ring.y - minY) / spanY;
    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const theta = u * Math.PI * 2;
      const sig = sampleDrapedRingPoint(ring, theta, pt);
      positions.push(pt[0], pt[1], pt[2]);
      uvs.push(u, v);
      foldSignals.push(sig);
    }
  }

  for (let r = 0; r < ringCount - 1; r++) {
    const rowA = r * cols;
    const rowB = (r + 1) * cols;
    for (let s = 0; s < segs; s++) {
      const a = rowA + s;
      const b = rowA + s + 1;
      const c = rowB + s + 1;
      const d = rowB + s;
      indices.push(a, b, c, a, c, d);
    }
  }

  const sideVertexCount = ringCount * cols;

  const addCap = (ring: DrapedRing, isTop: boolean): void => {
    if (Math.max(ring.radiusX, ring.radiusZ) < 1e-5) return;
    const centerIdx = positions.length / 3;
    positions.push(ring.offsetX ?? 0, ring.y, ring.offsetZ ?? 0);
    uvs.push(0.5, 0.5);
    foldSignals.push(isTop ? 0 : -1.2);

    const start = positions.length / 3;
    for (let s = 0; s <= segs; s++) {
      const theta = (s / segs) * Math.PI * 2;
      sampleDrapedRingPoint(ring, theta, pt);
      positions.push(pt[0], pt[1], pt[2]);
      uvs.push(0.5 + Math.sin(theta) * 0.5, 0.5 + Math.cos(theta) * 0.5);
      foldSignals.push(isTop ? 0 : -0.9);
    }

    for (let s = 0; s < segs; s++) {
      const p0 = start + s;
      const p1 = start + s + 1;
      if (isTop) {
        indices.push(centerIdx, p0, p1);
      } else {
        indices.push(centerIdx, p1, p0);
      }
    }
  };

  if (capBottom) addCap(ordered[0], false);
  if (capTop) addCap(ordered[ringCount - 1], true);

  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  indexed.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  indexed.setAttribute('foldSignal', new THREE.Float32BufferAttribute(foldSignals, 1));
  indexed.setIndex(indices);
  indexed.computeVertexNormals();

  const norm = indexed.getAttribute('normal');
  for (let r = 0; r < ringCount; r++) {
    const i0 = r * cols;
    const i1 = r * cols + segs;
    if (i1 < sideVertexCount) {
      const nx = norm.getX(i0) + norm.getX(i1);
      const ny = norm.getY(i0) + norm.getY(i1);
      const nz = norm.getZ(i0) + norm.getZ(i1);
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-6) {
        const inv = 1 / len;
        norm.setXYZ(i0, nx * inv, ny * inv, nz * inv);
        norm.setXYZ(i1, nx * inv, ny * inv, nz * inv);
      }
    }
  }
  norm.needsUpdate = true;

  const nonIndexed = indexed.toNonIndexed();
  indexed.dispose();

  const posAttr = nonIndexed.getAttribute('position');
  const normAttr = nonIndexed.getAttribute('normal');
  const foldAttr = nonIndexed.getAttribute('foldSignal');
  const count = posAttr.count;

  const baseColor = hexColor instanceof THREE.Color ? hexColor.clone() : new THREE.Color(hexColor);
  const bottomShade = shadeGrad?.bottomShade ?? 0.85;
  const topShade = shadeGrad?.topShade ?? 1.04;
  const aoStrength = shadeGrad?.aoStrength ?? 0.07;
  const vMod = shadeGrad?.vertexModifier;

  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const nx = normAttr.getX(i);
    const ny = normAttr.getY(i);
    const nz = normAttr.getZ(i);
    const fold = foldAttr.getX(i);

    const tY = clamp((y - minY) / spanY, 0, 1);
    const grad = bottomShade + (topShade - bottomShade) * tY;
    const hemi = 1.0 + ny * aoStrength;
    const foldAO = 1.0 + clamp(fold, -1.5, 1.2) * 0.065;
    const custom = vMod ? vMod(x, y, z, nx, ny, nz) : 1.0;

    const shade = clamp(grad * hemi * foldAO * custom, 0.25, 1.32);
    colors[i * 3] = clamp(baseColor.r * shade, 0, 1);
    colors[i * 3 + 1] = clamp(baseColor.g * shade, 0, 1);
    colors[i * 3 + 2] = clamp(baseColor.b * shade, 0, 1);
  }

  nonIndexed.deleteAttribute('foldSignal');
  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return nonIndexed;
}

/**
 * Helper to create a beveled extruded 3D garment detail from a 2D `THREE.Shape`, centered on Z.
 */
function buildExtrudedDetail(
  shape: THREE.Shape,
  depth: number,
  bevelSize: number,
  hexColor: string | number | THREE.Color,
  shadeGrad?: ShadeGradientOptions
): THREE.BufferGeometry {
  const raw = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevelSize > 1e-6,
    bevelThickness: bevelSize,
    bevelSize,
    bevelSegments: 2,
    curveSegments: 6,
  });
  raw.translate(0, 0, -depth * 0.5);
  return paintAndDispose(raw, hexColor, shadeGrad);
}

/**
 * Builds subtle recessed shoulder-socket filler caps (strictly BELOW the sloped trapezius line
 * so there are ZERO bulbous football-pad bumps!) plus the lower-neck skin core.
 */
function appendShoulderSocketsAndNeckCore(
  fabric: THREE.BufferGeometry[],
  h: number,
  shW: number,
  armR: number,
  hunch: number,
  coatColor: string,
  skinColor: string,
  radialSegments = 12
): void {
  const capSegs = Math.max(8, Math.floor(radialSegments * 0.6));
  const neckR = ANATOMY_CANON.neckRadius * h;

  // Low, flush armhole socket cushions bridging underarm cleanly without ever rising above trapezius!
  for (const side of [-1, 1] as const) {
    const capRings: LoftRing[] = [
      { y: -armR * 1.05, radiusX: armR * 0.84, radiusZ: armR * 0.88 },
      { y: -armR * 0.32, radiusX: armR * 0.94, radiusZ: armR * 0.96 },
      { y: armR * 0.10, radiusX: armR * 0.72, radiusZ: armR * 0.76 },
    ];
    const rawCap = buildLoftedTube(capRings, capSegs, true, true);
    applyTransformInPlace(
      rawCap,
      side * (shW * 0.88),
      (TORSO_LOCAL_ANCHORS.shoulderY - 0.016) * h,
      -0.002 * h + hunch,
      0,
      0,
      -side * 0.10
    );
    fabric.push(
      paintAndDispose(rawCap, coatColor, {
        bottomShade: 0.86,
        topShade: 1.02,
        aoStrength: 0.06,
      })
    );
  }

  // Smooth lower-neck / clavicle skin core connecting seamlessly into neck bone
  const neckCoreRings: LoftRing[] = [
    { y: 0.286 * h, radiusX: neckR * 1.42, radiusZ: neckR * 1.26, offsetZ: -0.002 * h + hunch },
    { y: 0.308 * h, radiusX: neckR * 1.08, radiusZ: neckR * 1.04, offsetZ: -0.001 * h + hunch },
    { y: 0.330 * h, radiusX: neckR * 0.95, radiusZ: neckR * 0.96, offsetZ: hunch },
  ];
  const rawNeck = buildLoftedTube(neckCoreRings, Math.max(8, Math.floor(radialSegments * 0.6)), true, true);
  fabric.push(
    paintAndDispose(rawNeck, skinColor, {
      bottomShade: 0.85,
      topShade: 0.98,
      aoStrength: 0.06,
    })
  );
}

/**
 * Builds a strictly chest-conforming recessed V-shirt front + dress collar + sculpted 3D necktie.
 * Every single vertex conforms to `sampleShellSurfaceZ(shellRings, y, x)` -> ZERO air gap from side view!
 */
function appendShirtVAndTie(
  fabric: THREE.BufferGeometry[],
  satin: THREE.BufferGeometry[],
  shellRings: readonly DrapedRing[],
  h: number,
  hunch: number,
  shirtColor: string,
  hasTie: boolean,
  tieColor: string,
  vBottomY: number,
  vTopWidth: number
): void {
  const topY = 0.304 * h;

  // 1. Curved V-shirt panel conforming flush along chest & collarbone slope
  const shirtBib = buildSurfaceConformingRibbon(
    shellRings,
    vBottomY,
    topY,
    (t) => 0.003 * h + vTopWidth * Math.pow(t, 0.88),
    0.0030 * h,
    0.0012 * h,
    shirtColor,
    8,
    6,
    0,
    false,
    { bottomShade: 0.85, topShade: 1.04, aoStrength: 0.07 }
  );
  fabric.push(shirtBib);

  // 2. Crisp folded dress-shirt collar hugging neck base
  const neckR = ANATOMY_CANON.neckRadius * h;
  const collarRings: LoftRing[] = [
    { y: 0.296 * h, radiusX: neckR * 1.30, radiusZ: neckR * 1.22, offsetZ: -0.001 * h + hunch },
    { y: 0.317 * h, radiusX: neckR * 1.18, radiusZ: neckR * 1.13, offsetZ: hunch },
  ];
  const rawShirtCollar = buildLoftedTube(collarRings, 12, true, true);
  fabric.push(
    paintAndDispose(rawShirtCollar, shirtColor, {
      bottomShade: 0.90,
      topShade: 1.04,
      aoStrength: 0.05,
    })
  );

  // 3. Strictly chest-conforming sculpted 3D Necktie (Windsor knot + curved tapered blade)
  if (hasTie) {
    const knotBottomY = 0.284 * h;
    const knotTopY = 0.302 * h;
    const tieBottomY = vBottomY + 0.008 * h;

    // Windsor knot hugging the upper collar/shirt surface
    const knot = buildSurfaceConformingRibbon(
      shellRings,
      knotBottomY,
      knotTopY,
      (t) => (0.0046 + 0.0042 * t) * h,
      0.0052 * h,
      0.0036 * h,
      tieColor,
      3,
      3,
      0,
      false,
      { bottomShade: 0.86, topShade: 1.08, aoStrength: 0.05 }
    );
    satin.push(knot);

    // Tapered tie blade curving smoothly over the sternum down to the jacket button stance
    const blade = buildSurfaceConformingRibbon(
      shellRings,
      tieBottomY,
      knotBottomY + 0.003 * h,
      (t) => {
        // t = 0 at pointed tip, t = 0.16 widest lower blade, t = 1 narrow under knot
        if (t < 0.15) return (0.0012 + (t / 0.15) * 0.0096) * h;
        const u = (t - 0.15) / 0.85;
        return (0.0108 - 0.0060 * u) * h;
      },
      0.0036 * h,
      0.0038 * h,
      tieColor,
      8,
      3,
      0,
      false,
      { bottomShade: 0.84, topShade: 1.05, aoStrength: 0.05 }
    );
    satin.push(blade);
  }
}

/**
 * Builds sculpted 3D notched jacket/coat lapels conformed strictly flush to the curved chest surface
 * plus a rolled coat collar around the back and sides of the neck.
 */
function appendTailoredLapelsAndCollar(
  fabric: THREE.BufferGeometry[],
  shellRings: readonly DrapedRing[],
  h: number,
  hunch: number,
  coatColor: string,
  bottomY: number,
  lapelWidth: number,
  topSpanX: number
): void {
  const neckR = ANATOMY_CANON.neckRadius * h;
  const topY = 0.303 * h;

  // Rolled coat collar wrapping back and sides of neck base
  const collarRings: LoftRing[] = [
    {
      y: 0.288 * h,
      radiusX: neckR * 1.62,
      radiusZ: neckR * 1.50,
      offsetZ: -0.004 * h + hunch,
      frontScale: 0.72,
      backScale: 1.14,
    },
    {
      y: 0.310 * h,
      radiusX: neckR * 1.50,
      radiusZ: neckR * 1.42,
      offsetZ: -0.005 * h + hunch,
      frontScale: 0.65,
      backScale: 1.18,
      tiltX: 0.14,
    },
    {
      y: 0.322 * h,
      radiusX: neckR * 1.36,
      radiusZ: neckR * 1.28,
      offsetZ: -0.005 * h + hunch,
      frontScale: 0.58,
      backScale: 1.14,
    },
  ];
  const rawCollar = buildLoftedTube(collarRings, 14, true, true);
  fabric.push(
    paintAndDispose(rawCollar, shadeHex(coatColor, 0.96), {
      bottomShade: 0.84,
      topShade: 1.05,
      aoStrength: 0.08,
    })
  );

  // Left & Right 3D notched lapels curved strictly onto the chest surface (ZERO side-view gap!)
  const notchY = bottomY + (topY - bottomY) * 0.66;
  for (const side of [-1, 1] as const) {
    const s = side;
    const shape = new THREE.Shape();
    shape.moveTo(s * 0.003 * h, bottomY);
    shape.lineTo(s * topSpanX, topY);
    shape.lineTo(s * (topSpanX + lapelWidth * 0.72), topY - 0.009 * h);
    shape.lineTo(s * (topSpanX * 0.78 + lapelWidth * 0.44), notchY + 0.007 * h);
    shape.lineTo(s * (topSpanX * 0.74 + lapelWidth * 1.02), notchY - 0.004 * h);
    shape.lineTo(s * (0.006 * h + lapelWidth * 0.42), bottomY + 0.007 * h);
    shape.closePath();

    const raw = new THREE.ExtrudeGeometry(shape, {
      depth: 0.0052 * h,
      bevelEnabled: true,
      bevelThickness: 0.0012 * h,
      bevelSize: 0.0012 * h,
      bevelSegments: 2,
      curveSegments: 6,
    });
    // Conform directly to chest surface (back of lapel slightly recessed into shell, front proud +0.0042*h)
    conformGeometryToFrontSurface(raw, shellRings, 0.0012 * h);
    fabric.push(
      paintAndDispose(raw, shadeHex(coatColor, 1.04), {
        bottomShade: 0.86,
        topShade: 1.06,
        aoStrength: 0.06,
      })
    );
  }
}

/**
 * Adds crisp sculpted buttons seated strictly flush on the front garment shell at each `y`.
 */
function appendButtons(
  satin: THREE.BufferGeometry[],
  shellRings: readonly DrapedRing[],
  positionsY: readonly number[],
  radius: number,
  hexColor: string | number | THREE.Color,
  doubleBreastedOffsetX = 0
): void {
  const xOffsets =
    doubleBreastedOffsetX > 0 ? [-doubleBreastedOffsetX, doubleBreastedOffsetX] : [0];
  for (const y of positionsY) {
    for (const bx of xOffsets) {
      const zSurf = sampleShellSurfaceZ(shellRings, y, bx, false);
      const btn = new THREE.CylinderGeometry(radius, radius * 1.06, radius * 0.72, 8);
      applyTransformInPlace(btn, bx, y, zSurf + radius * 0.30, Math.PI * 0.5, 0, 0);
      satin.push(
        paintAndDispose(btn, hexColor, {
          bottomShade: 0.85,
          topShade: 1.12,
          aoStrength: 0.05,
        })
      );
    }
  }
}

/**
 * Adds angled hip welt pocket flaps seated flush against the garment shell.
 */
function appendPocketFlaps(
  fabric: THREE.BufferGeometry[],
  shellRings: readonly DrapedRing[],
  h: number,
  y: number,
  halfX: number,
  width: number,
  height: number,
  coatColor: string,
  includeBreastPocket = false
): void {
  const flapColor = shadeHex(coatColor, 0.90);
  for (const side of [-1, 1] as const) {
    const px = side * halfX;
    const zSurf = sampleShellSurfaceZ(shellRings, y, px, false);
    const shape = new THREE.Shape();
    const hw = width * 0.5;
    const hh = height * 0.5;
    shape.moveTo(-hw, hh);
    shape.lineTo(hw, hh);
    shape.lineTo(hw * 0.94, -hh);
    shape.lineTo(-hw * 0.94, -hh);
    shape.closePath();

    const flap = buildExtrudedDetail(shape, 0.0048 * h, 0.0010 * h, flapColor, {
      bottomShade: 0.78,
      topShade: 1.04,
      aoStrength: 0.06,
    });
    applyTransformInPlace(flap, px, y, zSurf + 0.0015 * h, 0.03, side * 0.42, -side * 0.05);
    fabric.push(flap);
  }

  if (includeBreastPocket) {
    const bx = 0.044 * h;
    const by = 0.210 * h;
    const bz = sampleShellSurfaceZ(shellRings, by, bx, false);
    const bp = new THREE.BoxGeometry(0.025 * h, 0.0065 * h, 0.005 * h);
    applyTransformInPlace(bp, bx, by, bz + 0.0020 * h, 0, 0.28, 0.05);
    fabric.push(paintAndDispose(bp, flapColor, { bottomShade: 0.82, topShade: 1.05 }));

    const hanky = new THREE.BoxGeometry(0.015 * h, 0.0065 * h, 0.0038 * h);
    applyTransformInPlace(hanky, bx, by + 0.0055 * h, bz + 0.0022 * h, 0, 0.28, 0.14);
    fabric.push(paintAndDispose(hanky, '#e3dfd6', { bottomShade: 0.92, topShade: 1.06 }));
  }
}

/**
 * Builds a tailored waist belt with a sculpted metallic satin buckle seated cleanly around the shell.
 */
function appendWaistBelt(
  fabric: THREE.BufferGeometry[],
  satin: THREE.BufferGeometry[],
  shellRings: readonly DrapedRing[],
  h: number,
  beltY: number,
  beltHeight: number,
  beltColor: string,
  buckleColor: string,
  satinBelt = false
): void {
  const p = interpolateRingAtY(shellRings, beltY);
  const pad = 0.0035 * h;
  const beltRings: LoftRing[] = [
    {
      y: beltY - beltHeight * 0.5,
      radiusX: p.rx + pad,
      radiusZ: p.rz + pad,
      offsetZ: p.offsetZ,
      frontScale: p.frontScale,
      backScale: p.backScale,
      superPower: 2.15,
    },
    {
      y: beltY,
      radiusX: p.rx + pad * 1.25,
      radiusZ: p.rz + pad * 1.25,
      offsetZ: p.offsetZ,
      frontScale: p.frontScale,
      backScale: p.backScale,
      superPower: 2.15,
    },
    {
      y: beltY + beltHeight * 0.5,
      radiusX: p.rx + pad,
      radiusZ: p.rz + pad,
      offsetZ: p.offsetZ,
      frontScale: p.frontScale,
      backScale: p.backScale,
      superPower: 2.15,
    },
  ];
  const rawBelt = buildLoftedTube(beltRings, 18, true, true);
  const paintedBelt = paintAndDispose(rawBelt, beltColor, {
    bottomShade: 0.80,
    topShade: 1.06,
    aoStrength: 0.06,
  });
  if (satinBelt) {
    satin.push(paintedBelt);
  } else {
    fabric.push(paintedBelt);
  }

  // Sculpted metallic belt buckle frame centered flush on front of belt
  const buckleShape = new THREE.Shape();
  const bw = 0.014 * h;
  const bh = beltHeight * 0.68;
  buckleShape.moveTo(-bw, -bh);
  buckleShape.lineTo(bw, -bh);
  buckleShape.lineTo(bw, bh);
  buckleShape.lineTo(-bw, bh);
  buckleShape.closePath();

  const hole = new THREE.Path();
  hole.moveTo(-bw * 0.56, -bh * 0.54);
  hole.lineTo(bw * 0.56, -bh * 0.54);
  hole.lineTo(bw * 0.56, bh * 0.54);
  hole.lineTo(-bw * 0.56, bh * 0.54);
  hole.closePath();
  buckleShape.holes.push(hole);

  const buckle = buildExtrudedDetail(buckleShape, 0.0055 * h, 0.0011 * h, buckleColor, {
    bottomShade: 0.84,
    topShade: 1.14,
    aoStrength: 0.05,
  });
  const frontZ = p.offsetZ + (p.rz + pad * 1.25) * p.frontScale;
  applyTransformInPlace(buckle, 0, beltY, frontZ + 0.002 * h);
  satin.push(buckle);
}

/**
 * Builds full sculpted 3D clothing geometry for the character's torso bone (LOD 0).
 * Local origin `(0, 0, 0)` sits at `ANATOMY_CANON.pelvisY` (`0.525 * H`).
 */
export function buildWardrobeTorso(
  appearance: CharacterAppearance,
  radialSegments = 20
): WardrobeParts {
  const fabric: THREE.BufferGeometry[] = [];
  const satin: THREE.BufferGeometry[] = [];

  const h = appearance.height;
  const prof = getCombinedBodyProfile(appearance.build, appearance.gender);
  const category = getGarmentCategory(appearance);
  const { coat, trouser, shirt, accent } = appearance.outfitColors;

  const pelW = ANATOMY_CANON.pelvisHalfWidth * h * prof.pelvisWidthScale;
  const pelD = ANATOMY_CANON.pelvisHalfDepth * h * prof.waistDepthScale;
  const waistW = ANATOMY_CANON.waistHalfWidth * h * prof.waistWidthScale;
  const waistD = ANATOMY_CANON.waistHalfDepth * h * prof.waistDepthScale;
  const chestW = ANATOMY_CANON.chestHalfWidth * h * prof.chestWidthScale;
  const chestD = ANATOMY_CANON.chestHalfDepth * h * prof.chestDepthScale;
  const shW = ANATOMY_CANON.shoulderHalfWidth * h * prof.shoulderWidthScale;
  const armR = ANATOMY_CANON.upperArmRadius * h * prof.limbRadiusScale;
  const neckR = ANATOMY_CANON.neckRadius * h;
  const hunch = prof.posturePitch * 0.16 * h;

  // Inner hip/pelvis trouser seat core (zero gap between torso & legs when walking/sitting)
  const seatCoreRings: LoftRing[] = [
    { y: -0.060 * h, radiusX: pelW * 0.78, radiusZ: pelD * 0.78, offsetZ: -0.002 * h, backScale: 1.05 },
    { y: -0.044 * h, radiusX: pelW * 0.96, radiusZ: pelD * 0.96, offsetZ: -0.002 * h, backScale: 1.08 },
    { y: 0.008 * h, radiusX: pelW * 0.94, radiusZ: pelD * 0.92, offsetZ: 0.0 },
  ];
  const rawSeatCore = buildLoftedTube(seatCoreRings, Math.max(12, Math.floor(radialSegments * 0.7)), true, true);
  fabric.push(
    paintAndDispose(rawSeatCore, trouser, {
      bottomShade: 0.82,
      topShade: 0.96,
      aoStrength: 0.08,
    })
  );

  const frontSeamAO = (x: number, y: number, z: number, _nx: number, _ny: number, nz: number): number => {
    if (z > 0 && nz > 0.3 && Math.abs(x) < 0.006 * h && y < 0.16 * h) {
      return 0.88;
    }
    return 1.0;
  };

  switch (category) {
    // -----------------------------------------------------------------------
    // 1. TAILORED BUSINESS SUIT (`business_commuter`, `train_watcher`)
    // -----------------------------------------------------------------------
    case 'business_suit': {
      const jacketRings: DrapedRing[] = [
        {
          y: -0.095 * h,
          radiusX: pelW * 1.13,
          radiusZ: pelD * 1.14,
          offsetZ: -0.002 * h,
          backScale: 1.07,
          frontScale: 1.03,
          foldAmp: 0.0020 * h,
          foldFreq: 6,
          foldPhase: 0.4,
          frontVentDepth: 0.004 * h,
          frontVentWidth: 0.20,
        },
        {
          y: -0.045 * h,
          radiusX: pelW * 1.08,
          radiusZ: pelD * 1.09,
          offsetZ: -0.001 * h,
          backScale: 1.07,
          foldAmp: 0.0013 * h,
          foldFreq: 6,
        },
        {
          y: 0.010 * h,
          radiusX: pelW * 1.04,
          radiusZ: pelD * 1.04,
          offsetZ: 0.001 * h,
          backScale: 1.04,
        },
        {
          y: TORSO_LOCAL_ANCHORS.waistY * h,
          radiusX: waistW * 1.07,
          radiusZ: waistD * 1.09,
          offsetZ: 0.003 * h,
          frontScale: 1.03,
          backScale: 0.99,
          foldAmp: 0.0015 * h,
          foldFreq: 8,
          foldPhase: 1.1,
        },
        {
          y: 0.148 * h,
          radiusX: chestW * 1.04,
          radiusZ: chestD * 1.06,
          offsetZ: 0.003 * h + hunch * 0.4,
          frontScale: 1.05,
          backScale: 1.04,
        },
        {
          y: TORSO_LOCAL_ANCHORS.chestY * h,
          radiusX: chestW * 1.07,
          radiusZ: chestD * 1.09,
          offsetZ: 0.002 * h + hunch * 0.65,
          frontScale: 1.06,
          backScale: 1.05,
          twinBump: prof.bustContour * h,
        },
        // Smooth tailored shoulder girdle sloping organically into deltoids (NO football pads!)
        {
          y: 0.256 * h,
          radiusX: shW * 1.05,
          radiusZ: chestD * 0.96,
          offsetZ: -0.002 * h + hunch * 0.9,
          superPower: 2.18,
          frontScale: 1.02,
          backScale: 1.05,
        },
        {
          y: 0.281 * h,
          radiusX: shW * 0.98,
          radiusZ: chestD * 0.80,
          offsetZ: -0.004 * h + hunch,
          superPower: 2.12,
        },
        {
          y: 0.295 * h,
          radiusX: shW * 0.72,
          radiusZ: chestD * 0.64,
          offsetZ: -0.004 * h + hunch,
        },
        {
          y: 0.306 * h,
          radiusX: neckR * 1.56,
          radiusZ: neckR * 1.40,
          offsetZ: -0.003 * h + hunch,
        },
      ];

      fabric.push(
        buildDrapedGarmentShell(jacketRings, coat, radialSegments, true, true, {
          bottomShade: 0.83,
          topShade: 1.05,
          aoStrength: 0.08,
          vertexModifier: frontSeamAO,
        })
      );

      appendShoulderSocketsAndNeckCore(fabric, h, shW, armR, hunch, coat, appearance.skinColor, radialSegments);

      // Strictly chest-flush recessed white/ivory dress shirt V + sculpted 3D necktie
      appendShirtVAndTie(
        fabric,
        satin,
        jacketRings,
        h,
        hunch,
        shirt,
        appearance.hasTie,
        appearance.tieColor,
        0.132 * h,
        0.042 * h
      );

      // Strictly chest-flush 3D sculpted notched lapels + rolled collar
      appendTailoredLapelsAndCollar(fabric, jacketRings, h, hunch, coat, 0.125 * h, 0.023 * h, 0.035 * h);

      // Crisp flush satin suit buttons
      appendButtons(satin, jacketRings, [0.118 * h, 0.068 * h], 0.0050 * h, shadeHex(coat, 0.55));

      // Hip welt pocket flaps + chest breast pocket with folded handkerchief
      appendPocketFlaps(
        fabric,
        jacketRings,
        h,
        -0.015 * h,
        pelW * 0.72,
        0.038 * h,
        0.013 * h,
        coat,
        appearance.archetype === 'business_commuter'
      );
      break;
    }

    // -----------------------------------------------------------------------
    // 2. TAILORED LONG WOOL OVERCOAT (`woman_long_coat`, `rolling_luggage_traveler`, `elderly_commuter`)
    // -----------------------------------------------------------------------
    case 'long_overcoat': {
      const isFeminine = appearance.gender === 'feminine';
      const hemY = isFeminine ? -0.258 * h : -0.246 * h;
      // Generous A-line skirt clearance around thighs so trousers NEVER clip standing or walking!
      const hemFlareX = isFeminine ? 1.54 : 1.46;
      const hemFlareZ = isFeminine ? 1.66 : 1.66;

      const coatRings: DrapedRing[] = [
        {
          y: hemY,
          radiusX: pelW * hemFlareX,
          radiusZ: pelD * hemFlareZ,
          offsetZ: 0.002 * h,
          backScale: 1.08,
          frontScale: 1.14,
          foldAmp: 0.0044 * h,
          foldFreq: 7,
          foldPhase: 0.5,
          frontVentDepth: 0.0028 * h,
          frontVentWidth: 0.18,
        },
        {
          y: -0.165 * h,
          radiusX: pelW * (hemFlareX * 0.91),
          radiusZ: pelD * (hemFlareZ * 0.91),
          offsetZ: 0.002 * h,
          backScale: 1.08,
          frontScale: 1.12,
          foldAmp: 0.0032 * h,
          foldFreq: 7,
          foldPhase: 0.5,
          frontVentDepth: 0.0024 * h,
          frontVentWidth: 0.16,
        },
        {
          y: -0.068 * h,
          radiusX: pelW * 1.24,
          radiusZ: pelD * 1.32,
          offsetZ: 0.001 * h,
          backScale: 1.08,
          frontScale: 1.08,
          foldAmp: 0.0022 * h,
          foldFreq: 7,
          foldPhase: 0.5,
        },
        {
          y: 0.012 * h,
          radiusX: pelW * 1.12,
          radiusZ: pelD * 1.14,
          offsetZ: 0.001 * h,
          backScale: 1.05,
        },
        {
          y: TORSO_LOCAL_ANCHORS.waistY * h,
          radiusX: waistW * 1.07,
          radiusZ: waistD * 1.09,
          offsetZ: 0.003 * h,
          frontScale: 1.03,
          backScale: 0.99,
          foldAmp: 0.0018 * h,
          foldFreq: 9,
          foldPhase: 0.8,
        },
        {
          y: 0.148 * h,
          radiusX: chestW * 1.06,
          radiusZ: chestD * 1.09,
          offsetZ: 0.003 * h + hunch * 0.4,
          frontScale: 1.05,
          backScale: 1.04,
        },
        {
          y: TORSO_LOCAL_ANCHORS.chestY * h,
          radiusX: chestW * 1.09,
          radiusZ: chestD * 1.12,
          offsetZ: 0.002 * h + hunch * 0.65,
          frontScale: 1.06,
          backScale: 1.05,
          twinBump: prof.bustContour * h * 1.05,
        },
        {
          y: 0.256 * h,
          radiusX: shW * 1.06,
          radiusZ: chestD * 0.98,
          offsetZ: -0.002 * h + hunch * 0.9,
          superPower: 2.16,
        },
        {
          y: 0.281 * h,
          radiusX: shW * 0.98,
          radiusZ: chestD * 0.82,
          offsetZ: -0.004 * h + hunch,
        },
        {
          y: 0.295 * h,
          radiusX: shW * 0.72,
          radiusZ: chestD * 0.65,
          offsetZ: -0.004 * h + hunch,
        },
        {
          y: 0.306 * h,
          radiusX: neckR * 1.60,
          radiusZ: neckR * 1.44,
          offsetZ: -0.003 * h + hunch,
        },
      ];

      fabric.push(
        buildDrapedGarmentShell(coatRings, coat, radialSegments + 2, true, true, {
          bottomShade: 0.82,
          topShade: 1.05,
          aoStrength: 0.08,
          vertexModifier: frontSeamAO,
        })
      );

      appendShoulderSocketsAndNeckCore(fabric, h, shW, armR, hunch, coat, appearance.skinColor, radialSegments);

      // Chest-flush inner blouse/knitwear peeking at V-neck
      appendShirtVAndTie(
        fabric,
        satin,
        coatRings,
        h,
        hunch,
        shirt,
        appearance.hasTie && !isFeminine,
        appearance.tieColor,
        0.148 * h,
        0.040 * h
      );

      if (appearance.archetype === 'elderly_commuter') {
        const scarfRings: LoftRing[] = [
          { y: 0.280 * h, radiusX: neckR * 1.50, radiusZ: neckR * 1.42, offsetZ: 0.003 * h + hunch },
          { y: 0.304 * h, radiusX: neckR * 1.56, radiusZ: neckR * 1.48, offsetZ: 0.001 * h + hunch },
          { y: 0.319 * h, radiusX: neckR * 1.36, radiusZ: neckR * 1.30, offsetZ: hunch },
        ];
        const rawScarf = buildLoftedTube(scarfRings, 14, true, true);
        fabric.push(
          paintAndDispose(rawScarf, accent, {
            bottomShade: 0.86,
            topShade: 1.06,
            aoStrength: 0.07,
          })
        );
      }

      // Chest-flush tailored wool coat lapels & collar
      appendTailoredLapelsAndCollar(fabric, coatRings, h, hunch, coat, 0.138 * h, 0.026 * h, 0.037 * h);

      // Surface-conforming overlapping front coat placket
      fabric.push(
        buildSurfaceConformingRibbon(
          coatRings,
          hemY + 0.012 * h,
          0.136 * h,
          () => 0.011 * h,
          0.0036 * h,
          0.0012 * h,
          shadeHex(coat, 0.96),
          10,
          2,
          0.004 * h,
          false,
          { bottomShade: 0.82, topShade: 1.04 }
        )
      );

      // Belted waist with metallic satin buckle
      appendWaistBelt(
        fabric,
        satin,
        coatRings,
        h,
        TORSO_LOCAL_ANCHORS.waistY * h,
        0.023 * h,
        isFeminine ? shadeHex(coat, 0.82).getStyle() : accent,
        '#b89c5e',
        !isFeminine
      );

      // Flush double-breasted coat buttons
      appendButtons(
        satin,
        coatRings,
        [0.138 * h, 0.042 * h, -0.028 * h],
        0.0052 * h,
        shadeHex(coat, 0.48),
        0.023 * h
      );

      // Slanted wool overcoat welt pockets
      appendPocketFlaps(fabric, coatRings, h, -0.025 * h, pelW * 0.80, 0.040 * h, 0.014 * h, coat, false);
      break;
    }

    // -----------------------------------------------------------------------
    // 3. CASUAL JACKET (`casual_commuter`, `phone_commuter`, `shoulder_bag_commuter`, masculine `seated_passenger`)
    // -----------------------------------------------------------------------
    case 'casual_jacket': {
      const jacketRings: DrapedRing[] = [
        {
          y: -0.058 * h,
          radiusX: pelW * 1.04,
          radiusZ: pelD * 1.05,
          offsetZ: -0.001 * h,
          backScale: 1.06,
        },
        {
          y: -0.022 * h,
          radiusX: pelW * 1.10,
          radiusZ: pelD * 1.11,
          offsetZ: 0.001 * h,
          backScale: 1.07,
          foldAmp: 0.0022 * h,
          foldFreq: 8,
          foldPhase: 0.25,
        },
        {
          y: TORSO_LOCAL_ANCHORS.waistY * h,
          radiusX: waistW * 1.11,
          radiusZ: waistD * 1.13,
          offsetZ: 0.003 * h,
          foldAmp: 0.0018 * h,
          foldFreq: 7,
          foldPhase: 0.9,
        },
        {
          y: 0.148 * h,
          radiusX: chestW * 1.05,
          radiusZ: chestD * 1.07,
          offsetZ: 0.003 * h + hunch * 0.4,
          frontScale: 1.05,
          backScale: 1.04,
        },
        {
          y: TORSO_LOCAL_ANCHORS.chestY * h,
          radiusX: chestW * 1.08,
          radiusZ: chestD * 1.10,
          offsetZ: 0.002 * h + hunch * 0.65,
          frontScale: 1.06,
          backScale: 1.05,
          twinBump: prof.bustContour * h,
        },
        {
          y: 0.256 * h,
          radiusX: shW * 1.04,
          radiusZ: chestD * 0.96,
          offsetZ: -0.002 * h + hunch * 0.9,
          superPower: 2.15,
        },
        {
          y: 0.281 * h,
          radiusX: shW * 0.96,
          radiusZ: chestD * 0.80,
          offsetZ: -0.004 * h + hunch,
        },
        {
          y: 0.295 * h,
          radiusX: shW * 0.72,
          radiusZ: chestD * 0.64,
          offsetZ: -0.004 * h + hunch,
        },
        {
          y: 0.306 * h,
          radiusX: neckR * 1.58,
          radiusZ: neckR * 1.42,
          offsetZ: -0.002 * h + hunch,
        },
      ];

      fabric.push(
        buildDrapedGarmentShell(jacketRings, coat, radialSegments, true, true, {
          bottomShade: 0.84,
          topShade: 1.05,
          aoStrength: 0.08,
          vertexModifier: frontSeamAO,
        })
      );

      // Ribbed bottom hem trim band
      const ribRings: LoftRing[] = [
        { y: -0.062 * h, radiusX: pelW * 1.03, radiusZ: pelD * 1.04, offsetZ: -0.001 * h },
        { y: -0.036 * h, radiusX: pelW * 1.06, radiusZ: pelD * 1.07, offsetZ: 0.0 },
      ];
      const rawRib = buildLoftedTube(ribRings, 16, true, true);
      fabric.push(
        paintAndDispose(rawRib, shadeHex(coat, 0.76), {
          bottomShade: 0.84,
          topShade: 0.98,
          aoStrength: 0.07,
        })
      );

      appendShoulderSocketsAndNeckCore(fabric, h, shW, armR, hunch, coat, appearance.skinColor, radialSegments);

      // Flush layered sweater / crew-neck shirt peeking at collar opening
      appendShirtVAndTie(fabric, satin, jacketRings, h, hunch, shirt, false, appearance.tieColor, 0.222 * h, 0.034 * h);

      // Structured casual stand collar
      const collarRings: LoftRing[] = [
        { y: 0.292 * h, radiusX: neckR * 1.58, radiusZ: neckR * 1.48, offsetZ: -0.003 * h + hunch, frontScale: 0.82 },
        { y: 0.320 * h, radiusX: neckR * 1.46, radiusZ: neckR * 1.40, offsetZ: -0.004 * h + hunch, frontScale: 0.76, tiltX: 0.10 },
      ];
      const rawStandCollar = buildLoftedTube(collarRings, 14, true, true);
      fabric.push(
        paintAndDispose(rawStandCollar, shadeHex(coat, 0.90), {
          bottomShade: 0.84,
          topShade: 1.06,
          aoStrength: 0.07,
        })
      );

      // Surface-conforming central metallic satin zipper & slider pull
      satin.push(
        buildSurfaceConformingRibbon(
          jacketRings,
          -0.048 * h,
          0.224 * h,
          () => 0.0032 * h,
          0.0034 * h,
          0.0010 * h,
          '#9ca3ad',
          9,
          2,
          0,
          false,
          { bottomShade: 0.82, topShade: 1.12 }
        )
      );

      const pullY = 0.220 * h;
      const pullZ = sampleShellSurfaceZ(jacketRings, pullY, 0, false);
      const pull = new THREE.BoxGeometry(0.008 * h, 0.013 * h, 0.006 * h);
      applyTransformInPlace(pull, 0, pullY, pullZ + 0.0045 * h);
      satin.push(paintAndDispose(pull, '#b5bcc4', { bottomShade: 0.88, topShade: 1.15 }));

      appendPocketFlaps(fabric, jacketRings, h, 0.008 * h, pelW * 0.76, 0.032 * h, 0.011 * h, coat, false);
      break;
    }

    // -----------------------------------------------------------------------
    // 4. DRESS / SKIRT OUTFIT (feminine `seated_passenger`)
    // -----------------------------------------------------------------------
    case 'dress_skirt': {
      const bodiceRings: DrapedRing[] = [
        {
          y: TORSO_LOCAL_ANCHORS.waistY * h - 0.008 * h,
          radiusX: waistW * 1.05,
          radiusZ: waistD * 1.06,
          offsetZ: 0.003 * h,
          foldAmp: 0.0012 * h,
          foldFreq: 8,
        },
        {
          y: 0.145 * h,
          radiusX: chestW * 1.01,
          radiusZ: chestD * 1.03,
          offsetZ: 0.003 * h + hunch * 0.4,
          frontScale: 1.05,
        },
        {
          y: TORSO_LOCAL_ANCHORS.chestY * h,
          radiusX: chestW * 1.04,
          radiusZ: chestD * 1.06,
          offsetZ: 0.002 * h + hunch * 0.65,
          frontScale: 1.07,
          backScale: 1.03,
          twinBump: prof.bustContour * h * 1.12,
          twinBumpAngle: 0.46,
          twinBumpPower: 5,
        },
        {
          y: 0.256 * h,
          radiusX: shW * 1.00,
          radiusZ: chestD * 0.92,
          offsetZ: -0.002 * h + hunch * 0.9,
        },
        {
          y: 0.281 * h,
          radiusX: shW * 0.92,
          radiusZ: chestD * 0.76,
          offsetZ: -0.003 * h + hunch,
        },
        {
          y: 0.295 * h,
          radiusX: shW * 0.68,
          radiusZ: chestD * 0.60,
          offsetZ: -0.003 * h + hunch,
        },
        {
          y: 0.303 * h,
          radiusX: neckR * 1.50,
          radiusZ: neckR * 1.34,
          offsetZ: -0.002 * h + hunch,
        },
      ];
      fabric.push(
        buildDrapedGarmentShell(bodiceRings, coat, radialSegments, true, true, {
          bottomShade: 0.86,
          topShade: 1.05,
          aoStrength: 0.07,
        })
      );

      // Seated-safe sculpted pleated A-line upper skirt draping smoothly from waist over hips
      const skirtRings: DrapedRing[] = [
        {
          y: -0.088 * h,
          radiusX: pelW * 1.32,
          radiusZ: pelD * 1.34,
          offsetZ: 0.004 * h,
          frontScale: 1.08,
          backScale: 1.06,
          foldAmp: 0.0040 * h,
          foldFreq: 9,
          foldPhase: 0.2,
        },
        {
          y: -0.032 * h,
          radiusX: pelW * 1.18,
          radiusZ: pelD * 1.18,
          offsetZ: 0.002 * h,
          backScale: 1.08,
          foldAmp: 0.0028 * h,
          foldFreq: 9,
          foldPhase: 0.2,
        },
        {
          y: 0.028 * h,
          radiusX: (pelW * 0.55 + waistW * 0.55) * 1.08,
          radiusZ: (pelD * 0.55 + waistD * 0.55) * 1.08,
          offsetZ: 0.002 * h,
          foldAmp: 0.0016 * h,
          foldFreq: 9,
        },
        {
          y: TORSO_LOCAL_ANCHORS.waistY * h + 0.006 * h,
          radiusX: waistW * 1.06,
          radiusZ: waistD * 1.07,
          offsetZ: 0.003 * h,
        },
      ];
      fabric.push(
        buildDrapedGarmentShell(skirtRings, trouser, radialSegments + 2, true, true, {
          bottomShade: 0.83,
          topShade: 1.04,
          aoStrength: 0.08,
        })
      );

      appendWaistBelt(
        fabric,
        satin,
        bodiceRings,
        h,
        TORSO_LOCAL_ANCHORS.waistY * h,
        0.017 * h,
        accent,
        '#c7aa68',
        true
      );

      const collarRings: LoftRing[] = [
        { y: 0.286 * h, radiusX: neckR * 1.62, radiusZ: neckR * 1.44, offsetZ: 0.003 * h + hunch },
        { y: 0.301 * h, radiusX: neckR * 1.42, radiusZ: neckR * 1.28, offsetZ: 0.001 * h + hunch },
      ];
      const rawNeckline = buildLoftedTube(collarRings, 14, true, true);
      fabric.push(paintAndDispose(rawNeckline, shirt, { bottomShade: 0.90, topShade: 1.05 }));

      appendShoulderSocketsAndNeckCore(fabric, h, shW, armR, hunch, coat, appearance.skinColor, radialSegments);
      break;
    }

    // -----------------------------------------------------------------------
    // 5. RAILWAY MAINTENANCE WORKWEAR (`maintenance_engineer`, `console_technician`)
    // -----------------------------------------------------------------------
    case 'maintenance_workwear': {
      const workRings: DrapedRing[] = [
        {
          y: -0.062 * h,
          radiusX: pelW * 1.08,
          radiusZ: pelD * 1.09,
          offsetZ: -0.001 * h,
          backScale: 1.08,
        },
        {
          y: 0.008 * h,
          radiusX: pelW * 1.07,
          radiusZ: pelD * 1.08,
          offsetZ: 0.001 * h,
          backScale: 1.05,
        },
        // Zero foldAmp through waist/chest band zone so high-vis stripes sit 100% clean with ZERO Z-fighting!
        {
          y: TORSO_LOCAL_ANCHORS.waistY * h,
          radiusX: waistW * 1.11,
          radiusZ: waistD * 1.13,
          offsetZ: 0.003 * h,
          frontScale: 1.04,
          backScale: 1.03,
        },
        {
          y: 0.148 * h,
          radiusX: chestW * 1.07,
          radiusZ: chestD * 1.09,
          offsetZ: 0.003 * h + hunch * 0.4,
          frontScale: 1.05,
          backScale: 1.04,
        },
        {
          y: TORSO_LOCAL_ANCHORS.chestY * h,
          radiusX: chestW * 1.09,
          radiusZ: chestD * 1.11,
          offsetZ: 0.002 * h + hunch * 0.65,
          frontScale: 1.05,
          backScale: 1.05,
        },
        {
          y: 0.256 * h,
          radiusX: shW * 1.05,
          radiusZ: chestD * 0.98,
          offsetZ: -0.002 * h + hunch * 0.9,
          superPower: 2.18,
        },
        {
          y: 0.281 * h,
          radiusX: shW * 0.97,
          radiusZ: chestD * 0.81,
          offsetZ: -0.004 * h + hunch,
        },
        {
          y: 0.295 * h,
          radiusX: shW * 0.72,
          radiusZ: chestD * 0.64,
          offsetZ: -0.004 * h + hunch,
        },
        {
          y: 0.306 * h,
          radiusX: neckR * 1.58,
          radiusZ: neckR * 1.42,
          offsetZ: -0.002 * h + hunch,
        },
      ];

      fabric.push(
        buildDrapedGarmentShell(workRings, coat, radialSegments, true, true, {
          bottomShade: 0.84,
          topShade: 1.05,
          aoStrength: 0.08,
          vertexModifier: frontSeamAO,
        })
      );

      appendShoulderSocketsAndNeckCore(fabric, h, shW, armR, hunch, coat, appearance.skinColor, radialSegments);

      // Flush inner grey/cream work tee peeking at open work collar
      appendShirtVAndTie(fabric, satin, workRings, h, hunch, shirt, false, appearance.tieColor, 0.232 * h, 0.031 * h);

      // Turned-down rugged workwear collar
      const collarRings: LoftRing[] = [
        { y: 0.290 * h, radiusX: neckR * 1.66, radiusZ: neckR * 1.54, offsetZ: -0.003 * h + hunch, frontScale: 0.78 },
        { y: 0.316 * h, radiusX: neckR * 1.52, radiusZ: neckR * 1.42, offsetZ: -0.004 * h + hunch, frontScale: 0.70, tiltX: 0.14 },
      ];
      const rawWorkCollar = buildLoftedTube(collarRings, 14, true, true);
      fabric.push(paintAndDispose(rawWorkCollar, shadeHex(coat, 0.88), { bottomShade: 0.84, topShade: 1.04 }));

      // Crisp ZERO-Z-FIGHTING matte painted high-vis safety vest bands (exact ring interpolation + radial clearance!)
      const hiVisMatteAmber = accent;
      const hiVisMatteSilver = '#adb5bd';
      const bandSpecs: readonly [number, number, string, number][] = [
        [0.104 * h, 0.028 * h, hiVisMatteAmber, 0.0040 * h],
        [0.104 * h, 0.010 * h, hiVisMatteSilver, 0.0056 * h],
      ];
      for (const [by, bh, color, clearance] of bandSpecs) {
        const bot = interpolateRingAtY(workRings, by - bh * 0.5);
        const top = interpolateRingAtY(workRings, by + bh * 0.5);
        const stripeRings: LoftRing[] = [
          {
            y: by - bh * 0.5,
            radiusX: bot.rx + clearance,
            radiusZ: bot.rz + clearance,
            offsetZ: bot.offsetZ,
            frontScale: bot.frontScale,
            backScale: bot.backScale,
          },
          {
            y: by + bh * 0.5,
            radiusX: top.rx + clearance,
            radiusZ: top.rz + clearance,
            offsetZ: top.offsetZ,
            frontScale: top.frontScale,
            backScale: top.backScale,
          },
        ];
        const rawBand = buildLoftedTube(stripeRings, radialSegments, true, true);
        fabric.push(paintAndDispose(rawBand, color, { bottomShade: 0.90, topShade: 1.03, aoStrength: 0.05 }));
      }

      // Surface-conforming vertical high-vis shoulder straps (front & back, hugging chest/collarbone curve!)
      for (const side of [-1, 1] as const) {
        const strapX = side * (chestW * 0.50);
        fabric.push(
          buildSurfaceConformingRibbon(
            workRings,
            0.118 * h,
            0.282 * h,
            () => 0.0105 * h,
            0.0032 * h,
            0.0018 * h,
            hiVisMatteAmber,
            7,
            2,
            strapX,
            false,
            { bottomShade: 0.88, topShade: 1.04 }
          )
        );
        fabric.push(
          buildSurfaceConformingRibbon(
            workRings,
            0.118 * h,
            0.282 * h,
            () => 0.0105 * h,
            0.0032 * h,
            0.0018 * h,
            hiVisMatteAmber,
            7,
            2,
            strapX,
            true,
            { bottomShade: 0.86, topShade: 1.03 }
          )
        );
      }

      // Chest work pockets seated flush on chest
      for (const side of [-1, 1] as const) {
        const px = side * (chestW * 0.48);
        const py = 0.205 * h;
        const pz = sampleShellSurfaceZ(workRings, py, px, false);
        const pocket = new THREE.BoxGeometry(0.032 * h, 0.034 * h, 0.008 * h);
        applyTransformInPlace(pocket, px, py, pz + 0.0025 * h, 0, side * 0.26, 0);
        fabric.push(paintAndDispose(pocket, shadeHex(coat, 0.92), { bottomShade: 0.82, topShade: 1.04 }));
      }

      // Rugged leather utility tool belt + side pouches + metallic satin buckle!
      const beltY = 0.022 * h;
      appendWaistBelt(fabric, satin, workRings, h, beltY, 0.027 * h, '#3a281d', '#aeb6bf', true);

      const beltP = interpolateRingAtY(workRings, beltY);
      const pouchSpecs: readonly [number, number, number, number, number, number, string][] = [
        [beltP.rx + 0.012 * h, beltY - 0.012 * h, 0.010 * h, 0.022 * h, 0.042 * h, 0.034 * h, '#483324'],
        [-(beltP.rx + 0.012 * h), beltY - 0.014 * h, 0.006 * h, 0.024 * h, 0.046 * h, 0.038 * h, '#412d20'],
        [-pelW * 0.62, beltY - 0.010 * h, -(beltP.rz * beltP.backScale + 0.012 * h), 0.036 * h, 0.038 * h, 0.020 * h, '#4f3827'],
      ];
      for (const [px, py, pz, sx, sy, sz, col] of pouchSpecs) {
        const pGeom = new THREE.BoxGeometry(sx, sy, sz);
        applyTransformInPlace(pGeom, px, py, pz);
        fabric.push(paintAndDispose(pGeom, col, { bottomShade: 0.78, topShade: 1.04 }));
      }
      break;
    }

    // -----------------------------------------------------------------------
    // 6. STATION SUPERVISOR UNIFORM (`station_supervisor`)
    // -----------------------------------------------------------------------
    case 'supervisor_uniform': {
      const uniformRings: DrapedRing[] = [
        {
          y: -0.108 * h,
          radiusX: pelW * 1.16,
          radiusZ: pelD * 1.17,
          offsetZ: -0.002 * h,
          backScale: 1.08,
          frontScale: 1.04,
          foldAmp: 0.0018 * h,
          foldFreq: 6,
          frontVentDepth: 0.004 * h,
          frontVentWidth: 0.16,
        },
        {
          y: -0.042 * h,
          radiusX: pelW * 1.09,
          radiusZ: pelD * 1.10,
          offsetZ: -0.001 * h,
          backScale: 1.07,
        },
        {
          y: 0.012 * h,
          radiusX: pelW * 1.04,
          radiusZ: pelD * 1.05,
          offsetZ: 0.001 * h,
        },
        {
          y: TORSO_LOCAL_ANCHORS.waistY * h,
          radiusX: waistW * 1.06,
          radiusZ: waistD * 1.08,
          offsetZ: 0.003 * h,
          frontScale: 1.04,
          foldAmp: 0.0014 * h,
          foldFreq: 8,
        },
        {
          y: 0.148 * h,
          radiusX: chestW * 1.05,
          radiusZ: chestD * 1.07,
          offsetZ: 0.003 * h + hunch * 0.4,
          frontScale: 1.06,
          backScale: 1.04,
        },
        {
          y: TORSO_LOCAL_ANCHORS.chestY * h,
          radiusX: chestW * 1.09,
          radiusZ: chestD * 1.10,
          offsetZ: 0.002 * h + hunch * 0.65,
          frontScale: 1.07,
          backScale: 1.05,
        },
        {
          y: 0.256 * h,
          radiusX: shW * 1.06,
          radiusZ: chestD * 0.97,
          offsetZ: -0.002 * h + hunch * 0.9,
          superPower: 2.20,
        },
        {
          y: 0.281 * h,
          radiusX: shW * 0.99,
          radiusZ: chestD * 0.81,
          offsetZ: -0.004 * h + hunch,
        },
        {
          y: 0.295 * h,
          radiusX: shW * 0.72,
          radiusZ: chestD * 0.64,
          offsetZ: -0.004 * h + hunch,
        },
        {
          y: 0.306 * h,
          radiusX: neckR * 1.58,
          radiusZ: neckR * 1.42,
          offsetZ: -0.003 * h + hunch,
        },
      ];

      fabric.push(
        buildDrapedGarmentShell(uniformRings, coat, radialSegments, true, true, {
          bottomShade: 0.83,
          topShade: 1.06,
          aoStrength: 0.08,
          vertexModifier: frontSeamAO,
        })
      );

      appendShoulderSocketsAndNeckCore(fabric, h, shW, armR, hunch, coat, appearance.skinColor, radialSegments);

      // Flush crisp white railway dress shirt + formal dark tie
      appendShirtVAndTie(fabric, satin, uniformRings, h, hunch, shirt, true, appearance.tieColor, 0.165 * h, 0.038 * h);

      // Flush formal uniform notched lapels + collar
      appendTailoredLapelsAndCollar(fabric, uniformRings, h, hunch, coat, 0.155 * h, 0.023 * h, 0.035 * h);

      // Sculpted shoulder epaulettes seated flush along the sloped trapezius line
      for (const side of [-1, 1] as const) {
        const epShape = new THREE.Shape();
        epShape.moveTo(-0.010 * h, -0.024 * h);
        epShape.lineTo(0.010 * h, -0.024 * h);
        epShape.lineTo(0.008 * h, 0.020 * h);
        epShape.lineTo(0, 0.028 * h);
        epShape.lineTo(-0.008 * h, 0.020 * h);
        epShape.closePath();

        const ep = buildExtrudedDetail(epShape, 0.0045 * h, 0.0010 * h, shadeHex(coat, 1.15), {
          bottomShade: 0.86,
          topShade: 1.08,
        });
        applyTransformInPlace(
          ep,
          side * (shW * 0.72),
          0.293 * h,
          -0.003 * h + hunch,
          Math.PI * 0.5,
          0,
          -side * (Math.PI * 0.5 - 0.24)
        );
        fabric.push(ep);

        const braid = new THREE.BoxGeometry(0.009 * h, 0.0036 * h, 0.020 * h);
        applyTransformInPlace(
          braid,
          side * (shW * 0.80),
          0.292 * h,
          -0.003 * h + hunch,
          0,
          0,
          -side * 0.24
        );
        satin.push(paintAndDispose(braid, '#c2a252', { bottomShade: 0.88, topShade: 1.14 }));
      }

      // Flush double row of 6 brushed-brass uniform buttons
      appendButtons(satin, uniformRings, [0.148 * h, 0.098 * h, 0.048 * h], 0.0052 * h, '#c2a252', 0.023 * h);

      // Formal uniform waist belt & brass buckle
      appendWaistBelt(
        fabric,
        satin,
        uniformRings,
        h,
        TORSO_LOCAL_ANCHORS.waistY * h - 0.008 * h,
        0.020 * h,
        '#1b2029',
        '#c2a252',
        true
      );

      // Railway brass insignia pin seated flush on left breast
      const badgeX = 0.046 * h;
      const badgeY = 0.216 * h;
      const badgeZ = sampleShellSurfaceZ(uniformRings, badgeY, badgeX, false);
      const badge = new THREE.BoxGeometry(0.015 * h, 0.009 * h, 0.004 * h);
      applyTransformInPlace(badge, badgeX, badgeY, badgeZ + 0.0020 * h, 0, 0.25, 0);
      satin.push(paintAndDispose(badge, '#c4a454', { bottomShade: 0.88, topShade: 1.16 }));

      appendPocketFlaps(fabric, uniformRings, h, -0.026 * h, pelW * 0.74, 0.038 * h, 0.013 * h, coat, false);
      break;
    }
  }

  return { fabric, satin };
}

/**
 * Builds tailored garment upper-arm sleeve geometry with sleek deltoid transition (NO football bumps!).
 * Origin sits at shoulder pivot `(0, 0, 0)`, extending down to `-ANATOMY_CANON.upperArmLen * height`.
 */
export function buildWardrobeUpperArm(
  appearance: CharacterAppearance,
  _side: 1 | -1,
  radialSegments = 12
): WardrobeParts {
  const h = appearance.height;
  const prof = getCombinedBodyProfile(appearance.build, appearance.gender);
  const category = getGarmentCategory(appearance);
  const len = ANATOMY_CANON.upperArmLen * h;

  const ease =
    category === 'long_overcoat'
      ? 1.08
      : category === 'maintenance_workwear'
        ? 1.07
        : category === 'casual_jacket'
          ? 1.06
          : category === 'dress_skirt'
            ? 0.98
            : 1.04;

  const r = ANATOMY_CANON.upperArmRadius * h * prof.limbRadiusScale * ease;
  const fabric: THREE.BufferGeometry[] = [
    buildSculptedUpperArm(len, r, appearance.outfitColors.coat, radialSegments),
  ];

  return { fabric, satin: [] };
}

/**
 * Builds tailored forearm sleeve + garment-specific sculpted cuff (shirt cuff peek, ribbed cuff,
 * brass railway cuff stripes, or turned wool cuff) + emerging bare wrist.
 * Origin sits at elbow pivot `(0, 0, 0)`, extending down to `-ANATOMY_CANON.lowerArmLen * height`.
 */
export function buildWardrobeForearm(
  appearance: CharacterAppearance,
  _side: 1 | -1,
  radialSegments = 12
): WardrobeParts {
  const h = appearance.height;
  const prof = getCombinedBodyProfile(appearance.build, appearance.gender);
  const category = getGarmentCategory(appearance);
  const len = ANATOMY_CANON.lowerArmLen * h;

  const ease =
    category === 'long_overcoat'
      ? 1.08
      : category === 'maintenance_workwear'
        ? 1.07
        : category === 'casual_jacket'
          ? 1.05
          : category === 'dress_skirt'
            ? 0.96
            : 1.03;

  const r = ANATOMY_CANON.forearmRadius * h * prof.limbRadiusScale * ease;
  const cuffRatio = category === 'dress_skirt' ? 0.72 : category === 'business_suit' ? 0.86 : 0.90;

  const fabric: THREE.BufferGeometry[] = [
    buildSculptedForearm(
      len,
      r,
      appearance.skinColor,
      appearance.outfitColors.coat,
      cuffRatio,
      radialSegments
    ),
  ];
  const satin: THREE.BufferGeometry[] = [];

  const cuffY = -len * cuffRatio;
  if (category === 'business_suit') {
    const shirtCuffRings: LoftRing[] = [
      { y: cuffY - 0.011 * h, radiusX: r * 0.78, radiusZ: r * 0.84 },
      { y: cuffY + 0.004 * h, radiusX: r * 0.82, radiusZ: r * 0.88 },
    ];
    const rawShirtCuff = buildLoftedTube(shirtCuffRings, 10, true, true);
    fabric.push(
      paintAndDispose(rawShirtCuff, appearance.outfitColors.shirt, {
        bottomShade: 0.88,
        topShade: 1.02,
      })
    );
  } else if (category === 'supervisor_uniform') {
    const bandRings: LoftRing[] = [
      { y: cuffY + 0.008 * h, radiusX: r * 0.94, radiusZ: r * 0.97 },
      { y: cuffY + 0.018 * h, radiusX: r * 0.95, radiusZ: r * 0.98 },
    ];
    const rawBand = buildLoftedTube(bandRings, 10, false, false);
    satin.push(paintAndDispose(rawBand, '#c2a252', { bottomShade: 0.90, topShade: 1.10 }));
  } else if (category === 'casual_jacket') {
    const ribRings: LoftRing[] = [
      { y: cuffY - 0.004 * h, radiusX: r * 0.78, radiusZ: r * 0.83 },
      { y: cuffY + 0.016 * h, radiusX: r * 0.86, radiusZ: r * 0.90 },
    ];
    const rawRib = buildLoftedTube(ribRings, 10, true, true);
    fabric.push(
      paintAndDispose(rawRib, shadeHex(appearance.outfitColors.coat, 0.76), {
        bottomShade: 0.84,
        topShade: 0.98,
      })
    );
  } else if (category === 'long_overcoat') {
    const turnRings: LoftRing[] = [
      { y: cuffY + 0.001 * h, radiusX: r * 0.98, radiusZ: r * 1.02 },
      { y: cuffY + 0.022 * h, radiusX: r * 1.00, radiusZ: r * 1.04 },
    ];
    const rawTurn = buildLoftedTube(turnRings, 10, true, true);
    fabric.push(
      paintAndDispose(rawTurn, shadeHex(appearance.outfitColors.coat, 0.93), {
        bottomShade: 0.84,
        topShade: 1.04,
      })
    );
  }

  return { fabric, satin };
}

/**
 * Builds tailored garment thigh geometry (pressed trouser creases, workwear cargo seam,
 * seated-safe skirt lap, or slimmed under-coat thigh preventing ANY long-coat clipping!).
 * Origin sits at hip pivot `(0, 0, 0)`, extending down to `-ANATOMY_CANON.upperLegLen * height`.
 */
export function buildWardrobeThigh(
  appearance: CharacterAppearance,
  side: 1 | -1,
  radialSegments = 14
): WardrobeParts {
  const h = appearance.height;
  const prof = getCombinedBodyProfile(appearance.build, appearance.gender);
  const category = getGarmentCategory(appearance);
  const len = ANATOMY_CANON.upperLegLen * h;
  const baseR = ANATOMY_CANON.thighRadius * h * prof.limbRadiusScale;

  const fabric: THREE.BufferGeometry[] = [];

  if (category === 'dress_skirt') {
    const skirtLapRings: DrapedRing[] = [
      { y: -len - baseR * 0.14, radiusX: baseR * 1.10, radiusZ: baseR * 1.06, foldAmp: 0.0014 * h, foldFreq: 5 },
      { y: -len * 0.65, radiusX: baseR * 1.12, radiusZ: baseR * 1.10, frontScale: 1.04, foldAmp: 0.0012 * h, foldFreq: 5 },
      { y: -len * 0.20, radiusX: baseR * 1.16, radiusZ: baseR * 1.16, backScale: 1.05 },
      { y: baseR * 0.24, radiusX: baseR * 0.98, radiusZ: baseR * 1.00 },
      { y: baseR * 0.44, radiusX: baseR * 0.48, radiusZ: baseR * 0.50 },
    ];
    fabric.push(
      buildDrapedGarmentShell(skirtLapRings, appearance.outfitColors.trouser, radialSegments, true, true, {
        bottomShade: 0.85,
        topShade: 1.02,
        aoStrength: 0.07,
      })
    );
    return { fabric, satin: [] };
  }

  // Long wool coat: slim hidden upper thigh cleanly inside flared coat skirt -> ZERO coat clipping!
  if (category === 'long_overcoat') {
    fabric.push(
      buildSculptedThigh(len, baseR * 0.78, appearance.outfitColors.trouser, radialSegments)
    );
    return { fabric, satin: [] };
  }

  // Tailored trousers with pressed front crease for business suits & supervisor uniforms
  // Matches AnatomySculptor's seamless knee boundary (`0.80*r` X, `0.84*r` Z) & shading -> ZERO horizontal knee seam!
  if (category === 'business_suit' || category === 'supervisor_uniform') {
    const r = baseR * 1.04;
    const kneeRX = r * 0.80;
    const kneeRZ = r * 0.84;
    const creaseRings: DrapedRing[] = [
      { y: -len - r * 0.54, radiusX: kneeRX * 0.22, radiusZ: kneeRZ * 0.22 },
      { y: -len - r * 0.36, radiusX: kneeRX * 0.68, radiusZ: kneeRZ * 0.68 },
      { y: -len - r * 0.14, radiusX: kneeRX * 0.92, radiusZ: kneeRZ * 0.92 },
      { y: -len, radiusX: kneeRX, radiusZ: kneeRZ, frontScale: 1.03 },
      { y: -len * 0.78, radiusX: r * 0.86, radiusZ: r * 0.91, frontScale: 1.04, frontRidge: 0.0020 * h, frontRidgePower: 16 },
      { y: -len * 0.46, radiusX: r * 0.96, radiusZ: r * 1.04, frontScale: 1.06, frontRidge: 0.0026 * h, frontRidgePower: 16 },
      { y: -len * 0.14, radiusX: r * 1.05, radiusZ: r * 1.10, backScale: 1.08, frontRidge: 0.0018 * h, frontRidgePower: 14 },
      { y: r * 0.24, radiusX: r * 0.92, radiusZ: r * 0.96 },
      { y: r * 0.44, radiusX: r * 0.46, radiusZ: r * 0.48 },
    ];
    fabric.push(
      buildDrapedGarmentShell(creaseRings, appearance.outfitColors.trouser, radialSegments, true, true, {
        bottomShade: 0.95,
        topShade: 1.01,
        aoStrength: 0.04,
      })
    );
    return { fabric, satin: [] };
  }

  // Standard sculpted trouser thigh (casual chinos, workwear)
  const ease = category === 'maintenance_workwear' ? 1.08 : 1.03;
  fabric.push(
    buildSculptedThigh(len, baseR * ease, appearance.outfitColors.trouser, radialSegments)
  );

  if (category === 'maintenance_workwear') {
    const cargo = new THREE.BoxGeometry(0.007 * h, 0.054 * h, 0.038 * h);
    applyTransformInPlace(cargo, side * (baseR * ease * 0.94), -len * 0.44, 0.002 * h);
    fabric.push(
      paintAndDispose(cargo, shadeHex(appearance.outfitColors.trouser, 0.90), {
        bottomShade: 0.82,
        topShade: 1.04,
      })
    );
  }

  return { fabric, satin: [] };
}

/**
 * Builds lower-leg shin geometry (bare anatomical calf or pressed tailored trouser leg + sock cuff).
 * Origin sits at knee pivot `(0, 0, 0)`, extending down to `-ANATOMY_CANON.lowerLegLen * height`.
 */
export function buildWardrobeShin(
  appearance: CharacterAppearance,
  _side: 1 | -1,
  radialSegments = 14
): WardrobeParts {
  const h = appearance.height;
  const prof = getCombinedBodyProfile(appearance.build, appearance.gender);
  const category = getGarmentCategory(appearance);
  const len = ANATOMY_CANON.lowerLegLen * h;
  const baseR = ANATOMY_CANON.shinRadius * h * prof.limbRadiusScale;
  const bare = usesBareCalves(appearance);

  const ease = bare
    ? 0.98
    : category === 'maintenance_workwear'
      ? 1.08
      : category === 'business_suit' || category === 'supervisor_uniform'
        ? 1.04
        : 1.01;

  const fabric: THREE.BufferGeometry[] = [
    buildSculptedShin(
      len,
      baseR * ease,
      appearance.outfitColors.trouser,
      appearance.outfitColors.sock,
      appearance.skinColor,
      bare,
      radialSegments
    ),
  ];

  if (!bare && category === 'maintenance_workwear') {
    const kneePad = new THREE.BoxGeometry(baseR * 1.40, 0.042 * h, 0.008 * h);
    applyTransformInPlace(kneePad, 0, -len * 0.10, baseR * ease * 0.96);
    fabric.push(
      paintAndDispose(kneePad, shadeHex(appearance.outfitColors.trouser, 0.80), {
        bottomShade: 0.85,
        topShade: 1.02,
      })
    );
  }

  return { fabric, satin: [] };
}

/**
 * Builds a lean mid-distance LOD 1 torso matching the EXACT silhouette & outfit colors of LOD 0
 * so LOD 0 <-> LOD 1 camera-distance transitions are visually seamless.
 */
export function buildLod1WardrobeTorso(appearance: CharacterAppearance): WardrobeParts {
  const fabric: THREE.BufferGeometry[] = [];
  const satin: THREE.BufferGeometry[] = [];
  const h = appearance.height;
  const prof = getCombinedBodyProfile(appearance.build, appearance.gender);
  const category = getGarmentCategory(appearance);
  const { coat, trouser, shirt, accent } = appearance.outfitColors;

  const pelW = ANATOMY_CANON.pelvisHalfWidth * h * prof.pelvisWidthScale;
  const pelD = ANATOMY_CANON.pelvisHalfDepth * h * prof.waistDepthScale;
  const waistW = ANATOMY_CANON.waistHalfWidth * h * prof.waistWidthScale;
  const waistD = ANATOMY_CANON.waistHalfDepth * h * prof.waistDepthScale;
  const chestW = ANATOMY_CANON.chestHalfWidth * h * prof.chestWidthScale;
  const chestD = ANATOMY_CANON.chestHalfDepth * h * prof.chestDepthScale;
  const shW = ANATOMY_CANON.shoulderHalfWidth * h * prof.shoulderWidthScale;
  const neckR = ANATOMY_CANON.neckRadius * h;
  const hunch = prof.posturePitch * 0.16 * h;

  const isLongCoat = category === 'long_overcoat';
  const isDress = category === 'dress_skirt';
  const hemY = isLongCoat ? -0.246 * h : -0.088 * h;
  const hemScaleX = isLongCoat ? 1.48 : isDress ? 1.28 : 1.12;
  const hemScaleZ = isLongCoat ? 1.62 : isDress ? 1.30 : 1.12;

  const rings: DrapedRing[] = [
    { y: hemY, radiusX: pelW * hemScaleX, radiusZ: pelD * hemScaleZ, offsetZ: isLongCoat ? 0.002 * h : -0.001 * h, frontScale: isLongCoat ? 1.12 : 1.02 },
    { y: 0.0, radiusX: pelW * 1.06, radiusZ: pelD * 1.08 },
    { y: TORSO_LOCAL_ANCHORS.waistY * h, radiusX: waistW * 1.08, radiusZ: waistD * 1.10, offsetZ: 0.002 * h },
    { y: TORSO_LOCAL_ANCHORS.chestY * h, radiusX: chestW * 1.08, radiusZ: chestD * 1.10, offsetZ: 0.002 * h + hunch * 0.65 },
    { y: 0.256 * h, radiusX: shW * 1.05, radiusZ: chestD * 0.96, offsetZ: -0.002 * h + hunch * 0.9, superPower: 2.18 },
    { y: 0.281 * h, radiusX: shW * 0.96, radiusZ: chestD * 0.80, offsetZ: -0.003 * h + hunch },
    { y: 0.305 * h, radiusX: neckR * 1.56, radiusZ: neckR * 1.40, offsetZ: -0.002 * h + hunch },
  ];

  const rawShell = buildLoftedTube(rings, 12, true, true);
  fabric.push(
    paintAndDispose(rawShell, coat, {
      bottomShade: 0.84,
      topShade: 1.04,
      aoStrength: 0.07,
    })
  );

  // Flush V-shirt accent for suits/coats/uniforms
  if (category === 'business_suit' || category === 'long_overcoat' || category === 'supervisor_uniform') {
    fabric.push(
      buildSurfaceConformingRibbon(
        rings,
        0.155 * h,
        0.300 * h,
        (t) => (0.005 + 0.030 * t) * h,
        0.0025 * h,
        0.0012 * h,
        shirt,
        4,
        2,
        0,
        false,
        { bottomShade: 0.88, topShade: 1.04 }
      )
    );
  }

  // Zero-Z-fighting matte high-vis waist stripe for maintenance workwear
  if (category === 'maintenance_workwear') {
    const bot = interpolateRingAtY(rings, 0.092 * h);
    const top = interpolateRingAtY(rings, 0.122 * h);
    const bandRings: LoftRing[] = [
      { y: 0.092 * h, radiusX: bot.rx + 0.004 * h, radiusZ: bot.rz + 0.004 * h, offsetZ: bot.offsetZ },
      { y: 0.122 * h, radiusX: top.rx + 0.004 * h, radiusZ: top.rz + 0.004 * h, offsetZ: top.offsetZ },
    ];
    const rawBand = buildLoftedTube(bandRings, 12, true, true);
    fabric.push(paintAndDispose(rawBand, accent, { bottomShade: 0.90, topShade: 1.02 }));
  }

  if (isDress) {
    const skirtRings: LoftRing[] = [
      { y: -0.090 * h, radiusX: pelW * 1.30, radiusZ: pelD * 1.32, offsetZ: 0.003 * h },
      { y: TORSO_LOCAL_ANCHORS.waistY * h, radiusX: waistW * 1.09, radiusZ: waistD * 1.11, offsetZ: 0.002 * h },
    ];
    const rawSkirt = buildLoftedTube(skirtRings, 12, true, true);
    fabric.push(paintAndDispose(rawSkirt, trouser, { bottomShade: 0.84, topShade: 1.03 }));
  }

  const neckRings: LoftRing[] = [
    { y: 0.295 * h, radiusX: neckR * 1.30, radiusZ: neckR * 1.20, offsetZ: hunch },
    { y: 0.348 * h, radiusX: neckR * 0.96, radiusZ: neckR * 0.96, offsetZ: hunch },
  ];
  const rawNeck = buildLoftedTube(neckRings, 8, true, true);
  fabric.push(paintAndDispose(rawNeck, appearance.skinColor, { bottomShade: 0.86, topShade: 0.98 }));

  return { fabric, satin };
}
