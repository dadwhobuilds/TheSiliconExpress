import * as THREE from 'three';
import {
  ANATOMY_CANON,
  BUILD_PROPORTION_SCALES,
  GENDER_PROPORTION_SCALES,
  type BodyBuild,
  type BodyProportionsProfile,
  type FaceMorphParams,
  type GenderPresentation,
  type HandPose,
  type SculptedLod2Templates,
  type ShoeStyle,
} from './CharacterTypes';
import {
  mergePaintedGeometries,
  paintGeometryVertexColors,
  type ShadeGradientOptions,
} from './CharacterMaterials';

/**
 * Parametric cross-section ring specification for the organic anatomical lofting engine.
 * Local coordinate convention: +Y is upward, +Z is forward (front), +X is character-left.
 */
export interface LoftRing {
  /** Local Y coordinate of this cross-section ring */
  readonly y: number;
  /** Half-width along local X */
  readonly radiusX: number;
  /** Half-depth along local Z */
  readonly radiusZ: number;
  /** Optional center X offset */
  readonly offsetX?: number;
  /** Optional center Z offset (+Z is front) */
  readonly offsetZ?: number;
  /** Front (+Z) radial scale multiplier (>1 projects chest/nose/toe forward) */
  readonly frontScale?: number;
  /** Back (-Z) radial scale multiplier (>1 projects cranium/calf/heel backward) */
  readonly backScale?: number;
  /** Superellipse exponent (2.0 = pure ellipse, >2 = subtly squared, <2 = pinched) */
  readonly superPower?: number;
  /** Horizontal taper toward front (+Z): positive narrows front (chin, toe), negative widens */
  readonly frontTaperX?: number;
  /** Horizontal taper toward back (-Z): positive narrows back (heel) */
  readonly backTaperX?: number;
  /** Focused midline ridge along +Z (nose bridge, lip relief, sternum) */
  readonly frontRidge?: number;
  /** Angular concentration exponent for frontRidge (higher = narrower, e.g. 6..18) */
  readonly frontRidgePower?: number;
  /** Symmetric paired lobes at +/- twinBumpAngle from +Z (positive = cheeks/chest, negative = eye sockets) */
  readonly twinBump?: number;
  /** Angle in radians from +Z for twinBump lobes (default 0.55) */
  readonly twinBumpAngle?: number;
  /** Angular concentration exponent for twinBump (default 6) */
  readonly twinBumpPower?: number;
  /** Ring tilt around local X axis in radians (positive dips +Z downward) */
  readonly tiltX?: number;
  /** Optional explicit V texture coordinate (auto-computed along arc length when omitted) */
  readonly v?: number;
}

export interface SculptHeadOptions {
  /** Include smooth anatomical neck flare descending into trapezius collar (default true) */
  readonly includeNeck?: boolean;
  /** Radial subdivision count for head loft (default 18 for LOD 0; use 10..12 for LOD 1) */
  readonly radialSegments?: number;
  /** Optional hair color hex used to tint sculpted eyebrows harmoniously */
  readonly hairColor?: string;
}

/**
 * Canonical local-Y anchors inside `torso` bone space (where torso origin y = 0 sits at ANATOMY_CANON.pelvisY).
 * Multiply by character `height` to obtain exact world-unit offsets for garments, collars, belts, and props.
 */
export const TORSO_LOCAL_ANCHORS = {
  hipY: ANATOMY_CANON.hipY - ANATOMY_CANON.pelvisY, // -0.047
  pelvisY: 0.0,
  waistY: ANATOMY_CANON.waistY - ANATOMY_CANON.pelvisY, // +0.080
  chestY: ANATOMY_CANON.chestY - ANATOMY_CANON.pelvisY, // +0.203
  shoulderY: ANATOMY_CANON.shoulderY - ANATOMY_CANON.pelvisY, // +0.287
  neckBaseY: ANATOMY_CANON.neckBaseY - ANATOMY_CANON.pelvisY, // +0.311
} as const;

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

/**
 * Computes combined proportional multipliers for a given body build and gender presentation.
 */
export function getCombinedBodyProfile(
  build: BodyBuild,
  gender: GenderPresentation
): BodyProportionsProfile {
  const b = BUILD_PROPORTION_SCALES[build];
  const g = GENDER_PROPORTION_SCALES[gender];
  return {
    shoulderWidthScale: clamp(b.shoulderWidthScale * g.shoulderWidthScale, 0.80, 1.24),
    chestWidthScale: clamp(b.chestWidthScale * g.chestWidthScale, 0.80, 1.24),
    chestDepthScale: clamp(b.chestDepthScale * g.chestDepthScale, 0.80, 1.26),
    waistWidthScale: clamp(b.waistWidthScale * g.waistWidthScale, 0.72, 1.22),
    waistDepthScale: clamp(b.waistDepthScale * g.waistDepthScale, 0.74, 1.24),
    pelvisWidthScale: clamp(b.pelvisWidthScale * g.pelvisWidthScale, 0.84, 1.20),
    limbRadiusScale: clamp(b.limbRadiusScale * g.limbRadiusScale, 0.82, 1.18),
    bustContour: g.bustContour * (build === 'slender' ? 0.85 : build === 'broad' ? 1.1 : 1.0),
    posturePitch: b.posturePitch + g.posturePitch,
  };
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

/**
 * Evaluates a single vertex position on a parametric LoftRing at azimuth angle `theta`
 * where `theta = 0` is +Z (front), `PI/2` is +X (character-left), `PI` is -Z (back).
 */
function sampleLoftRingPoint(ring: LoftRing, theta: number, out: [number, number, number]): void {
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);

  const superPower = ring.superPower ?? 2.0;
  const invExp = 2.0 / superPower;
  const baseSin = superPower === 2.0 ? sinT : signedPow(sinT, invExp);
  const baseCos = superPower === 2.0 ? cosT : signedPow(cosT, invExp);

  let x = baseSin * ring.radiusX;
  let z = baseCos * ring.radiusZ;

  // Front / back asymmetry
  if (z > 0 && ring.frontScale !== undefined) {
    z *= ring.frontScale;
  } else if (z < 0 && ring.backScale !== undefined) {
    z *= ring.backScale;
  }

  // Front / back lateral tapering (e.g. tapered chin, almond toe box, narrow heel counter)
  if (cosT > 0 && ring.frontTaperX !== undefined) {
    x *= clamp(1.0 - ring.frontTaperX * cosT, 0.12, 1.8);
  } else if (cosT < 0 && ring.backTaperX !== undefined) {
    x *= clamp(1.0 - ring.backTaperX * -cosT, 0.12, 1.8);
  }

  // Focused anatomical midline ridge (nose, lips, sternum)
  if (cosT > 0 && ring.frontRidge !== undefined && ring.frontRidge !== 0) {
    const p = ring.frontRidgePower ?? 10;
    z += ring.frontRidge * Math.pow(cosT, p);
  }

  // Twin symmetric lobes (cheekbones, bust/pectoral contour, or negative for eye sockets)
  if (ring.twinBump !== undefined && ring.twinBump !== 0) {
    const lobeAngle = ring.twinBumpAngle ?? 0.55;
    const lobePower = ring.twinBumpPower ?? 6;
    const cLeft = Math.max(0, Math.cos(theta - lobeAngle));
    const cRight = Math.max(0, Math.cos(theta + lobeAngle));
    const lobe = Math.pow(cLeft, lobePower) + Math.pow(cRight, lobePower);
    if (lobe > 1e-4) {
      x += sinT * ring.twinBump * lobe * 0.55;
      z += cosT * ring.twinBump * lobe;
    }
  }

  let y = ring.y;
  if (ring.tiltX !== undefined && ring.tiltX !== 0) {
    y -= z * Math.sin(ring.tiltX);
  }

  out[0] = x + (ring.offsetX ?? 0);
  out[1] = y;
  out[2] = z + (ring.offsetZ ?? 0);
}

/**
 * Builds a sleek 3D curved facial detail strip (eyebrow, upper eyelid, sclera almond, or lip)
 * conforming mathematically to a `LoftRing` contour so it NEVER floats or Z-fights across any `faceMorph`.
 */
function buildConformingFaceRibbon(
  ring: LoftRing,
  thetaStart: number,
  thetaEnd: number,
  halfHeight: number,
  thickness: number,
  radialOffset: number,
  segments: number,
  yCurveFn?: (t: number) => number,
  heightTaperFn?: (t: number) => number
): THREE.BufferGeometry {
  const segs = Math.max(3, segments);
  const cols = segs + 1;
  // 4 cross-section vertices per column: top, front-mid, bottom, back-anchor (tucked slightly inside face)
  const crossN = 4;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const pt: [number, number, number] = [0, 0, 0];
  const ptPrev: [number, number, number] = [0, 0, 0];
  const ptNext: [number, number, number] = [0, 0, 0];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const theta = thetaStart + (thetaEnd - thetaStart) * t;
    sampleLoftRingPoint(ring, theta, pt);

    // Outward horizontal surface normal via finite difference along azimuth
    const eps = 0.025;
    sampleLoftRingPoint(ring, theta - eps, ptPrev);
    sampleLoftRingPoint(ring, theta + eps, ptNext);
    const tx = ptNext[0] - ptPrev[0];
    const tz = ptNext[2] - ptPrev[2];
    // For theta increasing (+X at theta=0), outward normal is (-tz, +tx) or (+tz, -tx) -> at theta=0, tx>0, tz=0 -> outward is (0, +1) => (-tz, +tx)
    let nx = -tz;
    let nz = tx;
    const nLen = Math.hypot(nx, nz);
    if (nLen > 1e-6) {
      nx /= nLen;
      nz /= nLen;
    } else {
      nx = Math.sin(theta);
      nz = Math.cos(theta);
    }

    const yShift = yCurveFn ? yCurveFn(t) : 0;
    const taper = heightTaperFn ? heightTaperFn(t) : Math.sin(t * Math.PI);
    const hh = Math.max(halfHeight * 0.14, halfHeight * taper);
    const depth = Math.max(thickness * 0.25, thickness * Math.pow(Math.max(0.05, taper), 0.65));

    const cx = pt[0] + nx * radialOffset;
    const cy = pt[1] + yShift;
    const cz = pt[2] + nz * radialOffset;

    // 0: top edge (flush against surface)
    positions.push(cx - nx * depth * 0.25, cy + hh, cz - nz * depth * 0.25);
    uvs.push(t, 1.0);
    // 1: proud front crest
    positions.push(cx + nx * depth, cy, cz + nz * depth);
    uvs.push(t, 0.5);
    // 2: bottom edge (flush against surface)
    positions.push(cx - nx * depth * 0.25, cy - hh, cz - nz * depth * 0.25);
    uvs.push(t, 0.0);
    // 3: tucked rear anchor inside head mesh
    positions.push(cx - nx * depth * 0.85, cy, cz - nz * depth * 0.85);
    uvs.push(t, 0.5);
  }

  for (let i = 0; i < segs; i++) {
    const a = i * crossN;
    const b = (i + 1) * crossN;
    // Front-top face (0 -> 1)
    indices.push(a + 0, a + 1, b + 1, a + 0, b + 1, b + 0);
    // Front-bottom face (1 -> 2)
    indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
    // Back-bottom face (2 -> 3)
    indices.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
    // Back-top face (3 -> 0)
    indices.push(a + 3, a + 0, b + 0, a + 3, b + 0, b + 3);
  }

  // Cap start and end tips
  const start = 0;
  const end = (cols - 1) * crossN;
  indices.push(start + 0, start + 3, start + 1, start + 1, start + 3, start + 2);
  indices.push(end + 0, end + 1, end + 3, end + 1, end + 2, end + 3);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Core Parametric Cross-Section Lofting Engine.
 * Builds a clean, outward-facing, smoothly normal-welded BufferGeometry with UV coordinates
 * from an ordered sequence of `LoftRing` cross-sections.
 *
 * Automatically normalizes descending ring stacks to ascending Y so outward winding is guaranteed.
 */
