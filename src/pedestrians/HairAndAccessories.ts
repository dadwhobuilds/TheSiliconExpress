import * as THREE from 'three';
import {
  ANATOMY_CANON,
  DEFAULT_FACE_MORPH,
  type CharacterAppearance,
  type FaceMorphParams,
  type HairStyle,
  type HandPose,
  type PropHand,
} from './CharacterTypes';
import {
  mergePaintedGeometries,
  paintGeometryVertexColors,
  type CharacterMaterialSet,
  type ShadeGradientOptions,
} from './CharacterMaterials';
import {
  buildLoftedTube,
  getCombinedBodyProfile,
  type LoftRing,
} from './AnatomySculptor';
import type { WardrobeParts } from './WardrobeBuilder';

/**
 * Attachment specification returned for a character's primary prop.
 */
export interface AccessoryAttachment {
  readonly target: 'leftElbow' | 'rightElbow' | 'torso' | 'rollingSuitcase' | 'none';
  readonly propHand: PropHand;
  readonly handPoseLeft: HandPose;
  readonly handPoseRight: HandPose;
  readonly parts: WardrobeParts;
}

/**
 * Constructed rolling suitcase sub-rig with independently rotatable ground wheels.
 */
export interface RollingSuitcaseRig {
  readonly group: THREE.Group;
  readonly wheelL: THREE.Object3D;
  readonly wheelR: THREE.Object3D;
}

interface HairLoftRing {
  readonly y: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly offsetX?: number;
  readonly offsetZ?: number;
  /** Front (+Z) scale factor: <1 retreats hairline cleanly behind forehead/face */
  readonly frontScale?: number;
  readonly backScale?: number;
  /** Extra recession across the front face arc (cos(theta) > 0) */
  readonly faceCutout?: number;
  /** Subtle hair strand relief amplitude */
  readonly strandAmp?: number;
  /** Number of sculpted strand ridges around circumference */
  readonly strandFreq?: number;
  /** Optional part groove angle in radians from +Z (+ = character-left, - = right) */
  readonly partAngle?: number;
  /** Depth of sculpted part groove */
  readonly partDepth?: number;
  /** Tilt around X axis */
  readonly tiltX?: number;
}

const TMP_MAT = new THREE.Matrix4();
const TMP_POS = new THREE.Vector3();
const TMP_QUAT = new THREE.Quaternion();
const TMP_EULER = new THREE.Euler();
const TMP_SCALE = new THREE.Vector3();

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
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

/**
 * Rotates an array of BufferGeometries around a specific pivot point `(px, py, pz)` by `(rotX, rotY, rotZ)`.
 * Used to counter-tilt hanging briefcases, toolboxes, and handbags cleanly vertical around the hand grip!
 */
function rotateGeometriesAroundPivot(
  geoms: readonly THREE.BufferGeometry[],
  px: number,
  py: number,
  pz: number,
  rotX: number,
  rotY: number,
  rotZ: number
): void {
  const m1 = new THREE.Matrix4().makeTranslation(-px, -py, -pz);
  const m2 = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rotX, rotY, rotZ));
  const m3 = new THREE.Matrix4().makeTranslation(px, py, pz);
  const combined = m3.multiply(m2).multiply(m1);
  for (const g of geoms) {
    g.applyMatrix4(combined);
  }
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

function buildExtruded(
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
    curveSegments: 8,
  });
  raw.translate(0, 0, -depth * 0.5);
  return paintAndDispose(raw, hexColor, shadeGrad);
}

/**
 * Evaluates a hair-shell cross-section vertex with strand relief ridges, part grooves,
 * and facial cutout recession so hair wraps organically around the sculpted cranium
 * without ever resembling a spherical cap, floating shelf, or occluding facial features.
 */
function sampleHairRingPoint(
  ring: HairLoftRing,
  theta: number,
  out: [number, number, number]
): number {
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);

  let x = sinT * ring.radiusX;
  let z = cosT * ring.radiusZ;

  if (z > 0 && ring.frontScale !== undefined) {
    z *= ring.frontScale;
  } else if (z < 0 && ring.backScale !== undefined) {
    z *= ring.backScale;
  }

  if (cosT > 0 && ring.faceCutout && ring.faceCutout > 0) {
    const cut = Math.pow(cosT, 1.65) * ring.faceCutout;
    z -= cut;
    x *= clamp(1.0 - cosT * 0.08, 0.85, 1.0);
  }

  let ridgeSignal = 0;

  if (ring.strandAmp && ring.strandAmp > 0) {
    const freq = ring.strandFreq ?? 11;
    ridgeSignal =
      0.65 * Math.sin(theta * freq + ring.y * 18.0) +
      0.35 * Math.cos(theta * (freq + 5) - 0.6);
    const dr = ring.strandAmp * ridgeSignal;
    x += sinT * dr;
    z += cosT * dr;
  }

  if (ring.partAngle !== undefined && ring.partDepth && ring.partDepth > 0) {
    let diff = theta - ring.partAngle;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const u = diff / 0.24;
    if (Math.abs(u) < 2.2) {
      const groove = Math.exp(-u * u * 2.4);
      x -= sinT * ring.partDepth * groove;
      z -= cosT * ring.partDepth * groove;
      ridgeSignal -= groove * 1.4;
    }
  }

  let y = ring.y;
  if (ring.tiltX !== undefined && ring.tiltX !== 0) {
    y -= z * Math.sin(ring.tiltX);
  }

  out[0] = x + (ring.offsetX ?? 0);
  out[1] = y;
  out[2] = z + (ring.offsetZ ?? 0);
  return ridgeSignal;
}

/**
 * Builds a seam-welded sculpted hair volume with baked strand-groove AO shading.
 */
function buildHairShell(
  rings: readonly HairLoftRing[],
  hairColor: string | THREE.Color,
  radialSegments = 18,
  capBottom = true,
  capTop = true
): THREE.BufferGeometry {
  const segs = Math.max(8, Math.floor(radialSegments));
  const ordered = rings[rings.length - 1].y >= rings[0].y ? rings : [...rings].reverse();
  const ringCount = ordered.length;
  const cols = segs + 1;

  const positions: number[] = [];
  const uvs: number[] = [];
  const strandSignals: number[] = [];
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
      const sig = sampleHairRingPoint(ring, theta, pt);
      positions.push(pt[0], pt[1], pt[2]);
      uvs.push(u, v);
      strandSignals.push(sig);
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

  const sideCount = ringCount * cols;

  const addCap = (ring: HairLoftRing, isTop: boolean): void => {
    if (Math.max(ring.radiusX, ring.radiusZ) < 1e-5) return;
    const centerIdx = positions.length / 3;
    positions.push(ring.offsetX ?? 0, ring.y, ring.offsetZ ?? 0);
    uvs.push(0.5, 0.5);
    strandSignals.push(isTop ? 0.15 : -0.9);

    const start = positions.length / 3;
    for (let s = 0; s <= segs; s++) {
      const theta = (s / segs) * Math.PI * 2;
      sampleHairRingPoint(ring, theta, pt);
      positions.push(pt[0], pt[1], pt[2]);
      uvs.push(0.5 + Math.sin(theta) * 0.5, 0.5 + Math.cos(theta) * 0.5);
      strandSignals.push(isTop ? 0.1 : -0.7);
    }
    for (let s = 0; s < segs; s++) {
      const p0 = start + s;
      const p1 = start + s + 1;
      if (isTop) indices.push(centerIdx, p0, p1);
      else indices.push(centerIdx, p1, p0);
    }
  };

  if (capBottom) addCap(ordered[0], false);
  if (capTop) addCap(ordered[ringCount - 1], true);

  const indexed = new THREE.BufferGeometry();
  indexed.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  indexed.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  indexed.setAttribute('strandSignal', new THREE.Float32BufferAttribute(strandSignals, 1));
  indexed.setIndex(indices);
  indexed.computeVertexNormals();

  const norm = indexed.getAttribute('normal');
  for (let r = 0; r < ringCount; r++) {
    const i0 = r * cols;
    const i1 = r * cols + segs;
    if (i1 < sideCount) {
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
  const sigAttr = nonIndexed.getAttribute('strandSignal');
  const count = posAttr.count;
  const base = hairColor instanceof THREE.Color ? hairColor.clone() : new THREE.Color(hairColor);

  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const y = posAttr.getY(i);
    const ny = normAttr.getY(i);
    const sig = sigAttr.getX(i);

    const tY = clamp((y - minY) / spanY, 0, 1);
    const grad = 0.80 + 0.28 * tY;
    const hemi = 1.0 + ny * 0.08;
    const strandAO = 1.0 + clamp(sig, -1.6, 1.2) * 0.08;
    const shade = clamp(grad * hemi * strandAO, 0.22, 1.32);

    colors[i * 3] = clamp(base.r * shade, 0, 1);
    colors[i * 3 + 1] = clamp(base.g * shade, 0, 1);
    colors[i * 3 + 2] = clamp(base.b * shade, 0, 1);
  }

  nonIndexed.deleteAttribute('strandSignal');
  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return nonIndexed;
}

/**
 * Builds a sleek, forehead-conforming sculpted fringe / swept bang crescent that curves gently
 * DOWN and BACK onto the forehead & temples (NEVER sticking straight forward like a stiff visor!).
 */
function buildCurvedForeheadFringe(
  h: number,
  rx: number,
  rz: number,
  hairColor: string,
  sweepDir: 1 | -1,
  lowYRatio: number,
  highYRatio: number,
  thickness = 0.0055
): THREE.BufferGeometry {
  const rows = 5;
  const cols = 10;
  const stride = cols + 1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Arc spanning from temple to temple across forehead (-1.12..+1.12 rad from +Z)
  const arcSpan = 1.12;
  const pushLayer = (radBoost: number): number => {
    const base = positions.length / 3;
    for (let r = 0; r <= rows; r++) {
      const v = r / rows; // 0 = lower fringe edge near brow, 1 = upper hairline merging into crown
      // Skull dome narrows smoothly as v rises toward upper forehead
      const domeScale = 1.02 - 0.14 * Math.pow(v, 1.4);
      const zCenter = (-0.005 - 0.001 * v) * h;

      for (let c = 0; c <= cols; c++) {
        const u = c / cols;
        const angle = (u * 2 - 1) * arcSpan; // 0 = midline +Z
        // Subtle natural diagonal sweep slant along fringe edge
        const sweepDrop = (1 - v) * Math.sin(angle * sweepDir) * 0.0045 * h;
        // Soft taper at outer temple ends so bangs tuck cleanly into side hair!
        const endTaper = Math.cos(angle * 0.85);
        const y = (lowYRatio + (highYRatio - lowYRatio) * v) * h + sweepDrop + (1 - endTaper) * 0.003 * h;

        const rX = rx * domeScale + radBoost * endTaper;
        const rZ = rz * (domeScale * 0.99) + radBoost * endTaper;
        const x = Math.sin(angle) * rX;
        const z = zCenter + Math.cos(angle) * rZ;

        positions.push(x, y, z);
        uvs.push(u, v);
      }
    }
    return base;
  };

  const outerBase = pushLayer(thickness * h);
  const innerBase = pushLayer(-0.0015 * h);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = outerBase + r * stride + c;
      const b = a + 1;
      const d = outerBase + (r + 1) * stride + c;
      const e = d + 1;
      indices.push(a, b, e, a, e, d);
    }
  }
  // Bottom visible fringe lip closing outer -> inner cleanly onto forehead!
  for (let c = 0; c < cols; c++) {
    const o0 = outerBase + c;
    const o1 = outerBase + c + 1;
    const i0 = innerBase + c;
    const i1 = innerBase + c + 1;
    indices.push(o0, i0, i1, o0, i1, o1);
  }
  // Top edge tucking cleanly into hair crown
  for (let c = 0; c < cols; c++) {
    const o0 = outerBase + rows * stride + c;
    const o1 = outerBase + rows * stride + c + 1;
    const i0 = innerBase + rows * stride + c;
    const i1 = innerBase + rows * stride + c + 1;
    indices.push(o1, i1, i0, o1, i0, o0);
  }

  const raw = new THREE.BufferGeometry();
  raw.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  raw.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  raw.setIndex(indices);
  raw.computeVertexNormals();
  return paintAndDispose(raw, hairColor, {
    bottomShade: 0.84,
    topShade: 1.08,
    aoStrength: 0.07,
  });
}

