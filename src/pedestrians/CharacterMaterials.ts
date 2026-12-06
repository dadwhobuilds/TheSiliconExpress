import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Shared hand-painted HO-scale miniature figurine PBR material library.
 * Tuned to emulate Preiser / Miniatur Wunderland matte acrylic-painted figures
 * with subtle woven fabric micro-relief and satin accents on leather & hardware.
 */
export interface CharacterMaterialSet {
  /** Primary painted matte surface for wool/cotton garments, skin, and hair */
  readonly fabricMatte: THREE.MeshStandardMaterial;
  /** Subtle satin surface for leather shoes, briefcases, handbags, belts, helmets, phones */
  readonly satinDetail: THREE.MeshStandardMaterial;
  /** Matte material for LOD 2 InstancedMesh background commuters */
  readonly instancedMatte: THREE.MeshStandardMaterial;
  /** Procedural bump & roughness maps owned by this set (empty in headless Node/Vitest) */
  readonly textures: readonly THREE.Texture[];
  /** Releases all GPU materials and procedural CanvasTextures */
  dispose(): void;
}

/**
 * Optional shading gradient & crevice ambient-occlusion settings for vertex-color baking.
 */
export interface ShadeGradientOptions {
  /** Linear brightness multiplier at minimum Y (e.g. 0.84 for hem/crevice depth) */
  readonly bottomShade?: number;
  /** Linear brightness multiplier at maximum Y (e.g. 1.05 for gentle upper highlight) */
  readonly topShade?: number;
  /** Optional explicit minimum Y bound (computed from geometry when omitted) */
  readonly minY?: number;
  /** Optional explicit maximum Y bound (computed from geometry when omitted) */
  readonly maxY?: number;
  /** Subtle normal-based hemispherical AO weight (0..0.2, default 0.05) */
  readonly aoStrength?: number;
  /** Optional per-vertex shading multiplier for anatomical creases, collars, eye sockets, etc. */
  readonly vertexModifier?: (
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number
  ) => number;
}

function hash2D(x: number, y: number, seed: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Generates a tileable 256×256 fine woven wool/twill fabric micro-bump texture.
 * Headless-safe: returns null when `document` or 2D canvas context is unavailable.
 */
export function createFabricMicroBumpTexture(size = 256): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Fine twill weave (subtle diagonal warp/weft cadence) + soft wool fiber grain
      const warp = Math.sin((x * Math.PI * 2) / 4.0) * 0.5 + 0.5;
      const weft = Math.sin((y * Math.PI * 2) / 4.0) * 0.5 + 0.5;
      const twill = Math.sin(((x + y) * Math.PI * 2) / 8.0) * 0.5 + 0.5;
      const fineNoise = hash2D(x, y, 17);
      const coarseNoise = hash2D(x >> 2, y >> 2, 41);

      const heightVal =
        0.5 +
        (warp * 0.14 + weft * 0.14 + twill * 0.16 - 0.22) +
        (fineNoise - 0.5) * 0.18 +
        (coarseNoise - 0.5) * 0.12;

      const byte = Math.round(clamp(heightVal, 0, 1) * 255);
      const idx = (y * size + x) * 4;
      data[idx] = byte;
      data[idx + 1] = byte;
      data[idx + 2] = byte;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a tileable 256×256 hand-painted matte figurine micro-grain roughness map.
 * Values sit tightly in [234..255] (~0.92..1.00) so multiplying with `roughness: 0.84`
 * preserves an authentic matte hand-painted acrylic finish with delicate brush micro-variation.
 * Headless-safe: returns null when `document` or 2D canvas context is unavailable.
 */
export function createMatteFigurineGrainTexture(size = 256): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Soft hand-brushed matte micro-stipple (strictly non-glossy range)
      const grain = hash2D(x, y, 93);
      const brush = hash2D(x >> 1, y >> 3, 137);
      const cloud = hash2D(x >> 3, y >> 3, 211);

      const factor = 0.92 + grain * 0.035 + brush * 0.025 + cloud * 0.02;
      const byte = Math.round(clamp(factor, 0.91, 1.0) * 255);
      const idx = (y * size + x) * 4;
      data[idx] = byte;
      data[idx + 1] = byte;
      data[idx + 2] = byte;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates the shared reusable PBR material library for all miniature railway figurines.
 * Zero emissive terms, zero glossy plastic highlights.
 */
export function createCharacterMaterialSet(): CharacterMaterialSet {
  const textures: THREE.Texture[] = [];
  const fabricBump = createFabricMicroBumpTexture(256);
  const matteGrain = createMatteFigurineGrainTexture(256);

  if (fabricBump) textures.push(fabricBump);
  if (matteGrain) textures.push(matteGrain);

  const fabricParams: THREE.MeshStandardMaterialParameters = {
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.02,
    emissive: 0x000000,
    emissiveIntensity: 0,
  };
  if (fabricBump) {
    fabricParams.bumpMap = fabricBump;
    fabricParams.bumpScale = 0.0018;
  }
  if (matteGrain) {
    fabricParams.roughnessMap = matteGrain;
  }
  const fabricMatte = new THREE.MeshStandardMaterial(fabricParams);
  fabricMatte.name = 'CharacterFabricMatte';

  const satinParams: THREE.MeshStandardMaterialParameters = {
    vertexColors: true,
    roughness: 0.42,
    metalness: 0.10,
    emissive: 0x000000,
    emissiveIntensity: 0,
  };
  if (fabricBump) {
    satinParams.bumpMap = fabricBump;
    satinParams.bumpScale = 0.0005;
  }
  const satinDetail = new THREE.MeshStandardMaterial(satinParams);
  satinDetail.name = 'CharacterSatinDetail';

  const instancedParams: THREE.MeshStandardMaterialParameters = {
    color: 0xffffff,
    roughness: 0.82,
    metalness: 0.03,
    emissive: 0x000000,
    emissiveIntensity: 0,
  };
  if (matteGrain) {
    instancedParams.roughnessMap = matteGrain;
  }
  const instancedMatte = new THREE.MeshStandardMaterial(instancedParams);
  instancedMatte.name = 'CharacterInstancedMatte';

  return {
    fabricMatte,
    satinDetail,
    instancedMatte,
    textures,
    dispose(): void {
      fabricMatte.dispose();
      satinDetail.dispose();
      instancedMatte.dispose();
      for (const tex of textures) {
        tex.dispose();
      }
      textures.length = 0;
    },
  };
}

/**
 * Normalizes a BufferGeometry into a non-indexed geometry carrying the exact
 * canonical attribute tuple `(position, normal, uv, color)` required for
 * zero-error `mergeGeometries()` calls.
 */
function ensureNormalizedGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geom = source.index ? source.toNonIndexed() : source.clone();

  // Strip non-canonical attributes so mergeGeometries never encounters mismatches
  const allowed = new Set(['position', 'normal', 'uv', 'color']);
  for (const attrName of Object.keys(geom.attributes)) {
    if (!allowed.has(attrName)) {
      geom.deleteAttribute(attrName);
    }
  }

  const pos = geom.getAttribute('position');
  if (!pos) {
    throw new Error('CharacterMaterials: geometry is missing a position attribute');
  }

  if (!geom.getAttribute('normal')) {
    geom.computeVertexNormals();
  }

  if (!geom.getAttribute('uv')) {
    const count = pos.count;
    const uvs = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const u = Math.atan2(x, z) / (Math.PI * 2) + 0.5;
      const v = y * 4.0;
      uvs[i * 2] = u;
      uvs[i * 2 + 1] = v;
    }
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }

  return geom;
}