export function buildLoftedTube(
  rings: readonly LoftRing[],
  radialSegments = 16,
  capBottom = true,
  capTop = true
): THREE.BufferGeometry {
  if (rings.length < 2) {
    throw new Error('AnatomySculptor.buildLoftedTube requires at least 2 cross-section rings');
  }

  const segs = Math.max(4, Math.floor(radialSegments));
  const ordered =
    rings[rings.length - 1].y >= rings[0].y ? rings : [...rings].reverse();
  const ringCount = ordered.length;
  const cols = segs + 1;

  // Precompute V coordinates along ring arc length if not explicitly provided
  const vCoords = new Float32Array(ringCount);
  let totalSpan = 0;
  for (let r = 1; r < ringCount; r++) {
    const dy = ordered[r].y - ordered[r - 1].y;
    const dx = (ordered[r].offsetX ?? 0) - (ordered[r - 1].offsetX ?? 0);
    const dz = (ordered[r].offsetZ ?? 0) - (ordered[r - 1].offsetZ ?? 0);
    totalSpan += Math.hypot(dx, dy, dz);
    vCoords[r] = totalSpan;
  }
  const invSpan = totalSpan > 1e-6 ? 1.0 / totalSpan : 1.0;
  for (let r = 0; r < ringCount; r++) {
    vCoords[r] = ordered[r].v ?? vCoords[r] * invSpan;
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const pt: [number, number, number] = [0, 0, 0];

  // Side wall grid
  for (let r = 0; r < ringCount; r++) {
    const ring = ordered[r];
    const v = vCoords[r];
    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const theta = u * Math.PI * 2;
      sampleLoftRingPoint(ring, theta, pt);
      positions.push(pt[0], pt[1], pt[2]);
      uvs.push(u, v);
    }
  }

  // Side wall triangles (verified outward winding: T_theta x T_y = +outward)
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

  // Separate cap geometry vertices so flat caps do not distort smooth side-wall normals
  const addCap = (ring: LoftRing, isTop: boolean): void => {
    const rMax = Math.max(ring.radiusX, ring.radiusZ);
    if (rMax < 1e-5) return;

    const centerIndex = positions.length / 3;
    positions.push(ring.offsetX ?? 0, ring.y, ring.offsetZ ?? 0);
    uvs.push(0.5, 0.5);

    const ringStart = positions.length / 3;
    for (let s = 0; s <= segs; s++) {
      const theta = (s / segs) * Math.PI * 2;
      sampleLoftRingPoint(ring, theta, pt);
      positions.push(pt[0], pt[1], pt[2]);
      uvs.push(0.5 + Math.sin(theta) * 0.5, 0.5 + Math.cos(theta) * 0.5);
    }

    for (let s = 0; s < segs; s++) {
      const p0 = ringStart + s;
      const p1 = ringStart + s + 1;
      if (isTop) {
        indices.push(centerIndex, p0, p1);
      } else {
        indices.push(centerIndex, p1, p0);
      }
    }
  };

  if (capBottom) addCap(ordered[0], false);
  if (capTop) addCap(ordered[ringCount - 1], true);

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();

  // Weld vertical UV seam (s = 0 and s = segs) so normals are 100% seamless down +Z midline
  const norm = geom.getAttribute('normal');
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

  return geom;
}

/**
 * Builds a standalone anatomical sculpted neck flaring gently into the trapezius base.
 * Local origin `(0, 0, 0)` sits at `ANATOMY_CANON.neckBaseY` (`0.836 * H`), extending up into the skull base.
 */
export function buildSculptedNeck(
  height: number,
  skinColor: string,
  radialSegments = 12
): THREE.BufferGeometry {
  const h = height;
  const r = ANATOMY_CANON.neckRadius * h;
  const rings: LoftRing[] = [
    { y: -0.012 * h, radiusX: r * 1.44, radiusZ: r * 1.22, offsetZ: -0.004 * h },
    { y: 0.002 * h, radiusX: r * 1.10, radiusZ: r * 1.03, offsetZ: -0.002 * h },
    { y: 0.020 * h, radiusX: r * 0.96, radiusZ: r * 0.96, offsetZ: 0.0 },
    { y: 0.040 * h, radiusX: r * 0.98, radiusZ: r * 1.00, offsetZ: 0.001 * h },
    { y: 0.056 * h, radiusX: r * 0.92, radiusZ: r * 0.96, offsetZ: 0.001 * h },
  ];
  const raw = buildLoftedTube(rings, radialSegments, true, true);
  return paintAndDispose(raw, skinColor, {
    bottomShade: 0.85,
    topShade: 0.97,
    aoStrength: 0.05,
  });
}

/**
 * Builds a realistic, museum-grade hand-painted Preiser miniature human head & face sculpture.
 * Local origin `(0, 0, 0)` sits at `ANATOMY_CANON.chinY` (`0.870 * H`); crown apex sits at `+0.130 * H` (`1.000 * H`).
 *
 * Features sculpted cranium, forehead, supraorbital brow ridge, recessed orbital eye sockets,
 * delicate hand-painted Preiser eyes (muted sclera almond + dark-brown iris + upper lid shadow),
 * natural curved eyebrows, projecting nasal bridge & tip, zygomatic cheek fullness,
 * softly tinted rose/terracotta upper & lower lips, defined jawline & chin taper, close-set sculpted ears,
 * and smooth neck flare.
 */