/**
 * Subtle tapered sideburn contour hugging tightly flush inside the temples (never sticking out!).
 */
function appendFlushSideburns(
  fabric: THREE.BufferGeometry[],
  h: number,
  rx: number,
  hairColor: string
): void {
  for (const side of [-1, 1] as const) {
    const rings: LoftRing[] = [
      { y: -0.015 * h, radiusX: 0.0018 * h, radiusZ: 0.0038 * h },
      { y: -0.003 * h, radiusX: 0.0028 * h, radiusZ: 0.0068 * h },
      { y: 0.012 * h, radiusX: 0.0034 * h, radiusZ: 0.0085 * h },
    ];
    const raw = buildLoftedTube(rings, 6, true, true);
    applyTransformInPlace(raw, side * (rx * 0.91), 0.074 * h, 0.007 * h, 0.06, 0, -side * 0.05);
    fabric.push(paintAndDispose(raw, hairColor, { bottomShade: 0.84, topShade: 1.02 }));
  }
}

/**
 * Builds sculpted 3D hair & headgear geometry for all 10 required styles.
 * Local origin `(0, 0, 0)` matches `buildSculptedHead` (`chinY = 0.870 * H`; crown apex at `+0.130 * H`).
 */
export function buildHairGeometry(
  height: number,
  style: HairStyle,
  hairColor: string,
  faceMorph: FaceMorphParams = DEFAULT_FACE_MORPH,
  simplified = false
): WardrobeParts {
  const fabric: THREE.BufferGeometry[] = [];
  const satin: THREE.BufferGeometry[] = [];

  const h = height;
  const aspect = clamp(faceMorph.headAspect, 0.90, 1.10);
  const rx = ANATOMY_CANON.headWidth * 0.5 * h * aspect;
  const rz = (ANATOMY_CANON.headDepth * 0.5 * h) / Math.sqrt(aspect);
  const segs = simplified ? 12 : 18;

  switch (style) {
    // 1. SHORT PARTED (smooth inward-tapered nape hugging skull + curved forehead sweep, zero rear shelf!)
    case 'short_parted': {
      const rings: HairLoftRing[] = [
        { y: 0.034 * h, radiusX: rx * 0.78, radiusZ: rz * 0.80, offsetZ: -0.002 * h, frontScale: 0.22, backScale: 1.00, faceCutout: 0.018 * h },
        { y: 0.052 * h, radiusX: rx * 0.96, radiusZ: rz * 0.98, offsetZ: -0.004 * h, frontScale: 0.34, backScale: 1.08, faceCutout: 0.020 * h, strandAmp: 0.0012 * h, strandFreq: 12 },
        { y: 0.074 * h, radiusX: rx * 1.04, radiusZ: rz * 1.06, offsetZ: -0.005 * h, frontScale: 0.56, backScale: 1.14, faceCutout: 0.016 * h, strandAmp: 0.0015 * h, strandFreq: 12 },
        { y: 0.094 * h, radiusX: rx * 1.07, radiusZ: rz * 1.09, offsetZ: -0.005 * h, frontScale: 0.88, backScale: 1.14, faceCutout: 0.008 * h, strandAmp: 0.0017 * h, strandFreq: 12, partAngle: 0.58, partDepth: 0.0030 * h },
        { y: 0.112 * h, radiusX: rx * 1.04, radiusZ: rz * 1.07, offsetZ: -0.005 * h, frontScale: 1.00, backScale: 1.12, strandAmp: 0.0018 * h, strandFreq: 11, partAngle: 0.54, partDepth: 0.0034 * h },
        { y: 0.126 * h, radiusX: rx * 0.84, radiusZ: rz * 0.88, offsetZ: -0.004 * h, strandAmp: 0.0014 * h, strandFreq: 10, partAngle: 0.50, partDepth: 0.0026 * h },
        { y: 0.136 * h, radiusX: rx * 0.44, radiusZ: rz * 0.48, offsetZ: -0.004 * h },
        { y: 0.140 * h, radiusX: rx * 0.10, radiusZ: rz * 0.11, offsetZ: -0.004 * h },
      ];
      fabric.push(buildHairShell(rings, hairColor, segs, true, true));
      if (!simplified) {
        fabric.push(buildCurvedForeheadFringe(h, rx, rz, hairColor, 1, 0.095, 0.120, 0.0052));
        appendFlushSideburns(fabric, h, rx, hairColor);
      }
      break;
    }

    // 2. SIDE PART (structured executive side-part with smooth nape taper & forehead-hugging sweep)
    case 'side_part': {
      const rings: HairLoftRing[] = [
        { y: 0.034 * h, radiusX: rx * 0.78, radiusZ: rz * 0.80, offsetZ: -0.002 * h, frontScale: 0.22, backScale: 1.00, faceCutout: 0.018 * h },
        { y: 0.054 * h, radiusX: rx * 0.96, radiusZ: rz * 0.98, offsetZ: -0.004 * h, frontScale: 0.36, backScale: 1.08, faceCutout: 0.018 * h, strandAmp: 0.0012 * h, strandFreq: 13 },
        { y: 0.076 * h, radiusX: rx * 1.04, radiusZ: rz * 1.06, offsetZ: -0.005 * h, frontScale: 0.58, backScale: 1.14, faceCutout: 0.015 * h, strandAmp: 0.0015 * h, strandFreq: 13 },
        { y: 0.095 * h, radiusX: rx * 1.08, radiusZ: rz * 1.10, offsetZ: -0.005 * h, offsetX: 0.0015 * h, frontScale: 0.90, backScale: 1.14, faceCutout: 0.006 * h, strandAmp: 0.0018 * h, strandFreq: 13, partAngle: -0.62, partDepth: 0.0042 * h },
        { y: 0.114 * h, radiusX: rx * 1.05, radiusZ: rz * 1.08, offsetZ: -0.004 * h, offsetX: 0.0020 * h, frontScale: 1.02, backScale: 1.12, strandAmp: 0.0020 * h, strandFreq: 12, partAngle: -0.58, partDepth: 0.0044 * h },
        { y: 0.128 * h, radiusX: rx * 0.86, radiusZ: rz * 0.90, offsetZ: -0.004 * h, offsetX: 0.0015 * h, partAngle: -0.52, partDepth: 0.0028 * h },
        { y: 0.139 * h, radiusX: rx * 0.44, radiusZ: rz * 0.48, offsetZ: -0.004 * h },
        { y: 0.143 * h, radiusX: rx * 0.10, radiusZ: rz * 0.11, offsetZ: -0.004 * h },
      ];
      fabric.push(buildHairShell(rings, hairColor, segs, true, true));
      if (!simplified) {
        fabric.push(buildCurvedForeheadFringe(h, rx, rz, hairColor, -1, 0.096, 0.122, 0.0060));
        appendFlushSideburns(fabric, h, rx, hairColor);
      }
      break;
    }

    // 3. TEXTURED SHORT (layered casual crop with smooth nape & natural forehead micro-fringe)
    case 'textured_short': {
      const rings: HairLoftRing[] = [
        { y: 0.034 * h, radiusX: rx * 0.78, radiusZ: rz * 0.80, offsetZ: -0.002 * h, frontScale: 0.22, backScale: 1.00, faceCutout: 0.018 * h },
        { y: 0.054 * h, radiusX: rx * 0.97, radiusZ: rz * 0.99, offsetZ: -0.004 * h, frontScale: 0.36, backScale: 1.09, faceCutout: 0.018 * h, strandAmp: 0.0018 * h, strandFreq: 10 },
        { y: 0.076 * h, radiusX: rx * 1.06, radiusZ: rz * 1.08, offsetZ: -0.005 * h, frontScale: 0.60, backScale: 1.15, faceCutout: 0.014 * h, strandAmp: 0.0024 * h, strandFreq: 9 },
        { y: 0.095 * h, radiusX: rx * 1.11, radiusZ: rz * 1.13, offsetZ: -0.004 * h, frontScale: 0.94, backScale: 1.16, faceCutout: 0.005 * h, strandAmp: 0.0028 * h, strandFreq: 9 },
        { y: 0.115 * h, radiusX: rx * 1.09, radiusZ: rz * 1.12, offsetZ: -0.004 * h, frontScale: 1.04, backScale: 1.14, strandAmp: 0.0028 * h, strandFreq: 9 },
        { y: 0.130 * h, radiusX: rx * 0.90, radiusZ: rz * 0.94, offsetZ: -0.003 * h, strandAmp: 0.0022 * h, strandFreq: 8 },
        { y: 0.141 * h, radiusX: rx * 0.48, radiusZ: rz * 0.52, offsetZ: -0.003 * h },
        { y: 0.145 * h, radiusX: rx * 0.12, radiusZ: rz * 0.12, offsetZ: -0.003 * h },
      ];
      fabric.push(buildHairShell(rings, hairColor, segs, true, true));
      if (!simplified) {
        fabric.push(buildCurvedForeheadFringe(h, rx, rz, hairColor, 1, 0.092, 0.118, 0.0058));
        appendFlushSideburns(fabric, h, rx, hairColor);
      }
      break;
    }

    // 4. RECEDING (dignified high forehead + flush occipital/temple wrap, ZERO sticking-out ear-wings!)
    case 'receding': {
      const rings: HairLoftRing[] = [
        { y: 0.034 * h, radiusX: rx * 0.78, radiusZ: rz * 0.80, offsetZ: -0.002 * h, frontScale: 0.20, backScale: 1.00, faceCutout: 0.022 * h },
        { y: 0.054 * h, radiusX: rx * 0.96, radiusZ: rz * 0.97, offsetZ: -0.005 * h, frontScale: 0.28, backScale: 1.08, faceCutout: 0.024 * h, strandAmp: 0.0012 * h, strandFreq: 12 },
        { y: 0.074 * h, radiusX: rx * 1.03, radiusZ: rz * 1.04, offsetZ: -0.008 * h, frontScale: 0.26, backScale: 1.13, faceCutout: 0.028 * h, strandAmp: 0.0014 * h, strandFreq: 12 },
        { y: 0.092 * h, radiusX: rx * 1.01, radiusZ: rz * 1.02, offsetZ: -0.012 * h, frontScale: 0.20, backScale: 1.13, faceCutout: 0.030 * h, strandAmp: 0.0013 * h, strandFreq: 12 },
        { y: 0.106 * h, radiusX: rx * 0.86, radiusZ: rz * 0.88, offsetZ: -0.016 * h, frontScale: 0.18, backScale: 1.10, faceCutout: 0.026 * h },
        { y: 0.118 * h, radiusX: rx * 0.48, radiusZ: rz * 0.50, offsetZ: -0.020 * h, frontScale: 0.35, backScale: 1.04 },
      ];
      fabric.push(buildHairShell(rings, hairColor, segs, true, true));
      break;
    }

    // 5. SHAVED (tight matte buzz-cut contour hugging cranium cleanly)
    case 'shaved': {
      const buzzColor = shadeHex(hairColor, 1.12);
      const rings: HairLoftRing[] = [
        { y: 0.042 * h, radiusX: rx * 0.86, radiusZ: rz * 0.87, offsetZ: -0.003 * h, frontScale: 0.26, backScale: 1.02, faceCutout: 0.020 * h },
        { y: 0.070 * h, radiusX: rx * 1.01, radiusZ: rz * 1.03, offsetZ: -0.005 * h, frontScale: 0.52, backScale: 1.11, faceCutout: 0.018 * h },
        { y: 0.095 * h, radiusX: rx * 1.02, radiusZ: rz * 1.05, offsetZ: -0.005 * h, frontScale: 0.90, backScale: 1.13, faceCutout: 0.006 * h },
        { y: 0.112 * h, radiusX: rx * 0.93, radiusZ: rz * 0.98, offsetZ: -0.005 * h, backScale: 1.10 },
        { y: 0.124 * h, radiusX: rx * 0.68, radiusZ: rz * 0.74, offsetZ: -0.005 * h },
        { y: 0.132 * h, radiusX: rx * 0.22, radiusZ: rz * 0.25, offsetZ: -0.004 * h },
      ];
      fabric.push(buildHairShell(rings, buzzColor, segs, true, true));
      break;
    }

    // 6. SHOULDER LENGTH (layered flowing hair draping cleanly over nape & upper shoulders)
    case 'shoulder_length': {
      const rings: HairLoftRing[] = [
        { y: -0.030 * h, radiusX: rx * 1.16, radiusZ: rz * 0.90, offsetZ: -0.022 * h, frontScale: 0.18, backScale: 1.22, faceCutout: 0.024 * h, strandAmp: 0.0026 * h, strandFreq: 11 },
        { y: -0.004 * h, radiusX: rx * 1.22, radiusZ: rz * 1.02, offsetZ: -0.017 * h, frontScale: 0.26, backScale: 1.22, faceCutout: 0.026 * h, strandAmp: 0.0028 * h, strandFreq: 12 },
        { y: 0.028 * h, radiusX: rx * 1.20, radiusZ: rz * 1.10, offsetZ: -0.012 * h, frontScale: 0.34, backScale: 1.20, faceCutout: 0.026 * h, strandAmp: 0.0024 * h, strandFreq: 12 },
        { y: 0.062 * h, radiusX: rx * 1.16, radiusZ: rz * 1.14, offsetZ: -0.009 * h, frontScale: 0.44, backScale: 1.18, faceCutout: 0.022 * h, strandAmp: 0.0020 * h, strandFreq: 12 },
        { y: 0.092 * h, radiusX: rx * 1.12, radiusZ: rz * 1.14, offsetZ: -0.006 * h, frontScale: 0.88, backScale: 1.16, faceCutout: 0.007 * h, strandAmp: 0.0018 * h, strandFreq: 12, partAngle: 0.25, partDepth: 0.0036 * h },
        { y: 0.114 * h, radiusX: rx * 1.07, radiusZ: rz * 1.11, offsetZ: -0.005 * h, strandAmp: 0.0016 * h, strandFreq: 11, partAngle: 0.22, partDepth: 0.0038 * h },
        { y: 0.130 * h, radiusX: rx * 0.85, radiusZ: rz * 0.89, offsetZ: -0.004 * h, partAngle: 0.20, partDepth: 0.0026 * h },
        { y: 0.139 * h, radiusX: rx * 0.38, radiusZ: rz * 0.42, offsetZ: -0.004 * h },
      ];
      fabric.push(buildHairShell(rings, hairColor, segs, true, true));

      if (!simplified) {
        for (const side of [-1, 1] as const) {
          const lockRings: LoftRing[] = [
            { y: -0.022 * h, radiusX: 0.0055 * h, radiusZ: 0.0085 * h, offsetZ: -0.006 * h },
            { y: 0.018 * h, radiusX: 0.010 * h, radiusZ: 0.015 * h, offsetZ: -0.002 * h },
            { y: 0.062 * h, radiusX: 0.011 * h, radiusZ: 0.017 * h, offsetZ: 0.002 * h },
            { y: 0.096 * h, radiusX: 0.008 * h, radiusZ: 0.013 * h, offsetZ: 0.004 * h },
          ];
          const rawLock = buildLoftedTube(lockRings, 8, true, true);
          applyTransformInPlace(rawLock, side * (rx * 1.02), 0, 0.005 * h, 0, 0, -side * 0.05);
          fabric.push(paintAndDispose(rawLock, hairColor, { bottomShade: 0.82, topShade: 1.05, aoStrength: 0.07 }));
        }
        fabric.push(buildCurvedForeheadFringe(h, rx, rz, hairColor, 1, 0.092, 0.116, 0.0048));
      }
      break;
    }

    // 7. TIED BACK (sleek pulled-back crown + smooth nape taper + sculpted low occipital chignon!)
    case 'tied_back': {
      const rings: HairLoftRing[] = [
        { y: 0.034 * h, radiusX: rx * 0.78, radiusZ: rz * 0.80, offsetZ: -0.002 * h, frontScale: 0.22, backScale: 1.00, faceCutout: 0.018 * h },
        { y: 0.054 * h, radiusX: rx * 0.96, radiusZ: rz * 0.98, offsetZ: -0.004 * h, frontScale: 0.36, backScale: 1.09, faceCutout: 0.020 * h, strandAmp: 0.0010 * h, strandFreq: 14 },
        { y: 0.076 * h, radiusX: rx * 1.04, radiusZ: rz * 1.06, offsetZ: -0.005 * h, frontScale: 0.56, backScale: 1.15, faceCutout: 0.016 * h, strandAmp: 0.0012 * h, strandFreq: 14 },
        { y: 0.095 * h, radiusX: rx * 1.06, radiusZ: rz * 1.08, offsetZ: -0.005 * h, frontScale: 0.86, backScale: 1.15, faceCutout: 0.008 * h, strandAmp: 0.0012 * h, strandFreq: 14 },
        { y: 0.112 * h, radiusX: rx * 1.03, radiusZ: rz * 1.07, offsetZ: -0.005 * h, strandAmp: 0.0012 * h, strandFreq: 14 },
        { y: 0.127 * h, radiusX: rx * 0.83, radiusZ: rz * 0.87, offsetZ: -0.004 * h },
        { y: 0.137 * h, radiusX: rx * 0.36, radiusZ: rz * 0.40, offsetZ: -0.004 * h },
      ];
      fabric.push(buildHairShell(rings, hairColor, segs, true, true));

      const bunRings: HairLoftRing[] = [
        { y: -0.020 * h, radiusX: 0.015 * h, radiusZ: 0.014 * h },
        { y: -0.008 * h, radiusX: 0.027 * h, radiusZ: 0.024 * h, strandAmp: 0.0020 * h, strandFreq: 7 },
        { y: 0.008 * h, radiusX: 0.026 * h, radiusZ: 0.023 * h, strandAmp: 0.0020 * h, strandFreq: 7 },
        { y: 0.020 * h, radiusX: 0.014 * h, radiusZ: 0.012 * h },
      ];
      const bun = buildHairShell(bunRings, shadeHex(hairColor, 0.94), simplified ? 8 : 12, true, true);
      applyTransformInPlace(bun, 0, 0.064 * h, -(rz * 1.15 + 0.012 * h), 0.24, 0, 0);
      fabric.push(bun);

      if (!simplified) {
        const tieRings: LoftRing[] = [
          { y: -0.004 * h, radiusX: 0.018 * h, radiusZ: 0.018 * h },
          { y: 0.004 * h, radiusX: 0.018 * h, radiusZ: 0.018 * h },
        ];
        const rawTie = buildLoftedTube(tieRings, 10, true, true);
        applyTransformInPlace(rawTie, 0, 0.065 * h, -(rz * 1.06 + 0.004 * h), Math.PI * 0.5 + 0.2, 0, 0);
        satin.push(paintAndDispose(rawTie, '#2a2220', { bottomShade: 0.84, topShade: 1.05 }));
      }
      break;
    }

    // 8. BOB (chin-length curved volume + sleek forehead-hugging curved bangs, ZERO stiff visor!)
    case 'bob': {
      const rings: HairLoftRing[] = [
        { y: 0.012 * h, radiusX: rx * 1.10, radiusZ: rz * 1.02, offsetZ: -0.013 * h, frontScale: 0.28, backScale: 1.18, faceCutout: 0.025 * h, strandAmp: 0.0020 * h, strandFreq: 12 },
        { y: 0.036 * h, radiusX: rx * 1.21, radiusZ: rz * 1.14, offsetZ: -0.011 * h, frontScale: 0.36, backScale: 1.22, faceCutout: 0.026 * h, strandAmp: 0.0020 * h, strandFreq: 12 },
        { y: 0.068 * h, radiusX: rx * 1.18, radiusZ: rz * 1.16, offsetZ: -0.008 * h, frontScale: 0.46, backScale: 1.20, faceCutout: 0.022 * h, strandAmp: 0.0018 * h, strandFreq: 12 },
        { y: 0.095 * h, radiusX: rx * 1.14, radiusZ: rz * 1.14, offsetZ: -0.005 * h, frontScale: 0.92, backScale: 1.16, faceCutout: 0.005 * h, strandAmp: 0.0016 * h, strandFreq: 12, partAngle: -0.35, partDepth: 0.0030 * h },
        { y: 0.115 * h, radiusX: rx * 1.08, radiusZ: rz * 1.11, offsetZ: -0.005 * h, strandAmp: 0.0014 * h, strandFreq: 11 },
        { y: 0.130 * h, radiusX: rx * 0.85, radiusZ: rz * 0.89, offsetZ: -0.004 * h },
        { y: 0.139 * h, radiusX: rx * 0.38, radiusZ: rz * 0.42, offsetZ: -0.004 * h },
      ];
      fabric.push(buildHairShell(rings, hairColor, segs, true, true));
      if (!simplified) {
        // Curved sleek forehead-hugging bangs sloping softly down onto the upper brow
        fabric.push(buildCurvedForeheadFringe(h, rx, rz, hairColor, -1, 0.088, 0.114, 0.0050));
      }
      break;
    }

    // 9. HELMET HAIR (smooth nape hair peeking cleanly beneath yellow brimmed safety helmet)
    case 'helmet_hair': {
      const underHairRings: HairLoftRing[] = [
        { y: 0.034 * h, radiusX: rx * 0.78, radiusZ: rz * 0.80, offsetZ: -0.002 * h, frontScale: 0.22, backScale: 1.00, faceCutout: 0.018 * h },
        { y: 0.056 * h, radiusX: rx * 0.96, radiusZ: rz * 0.98, offsetZ: -0.004 * h, frontScale: 0.36, backScale: 1.08, faceCutout: 0.020 * h },
        { y: 0.084 * h, radiusX: rx * 1.02, radiusZ: rz * 1.04, offsetZ: -0.006 * h, frontScale: 0.68, backScale: 1.12, faceCutout: 0.012 * h },
      ];
      fabric.push(buildHairShell(underHairRings, hairColor, Math.max(10, segs - 2), true, true));

      const helmetYellow = '#deb327';
      const domeRings: LoftRing[] = [
        { y: 0.084 * h, radiusX: rx * 1.24, radiusZ: rz * 1.22, offsetZ: -0.004 * h, frontScale: 1.04, backScale: 1.10 },
        { y: 0.100 * h, radiusX: rx * 1.22, radiusZ: rz * 1.20, offsetZ: -0.004 * h, frontScale: 1.02, backScale: 1.08 },
        { y: 0.120 * h, radiusX: rx * 1.10, radiusZ: rz * 1.10, offsetZ: -0.004 * h },
        { y: 0.136 * h, radiusX: rx * 0.84, radiusZ: rz * 0.86, offsetZ: -0.004 * h },
        { y: 0.146 * h, radiusX: rx * 0.46, radiusZ: rz * 0.48, offsetZ: -0.004 * h },
        { y: 0.150 * h, radiusX: rx * 0.12, radiusZ: rz * 0.14, offsetZ: -0.004 * h },
      ];
      const rawDome = buildLoftedTube(domeRings, segs, true, true);
      satin.push(
        paintAndDispose(rawDome, helmetYellow, {
          bottomShade: 0.84,
          topShade: 1.08,
          aoStrength: 0.07,
        })
      );

      const brimRings: LoftRing[] = [
        { y: 0.080 * h, radiusX: rx * 1.32, radiusZ: rz * 1.34, offsetZ: 0.005 * h, frontScale: 1.28, backScale: 1.06, frontTaperX: 0.18 },
        { y: 0.089 * h, radiusX: rx * 1.28, radiusZ: rz * 1.28, offsetZ: 0.003 * h, frontScale: 1.22, backScale: 1.05, frontTaperX: 0.16 },
      ];
      const rawBrim = buildLoftedTube(brimRings, segs, true, true);
      satin.push(
        paintAndDispose(rawBrim, shadeHex(helmetYellow, 0.94), {
          bottomShade: 0.78,
          topShade: 1.06,
          aoStrength: 0.06,
        })
      );

      const ribShape = new THREE.Shape();
      ribShape.moveTo(-rz * 1.02, 0.092 * h);
      ribShape.quadraticCurveTo(-rz * 0.88, 0.152 * h, 0, 0.157 * h);
      ribShape.quadraticCurveTo(rz * 0.86, 0.150 * h, rz * 0.96, 0.095 * h);
      ribShape.lineTo(rz * 0.78, 0.095 * h);
      ribShape.quadraticCurveTo(0, 0.142 * h, -rz * 0.82, 0.092 * h);
      ribShape.closePath();
      const rib = buildExtruded(ribShape, 0.016 * h, 0.0022 * h, shadeHex(helmetYellow, 1.06), {
        bottomShade: 0.90,
        topShade: 1.10,
      });
      applyTransformInPlace(rib, 0, 0, -0.003 * h, 0, Math.PI * 0.5, 0);
      satin.push(rib);

      if (!simplified) {
        const bandRings: LoftRing[] = [
          { y: 0.076 * h, radiusX: rx * 1.14, radiusZ: rz * 1.12, offsetZ: -0.004 * h },
          { y: 0.084 * h, radiusX: rx * 1.18, radiusZ: rz * 1.16, offsetZ: -0.004 * h },
        ];
        const rawBand = buildLoftedTube(bandRings, 12, false, false);
        fabric.push(paintAndDispose(rawBand, '#25282e', { bottomShade: 0.84, topShade: 0.96 }));
      }
      break;
    }

    // 10. SUPERVISOR CAP (smooth nape hair under peaked dark-navy railway cap with red band, brass emblem & curved cord!)
    case 'supervisor_cap': {
      const underHairRings: HairLoftRing[] = [
        { y: 0.034 * h, radiusX: rx * 0.78, radiusZ: rz * 0.80, offsetZ: -0.002 * h, frontScale: 0.22, backScale: 1.00, faceCutout: 0.018 * h },
        { y: 0.056 * h, radiusX: rx * 0.96, radiusZ: rz * 0.98, offsetZ: -0.004 * h, frontScale: 0.36, backScale: 1.08, faceCutout: 0.020 * h },
        { y: 0.086 * h, radiusX: rx * 1.02, radiusZ: rz * 1.04, offsetZ: -0.006 * h, frontScale: 0.72, backScale: 1.12, faceCutout: 0.010 * h },
      ];
      fabric.push(buildHairShell(underHairRings, hairColor, Math.max(10, segs - 2), true, true));

      const capNavy = '#1b2638';
      const capRed = '#8d242c';

      const capBandRings: LoftRing[] = [
        { y: 0.086 * h, radiusX: rx * 1.12, radiusZ: rz * 1.12, offsetZ: -0.004 * h },
        { y: 0.106 * h, radiusX: rx * 1.14, radiusZ: rz * 1.14, offsetZ: -0.004 * h },
      ];
      const rawCapBand = buildLoftedTube(capBandRings, segs, true, true);
      fabric.push(paintAndDispose(rawCapBand, capRed, { bottomShade: 0.82, topShade: 1.04 }));

      const crownRings: LoftRing[] = [
        { y: 0.105 * h, radiusX: rx * 1.14, radiusZ: rz * 1.15, offsetZ: -0.004 * h },
        { y: 0.128 * h, radiusX: rx * 1.32, radiusZ: rz * 1.32, offsetZ: -0.002 * h, frontScale: 1.08, tiltX: -0.10 },
        { y: 0.144 * h, radiusX: rx * 1.30, radiusZ: rz * 1.30, offsetZ: -0.002 * h, frontScale: 1.08, tiltX: -0.10 },
        { y: 0.149 * h, radiusX: rx * 1.04, radiusZ: rz * 1.04, offsetZ: -0.003 * h, tiltX: -0.08 },
      ];
      const rawCrown = buildLoftedTube(crownRings, segs, true, true);
      fabric.push(paintAndDispose(rawCrown, capNavy, { bottomShade: 0.84, topShade: 1.08, aoStrength: 0.07 }));

      const visorShape = new THREE.Shape();
      visorShape.moveTo(-rx * 1.04, 0);
      visorShape.quadraticCurveTo(0, rz * 0.96, rx * 1.04, 0);
      visorShape.quadraticCurveTo(0, rz * 0.18, -rx * 1.04, 0);
      visorShape.closePath();
      const visor = buildExtruded(visorShape, 0.006 * h, 0.0014 * h, '#14161a', {
        bottomShade: 0.72,
        topShade: 1.14,
      });
      applyTransformInPlace(visor, 0, 0.088 * h, rz * 0.82, Math.PI * 0.5 + 0.22, 0, 0);
      satin.push(visor);

      const badge = new THREE.CylinderGeometry(0.0085 * h, 0.0085 * h, 0.005 * h, 8);
      applyTransformInPlace(badge, 0, 0.118 * h, rz * 1.24, Math.PI * 0.5, 0, 0);
      satin.push(paintAndDispose(badge, '#c8a64c', { bottomShade: 0.88, topShade: 1.16 }));

      // Curved brass braid cord hugging the exact front rim of the cap band (zero sticking-out corners!)
      if (!simplified) {
        const cordRings: LoftRing[] = [
          { y: 0.088 * h, radiusX: rx * 1.145, radiusZ: rz * 1.145, offsetZ: -0.003 * h },
          { y: 0.092 * h, radiusX: rx * 1.155, radiusZ: rz * 1.155, offsetZ: -0.003 * h },
        ];
        const rawCord = buildLoftedTube(cordRings, segs, false, false);
        satin.push(paintAndDispose(rawCord, '#c2a04a', { bottomShade: 0.86, topShade: 1.12 }));
      }
      break;
    }
  }

  return { fabric, satin };
}