/**
 * Returns a normalized non-indexed copy of `geom` painted with sRGB-to-linear `THREE.Color`
 * vertex colors and subtle top-to-bottom + hemispherical ambient-occlusion shading.
 * Guarantees exact attributes `(position, normal, uv, color)` ready for `mergePaintedGeometries`.
 *
 * Non-destructive: does NOT mutate or dispose `geom`.
 */
export function paintGeometryVertexColors(
  geom: THREE.BufferGeometry,
  hexColor: string | number | THREE.Color,
  shadeGrad?: ShadeGradientOptions
): THREE.BufferGeometry {
  const out = ensureNormalizedGeometry(geom);
  const pos = out.getAttribute('position');
  const norm = out.getAttribute('normal');
  const count = pos.count;

  const baseColor = hexColor instanceof THREE.Color ? hexColor.clone() : new THREE.Color(hexColor);

  const bottomShade = shadeGrad?.bottomShade ?? 0.90;
  const topShade = shadeGrad?.topShade ?? 1.04;
  const aoStrength = shadeGrad?.aoStrength ?? 0.05;
  const vertexModifier = shadeGrad?.vertexModifier;

  let minY = shadeGrad?.minY ?? Infinity;
  let maxY = shadeGrad?.maxY ?? -Infinity;
  if (shadeGrad?.minY === undefined || shadeGrad?.maxY === undefined) {
    for (let i = 0; i < count; i++) {
      const y = pos.getY(i);
      if (shadeGrad?.minY === undefined && y < minY) minY = y;
      if (shadeGrad?.maxY === undefined && y > maxY) maxY = y;
    }
  }
  const spanY = Math.max(1e-5, maxY - minY);

  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);

    const tY = clamp((y - minY) / spanY, 0, 1);
    const gradFactor = bottomShade + (topShade - bottomShade) * tY;
    // Gentle hemispherical AO: downward-facing undersides/crevices darken slightly
    const hemiFactor = 1.0 + ny * aoStrength;
    const customFactor = vertexModifier ? vertexModifier(x, y, z, nx, ny, nz) : 1.0;

    const shade = clamp(gradFactor * hemiFactor * customFactor, 0.25, 1.35);

    colors[i * 3] = clamp(baseColor.r * shade, 0, 1);
    colors[i * 3 + 1] = clamp(baseColor.g * shade, 0, 1);
    colors[i * 3 + 2] = clamp(baseColor.b * shade, 0, 1);
  }

  out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return out;
}

/**
 * Safely normalizes and merges an array of vertex-colored BufferGeometries into a single
 * non-indexed BufferGeometry with `(position, normal, uv, color)` attributes.
 * Disposes input geometries by default (`disposeInputs = true`) to prevent GPU memory leaks.
 */
export function mergePaintedGeometries(
  parts: readonly THREE.BufferGeometry[],
  disposeInputs = true
): THREE.BufferGeometry {
  if (parts.length === 0) {
    throw new Error('CharacterMaterials: mergePaintedGeometries received an empty array');
  }

  const normalized: THREE.BufferGeometry[] = [];
  for (const part of parts) {
    const pos = part.getAttribute('position');
    if (!pos || pos.count === 0) continue;

    if (part.getAttribute('color')) {
      normalized.push(ensureNormalizedGeometry(part));
    } else {
      normalized.push(paintGeometryVertexColors(part, 0xffffff, { bottomShade: 1, topShade: 1, aoStrength: 0 }));
    }
  }

  if (disposeInputs) {
    for (const part of parts) {
      part.dispose();
    }
  }

  if (normalized.length === 0) {
    throw new Error('CharacterMaterials: mergePaintedGeometries had no valid non-empty parts');
  }

  const merged = mergeGeometries(normalized, false);
  for (const n of normalized) {
    n.dispose();
  }

  if (!merged) {
    throw new Error('CharacterMaterials: mergeGeometries failed due to attribute mismatch');
  }

  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}