export function buildSculptedHead(
  height: number,
  faceMorph: FaceMorphParams,
  skinColor: string,
  options?: SculptHeadOptions
): THREE.BufferGeometry {
  const h = height;
  const segs = options?.radialSegments ?? 18;
  const includeNeck = options?.includeNeck ?? true;

  const jawW = clamp(faceMorph.jawWidth, 0.82, 1.18);
  const cheekF = clamp(faceMorph.cheekFullness, 0.84, 1.20);
  const chinL = clamp(faceMorph.chinLength, 0.86, 1.16);
  const noseP = clamp(faceMorph.noseProjection, 0.80, 1.25);
  const browD = clamp(faceMorph.browDepth, 0.78, 1.24);
  const aspect = clamp(faceMorph.headAspect, 0.90, 1.10);

  const rx = ANATOMY_CANON.headWidth * 0.5 * h * aspect; // ~0.043 * H
  const rz = ANATOMY_CANON.headDepth * 0.5 * h / Math.sqrt(aspect); // ~0.052 * H
  const chinShiftY = (1.0 - chinL) * 0.005 * h;

  const mouthRing: LoftRing = {
    y: 0.029 * h,
    radiusX: rx * 0.84 * jawW,
    radiusZ: rz * 0.86,
    offsetZ: 0.004 * h,
    frontScale: 1.01,
    backScale: 0.90,
    frontTaperX: 0.16,
    frontRidge: -0.0012 * h,
    frontRidgePower: 14,
  };

  const eyeSocketRing: LoftRing = {
    y: 0.068 * h,
    radiusX: rx * 0.99,
    radiusZ: rz * 0.99,
    offsetZ: -0.003 * h,
    frontScale: 0.97,
    backScale: 1.10,
    twinBump: -0.0040 * h * browD, // recessed orbital hollows
    twinBumpAngle: 0.36,
    twinBumpPower: 11,
    frontRidge: 0.0044 * h * noseP,
    frontRidgePower: 18,
  };

  const browRidgeRing: LoftRing = {
    y: 0.079 * h,
    radiusX: rx * 1.00,
    radiusZ: rz * 1.02,
    offsetZ: -0.004 * h,
    frontScale: 1.04 * (0.94 + 0.06 * browD),
    backScale: 1.12,
    twinBump: 0.0028 * h * browD,
    twinBumpAngle: 0.34,
    twinBumpPower: 7,
  };

  const headRings: LoftRing[] = [
    // Sub-chin tapered apex
    {
      y: 0.000 * h + chinShiftY,
      radiusX: rx * 0.28 * jawW,
      radiusZ: rz * 0.30,
      offsetZ: 0.014 * h,
      frontTaperX: 0.42,
    },
    // Chin tip & lower mandible
    {
      y: 0.009 * h + chinShiftY * 0.6,
      radiusX: rx * 0.58 * jawW,
      radiusZ: rz * 0.68,
      offsetZ: 0.011 * h,
      frontScale: 1.06,
      backScale: 0.82,
      frontTaperX: 0.32,
      frontRidge: 0.0022 * h,
      frontRidgePower: 7,
    },
    // Jawline & lower lip
    {
      y: 0.022 * h,
      radiusX: rx * 0.79 * jawW,
      radiusZ: rz * 0.84,
      offsetZ: 0.006 * h,
      frontScale: 1.05,
      backScale: 0.86,
      frontTaperX: 0.22,
      frontRidge: 0.0030 * h,
      frontRidgePower: 11,
    },
    mouthRing,
    // Upper lip / philtrum
    {
      y: 0.036 * h,
      radiusX: rx * 0.89 * cheekF,
      radiusZ: rz * 0.89,
      offsetZ: 0.003 * h,
      frontScale: 1.04,
      backScale: 0.94,
      frontTaperX: 0.12,
      frontRidge: 0.0028 * h,
      frontRidgePower: 12,
    },
    // Lower cheeks & nasal base
    {
      y: 0.047 * h,
      radiusX: rx * 0.96 * cheekF,
      radiusZ: rz * 0.95,
      offsetZ: 0.001 * h,
      frontScale: 1.02,
      backScale: 1.00,
      twinBump: 0.0032 * h * cheekF,
      twinBumpAngle: 0.62,
      twinBumpPower: 6,
      frontRidge: 0.0042 * h * noseP,
      frontRidgePower: 14,
    },
    // Zygomatic cheekbones & mid-nose
    {
      y: 0.058 * h,
      radiusX: rx * 1.00 * cheekF,
      radiusZ: rz * 0.98,
      offsetZ: -0.001 * h,
      frontScale: 1.00,
      backScale: 1.06,
      twinBump: 0.0038 * h * cheekF,
      twinBumpAngle: 0.56,
      twinBumpPower: 7,
      frontRidge: 0.0048 * h * noseP,
      frontRidgePower: 16,
    },
    eyeSocketRing,
    browRidgeRing,
    // Lower forehead & occiput fullness
    {
      y: 0.092 * h,
      radiusX: rx * 0.98,
      radiusZ: rz * 1.02,
      offsetZ: -0.005 * h,
      frontScale: 0.99,
      backScale: 1.12,
    },
    // Upper forehead & cranial vault
    {
      y: 0.106 * h,
      radiusX: rx * 0.90,
      radiusZ: rz * 0.95,
      offsetZ: -0.006 * h,
      frontScale: 0.96,
      backScale: 1.08,
    },
    // Upper parietal dome
    {
      y: 0.118 * h,
      radiusX: rx * 0.72,
      radiusZ: rz * 0.78,
      offsetZ: -0.006 * h,
    },
    // Crown taper
    {
      y: 0.126 * h,
      radiusX: rx * 0.42,
      radiusZ: rz * 0.46,
      offsetZ: -0.005 * h,
    },
    // Crown apex (strictly ANATOMY_CANON.headHeight = 0.130 * H -> world crownY = 1.000 * H)
    {
      y: 0.130 * h,
      radiusX: rx * 0.08,
      radiusZ: rz * 0.09,
      offsetZ: -0.004 * h,
    },
  ];

  // Hand-painted Preiser facial shading: gentle orbital shadows, under-nose, mouth crease, jaw AO
  const faceShadeModifier = (
    x: number,
    y: number,
    z: number,
    _nx: number,
    ny: number,
    nz: number
  ): number => {
    let f = 1.0;
    const ax = Math.abs(x);

    if (z > 0.018 * h && nz > 0.22) {
      // Soft orbital socket shading around eyes
      const dxEye = (ax - 0.0155 * h) / (0.0095 * h);
      const dyEye = (y - 0.068 * h) / (0.0078 * h);
      const eyeD2 = dxEye * dxEye + dyEye * dyEye;
      if (eyeD2 < 2.8) {
        f *= 1.0 - 0.22 * Math.exp(-eyeD2 * 1.35);
      }

      // Subtle eyebrow arch warmth/shade
      const dxBrow = (ax - 0.015 * h) / (0.012 * h);
      const dyBrow = (y - 0.077 * h) / (0.0042 * h);
      const browD2 = dxBrow * dxBrow + dyBrow * dyBrow;
      if (browD2 < 2.2) {
        f *= 1.0 - 0.11 * Math.exp(-browD2 * 1.5);
      }

      // Under-nose philtrum shadow
      const dxNose = ax / (0.0080 * h);
      const dyNose = (y - 0.043 * h) / (0.0048 * h);
      const noseD2 = dxNose * dxNose + dyNose * dyNose;
      if (noseD2 < 2.2) {
        f *= 1.0 - 0.16 * Math.exp(-noseD2 * 1.5);
      }

      // Subtle lower-lip / chin cleft shadow
      const dxChin = ax / (0.0110 * h);
      const dyChin = (y - 0.021 * h) / (0.0042 * h);
      const chinD2 = dxChin * dxChin + dyChin * dyChin;
      if (chinD2 < 2.0) {
        f *= 1.0 - 0.10 * Math.exp(-chinD2 * 1.5);
      }

      // Delicate cheekbone warm highlight
      const dxCheek = (ax - 0.021 * h) / (0.011 * h);
      const dyCheek = (y - 0.055 * h) / (0.008 * h);
      const cheekD2 = dxCheek * dxCheek + dyCheek * dyCheek;
      if (cheekD2 < 2.0) {
        f *= 1.0 + 0.04 * Math.exp(-cheekD2 * 1.2);
      }
    }

    // Under-chin & sub-mandibular shadow
    if (y < 0.016 * h && ny < -0.15) {
      f *= 0.85;
    }

    return f;
  };

  const parts: THREE.BufferGeometry[] = [];
  const rawHead = buildLoftedTube(headRings, segs, true, true);
  parts.push(
    paintAndDispose(rawHead, skinColor, {
      bottomShade: 0.90,
      topShade: 1.03,
      minY: 0,
      maxY: 0.130 * h,
      aoStrength: 0.06,
      vertexModifier: faceShadeModifier,
    })
  );

  // Dedicated sculpted nasal bridge & tip prism (clean human profile silhouette)
  const noseW = 0.0074 * h;
  const noseDepth = 0.0130 * h * noseP;
  const noseRings: LoftRing[] = [
    { y: 0.044 * h, radiusX: noseW * 1.02, radiusZ: noseDepth * 0.52, offsetZ: 0.044 * h, frontTaperX: 0.28 },
    { y: 0.050 * h, radiusX: noseW * 0.80, radiusZ: noseDepth * 0.98, offsetZ: 0.046 * h, frontTaperX: 0.44 },
    { y: 0.060 * h, radiusX: noseW * 0.54, radiusZ: noseDepth * 0.70, offsetZ: 0.045 * h, frontTaperX: 0.46 },
    { y: 0.072 * h, radiusX: noseW * 0.42, radiusZ: noseDepth * 0.34, offsetZ: 0.044 * h, frontTaperX: 0.40 },
  ];
  const rawNose = buildLoftedTube(noseRings, Math.max(8, Math.floor(segs * 0.5)), true, true);
  parts.push(
    paintAndDispose(rawNose, skinColor, {
      bottomShade: 0.82, // natural shadow beneath nose tip
      topShade: 1.04,
      aoStrength: 0.07,
    })
  );

  // ---------------------------------------------------------------------------
  // Hand-Painted Preiser Facial Features (eyes, eyelids, eyebrows, soft lips)
  // Built in detail when radialSegments >= 12 (LOD 0 portraits & close-ups)
  // ---------------------------------------------------------------------------
  if (segs >= 12) {
    const skinLin = new THREE.Color(skinColor);
    const scleraCol = skinLin.clone().lerp(new THREE.Color('#dbd4c9'), 0.58);
    const irisCol = new THREE.Color('#281e18');
    const lidCol = skinLin.clone().multiplyScalar(0.56);

    const browBase = options?.hairColor
      ? new THREE.Color(options.hairColor).lerp(skinLin.clone().multiplyScalar(0.45), 0.32)
      : skinLin.clone().multiplyScalar(0.46).lerp(new THREE.Color('#3b2c20'), 0.55);

    const lipUpperCol = skinLin.clone().lerp(new THREE.Color('#8f4c46'), 0.38).multiplyScalar(0.88);
    const lipLowerCol = skinLin.clone().lerp(new THREE.Color('#a45c55'), 0.34).multiplyScalar(0.95);
    const lipLineCol = skinLin.clone().multiplyScalar(0.58);

    const eyePt: [number, number, number] = [0, 0, 0];

    for (const side of [-1, 1] as const) {
      const thInner = side * 0.23;
      const thMid = side * 0.36;
      const thOuter = side * 0.50;
      const thStart = Math.min(thInner, thOuter);
      const thEnd = Math.max(thInner, thOuter);

      // 1. Subtle muted-ivory almond sclera hugging the recessed orbital socket
      const rawSclera = buildConformingFaceRibbon(
        eyeSocketRing,
        thStart,
        thEnd,
        0.0024 * h,
        0.0010 * h,
        0.0005 * h,
        5,
        () => -0.0004 * h
      );
      parts.push(
        paintAndDispose(rawSclera, scleraCol, {
          bottomShade: 0.90,
          topShade: 0.94,
          aoStrength: 0.03,
        })
      );

      // 2. Tiny realistic Preiser dark-brown/charcoal iris dot centered cleanly on sclera
      sampleLoftRingPoint(eyeSocketRing, thMid, eyePt);
      const irisGeom = new THREE.SphereGeometry(0.0028 * h, 8, 6);
      applyTransformInPlace(
        irisGeom,
        eyePt[0] + Math.sin(thMid) * 0.0010 * h,
        eyePt[1] - 0.0004 * h,
        eyePt[2] + Math.cos(thMid) * 0.0011 * h,
        0,
        thMid * 0.7,
        0,
        1.02,
        0.92,
        0.48
      );
      parts.push(
        paintAndDispose(irisGeom, irisCol, {
          bottomShade: 0.85,
          topShade: 1.05,
          aoStrength: 0.02,
        })
      );

      // 3. Delicate upper eyelid crease line arching cleanly over the eye
      const rawLid = buildConformingFaceRibbon(
        eyeSocketRing,
        Math.min(side * 0.21, side * 0.52),
        Math.max(side * 0.21, side * 0.52),
        0.0010 * h,
        0.0012 * h,
        0.0009 * h,
        5,
        (t) => 0.0021 * h + Math.sin(t * Math.PI) * 0.0007 * h
      );
      parts.push(
        paintAndDispose(rawLid, lidCol, {
          bottomShade: 0.88,
          topShade: 1.0,
          aoStrength: 0.02,
        })
      );

      // 4. Natural curved eyebrow strip along the supraorbital brow ridge
      const browStart = Math.min(side * 0.16, side * 0.56);
      const browEnd = Math.max(side * 0.16, side * 0.56);
      const rawBrow = buildConformingFaceRibbon(
        browRidgeRing,
        browStart,
        browEnd,
        0.0016 * h,
        0.0013 * h,
        0.0008 * h,
        6,
        (t) => {
          // Gentle natural arch peaking around mid-outer brow
          const u = side > 0 ? t : 1 - t;
          return -0.0010 * h + Math.sin(Math.pow(u, 0.85) * Math.PI) * 0.0020 * h;
        },
        (t) => {
          const u = side > 0 ? t : 1 - t;
          return 0.35 + Math.sin(Math.pow(u, 0.7) * Math.PI) * 0.72;
        }
      );
      parts.push(
        paintAndDispose(rawBrow, browBase, {
          bottomShade: 0.86,
          topShade: 1.04,
          aoStrength: 0.03,
        })
      );
    }

    // 5. Softly sculpted muted-rose/terracotta upper & lower lips + subtle parting line
    const rawUpperLip = buildConformingFaceRibbon(
      mouthRing,
      -0.27,
      0.27,
      0.0019 * h,
      0.0015 * h,
      0.0007 * h,
      6,
      (t) => {
        // Delicate cupid's bow slight dip at center t = 0.5
        const center = Math.exp(-Math.pow((t - 0.5) / 0.16, 2));
        return 0.0021 * h - center * 0.0005 * h;
      },
      (t) => Math.pow(Math.sin(t * Math.PI), 0.72)
    );
    parts.push(
      paintAndDispose(rawUpperLip, lipUpperCol, {
        bottomShade: 0.88,
        topShade: 1.02,
        aoStrength: 0.03,
      })
    );

    const rawLowerLip = buildConformingFaceRibbon(
      mouthRing,
      -0.23,
      0.23,
      0.0021 * h,
      0.0016 * h,
      0.0008 * h,
      6,
      () => -0.0018 * h,
      (t) => Math.pow(Math.sin(t * Math.PI), 0.65)
    );
    parts.push(
      paintAndDispose(rawLowerLip, lipLowerCol, {
        bottomShade: 0.86,
        topShade: 1.04,
        aoStrength: 0.03,
      })
    );

    const rawMouthLine = buildConformingFaceRibbon(
      mouthRing,
      -0.25,
      0.25,
      0.0007 * h,
      0.0011 * h,
      0.0010 * h,
      6,
      () => 0.0001 * h,
      (t) => Math.pow(Math.sin(t * Math.PI), 0.5)
    );
    parts.push(
      paintAndDispose(rawMouthLine, lipLineCol, {
        bottomShade: 0.90,
        topShade: 0.95,
        aoStrength: 0.02,
      })
    );
  }

  // Sculpted left & right ears (close-set thin helix crescents angled slightly back)
  const earSegs = Math.max(6, Math.floor(segs * 0.45));
  for (const side of [-1, 1] as const) {
    const earRings: LoftRing[] = [
      { y: -0.011 * h, radiusX: 0.0032 * h, radiusZ: 0.0048 * h },
      { y: -0.004 * h, radiusX: 0.0045 * h, radiusZ: 0.0078 * h, offsetZ: -0.001 * h },
      { y: 0.005 * h, radiusX: 0.0044 * h, radiusZ: 0.0082 * h, offsetZ: -0.0015 * h },
      { y: 0.012 * h, radiusX: 0.0032 * h, radiusZ: 0.0056 * h, offsetZ: -0.0005 * h },
    ];
    const rawEar = buildLoftedTube(earRings, earSegs, true, true);
    applyTransformInPlace(
      rawEar,
      side * (rx * 0.99),
      0.062 * h,
      -0.005 * h,
      0.08,
      -side * 0.24,
      side * 0.06
    );
    parts.push(
      paintAndDispose(rawEar, skinColor, {
        bottomShade: 0.88,
        topShade: 0.98,
        aoStrength: 0.08,
      })
    );
  }

  // Smooth anatomical neck flaring gently into trapezius (anchored below chinY so head tilt never gaps)
  if (includeNeck) {
    const neckGeom = buildSculptedNeck(h, skinColor, Math.max(8, Math.floor(segs * 0.65)));
    applyTransformInPlace(neckGeom, 0, -ANATOMY_CANON.neckLength * h, 0);
    parts.push(neckGeom);
  }

  return mergePaintedGeometries(parts, true);
}