/**
 * Builds a slim sculpted wristwatch (leather/steel strap + metallic dial bezel)
 * anchored cleanly around the left bare wrist inside `leftElbow` bone space.
 */
export function buildWristwatchGeometry(
  height: number,
  side: 1 | -1 = 1
): WardrobeParts {
  const h = height;
  const wristY = -(ANATOMY_CANON.lowerArmLen - 0.011) * h;
  const r = ANATOMY_CANON.forearmRadius * h * 0.72;

  const strapRings: LoftRing[] = [
    { y: wristY - 0.0065 * h, radiusX: r * 0.96, radiusZ: r * 1.12 },
    { y: wristY + 0.0065 * h, radiusX: r * 0.96, radiusZ: r * 1.12 },
  ];
  const rawStrap = buildLoftedTube(strapRings, 10, true, true);
  const strap = paintAndDispose(rawStrap, '#2b2019', { bottomShade: 0.84, topShade: 1.04 });

  const bezel = new THREE.CylinderGeometry(0.0082 * h, 0.0086 * h, 0.0055 * h, 10);
  applyTransformInPlace(bezel, side * (r * 0.98), wristY, 0, 0, 0, Math.PI * 0.5);
  const paintedBezel = paintAndDispose(bezel, '#b5bcc4', { bottomShade: 0.86, topShade: 1.14 });

  const dial = new THREE.CylinderGeometry(0.0064 * h, 0.0064 * h, 0.0018 * h, 10);
  applyTransformInPlace(dial, side * (r * 1.14), wristY, 0, 0, 0, Math.PI * 0.5);
  const paintedDial = paintAndDispose(dial, '#ebe7de', { bottomShade: 0.94, topShade: 1.06 });

  return {
    fabric: [],
    satin: [strap, paintedBezel, paintedDial],
  };
}