/**
 * Builds the smooth anatomical torso core from pelvis -> waist -> ribcage/chest ->
 * natural downward-sloping trapezius-to-deltoid shoulders (ZERO football-pad bumps!).
 *
 * Local origin `(0, 0, 0)` sits at `ANATOMY_CANON.pelvisY` (`0.525 * H`), with rounded pelvis base
 * extending down to `-0.058 * H` (below `hipY = -0.047 * H`) and neck base at `+0.311 * H`.
 */
export function buildSculptedTorsoCore(
  height: number,
  build: BodyBuild,
  gender: GenderPresentation,
  skinColor: string,
  shirtColor: string,
  radialSegments = 18
): THREE.BufferGeometry {
  const h = height;
  const prof = getCombinedBodyProfile(build, gender);

  const pelW = ANATOMY_CANON.pelvisHalfWidth * h * prof.pelvisWidthScale;
  const pelD = ANATOMY_CANON.pelvisHalfDepth * h * prof.waistDepthScale;
  const waistW = ANATOMY_CANON.waistHalfWidth * h * prof.waistWidthScale;
  const waistD = ANATOMY_CANON.waistHalfDepth * h * prof.waistDepthScale;
  const chestW = ANATOMY_CANON.chestHalfWidth * h * prof.chestWidthScale;
  const chestD = ANATOMY_CANON.chestHalfDepth * h * prof.chestDepthScale;
  const shW = ANATOMY_CANON.shoulderHalfWidth * h * prof.shoulderWidthScale;
  const neckR = ANATOMY_CANON.neckRadius * h;

  // Natural gentle spinal S-curve offsets along Z (+Z is forward)
  const hunch = prof.posturePitch * 0.16 * h;

  const torsoRings: LoftRing[] = [
    // Rounded lower pelvis/seat base (sits slightly below hipY so sitting never opens a gap)
    {
      y: -0.058 * h,
      radiusX: pelW * 0.72,
      radiusZ: pelD * 0.74,
      offsetZ: -0.002 * h,
      backScale: 1.06,
    },
    // Hip pivot level (hipY = -0.047 * H)
    {
      y: TORSO_LOCAL_ANCHORS.hipY * h,
      radiusX: pelW * 0.97,
      radiusZ: pelD * 0.98,
      offsetZ: -0.002 * h,
      backScale: 1.12,
      frontScale: 0.96,
    },
    // Pelvis / iliac crest / beltline (pelvisY = 0)
    {
      y: 0.0,
      radiusX: pelW * 1.00,
      radiusZ: pelD * 0.96,
      offsetZ: 0.0,
      backScale: 1.08,
      frontScale: 0.98,
    },
    // Lower abdomen tapering smoothly into waist
    {
      y: 0.042 * h,
      radiusX: pelW * 0.45 + waistW * 0.55,
      radiusZ: pelD * 0.45 + waistD * 0.55,
      offsetZ: 0.002 * h,
      backScale: 1.00,
    },
    // Anatomical waist (waistY = +0.080 * H)
    {
      y: TORSO_LOCAL_ANCHORS.waistY * h,
      radiusX: waistW,
      radiusZ: waistD,
      offsetZ: 0.003 * h,
      frontScale: 1.02,
      backScale: 0.96,
    },
    // Lower ribcage expanding upward
    {
      y: 0.142 * h,
      radiusX: waistW * 0.32 + chestW * 0.68,
      radiusZ: waistD * 0.35 + chestD * 0.65,
      offsetZ: 0.003 * h + hunch * 0.3,
      frontScale: 1.05,
      backScale: 1.02,
    },
    // Mid-chest / pectoral & bust volume (chestY = +0.203 * H)
    {
      y: TORSO_LOCAL_ANCHORS.chestY * h,
      radiusX: chestW * 1.02,
      radiusZ: chestD * 1.04,
      offsetZ: 0.002 * h + hunch * 0.65,
      frontScale: 1.07,
      backScale: 1.04,
      twinBump: prof.bustContour * h,
      twinBumpAngle: 0.48,
      twinBumpPower: 5,
    },
    // Upper chest / underarm transition smoothly blending into deltoids
    {
      y: 0.252 * h,
      radiusX: shW * 0.98,
      radiusZ: chestD * 0.90,
      offsetZ: -0.002 * h + hunch * 0.88,
      superPower: 2.15,
      frontScale: 1.02,
      backScale: 1.04,
    },
    // Natural downward-sloping acromion shoulder line (sits smoothly below collar/clavicle)
    {
      y: 0.275 * h,
      radiusX: shW * 0.87,
      radiusZ: chestD * 0.72,
      offsetZ: -0.004 * h + hunch * 0.96,
      superPower: 2.08,
    },
    // Sloped trapezius curve rising gracefully toward neck
    {
      y: 0.294 * h,
      radiusX: shW * 0.54,
      radiusZ: neckR * 1.72,
      offsetZ: -0.003 * h + hunch,
    },
    // Upper trapezius / collar root
    {
      y: 0.305 * h,
      radiusX: neckR * 1.42,
      radiusZ: neckR * 1.26,
      offsetZ: -0.002 * h + hunch,
    },
    // Neck collar ring (neckBaseY = +0.311 * H)
    {
      y: TORSO_LOCAL_ANCHORS.neckBaseY * h,
      radiusX: neckR * 1.18,
      radiusZ: neckR * 1.12,
      offsetZ: -0.002 * h + hunch,
    },
  ];

  const parts: THREE.BufferGeometry[] = [];
  const rawTorso = buildLoftedTube(torsoRings, radialSegments, true, true);
  parts.push(
    paintAndDispose(rawTorso, shirtColor, {
      bottomShade: 0.87,
      topShade: 1.03,
      aoStrength: 0.06,
    })
  );

  // Low, flush rounded deltoid transition caps tucked smoothly underneath the trapezius slope
  // (NEVER poking above the clavicle/trapezius line!)
  const deltoidSegs = Math.max(8, Math.floor(radialSegments * 0.55));
  const armR = ANATOMY_CANON.upperArmRadius * h * prof.limbRadiusScale;
  for (const side of [-1, 1] as const) {
    const capRings: LoftRing[] = [
      { y: -armR * 0.95, radiusX: armR * 0.82, radiusZ: armR * 0.88 },
      { y: -armR * 0.25, radiusX: armR * 0.96, radiusZ: armR * 1.00 },
      { y: armR * 0.22, radiusX: armR * 0.78, radiusZ: armR * 0.80 },
      { y: armR * 0.44, radiusX: armR * 0.34, radiusZ: armR * 0.36 },
    ];
    const rawCap = buildLoftedTube(capRings, deltoidSegs, true, true);
    applyTransformInPlace(
      rawCap,
      side * (shW * 0.87),
      (TORSO_LOCAL_ANCHORS.shoulderY - 0.022) * h,
      -0.003 * h + hunch,
      0,
      0,
      -side * 0.28
    );
    parts.push(
      paintAndDispose(rawCap, shirtColor, {
        bottomShade: 0.90,
        topShade: 1.02,
        aoStrength: 0.04,
      })
    );
  }

  // Smooth upper clavicle / lower-neck skin core so open collars & V-necks look authentic
  const neckCoreRings: LoftRing[] = [
    { y: 0.296 * h, radiusX: neckR * 1.34, radiusZ: neckR * 1.22, offsetZ: -0.002 * h + hunch },
    { y: 0.312 * h, radiusX: neckR * 1.06, radiusZ: neckR * 1.02, offsetZ: -0.001 * h + hunch },
    { y: 0.328 * h, radiusX: neckR * 0.96, radiusZ: neckR * 0.96, offsetZ: hunch },
  ];
  const rawNeckCore = buildLoftedTube(neckCoreRings, Math.max(8, Math.floor(radialSegments * 0.6)), true, true);
  parts.push(
    paintAndDispose(rawNeckCore, skinColor, {
      bottomShade: 0.87,
      topShade: 0.98,
      aoStrength: 0.05,
    })
  );

  return mergePaintedGeometries(parts, true);
}

/**
 * Builds an anatomically contoured upper arm (low, sleek deltoid head -> bicep/tricep -> seamless elbow).
 * Local origin `(0, 0, 0)` sits at the shoulder pivot; extends downward along `-Y` to `-len`.
 *
 * - Top cap stays low & flush (`<= +0.20 * radius`, i.e., `<= +0.006 * H`) so it blends seamlessly
 *   under the downward trapezius slope with ZERO football-pad shoulder bumps.
 * - Bottom elbow boundary maintains matched radius (`0.84 * radius`) smoothly through `-len` with a
 *   slightly inset spherical joint cap tucked inside the forearm to eliminate horizontal elbow seams.
 */
export function buildSculptedUpperArm(
  len: number,
  radius: number,
  color: string,
  radialSegments = 12
): THREE.BufferGeometry {
  const elbowRX = radius * 0.84;
  const elbowRZ = radius * 0.87;

  const rings: LoftRing[] = [
    // Slightly inset spherical elbow cap tucked cleanly inside the forearm (prevents gaps on 120° flex)
    { y: -len - radius * 0.56, radiusX: elbowRX * 0.22, radiusZ: elbowRZ * 0.22 },
    { y: -len - radius * 0.38, radiusX: elbowRX * 0.68, radiusZ: elbowRZ * 0.68 },
    { y: -len - radius * 0.16, radiusX: elbowRX * 0.92, radiusZ: elbowRZ * 0.92 },
    // Continuous matched elbow boundary (zero inward pinch!)
    { y: -len, radiusX: elbowRX, radiusZ: elbowRZ },
    // Lower bicep smoothly tapering to elbow
    { y: -len * 0.78, radiusX: radius * 0.87, radiusZ: radius * 0.91 },
    // Mid-bicep / tricep anatomical fullness
    { y: -len * 0.46, radiusX: radius * 0.93, radiusZ: radius * 0.99, frontScale: 1.03, backScale: 1.01 },
    // Deltoid insertion
    { y: -len * 0.18, radiusX: radius * 0.96, radiusZ: radius * 1.00 },
    // Sleek low deltoid crown (NO football-pad bulge above trapezius!)
    { y: -len * 0.03, radiusX: radius * 0.89, radiusZ: radius * 0.93 },
    { y: radius * 0.08, radiusX: radius * 0.68, radiusZ: radius * 0.72 },
    { y: radius * 0.19, radiusX: radius * 0.28, radiusZ: radius * 0.30 },
  ];

  const raw = buildLoftedTube(rings, radialSegments, true, true);
  return paintAndDispose(raw, color, {
    bottomShade: 0.96, // exact match with forearm topShade (0.96) for zero elbow seam!
    topShade: 1.02,
    minY: -len,
    maxY: 0,
    aoStrength: 0.04,
  });
}

/**
 * Builds an anatomically contoured forearm (seamless elbow cap -> brachioradialis -> slim oval wrist)
 * with configurable sleeve coverage `cuffRatio` (0 = bare forearm, 0.45 = rolled sleeve, 0.90 = full cuff).
 * Local origin `(0, 0, 0)` sits at the elbow pivot; extends downward along `-Y` to `-len`.
 */
export function buildSculptedForearm(
  len: number,
  radius: number,
  skinColor: string,
  sleeveColor: string,
  cuffRatio = 0.90,
  radialSegments = 12
): THREE.BufferGeometry {
  const ratio = clamp(cuffRatio, 0, 1);
  const parts: THREE.BufferGeometry[] = [];
  // Matched elbow boundary (forearmRadius * 1.05 == upperArmRadius * 0.84)
  const elbowRX = radius * 1.05;
  const elbowRZ = radius * 1.08;

  if (ratio <= 0.04) {
    // Fully bare forearm
    const rings: LoftRing[] = [
      { y: -len, radiusX: radius * 0.62, radiusZ: radius * 0.78 },
      { y: -len * 0.72, radiusX: radius * 0.76, radiusZ: radius * 0.86 },
      { y: -len * 0.30, radiusX: radius * 0.98, radiusZ: radius * 1.04 },
      { y: -len * 0.10, radiusX: radius * 1.01, radiusZ: radius * 1.04 },
      { y: 0.0, radiusX: elbowRX * 0.96, radiusZ: elbowRZ * 0.96 },
      // Smooth inset spherical cap tucked cleanly inside upper arm
      { y: radius * 0.18, radiusX: elbowRX * 0.88, radiusZ: elbowRZ * 0.88 },
      { y: radius * 0.42, radiusX: elbowRX * 0.62, radiusZ: elbowRZ * 0.62 },
      { y: radius * 0.58, radiusX: elbowRX * 0.22, radiusZ: elbowRZ * 0.22 },
    ];
    const raw = buildLoftedTube(rings, radialSegments, true, true);
    parts.push(
      paintAndDispose(raw, skinColor, {
        bottomShade: 0.92,
        topShade: 0.96,
        minY: -len,
        maxY: 0,
        aoStrength: 0.04,
      })
    );
  } else {
    const cuffY = -len * ratio;
    const cuffRadiusScale = 1.0 - ratio * 0.24;

    // Sleeved upper section with continuous matched elbow boundary & crisp tailored cuff
    const sleeveRings: LoftRing[] = [
      { y: cuffY, radiusX: radius * (cuffRadiusScale + 0.06), radiusZ: radius * (cuffRadiusScale + 0.08) },
      { y: cuffY + len * 0.07, radiusX: radius * (cuffRadiusScale + 0.08), radiusZ: radius * (cuffRadiusScale + 0.10) },
      { y: -len * Math.min(ratio * 0.54, 0.44), radiusX: radius * 1.01, radiusZ: radius * 1.05 },
      { y: -len * 0.14, radiusX: elbowRX, radiusZ: elbowRZ },
      // Continuous matched elbow boundary at y = 0 (zero horizontal pinch!)
      { y: 0.0, radiusX: elbowRX, radiusZ: elbowRZ },
      // Smooth inset spherical cap tucked cleanly inside upper arm
      { y: radius * 0.18, radiusX: elbowRX * 0.90, radiusZ: elbowRZ * 0.90 },
      { y: radius * 0.42, radiusX: elbowRX * 0.64, radiusZ: elbowRZ * 0.64 },
      { y: radius * 0.60, radiusX: elbowRX * 0.22, radiusZ: elbowRZ * 0.22 },
    ];
    const rawSleeve = buildLoftedTube(sleeveRings, radialSegments, true, true);
    parts.push(
      paintAndDispose(rawSleeve, sleeveColor, {
        bottomShade: 0.89,
        topShade: 0.96, // exact match with upperArm bottomShade (0.96)!
        minY: cuffY,
        maxY: 0,
        aoStrength: 0.04,
      })
    );

    // Emerging bare wrist/lower-forearm in skinColor (tucked cleanly inside sleeve cuff)
    const wristTopY = Math.min(-len * Math.max(0, ratio - 0.10), -len * 0.05);
    const wristRings: LoftRing[] = [
      { y: -len, radiusX: radius * 0.60, radiusZ: radius * 0.76 },
      { y: -len * (0.55 + ratio * 0.40), radiusX: radius * 0.68, radiusZ: radius * 0.82 },
      { y: wristTopY, radiusX: radius * (cuffRadiusScale * 0.84), radiusZ: radius * (cuffRadiusScale * 0.90) },
    ];
    const rawWrist = buildLoftedTube(wristRings, radialSegments, true, true);
    parts.push(
      paintAndDispose(rawWrist, skinColor, {
        bottomShade: 0.92,
        topShade: 0.86, // subtle cuff occlusion shadow where wrist enters sleeve
        aoStrength: 0.05,
      })
    );
  }

  return mergePaintedGeometries(parts, true);
}