/**
 * Builds an independently articulated wheeled rolling suitcase sub-rig with dual rotating bottom wheels
 * strictly touching `y = 0.000` and a twin-rail telescoping handle whose top grip sits strictly at
 * `y = 0.436 * h`, `z = -0.010 * h` to match `@animation-living`'s exact gripping right palm!
 */
export function buildRollingSuitcaseRig(
  height: number,
  propColor: string,
  materials: CharacterMaterialSet,
  ownedGeometries: THREE.BufferGeometry[]
): RollingSuitcaseRig {
  const h = height;
  const group = new THREE.Group();
  group.name = 'HeroRollingSuitcase';

  const wheelR = 0.017 * h;
  const wheelW = 0.014 * h;
  const bodyW = 0.118 * h;
  const bodyH = 0.225 * h;
  const bodyD = 0.072 * h;
  const bodyBottomY = wheelR * 1.45;
  const bodyCenterY = bodyBottomY + bodyH * 0.5;

  const satinParts: THREE.BufferGeometry[] = [];
  const fabricParts: THREE.BufferGeometry[] = [];

  // 1. Beveled hardshell/leather suitcase body
  const shellShape = new THREE.Shape();
  const hw = bodyW * 0.44;
  const hh = bodyH * 0.45;
  const r = 0.012 * h;
  shellShape.moveTo(-hw + r, -hh);
  shellShape.lineTo(hw - r, -hh);
  shellShape.quadraticCurveTo(hw, -hh, hw, -hh + r);
  shellShape.lineTo(hw, hh - r);
  shellShape.quadraticCurveTo(hw, hh, hw - r, hh);
  shellShape.lineTo(-hw + r, hh);
  shellShape.quadraticCurveTo(-hw, hh, -hw, hh - r);
  shellShape.lineTo(-hw, -hh + r);
  shellShape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  const body = buildExtruded(shellShape, bodyD * 0.84, 0.006 * h, propColor, {
    bottomShade: 0.80,
    topShade: 1.08,
    aoStrength: 0.07,
  });
  applyTransformInPlace(body, 0, bodyCenterY, 0);
  satinParts.push(body);

  for (const ry of [-0.052 * h, 0, 0.052 * h]) {
    const rib = new THREE.BoxGeometry(bodyW * 0.84, 0.008 * h, bodyD * 1.04);
    applyTransformInPlace(rib, 0, bodyCenterY + ry, 0);
    satinParts.push(paintAndDispose(rib, shadeHex(propColor, 0.88), { bottomShade: 0.84, topShade: 1.08 }));
  }

  const zip = new THREE.BoxGeometry(bodyW * 0.99, bodyH * 0.99, 0.007 * h);
  applyTransformInPlace(zip, 0, bodyCenterY, 0);
  fabricParts.push(paintAndDispose(zip, '#23262c', { bottomShade: 0.80, topShade: 0.98 }));

  const grab = new THREE.BoxGeometry(0.044 * h, 0.011 * h, 0.014 * h);
  applyTransformInPlace(grab, 0, bodyBottomY + bodyH + 0.007 * h, 0);
  fabricParts.push(paintAndDispose(grab, '#262422', { bottomShade: 0.84, topShade: 1.04 }));

  // 2. Telescoping twin-rail metallic handle reaching strictly to `y = 0.436 * h` (coordinated right palm grip!)
  const handleTopY = 0.436 * h;
  const railLen = handleTopY - (bodyBottomY + bodyH * 0.85);
  const railCenterY = bodyBottomY + bodyH * 0.85 + railLen * 0.5;
  for (const side of [-1, 1] as const) {
    const rail = new THREE.CylinderGeometry(0.0042 * h, 0.0048 * h, railLen, 6);
    applyTransformInPlace(rail, side * 0.024 * h, railCenterY, -0.010 * h);
    satinParts.push(paintAndDispose(rail, '#b8c0ca', { bottomShade: 0.85, topShade: 1.12 }));
  }

  // Ergonomic cross-grip bar wrapped directly by right hand fingers
  const gripBar = new THREE.CylinderGeometry(0.0072 * h, 0.0072 * h, 0.064 * h, 8);
  applyTransformInPlace(gripBar, 0, handleTopY, -0.010 * h, 0, 0, Math.PI * 0.5);
  fabricParts.push(paintAndDispose(gripBar, '#23252a', { bottomShade: 0.82, topShade: 1.04 }));

  for (const side of [-1, 1] as const) {
    const housing = new THREE.BoxGeometry(0.022 * h, 0.022 * h, 0.028 * h);
    applyTransformInPlace(housing, side * (bodyW * 0.36), wheelR * 1.25, -bodyD * 0.18);
    fabricParts.push(paintAndDispose(housing, '#25282e', { bottomShade: 0.80, topShade: 0.96 }));
  }

  const satinGeom = mergePaintedGeometries(satinParts, true);
  ownedGeometries.push(satinGeom);
  const satinMesh = new THREE.Mesh(satinGeom, materials.satinDetail);
  satinMesh.name = 'SuitcaseBodySatin';
  satinMesh.castShadow = false;
  satinMesh.receiveShadow = true;
  group.add(satinMesh);

  const fabricGeom = mergePaintedGeometries(fabricParts, true);
  ownedGeometries.push(fabricGeom);
  const fabricMesh = new THREE.Mesh(fabricGeom, materials.fabricMatte);
  fabricMesh.name = 'SuitcaseTrimMatte';
  fabricMesh.castShadow = false;
  fabricMesh.receiveShadow = true;
  group.add(fabricMesh);

  const makeWheel = (name: string, xPos: number): THREE.Mesh => {
    const tire = new THREE.CylinderGeometry(wheelR, wheelR, wheelW, 10);
    applyTransformInPlace(tire, 0, 0, 0, 0, 0, Math.PI * 0.5);
    const hub = new THREE.CylinderGeometry(wheelR * 0.45, wheelR * 0.45, wheelW * 1.12, 8);
    applyTransformInPlace(hub, 0, 0, 0, 0, 0, Math.PI * 0.5);

    const wGeom = mergePaintedGeometries(
      [
        paintAndDispose(tire, '#1d1f24', { bottomShade: 0.82, topShade: 1.02 }),
        paintAndDispose(hub, '#8c949e', { bottomShade: 0.88, topShade: 1.12 }),
      ],
      true
    );
    ownedGeometries.push(wGeom);
    const mesh = new THREE.Mesh(wGeom, materials.satinDetail);
    mesh.name = name;
    mesh.position.set(xPos, wheelR, -bodyD * 0.18);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  const wheelL = makeWheel('SuitcaseWheelL', bodyW * 0.36);
  const wheelRMesh = makeWheel('SuitcaseWheelR', -bodyW * 0.36);

  return { group, wheelL, wheelR: wheelRMesh };
}

/**
 * Builds sculpted 3D geometry for all 12 miniature commuter & railway accessories,
 * anchored accurately inside curled palm grips, shoulders, or back with ZERO floating or clipping.
 */
export function buildAccessoryGeometry(appearance: CharacterAppearance): AccessoryAttachment {
  const h = appearance.height;
  const prop = appearance.prop;
  const propColor = appearance.propColor;
  const prof = getCombinedBodyProfile(appearance.build, appearance.gender);

  // Exact inner palm grip center inside elbow bone space (matches curled fingers from AnatomySculptor!)
  const gripY = -(ANATOMY_CANON.lowerArmLen + ANATOMY_CANON.handLen * 0.55) * h; // ~-0.185 * h
  const fabric: THREE.BufferGeometry[] = [];
  const satin: THREE.BufferGeometry[] = [];

  switch (prop) {
    // 1. BRIEFCASE (right hand grip — counter-tilted cleanly vertical beside right leg, palm wrapped on handle!)
    case 'briefcase': {
      const caseW = 0.042 * h;
      const caseH = 0.124 * h;
      const caseL = 0.176 * h;
      const handleHeight = 0.020 * h;
      const gripX = 0.002 * h;
      const gripZ = 0.006 * h;
      const topY = gripY - handleHeight;
      const centerY = topY - caseH * 0.5;
      const bodyX = -0.005 * h;

      const bodyShape = new THREE.Shape();
      const hl = caseL * 0.46;
      const hh = caseH * 0.46;
      const r = 0.009 * h;
      bodyShape.moveTo(-hl + r, -hh);
      bodyShape.lineTo(hl - r, -hh);
      bodyShape.quadraticCurveTo(hl, -hh, hl, -hh + r);
      bodyShape.lineTo(hl, hh - r);
      bodyShape.quadraticCurveTo(hl, hh, hl - r, hh);
      bodyShape.lineTo(-hl + r, hh);
      bodyShape.quadraticCurveTo(-hl, hh, -hl, hh - r);
      bodyShape.lineTo(-hl, -hh + r);
      bodyShape.quadraticCurveTo(-hl, -hh, -hl + r, -hh);
      const body = buildExtruded(bodyShape, caseW * 0.80, 0.0042 * h, propColor, {
        bottomShade: 0.78,
        topShade: 1.06,
        aoStrength: 0.07,
      });
      applyTransformInPlace(body, bodyX, centerY, gripZ, 0, Math.PI * 0.5, 0);
      satin.push(body);

      const flap = new THREE.BoxGeometry(caseW * 1.05, 0.038 * h, caseL * 0.96);
      applyTransformInPlace(flap, bodyX, topY - 0.020 * h, gripZ);
      satin.push(paintAndDispose(flap, shadeHex(propColor, 0.90), { bottomShade: 0.80, topShade: 1.05 }));

      // Stitched arch leather handle centered directly inside curled right palm
      const handleBar = new THREE.BoxGeometry(0.010 * h, 0.009 * h, 0.052 * h);
      applyTransformInPlace(handleBar, gripX, gripY, gripZ);
      satin.push(paintAndDispose(handleBar, shadeHex(propColor, 0.75)));
      for (const hz of [-0.022 * h, 0.022 * h]) {
        const post = new THREE.BoxGeometry(0.009 * h, handleHeight + 0.008 * h, 0.008 * h);
        applyTransformInPlace(post, (gripX + bodyX) * 0.5, topY + handleHeight * 0.45, gripZ + hz);
        satin.push(paintAndDispose(post, shadeHex(propColor, 0.78)));
      }

      for (const lz of [-0.042 * h, 0.042 * h]) {
        const clasp = new THREE.BoxGeometry(caseW * 1.10, 0.013 * h, 0.013 * h);
        applyTransformInPlace(clasp, bodyX, topY - 0.034 * h, gripZ + lz);
        satin.push(paintAndDispose(clasp, '#c4a454', { bottomShade: 0.88, topShade: 1.18 }));
      }
      for (const cz of [-caseL * 0.46, caseL * 0.46]) {
        const corner = new THREE.BoxGeometry(caseW * 1.06, 0.016 * h, 0.016 * h);
        applyTransformInPlace(corner, bodyX, topY - caseH + 0.008 * h, gripZ + cz);
        satin.push(paintAndDispose(corner, '#b6984e', { bottomShade: 0.82, topShade: 1.12 }));
      }

      // Counter-rotate around grip pivot so briefcase hangs dead vertical when arm has natural outward clearance!
      rotateGeometriesAroundPivot(satin, gripX, gripY, gripZ, 0, 0, 0.11);

      return {
        target: 'rightElbow',
        propHand: 'right',
        handPoseLeft: 'relaxed',
        handPoseRight: 'grip',
        parts: { fabric, satin },
      };
    }

    // 2. HANDBAG (left hand grip — arched straps looping cleanly below palm with ZERO wrist clipping!)
    case 'handbag': {
      const strapDrop = 0.036 * h;
      const bagH = 0.110 * h;
      const gripX = -0.002 * h;
      const gripZ = 0.008 * h;
      const topY = gripY - strapDrop;
      const bagX = 0.016 * h;

      const bagRings: LoftRing[] = [
        { y: topY - bagH, radiusX: 0.024 * h, radiusZ: 0.066 * h, superPower: 2.3 },
        { y: topY - bagH * 0.55, radiusX: 0.026 * h, radiusZ: 0.070 * h, superPower: 2.2 },
        { y: topY - bagH * 0.12, radiusX: 0.019 * h, radiusZ: 0.060 * h, superPower: 2.2 },
        { y: topY, radiusX: 0.015 * h, radiusZ: 0.054 * h },
      ];
      const rawBag = buildLoftedTube(bagRings, 12, true, true);
      applyTransformInPlace(rawBag, bagX, 0, gripZ);
      satin.push(paintAndDispose(rawBag, propColor, { bottomShade: 0.78, topShade: 1.08, aoStrength: 0.07 }));

      // Arched leather straps meeting neatly at gripY (never rising up into the wrist!)
      for (const sx of [-0.008 * h, 0.008 * h]) {
        const arch = new THREE.Shape();
        arch.moveTo(-0.034 * h, 0);
        arch.quadraticCurveTo(-0.030 * h, strapDrop + 0.002 * h, 0, strapDrop + 0.002 * h);
        arch.quadraticCurveTo(0.030 * h, strapDrop + 0.002 * h, 0.034 * h, 0);
        arch.lineTo(0.028 * h, 0);
        arch.quadraticCurveTo(0.023 * h, strapDrop - 0.005 * h, 0, strapDrop - 0.005 * h);
        arch.quadraticCurveTo(-0.023 * h, strapDrop - 0.005 * h, -0.028 * h, 0);
        arch.closePath();

        const strap = buildExtruded(arch, 0.0045 * h, 0.0009 * h, shadeHex(propColor, 0.80));
        applyTransformInPlace(strap, bagX * 0.65 + sx, topY - 0.002 * h, gripZ, 0, Math.PI * 0.5, 0);
        satin.push(strap);
      }

      const clasp = new THREE.BoxGeometry(0.0065 * h, 0.013 * h, 0.017 * h);
      applyTransformInPlace(clasp, bagX + 0.022 * h, topY - 0.022 * h, gripZ);
      satin.push(paintAndDispose(clasp, '#c6a756', { bottomShade: 0.88, topShade: 1.16 }));

      // Counter-rotate around left hand grip pivot so tote hangs cleanly vertical beside left leg!
      rotateGeometriesAroundPivot(satin, gripX, gripY, gripZ, 0, 0, -0.10);

      return {
        target: 'leftElbow',
        propHand: 'left',
        handPoseLeft: 'grip',
        handPoseRight: 'relaxed',
        parts: { fabric, satin },
      };
    }

    // 3. BACKPACK (torso back — contoured multi-compartment pack + flush shoulder straps)
    case 'backpack': {
      const chestW = ANATOMY_CANON.chestHalfWidth * h * prof.chestWidthScale;
      const chestD = ANATOMY_CANON.chestHalfDepth * h * prof.chestDepthScale;
      const shW = ANATOMY_CANON.shoulderHalfWidth * h * prof.shoulderWidthScale;
      const hunch = prof.posturePitch * 0.16 * h;

      const backSurfaceZ = -(chestD * 1.14) + hunch * 0.5;
      const packCenterZ = backSurfaceZ - 0.040 * h;

      const mainRings: LoftRing[] = [
        { y: 0.052 * h, radiusX: 0.068 * h, radiusZ: 0.040 * h, superPower: 2.35 },
        { y: 0.105 * h, radiusX: 0.076 * h, radiusZ: 0.046 * h, superPower: 2.3 },
        { y: 0.185 * h, radiusX: 0.072 * h, radiusZ: 0.043 * h, superPower: 2.25 },
        { y: 0.252 * h, radiusX: 0.056 * h, radiusZ: 0.034 * h, superPower: 2.15 },
        { y: 0.274 * h, radiusX: 0.030 * h, radiusZ: 0.020 * h },
      ];
      const rawMain = buildLoftedTube(mainRings, 14, true, true);
      applyTransformInPlace(rawMain, 0, 0, packCenterZ);
      fabric.push(paintAndDispose(rawMain, propColor, { bottomShade: 0.78, topShade: 1.06, aoStrength: 0.08 }));

      const pocketRings: LoftRing[] = [
        { y: 0.064 * h, radiusX: 0.056 * h, radiusZ: 0.020 * h, superPower: 2.3 },
        { y: 0.138 * h, radiusX: 0.054 * h, radiusZ: 0.020 * h, superPower: 2.3 },
        { y: 0.156 * h, radiusX: 0.042 * h, radiusZ: 0.012 * h },
      ];
      const rawPocket = buildLoftedTube(pocketRings, 10, true, true);
      applyTransformInPlace(rawPocket, 0, 0, packCenterZ - 0.036 * h);
      fabric.push(paintAndDispose(rawPocket, shadeHex(propColor, 0.86), { bottomShade: 0.78, topShade: 1.05 }));

      const zip = new THREE.BoxGeometry(0.088 * h, 0.006 * h, 0.006 * h);
      applyTransformInPlace(zip, 0, 0.146 * h, packCenterZ - 0.054 * h);
      satin.push(paintAndDispose(zip, '#9ca4ae', { bottomShade: 0.85, topShade: 1.12 }));

      const topLoop = new THREE.TorusGeometry(0.014 * h, 0.0038 * h, 6, 10, Math.PI);
      applyTransformInPlace(topLoop, 0, 0.272 * h, packCenterZ + 0.004 * h);
      fabric.push(paintAndDispose(topLoop, '#25282e', { bottomShade: 0.84, topShade: 1.04 }));

      for (const side of [-1, 1] as const) {
        const strapX = side * Math.min(shW * 0.62, chestW * 0.64);
        const frontStrap = new THREE.BoxGeometry(0.018 * h, 0.190 * h, 0.007 * h);
        applyTransformInPlace(
          frontStrap,
          strapX,
          0.172 * h,
          chestD * 1.12 + 0.003 * h + hunch * 0.6,
          0.08,
          side * 0.14,
          0
        );
        fabric.push(paintAndDispose(frontStrap, '#282c32', { bottomShade: 0.82, topShade: 1.04 }));

        const topStrap = new THREE.BoxGeometry(0.018 * h, 0.008 * h, chestD * 2.05);
        applyTransformInPlace(
          topStrap,
          strapX,
          0.284 * h,
          -0.006 * h + hunch * 0.8,
          0.10,
          0,
          -side * 0.20
        );
        fabric.push(paintAndDispose(topStrap, '#282c32', { bottomShade: 0.84, topShade: 1.05 }));

        const sideStrap = new THREE.BoxGeometry(0.008 * h, 0.017 * h, chestD * 2.05);
        applyTransformInPlace(sideStrap, side * (chestW * 1.02), 0.085 * h, -0.006 * h);
        fabric.push(paintAndDispose(sideStrap, '#25282e', { bottomShade: 0.80, topShade: 1.02 }));
      }

      return {
        target: 'torso',
        propHand: 'back',
        handPoseLeft: 'relaxed',
        handPoseRight: 'relaxed',
        parts: { fabric, satin },
      };
    }

    // 4. ROLLING SUITCASE (built via buildRollingSuitcaseRig inside lod0Group)
    case 'rolling_suitcase': {
      return {
        target: 'rollingSuitcase',
        propHand: 'right',
        handPoseLeft: 'relaxed',
        handPoseRight: 'grip',
        parts: { fabric, satin },
      };
    }

    // 5. SMARTPHONE (right palm — thin sculpted dark-slate smartphone facing user's gaze)
    case 'phone': {
      const phoneX = 0.011 * h;
      const phoneY = -(ANATOMY_CANON.lowerArmLen + ANATOMY_CANON.handLen * 0.54) * h;
      const phoneZ = 0.011 * h;

      const body = new THREE.BoxGeometry(0.0052 * h, 0.044 * h, 0.024 * h);
      applyTransformInPlace(body, phoneX, phoneY, phoneZ, -0.18, 0.16, 0.14);
      satin.push(paintAndDispose(body, '#232730', { bottomShade: 0.86, topShade: 1.08 }));

      const screen = new THREE.BoxGeometry(0.0018 * h, 0.038 * h, 0.020 * h);
      applyTransformInPlace(screen, phoneX + 0.0026 * h, phoneY, phoneZ, -0.18, 0.16, 0.14);
      satin.push(paintAndDispose(screen, '#2f4562', { bottomShade: 0.90, topShade: 1.15 }));

      return {
        target: 'rightElbow',
        propHand: 'right',
        handPoseLeft: 'relaxed',
        handPoseRight: 'phone',
        parts: { fabric, satin },
      };
    }

    // 6. TOOLBOX (right hand grip — red/steel hipped-lid toolbox counter-tilted cleanly vertical!)
    case 'toolbox': {
      const boxW = 0.070 * h;
      const boxH = 0.086 * h;
      const boxL = 0.164 * h;
      const handleDrop = 0.020 * h;
      const gripX = 0.002 * h;
      const gripZ = 0.006 * h;
      const lidTopY = gripY - handleDrop;
      const bodyX = -0.008 * h;
      const boxRed = '#992d26';

      const lowerH = boxH * 0.68;
      const lower = new THREE.BoxGeometry(boxW, lowerH, boxL);
      applyTransformInPlace(lower, bodyX, lidTopY - boxH + lowerH * 0.5, gripZ);
      fabric.push(paintAndDispose(lower, boxRed, { bottomShade: 0.78, topShade: 1.04 }));

      const lidRings: LoftRing[] = [
        { y: lidTopY - boxH * 0.32, radiusX: boxW * 0.51, radiusZ: boxL * 0.50, superPower: 8 },
        { y: lidTopY, radiusX: boxW * 0.36, radiusZ: boxL * 0.46, superPower: 6 },
      ];
      const rawLid = buildLoftedTube(lidRings, 12, true, true);
      applyTransformInPlace(rawLid, bodyX, 0, gripZ);
      satin.push(paintAndDispose(rawLid, shadeHex(boxRed, 1.06), { bottomShade: 0.84, topShade: 1.10 }));

      // Tubular top carry handle directly inside right palm grip
      const bar = new THREE.CylinderGeometry(0.0052 * h, 0.0052 * h, 0.072 * h, 8);
      applyTransformInPlace(bar, gripX, gripY, gripZ, Math.PI * 0.5, 0, 0);
      satin.push(paintAndDispose(bar, '#adb5bf', { bottomShade: 0.85, topShade: 1.14 }));
      for (const hz of [-0.032 * h, 0.032 * h]) {
        const bracket = new THREE.BoxGeometry(0.0085 * h, handleDrop + 0.008 * h, 0.008 * h);
        applyTransformInPlace(bracket, (gripX + bodyX) * 0.5, lidTopY + handleDrop * 0.45, gripZ + hz);
        satin.push(paintAndDispose(bracket, '#8c949e'));
      }

      for (const lz of [-0.042 * h, 0.042 * h]) {
        const latch = new THREE.BoxGeometry(boxW * 1.08, 0.015 * h, 0.012 * h);
        applyTransformInPlace(latch, bodyX, lidTopY - boxH * 0.34, gripZ + lz);
        satin.push(paintAndDispose(latch, '#c0c7d0', { bottomShade: 0.86, topShade: 1.16 }));
      }

      // Counter-rotate around grip pivot so red toolbox hangs dead vertical beside right leg!
      rotateGeometriesAroundPivot(fabric, gripX, gripY, gripZ, 0, 0, 0.11);
      rotateGeometriesAroundPivot(satin, gripX, gripY, gripZ, 0, 0, 0.11);

      return {
        target: 'rightElbow',
        propHand: 'right',
        handPoseLeft: 'relaxed',
        handPoseRight: 'grip',
        parts: { fabric, satin },
      };
    }

    // 7. CLIPBOARD (left hand — slate/wood backing board, crisp white inspection sheet & steel spring clip)
    case 'clipboard': {
      const boardX = -0.012 * h;
      const boardY = -(ANATOMY_CANON.lowerArmLen + ANATOMY_CANON.handLen * 0.42) * h;
      const boardZ = 0.044 * h;
      const rotX = -0.78;

      const board = new THREE.BoxGeometry(0.092 * h, 0.126 * h, 0.009 * h);
      applyTransformInPlace(board, boardX, boardY, boardZ, rotX, 0.14, 0.08);
      fabric.push(paintAndDispose(board, '#5a412a', { bottomShade: 0.82, topShade: 1.05 }));

      const paper = new THREE.BoxGeometry(0.078 * h, 0.104 * h, 0.004 * h);
      applyTransformInPlace(paper, boardX + 0.001 * h, boardY + 0.003 * h, boardZ + 0.005 * h, rotX, 0.14, 0.08);
      fabric.push(paintAndDispose(paper, '#ece8de', { bottomShade: 0.90, topShade: 1.04 }));

      const clip = new THREE.BoxGeometry(0.036 * h, 0.015 * h, 0.010 * h);
      applyTransformInPlace(clip, boardX + 0.004 * h, boardY + 0.044 * h, boardZ - 0.032 * h, rotX, 0.14, 0.08);
      satin.push(paintAndDispose(clip, '#aeb6bf', { bottomShade: 0.86, topShade: 1.16 }));

      return {
        target: 'leftElbow',
        propHand: 'left',
        handPoseLeft: 'clipboard',
        handPoseRight: 'relaxed',
        parts: { fabric, satin },
      };
    }

    // 8. COFFEE CUP (right hand — tapered ceramic/paper cup, kraft sleeve & dark sipper lid)
    case 'coffee_cup': {
      const cupX = 0.008 * h;
      const cupY = gripY;
      const cupZ = 0.022 * h;

      const cupRings: LoftRing[] = [
        { y: -0.024 * h, radiusX: 0.014 * h, radiusZ: 0.014 * h },
        { y: 0.022 * h, radiusX: 0.020 * h, radiusZ: 0.020 * h },
      ];
      const rawCup = buildLoftedTube(cupRings, 10, true, true);
      applyTransformInPlace(rawCup, cupX, cupY, cupZ, 0.12, 0, 0);
      fabric.push(paintAndDispose(rawCup, '#e8e2d6', { bottomShade: 0.88, topShade: 1.04 }));

      const sleeveRings: LoftRing[] = [
        { y: -0.010 * h, radiusX: 0.0172 * h, radiusZ: 0.0172 * h },
        { y: 0.010 * h, radiusX: 0.0194 * h, radiusZ: 0.0194 * h },
      ];
      const rawSleeve = buildLoftedTube(sleeveRings, 10, false, false);
      applyTransformInPlace(rawSleeve, cupX, cupY, cupZ, 0.12, 0, 0);
      fabric.push(paintAndDispose(rawSleeve, '#9e7a54', { bottomShade: 0.86, topShade: 1.04 }));

      const lidRings: LoftRing[] = [
        { y: 0.021 * h, radiusX: 0.022 * h, radiusZ: 0.022 * h },
        { y: 0.028 * h, radiusX: 0.020 * h, radiusZ: 0.020 * h },
      ];
      const rawLid = buildLoftedTube(lidRings, 10, true, true);
      applyTransformInPlace(rawLid, cupX, cupY, cupZ, 0.12, 0, 0);
      satin.push(paintAndDispose(rawLid, '#292624', { bottomShade: 0.84, topShade: 1.08 }));

      return {
        target: 'rightElbow',
        propHand: 'right',
        handPoseLeft: 'relaxed',
        handPoseRight: 'grip',
        parts: { fabric, satin },
      };
    }

    // 9. UMBRELLA (left hand grip — furled miniature commuter umbrella counter-tilted cleanly!)
    case 'umbrella': {
      const umbX = 0.008 * h;
      const tiltX = 0.15;

      const crook = new THREE.TorusGeometry(0.017 * h, 0.0048 * h, 6, 10, Math.PI);
      applyTransformInPlace(crook, umbX, gripY + 0.005 * h, 0.004 * h, tiltX, Math.PI * 0.5, 0);
      satin.push(paintAndDispose(crook, '#5c3820', { bottomShade: 0.84, topShade: 1.12 }));

      const canopyRings: LoftRing[] = [
        { y: -0.248 * h, radiusX: 0.006 * h, radiusZ: 0.006 * h },
        { y: -0.175 * h, radiusX: 0.015 * h, radiusZ: 0.015 * h },
        { y: -0.080 * h, radiusX: 0.018 * h, radiusZ: 0.018 * h },
        { y: -0.024 * h, radiusX: 0.011 * h, radiusZ: 0.011 * h },
      ];
      const rawCanopy = buildLoftedTube(canopyRings, 10, true, true);
      applyTransformInPlace(rawCanopy, umbX, gripY, 0.021 * h, tiltX, 0, 0);
      fabric.push(paintAndDispose(rawCanopy, propColor, { bottomShade: 0.78, topShade: 1.04 }));

      const shaft = new THREE.CylinderGeometry(0.0038 * h, 0.0032 * h, 0.055 * h, 6);
      applyTransformInPlace(shaft, umbX, gripY - 0.014 * h, 0.021 * h, tiltX, 0, 0);
      satin.push(paintAndDispose(shaft, '#5c3820'));

      const ferrule = new THREE.CylinderGeometry(0.0048 * h, 0.0022 * h, 0.028 * h, 6);
      applyTransformInPlace(ferrule, umbX, gripY - 0.262 * h, 0.021 * h - Math.sin(tiltX) * 0.248 * h, tiltX, 0, 0);
      satin.push(paintAndDispose(ferrule, '#b89c56', { bottomShade: 0.84, topShade: 1.14 }));

      rotateGeometriesAroundPivot(fabric, umbX, gripY, 0.004 * h, 0, 0, -0.09);
      rotateGeometriesAroundPivot(satin, umbX, gripY, 0.004 * h, 0, 0, -0.09);

      return {
        target: 'leftElbow',
        propHand: 'left',
        handPoseLeft: 'grip',
        handPoseRight: 'relaxed',
        parts: { fabric, satin },
      };
    }

    // 10. SHOULDER BAG (torso — sculpted diagonal crossbody leather strap + soft messenger bag at left hip!)
    case 'shoulder_bag': {
      const pelW = ANATOMY_CANON.pelvisHalfWidth * h * prof.pelvisWidthScale;
      const chestD = ANATOMY_CANON.chestHalfDepth * h * prof.chestDepthScale;
      const shW = ANATOMY_CANON.shoulderHalfWidth * h * prof.shoulderWidthScale;
      const hunch = prof.posturePitch * 0.16 * h;

      const bagX = pelW * 1.24 + 0.012 * h;
      const bagY = -0.055 * h;
      const bagZ = -0.010 * h;

      const bagRings: LoftRing[] = [
        { y: bagY - 0.068 * h, radiusX: 0.028 * h, radiusZ: 0.072 * h, superPower: 2.35 },
        { y: bagY, radiusX: 0.032 * h, radiusZ: 0.076 * h, superPower: 2.3 },
        { y: bagY + 0.062 * h, radiusX: 0.026 * h, radiusZ: 0.070 * h, superPower: 2.25 },
      ];
      const rawBag = buildLoftedTube(bagRings, 12, true, true);
      applyTransformInPlace(rawBag, bagX, 0, bagZ, 0, 0, -0.08);
      satin.push(paintAndDispose(rawBag, propColor, { bottomShade: 0.78, topShade: 1.06, aoStrength: 0.07 }));

      const flap = new THREE.BoxGeometry(0.012 * h, 0.076 * h, 0.136 * h);
      applyTransformInPlace(flap, bagX + 0.027 * h, bagY + 0.020 * h, bagZ, 0, 0, -0.08);
      satin.push(paintAndDispose(flap, shadeHex(propColor, 0.88), { bottomShade: 0.80, topShade: 1.06 }));

      for (const bz of [-0.038 * h, 0.038 * h]) {
        const buckle = new THREE.BoxGeometry(0.008 * h, 0.014 * h, 0.012 * h);
        applyTransformInPlace(buckle, bagX + 0.033 * h, bagY - 0.014 * h, bagZ + bz);
        satin.push(paintAndDispose(buckle, '#c2a252', { bottomShade: 0.86, topShade: 1.15 }));
      }

      const pTop = new THREE.Vector3(-shW * 0.65, 0.285 * h, 0);
      const pBot = new THREE.Vector3(bagX - 0.006 * h, bagY + 0.056 * h, bagZ);
      const diagLen = pTop.distanceTo(pBot);
      const midX = (pTop.x + pBot.x) * 0.5;
      const midY = (pTop.y + pBot.y) * 0.5;
      const diagAngleZ = Math.atan2(pTop.x - pBot.x, pTop.y - pBot.y);

      const strapF = new THREE.BoxGeometry(0.018 * h, diagLen, 0.0065 * h);
      applyTransformInPlace(
        strapF,
        midX,
        midY,
        chestD * 1.14 + 0.003 * h + hunch * 0.4,
        0.04,
        0,
        -diagAngleZ
      );
      satin.push(paintAndDispose(strapF, shadeHex(propColor, 0.72), { bottomShade: 0.82, topShade: 1.05 }));

      const strapB = new THREE.BoxGeometry(0.018 * h, diagLen, 0.0065 * h);
      applyTransformInPlace(
        strapB,
        midX,
        midY,
        -(chestD * 1.12 + 0.003 * h) + hunch * 0.4,
        -0.04,
        0,
        -diagAngleZ
      );
      satin.push(paintAndDispose(strapB, shadeHex(propColor, 0.72), { bottomShade: 0.80, topShade: 1.03 }));

      const bridge = new THREE.BoxGeometry(0.020 * h, 0.008 * h, chestD * 2.15);
      applyTransformInPlace(bridge, -shW * 0.65, 0.286 * h, hunch * 0.7);
      satin.push(paintAndDispose(bridge, shadeHex(propColor, 0.72)));

      return {
        target: 'torso',
        propHand: 'left',
        handPoseLeft: 'relaxed',
        handPoseRight: 'relaxed',
        parts: { fabric, satin },
      };
    }

    // 11. WRENCH (right hand grip — metallic railway spanner)
    case 'wrench': {
      const wx = 0.006 * h;
      const wy = gripY;
      const wz = 0.022 * h;

      const wShape = new THREE.Shape();
      wShape.moveTo(-0.048 * h, -0.0065 * h);
      wShape.lineTo(0.044 * h, -0.0065 * h);
      wShape.lineTo(0.062 * h, -0.015 * h);
      wShape.lineTo(0.078 * h, -0.009 * h);
      wShape.lineTo(0.062 * h, -0.005 * h);
      wShape.lineTo(0.060 * h, 0.005 * h);
      wShape.lineTo(0.078 * h, 0.009 * h);
      wShape.lineTo(0.062 * h, 0.015 * h);
      wShape.lineTo(0.044 * h, 0.0065 * h);
      wShape.lineTo(-0.048 * h, 0.0065 * h);
      wShape.lineTo(-0.062 * h, 0.012 * h);
      wShape.lineTo(-0.072 * h, 0);
      wShape.lineTo(-0.062 * h, -0.012 * h);
      wShape.closePath();

      const wrench = buildExtruded(wShape, 0.0055 * h, 0.0012 * h, '#9da6b0', {
        bottomShade: 0.84,
        topShade: 1.18,
      });
      applyTransformInPlace(wrench, wx, wy, wz, 0, Math.PI * 0.5, 0.14);
      satin.push(wrench);

      return {
        target: 'rightElbow',
        propHand: 'right',
        handPoseLeft: 'relaxed',
        handPoseRight: 'grip',
        parts: { fabric, satin },
      };
    }

    // 12. NONE
    case 'none':
    default:
      return {
        target: 'none',
        propHand: 'none',
        handPoseLeft: 'relaxed',
        handPoseRight: 'relaxed',
        parts: { fabric, satin },
      };
  }
}