/**
 * Builds a sculpted miniature hand (trapezoidal palm + pose-driven articulated finger curl + angled thumb).
 * Local origin `(0, 0, 0)` sits at the wrist junction; extends downward along `-Y` to `-ANATOMY_CANON.handLen * height`.
 * `side`: `+1` = left hand (+X side, palm facing -X inward), `-1` = right hand (-X side, palm facing +X inward).
 *
 * For `'grip'` pose, curls proximal and distal finger segments into a natural closed-C fist around
 * briefcase/toolbox/handbag/suitcase handles instead of splaying straight fingers past the handle.
 */
export function buildSculptedHand(
  height: number,
  skinColor: string,
  pose: HandPose,
  side: 1 | -1 = 1
): THREE.BufferGeometry {
  const h = height;
  const handLen = ANATOMY_CANON.handLen * h; // ~0.077 * H
  const palmLen = handLen * 0.50;
  const inward = -side; // direction toward torso midline

  const parts: THREE.BufferGeometry[] = [];

  // 1. Trapezoidal palm loft (narrow wrist -> broader metacarpal knuckles, flattened along X)
  const palmRings: LoftRing[] = [
    { y: -palmLen, radiusX: 0.0080 * h, radiusZ: 0.0164 * h, superPower: 2.35 },
    { y: -palmLen * 0.55, radiusX: 0.0088 * h, radiusZ: 0.0158 * h, superPower: 2.25 },
    { y: -palmLen * 0.14, radiusX: 0.0092 * h, radiusZ: 0.0132 * h },
    { y: 0.004 * h, radiusX: 0.0090 * h, radiusZ: 0.0120 * h }, // wrist overlap
  ];
  const rawPalm = buildLoftedTube(palmRings, 10, true, true);
  parts.push(
    paintAndDispose(rawPalm, skinColor, {
      bottomShade: 0.90,
      topShade: 1.00,
      aoStrength: 0.06,
    })
  );

  // 2. Pose-driven articulated fingers
  if (pose === 'grip') {
    // Two-segment closed-C grip curl wrapping cleanly around a briefcase/toolbox/handbag/suitcase handle!
    const proxLen = handLen * 0.29;
    const distLen = handLen * 0.28;

    // Proximal phalanges: curving gently downward & inward (~38°)
    const proxRings: LoftRing[] = [
      { y: -proxLen, radiusX: 0.0072 * h, radiusZ: 0.0152 * h, superPower: 2.35 },
      { y: -proxLen * 0.50, radiusX: 0.0076 * h, radiusZ: 0.0158 * h, superPower: 2.35 },
      { y: 0.002 * h, radiusX: 0.0078 * h, radiusZ: 0.0160 * h, superPower: 2.35 },
    ];
    const rawProx = buildLoftedTube(proxRings, 10, true, true);
    const proxAngle = inward * 0.62;
    applyTransformInPlace(rawProx, 0, -palmLen * 0.94, 0, 0, 0, proxAngle);
    parts.push(
      paintAndDispose(rawProx, skinColor, {
        bottomShade: 0.88,
        topShade: 0.98,
        aoStrength: 0.07,
      })
    );

    // Distal phalanges: curled tightly inward & back toward palm (~122° total curl -> closed-C grip!)
    const knX = Math.sin(proxAngle) * proxLen;
    const knY = -palmLen * 0.94 - Math.cos(proxAngle) * proxLen;
    const distRings: LoftRing[] = [
      { y: -distLen, radiusX: 0.0056 * h, radiusZ: 0.0132 * h, superPower: 2.2 },
      { y: -distLen * 0.45, radiusX: 0.0066 * h, radiusZ: 0.0146 * h, superPower: 2.3 },
      { y: 0.002 * h, radiusX: 0.0070 * h, radiusZ: 0.0150 * h, superPower: 2.3 },
    ];
    const rawDist = buildLoftedTube(distRings, 10, true, true);
    applyTransformInPlace(rawDist, knX, knY + 0.0015 * h, 0, 0, 0, inward * 2.12);
    parts.push(
      paintAndDispose(rawDist, skinColor, {
        bottomShade: 0.82, // interior palm grip shadow
        topShade: 0.94,
        aoStrength: 0.08,
      })
    );
  } else {
    // Relaxed / phone / clipboard gently curved natural fingers
    const fingerLen = handLen * 0.50;
    let curlX = 0;
    let curlZ = inward * 0.30;
    if (pose === 'phone') {
      curlZ = inward * 0.82;
      curlX = -0.20;
    } else if (pose === 'clipboard') {
      curlZ = inward * 0.32;
      curlX = -0.16;
    }

    const fingerRings: LoftRing[] = [
      { y: -fingerLen, radiusX: 0.0046 * h, radiusZ: 0.0104 * h, superPower: 2.2, offsetX: inward * 0.0032 * h },
      { y: -fingerLen * 0.54, radiusX: 0.0068 * h, radiusZ: 0.0146 * h, superPower: 2.35, offsetX: inward * 0.0014 * h },
      { y: 0.002 * h, radiusX: 0.0078 * h, radiusZ: 0.0158 * h, superPower: 2.35 },
    ];
    const rawFingers = buildLoftedTube(fingerRings, 10, true, true);
    applyTransformInPlace(rawFingers, 0, -palmLen * 0.94, 0, curlX, 0, curlZ);
    parts.push(
      paintAndDispose(rawFingers, skinColor, {
        bottomShade: 0.88,
        topShade: 0.98,
        aoStrength: 0.07,
      })
    );
  }

  // 3. Sculpted angled thumb on anatomical front (+Z) radial edge
  const thumbLen = handLen * 0.42;
  const thumbRings: LoftRing[] = [
    { y: -thumbLen, radiusX: 0.0040 * h, radiusZ: 0.0044 * h },
    { y: -thumbLen * 0.48, radiusX: 0.0052 * h, radiusZ: 0.0058 * h },
    { y: 0.002 * h, radiusX: 0.0062 * h, radiusZ: 0.0068 * h },
  ];
  const rawThumb = buildLoftedTube(thumbRings, 8, true, true);

  let thumbRotX = -0.42;
  let thumbRotZ = inward * 0.32;
  let thumbPosX = inward * 0.0042 * h;
  let thumbPosY = -palmLen * 0.38;
  let thumbPosZ = 0.0122 * h;

  if (pose === 'grip') {
    // Thumb wraps snugly across the top/front of the gripped handle & curled fingers
    thumbRotX = -0.22;
    thumbRotZ = inward * 0.88;
    thumbPosX = inward * 0.0055 * h;
    thumbPosY = -palmLen * 0.54;
    thumbPosZ = 0.0108 * h;
  } else if (pose === 'phone') {
    thumbRotX = -0.56;
    thumbRotZ = inward * 0.58;
  } else if (pose === 'clipboard') {
    thumbRotX = -0.74;
    thumbRotZ = inward * 0.26;
  }

  applyTransformInPlace(
    rawThumb,
    thumbPosX,
    thumbPosY,
    thumbPosZ,
    thumbRotX,
    0,
    thumbRotZ
  );
  parts.push(
    paintAndDispose(rawThumb, skinColor, {
      bottomShade: 0.90,
      topShade: 1.02,
      aoStrength: 0.06,
    })
  );

  return mergePaintedGeometries(parts, true);
}

/**
 * Builds an anatomically contoured thigh (rounded hip overlap -> quadricep swell -> seamless knee).
 * Local origin `(0, 0, 0)` sits at the hip pivot; extends downward along `-Y` to `-len`.
 *
 * Maintains continuous matched knee boundary radius (`0.80 * r` X, `0.84 * r` Z) through `-len`
 * with a slightly inset spherical cap tucked below inside the shin to eliminate horizontal knee seams.
 */
export function buildSculptedThigh(
  len: number,
  radius: number,
  color: string,
  radialSegments = 14
): THREE.BufferGeometry {
  const kneeRX = radius * 0.80;
  const kneeRZ = radius * 0.84;

  const rings: LoftRing[] = [
    // Slightly inset spherical knee cap tucked cleanly inside shin (gap-free at 95° sitting flexion)
    { y: -len - radius * 0.54, radiusX: kneeRX * 0.22, radiusZ: kneeRZ * 0.22 },
    { y: -len - radius * 0.36, radiusX: kneeRX * 0.68, radiusZ: kneeRZ * 0.68 },
    { y: -len - radius * 0.14, radiusX: kneeRX * 0.92, radiusZ: kneeRZ * 0.92 },
    // Continuous matched knee boundary at -len (ZERO inward pinch!)
    { y: -len, radiusX: kneeRX, radiusZ: kneeRZ, frontScale: 1.03 },
    // Lower thigh smoothly flowing into knee
    { y: -len * 0.78, radiusX: radius * 0.86, radiusZ: radius * 0.91, frontScale: 1.04 },
    // Mid-thigh quadricep contour
    { y: -len * 0.46, radiusX: radius * 0.96, radiusZ: radius * 1.04, frontScale: 1.06, backScale: 1.02 },
    // Upper thigh fullness
    { y: -len * 0.14, radiusX: radius * 1.05, radiusZ: radius * 1.10, backScale: 1.08 },
    // Hip socket overlap dome above origin (keeps sitting poses 100% gap-free)
    { y: radius * 0.24, radiusX: radius * 0.92, radiusZ: radius * 0.96 },
    { y: radius * 0.46, radiusX: radius * 0.48, radiusZ: radius * 0.50 },
  ];

  const raw = buildLoftedTube(rings, radialSegments, true, true);
  return paintAndDispose(raw, color, {
    bottomShade: 0.95, // exact match with shin topShade (0.95) for zero knee seam!
    topShade: 1.00,
    minY: -len,
    maxY: 0,
    aoStrength: 0.04,
  });
}

/**
 * Builds an anatomically contoured shin & calf (seamless knee cap -> gastrocnemius calf -> slim ankle).
 * Local origin `(0, 0, 0)` sits at the knee pivot; extends downward along `-Y` to `-len` (ankleY).
 *
 * - `isBareShin = true`: realistic bare calf & slim ankle in `skinColor` (for skirts & long coats).
 * - `isBareShin = false`: tailored trouser drape in `trouserColor` with crisp trouser hem & emerging sock cuff,
 *   matched continuously at `y = 0` to `buildSculptedThigh` with ZERO horizontal knee seam!
 */
export function buildSculptedShin(
  len: number,
  radius: number,
  trouserColor: string,
  sockColor: string,
  skinColor: string,
  isBareShin: boolean,
  radialSegments = 14
): THREE.BufferGeometry {
  if (isBareShin) {
    const bareKneeRX = radius * 0.93;
    const bareKneeRZ = radius * 0.97;
    const bareRings: LoftRing[] = [
      // Slim ankle entering shoe collar
      { y: -len - radius * 0.18, radiusX: radius * 0.52, radiusZ: radius * 0.60, offsetZ: -0.001 },
      { y: -len * 0.94, radiusX: radius * 0.55, radiusZ: radius * 0.64 },
      // Achilles / lower calf taper
      { y: -len * 0.68, radiusX: radius * 0.68, radiusZ: radius * 0.78, backScale: 1.12 },
      // Gastrocnemius anatomical calf swell (projects gently backward -Z)
      { y: -len * 0.34, radiusX: radius * 0.92, radiusZ: radius * 1.04, backScale: 1.24, frontScale: 0.92 },
      // Upper shin below knee
      { y: -len * 0.12, radiusX: radius * 0.90, radiusZ: radius * 0.94, frontScale: 1.03 },
      // Continuous knee boundary
      { y: 0.0, radiusX: bareKneeRX, radiusZ: bareKneeRZ, frontScale: 1.03 },
      // Smooth inset spherical cap tucked cleanly inside thigh
      { y: radius * 0.18, radiusX: bareKneeRX * 0.88, radiusZ: bareKneeRZ * 0.88 },
      { y: radius * 0.42, radiusX: bareKneeRX * 0.62, radiusZ: bareKneeRZ * 0.62 },
      { y: radius * 0.58, radiusX: bareKneeRX * 0.22, radiusZ: bareKneeRZ * 0.22 },
    ];
    const rawBare = buildLoftedTube(bareRings, radialSegments, true, true);
    return paintAndDispose(rawBare, skinColor, {
      bottomShade: 0.90,
      topShade: 0.96,
      minY: -len,
      maxY: 0,
      aoStrength: 0.05,
    });
  }

  const parts: THREE.BufferGeometry[] = [];
  // Matched knee boundary (shinRadius * 1.09 == thighRadius * 0.80)
  const kneeRX = radius * 1.09;
  const kneeRZ = radius * 1.14;

  // Tailored trouser leg down to crisp hem just above ankle
  const hemY = -len * 0.92;
  const trouserRings: LoftRing[] = [
    // Crisp trouser hem opening (slightly flared drape)
    { y: hemY, radiusX: radius * 0.88, radiusZ: radius * 0.96, frontScale: 1.04 },
    { y: -len * 0.72, radiusX: radius * 0.91, radiusZ: radius * 0.98, backScale: 1.04 },
    // Subtle calf drape fullness
    { y: -len * 0.36, radiusX: radius * 1.03, radiusZ: radius * 1.09, backScale: 1.08 },
    // Upper shin smoothly matching knee width
    { y: -len * 0.12, radiusX: kneeRX * 0.98, radiusZ: kneeRZ * 0.98, frontScale: 1.03 },
    // Continuous matched knee boundary at y = 0 (ZERO horizontal puppet seam!)
    { y: 0.0, radiusX: kneeRX, radiusZ: kneeRZ, frontScale: 1.03 },
    // Smooth inset spherical cap tucked cleanly inside thigh
    { y: radius * 0.20, radiusX: kneeRX * 0.90, radiusZ: kneeRZ * 0.90 },
    { y: radius * 0.46, radiusX: kneeRX * 0.64, radiusZ: kneeRZ * 0.64 },
    { y: radius * 0.64, radiusX: kneeRX * 0.22, radiusZ: kneeRZ * 0.22 },
  ];
  const rawTrouser = buildLoftedTube(trouserRings, radialSegments, true, true);
  parts.push(
    paintAndDispose(rawTrouser, trouserColor, {
      bottomShade: 0.87, // subtle hem shadow
      topShade: 0.95, // exact match with thigh bottomShade (0.95)!
      minY: hemY,
      maxY: 0,
      aoStrength: 0.04,
    })
  );

  // Emerging sock / ankle cuff tucking seamlessly into shoe collar
  const sockRings: LoftRing[] = [
    { y: -len - radius * 0.24, radiusX: radius * 0.58, radiusZ: radius * 0.68 },
    { y: -len * 0.94, radiusX: radius * 0.62, radiusZ: radius * 0.72 },
    { y: -len * 0.80, radiusX: radius * 0.68, radiusZ: radius * 0.76 },
  ];
  const rawSock = buildLoftedTube(sockRings, Math.max(8, Math.floor(radialSegments * 0.7)), true, true);
  parts.push(
    paintAndDispose(rawSock, sockColor, {
      bottomShade: 0.90,
      topShade: 0.78, // occluded under trouser hem
      aoStrength: 0.05,
    })
  );

  return mergePaintedGeometries(parts, true);
}

/**
 * Builds realistic sculpted miniature footwear with contoured heel counter, recessed arch sole,
 * sculpted vamp/tongue, and almond-tapered toe box.
 *
 * Strict ground-contact invariant: flat sole sits strictly at local `y = 0.000`,
 * ankle entry sits at `(0, ANATOMY_CANON.ankleY * height, 0)`.
 */
export function buildSculptedShoe(
  height: number,
  shoeColor: string,
  style: ShoeStyle
): THREE.BufferGeometry {
  const h = height;
  const footW = ANATOMY_CANON.footWidth * 0.5 * h; // half-width ~0.023 * H
  const heelZ = -0.036 * h;
  const archZ = 0.010 * h;
  const ballZ = 0.056 * h;
  const toeZ = style === 'heel' ? 0.094 * h : 0.098 * h;

  const isBoot = style === 'boot';
  const isHeel = style === 'heel';
  const isLoafer = style === 'loafer';

  const soleThick = isBoot ? 0.012 * h : isHeel ? 0.006 * h : 0.009 * h;
  const heelHeight = isHeel ? 0.024 * h : isBoot ? 0.016 * h : 0.012 * h;
  const collarTopY = isBoot ? 0.072 * h : isLoafer ? 0.036 * h : isHeel ? 0.044 * h : 0.046 * h;

  const baseColor = new THREE.Color(shoeColor);
  const soleColor = baseColor.clone().multiplyScalar(0.58);

  const parts: THREE.BufferGeometry[] = [];

  // 1. Sculpted heel block (flat base strictly at y = 0.0)
  const heelBlockRings: LoftRing[] = [
    {
      y: 0.0,
      radiusX: isHeel ? footW * 0.52 : footW * 0.84,
      radiusZ: isHeel ? 0.011 * h : 0.021 * h,
      offsetZ: isHeel ? heelZ + 0.012 * h : heelZ + 0.020 * h,
      backTaperX: 0.24,
      superPower: 2.3,
    },
    {
      y: heelHeight,
      radiusX: isHeel ? footW * 0.64 : footW * 0.88,
      radiusZ: isHeel ? 0.015 * h : 0.023 * h,
      offsetZ: isHeel ? heelZ + 0.014 * h : heelZ + 0.021 * h,
      backTaperX: 0.20,
      superPower: 2.3,
    },
  ];
  const rawHeel = buildLoftedTube(heelBlockRings, 10, true, true);
  parts.push(paintAndDispose(rawHeel, soleColor, { bottomShade: 0.78, topShade: 0.94, aoStrength: 0.05 }));

  // 2. Sculpted forefoot outsole (flat base strictly at y = 0.0, leaving a true recessed midfoot arch!)
  const foreSoleRings: LoftRing[] = [
    {
      y: 0.0,
      radiusX: footW * (isHeel ? 0.88 : 0.98),
      radiusZ: (toeZ - archZ) * 0.49,
      offsetZ: (archZ + toeZ) * 0.5,
      frontTaperX: isHeel ? 0.48 : 0.34,
      backTaperX: 0.26,
      superPower: 2.2,
    },
    {
      y: soleThick,
      radiusX: footW * (isHeel ? 0.92 : 1.02),
      radiusZ: (toeZ - archZ) * 0.51,
      offsetZ: (archZ + toeZ) * 0.5,
      frontTaperX: isHeel ? 0.46 : 0.32,
      backTaperX: 0.22,
      superPower: 2.2,
    },
  ];
  const rawForeSole = buildLoftedTube(foreSoleRings, 12, true, true);
  parts.push(paintAndDispose(rawForeSole, soleColor, { bottomShade: 0.78, topShade: 0.95, aoStrength: 0.05 }));

  // 3. Recessed arch shank connecting heel to forefoot above ground (y >= soleThick * 0.55)
  const shankY = isHeel ? heelHeight * 0.65 : soleThick * 0.62;
  const shankRings: LoftRing[] = [
    {
      y: shankY,
      radiusX: footW * 0.64,
      radiusZ: 0.024 * h,
      offsetZ: archZ - 0.004 * h,
    },
    {
      y: shankY + soleThick * 0.75,
      radiusX: footW * 0.76,
      radiusZ: 0.028 * h,
      offsetZ: archZ - 0.002 * h,
    },
  ];
  const rawShank = buildLoftedTube(shankRings, 10, true, true);
  parts.push(paintAndDispose(rawShank, soleColor, { bottomShade: 0.74, topShade: 0.90, aoStrength: 0.06 }));

  // 4. Sculpted upper vamp & almond toe box (horizontal loft rotated onto +Z axis)
  const vampBaseY = soleThick * 0.85;
  const vampRings: LoftRing[] = [
    // Heel counter rear apex
    {
      y: heelZ,
      radiusX: footW * 0.56,
      radiusZ: (collarTopY - heelHeight) * 0.42,
      offsetZ: -(heelHeight + (collarTopY - heelHeight) * 0.46),
    },
    // Heel counter & ankle cup
    {
      y: heelZ + 0.022 * h,
      radiusX: footW * 0.90,
      radiusZ: (collarTopY - heelHeight) * 0.54,
      offsetZ: -(heelHeight + (collarTopY - heelHeight) * 0.48),
      superPower: 2.25,
    },
    // Instep / tongue arch
    {
      y: archZ + 0.010 * h,
      radiusX: footW * 0.92,
      radiusZ: (isHeel ? 0.015 : 0.019) * h,
      offsetZ: -(vampBaseY + (isHeel ? 0.016 : 0.020) * h),
      superPower: 2.2,
    },
    // Forefoot ball of foot
    {
      y: ballZ,
      radiusX: footW * (isHeel ? 0.92 : 1.00),
      radiusZ: (isBoot ? 0.016 : 0.0135) * h,
      offsetZ: -(vampBaseY + (isBoot ? 0.015 : 0.0125) * h),
      superPower: 2.25,
    },
    // Tapered toe dome
    {
      y: toeZ - 0.014 * h,
      radiusX: footW * (isHeel ? 0.62 : 0.76),
      radiusZ: (isBoot ? 0.012 : 0.0095) * h,
      offsetZ: -(vampBaseY + (isBoot ? 0.011 : 0.0088) * h),
    },
    // Almond toe tip
    {
      y: toeZ,
      radiusX: footW * (isHeel ? 0.24 : 0.36),
      radiusZ: 0.0055 * h,
      offsetZ: -(vampBaseY + 0.0058 * h),
    },
  ];
  const rawVamp = buildLoftedTube(vampRings, 12, true, true);
  applyTransformInPlace(rawVamp, 0, 0, 0, Math.PI * 0.5, 0, 0);

  // Clamp any sub-millimeter rounding strictly to >= soleThick * 0.25 so sole stays flat at y = 0
  const vampPos = rawVamp.getAttribute('position');
  const vampFloor = soleThick * 0.25;
  for (let i = 0; i < vampPos.count; i++) {
    if (vampPos.getY(i) < vampFloor) {
      vampPos.setY(i, vampFloor);
    }
  }
  vampPos.needsUpdate = true;
  rawVamp.computeVertexNormals();

  parts.push(
    paintAndDispose(rawVamp, shoeColor, {
      bottomShade: 0.84, // crisp welt shadow along sole seam
      topShade: 1.06,
      aoStrength: 0.07,
    })
  );

  // 5. Ankle collar / boot shaft (wraps cleanly around ankle entry at x = 0, z = 0)
  const shaftRings: LoftRing[] = [
    {
      y: Math.max(heelHeight, soleThick + 0.004 * h),
      radiusX: footW * 0.86,
      radiusZ: 0.025 * h,
      offsetZ: -0.006 * h,
    },
    {
      y: collarTopY,
      radiusX: footW * (isBoot ? 0.84 : 0.74),
      radiusZ: (isBoot ? 0.024 : 0.021) * h,
      offsetZ: -0.004 * h,
      tiltX: isBoot ? 0.06 : 0.22, // natural sloped shoe collar opening
    },
  ];
  const rawShaft = buildLoftedTube(shaftRings, 10, true, true);
  parts.push(
    paintAndDispose(rawShaft, shoeColor, {
      bottomShade: 0.88,
      topShade: 1.02,
      aoStrength: 0.06,
    })
  );

  // 6. Subtle loafer penny-saddle accent strap
  if (isLoafer) {
    const strapRings: LoftRing[] = [
      { y: soleThick + 0.005 * h, radiusX: footW * 0.95, radiusZ: 0.008 * h, offsetZ: archZ + 0.022 * h },
      { y: soleThick + 0.024 * h, radiusX: footW * 0.84, radiusZ: 0.007 * h, offsetZ: archZ + 0.018 * h },
    ];
    const rawStrap = buildLoftedTube(strapRings, 8, true, true);
    parts.push(paintAndDispose(rawStrap, soleColor, { bottomShade: 0.88, topShade: 1.0, aoStrength: 0.05 }));
  }

  return mergePaintedGeometries(parts, true);
}

/**
 * Builds clean, lean anatomical low-poly sculpted BufferGeometry templates (normalized to H = 1.0)
 * for LOD 2 `InstancedCrowdRenderer` (NO primitive boxes, NO raw cylinders!).
 *
 * Template local coordinate origins (multiply by citizen height `h`):
 * - `head`: centered at `headCenterY` (chin at `-0.065`, crown at `+0.065`, integrated neck stub to `-0.095`)
 * - `hair`: centered at `headCenterY` (sculpted hair cap hugging cranium cleanly)
 * - `torso`: centered at `0.650 * H` (pelvis at `-0.172`, waist at `-0.045`, chest at `+0.078`, sloped shoulders at `+0.150`, collar at `+0.186`)
 * - `arm`: origin at shoulder pivot `y = 0`, extending down to `-0.392` (low deltoid -> forearm -> hand)
 * - `leg`: origin at hip pivot `y = 0`, extending down to `-0.478` (thigh -> contoured calf -> sculpted shoe flat at `-0.478`)
 */
export function buildSculptedLod2Templates(): SculptedLod2Templates {
  // 1. Sculpted oval head + chin + subtle nose + integrated neck stub
  const headRings: LoftRing[] = [
    { y: -0.096, radiusX: 0.026, radiusZ: 0.025, offsetZ: -0.002 },
    { y: -0.068, radiusX: 0.022, radiusZ: 0.023, offsetZ: 0.000 },
    { y: -0.058, radiusX: 0.028, radiusZ: 0.036, offsetZ: 0.008, frontTaperX: 0.34 },
    { y: -0.024, radiusX: 0.040, radiusZ: 0.047, offsetZ: 0.002, frontRidge: 0.006, frontRidgePower: 10 },
    { y: 0.004, radiusX: 0.043, radiusZ: 0.052, offsetZ: -0.003, backScale: 1.08 },
    { y: 0.036, radiusX: 0.040, radiusZ: 0.049, offsetZ: -0.005, backScale: 1.08 },
    { y: 0.056, radiusX: 0.026, radiusZ: 0.032, offsetZ: -0.005 },
    { y: 0.065, radiusX: 0.006, radiusZ: 0.007, offsetZ: -0.004 },
  ];
  const head = buildLoftedTube(headRings, 10, true, true);

  // 2. Sculpted hair cap hugging upper/rear cranium
  const hairRings: LoftRing[] = [
    { y: -0.022, radiusX: 0.044, radiusZ: 0.044, offsetZ: -0.015, frontScale: 0.38, backScale: 1.16 },
    { y: 0.012, radiusX: 0.047, radiusZ: 0.053, offsetZ: -0.007, frontScale: 0.86, backScale: 1.14 },
    { y: 0.044, radiusX: 0.044, radiusZ: 0.052, offsetZ: -0.005, backScale: 1.08 },
    { y: 0.064, radiusX: 0.028, radiusZ: 0.034, offsetZ: -0.004 },
    { y: 0.072, radiusX: 0.007, radiusZ: 0.008, offsetZ: -0.004 },
  ];
  const hair = buildLoftedTube(hairRings, 10, true, true);

  // 3. Sculpted coat/jacket torso with waist taper & natural downward-sloping trapezius (origin ~0.650 * H)
  const torsoRings: LoftRing[] = [
    { y: -0.175, radiusX: 0.098, radiusZ: 0.064, backScale: 1.06 },
    { y: -0.110, radiusX: 0.094, radiusZ: 0.061, backScale: 1.05 },
    { y: -0.045, radiusX: 0.084, radiusZ: 0.056 },
    { y: 0.065, radiusX: 0.104, radiusZ: 0.068, frontScale: 1.05, backScale: 1.04 },
    { y: 0.125, radiusX: 0.108, radiusZ: 0.062, superPower: 2.15 },
    { y: 0.154, radiusX: 0.084, radiusZ: 0.048, offsetZ: -0.003 },
    { y: 0.176, radiusX: 0.046, radiusZ: 0.038, offsetZ: -0.002 },
    { y: 0.186, radiusX: 0.032, radiusZ: 0.032, offsetZ: -0.002 },
  ];
  const torso = buildLoftedTube(torsoRings, 12, true, true);

  // 4. Sculpted tapered arm with sleek low deltoid, gentle elbow bend, and tapered hand (origin at shoulder)
  const armRings: LoftRing[] = [
    { y: -0.392, radiusX: 0.012, radiusZ: 0.017, offsetZ: 0.022 },
    { y: -0.330, radiusX: 0.016, radiusZ: 0.019, offsetZ: 0.018 },
    { y: -0.187, radiusX: 0.022, radiusZ: 0.023, offsetZ: 0.004 },
    { y: -0.075, radiusX: 0.025, radiusZ: 0.027, offsetZ: 0.000 },
    { y: -0.014, radiusX: 0.025, radiusZ: 0.026, offsetZ: 0.000 },
    { y: 0.006, radiusX: 0.015, radiusZ: 0.016, offsetZ: 0.000 },
  ];
  const arm = buildLoftedTube(armRings, 8, true, true);

  // 5. Sculpted tapered leg + calf contour + forward-projecting shoe sole strictly at y = -0.478
  const legRings: LoftRing[] = [
    // Flat shoe sole at -ANATOMY_CANON.hipY (-0.478) so placing hip at 0.478 * h kisses y = 0!
    { y: -ANATOMY_CANON.hipY, radiusX: 0.023, radiusZ: 0.056, offsetZ: 0.026, frontTaperX: 0.34, backTaperX: 0.22 },
    { y: -0.448, radiusX: 0.024, radiusZ: 0.052, offsetZ: 0.022, frontTaperX: 0.32 },
    { y: -0.428, radiusX: 0.023, radiusZ: 0.027, offsetZ: 0.002 },
    { y: -0.335, radiusX: 0.030, radiusZ: 0.034, offsetZ: -0.002, backScale: 1.14 },
    { y: -0.210, radiusX: 0.034, radiusZ: 0.036, offsetZ: 0.002 },
    { y: -0.090, radiusX: 0.041, radiusZ: 0.045, offsetZ: 0.001, frontScale: 1.05 },
    { y: 0.000, radiusX: 0.043, radiusZ: 0.047, offsetZ: 0.000 },
    { y: 0.018, radiusX: 0.028, radiusZ: 0.030, offsetZ: 0.000 },
  ];
  const leg = buildLoftedTube(legRings, 8, true, true);

  return { head, hair, torso, arm, leg };
}
