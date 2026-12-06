import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  CROSSINGS,
  LANDMARKS,
  NORTH_VIADUCT_CATWALK,
  SIGNALS,
  SIGNATURE_OVERLOOK,
  STATIONS,
  TRACK_EDGES,
  VIADUCT_CATWALK_SURFACE,
  WORLD_SCALE,
} from '@/core/WorldLayout';
import { SeededRandom } from '@/core/SeededRandom';
import {
  createEnvironmentalMaterials,
  type EnvironmentalMaterialSet,
} from '@/materials/EnvironmentalMaterials';
import type {
  ISimulationEngine,
  SimulationSnapshot,
  TrackEdge,
} from '@/types/contracts';

/**
 * Normalizes a geometry into a non-indexed clone with strictly matching
 * `position`, `normal`, and `uv` attributes so `mergeGeometries` never fails.
 */
export function normalizeGeometryForMerge(
  source: THREE.BufferGeometry,
  matrix?: THREE.Matrix4
): THREE.BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source.clone();
  if (matrix) {
    g.applyMatrix4(matrix);
  }
  if (!g.getAttribute('normal')) {
    g.computeVertexNormals();
  }
  const posAttr = g.getAttribute('position');
  if (!g.getAttribute('uv') && posAttr) {
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(posAttr.count * 2), 2));
  }
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      g.deleteAttribute(attrName);
    }
  }
  g.clearGroups();
  return g;
}

/**
 * Merges a list of already-transformed or raw BufferGeometries safely into a
 * single BufferGeometry and disposes all temporary normalized clones.
 */
export function mergeNormalizedGeometries(
  geoms: readonly THREE.BufferGeometry[]
): THREE.BufferGeometry | null {
  if (geoms.length === 0) return null;
  const normalized = geoms.map((g) => normalizeGeometryForMerge(g));
  const merged = mergeGeometries(normalized, false);
  for (const g of normalized) g.dispose();
  if (merged) {
    merged.computeBoundingSphere();
  }
  return merged;
}

/**
 * Collapses all static descendant meshes of `sourceGroup` by material into one
 * merged mesh per unique material, dramatically reducing WebGL draw calls.
 */
export function buildMergedGroupByMaterial(
  sourceGroup: THREE.Group,
  options: {
    name?: string;
    castShadowMaterials?: ReadonlySet<THREE.Material>;
    receiveShadow?: boolean;
    trackGeometry?: (g: THREE.BufferGeometry) => void;
  } = {}
): THREE.Group {
  sourceGroup.updateMatrixWorld(true);
  const invRoot = sourceGroup.matrixWorld.clone().invert();
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const relMatrix = new THREE.Matrix4();

  sourceGroup.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || obj instanceof THREE.InstancedMesh) return;
    if (obj.userData['noMerge']) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat) return;

    relMatrix.multiplyMatrices(invRoot, obj.matrixWorld);
    const cloned = normalizeGeometryForMerge(obj.geometry, relMatrix);
    let list = buckets.get(mat);
    if (!list) {
      list = [];
      buckets.set(mat, list);
    }
    list.push(cloned);
  });

  const out = new THREE.Group();
  out.name = options.name ?? `${sourceGroup.name}_Merged`;

  let idx = 0;
  for (const [mat, list] of buckets) {
    const merged = mergeGeometries(list, false);
    for (const g of list) g.dispose();
    if (!merged) continue;
    merged.computeBoundingSphere();
    options.trackGeometry?.(merged);

    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = `${out.name}_${idx++}`;
    const shouldCast = options.castShadowMaterials?.has(mat) ?? false;
    mesh.userData['castsTrackShadow'] = shouldCast;
    mesh.castShadow = shouldCast;
    mesh.receiveShadow = options.receiveShadow ?? true;
    out.add(mesh);
  }

  return out;
}

export interface SampledTrackFrame {
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  distance: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Builds the canonical centripetal Catmull-Rom curve for a track edge,
 * matching @simulation's TrackGraph parameterization bit-for-bit.
 */
export function buildEdgeCurve(edge: TrackEdge): THREE.CatmullRomCurve3 {
  const pts = edge.waypoints.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  return new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
}

export function buildOverlookCurve(): THREE.CatmullRomCurve3 {
  return buildEdgeCurve(TRACK_EDGES.find(edge => edge.id === SIGNATURE_OVERLOOK.edgeId)!);
}

export function sampleOverlookPoint(
  curve: THREE.CatmullRomCurve3, fraction: number, offset: number, height: number
): THREE.Vector3 {
  const tangent = curve.getTangentAt(fraction);
  const outward = tangent.cross(WORLD_UP).normalize();
  const point = curve.getPointAt(fraction).addScaledVector(outward, offset);
  point.y = height;
  return point;
}

/**
 * Samples a track edge at uniform arc-length intervals with zero-twist
 * horizontal frames. Queries `simulation.sampleTrackEdge` when available.
 */
export function sampleTrackEdgeFrames(
  edge: TrackEdge,
  simulation?: ISimulationEngine,
  stepLength = 0.1
): { frames: SampledTrackFrame[]; length: number } {
  const canQuerySim =
    typeof simulation?.getTrackEdgeLength === 'function' &&
    typeof simulation?.sampleTrackEdge === 'function';

  let curve: THREE.CatmullRomCurve3 | null = null;
  let totalLength = 0;

  if (canQuerySim) {
    totalLength = simulation!.getTrackEdgeLength!(edge.id);
  }
  if (!canQuerySim || totalLength <= 0.001) {
    curve = buildEdgeCurve(edge);
    totalLength = curve.getLength();
  }

  const segments = Math.max(8, Math.ceil(totalLength / stepLength));
  const frames: SampledTrackFrame[] = [];

  for (let i = 0; i <= segments; i++) {
    const u = i / segments;
    const dist = u * totalLength;
    let pos: THREE.Vector3;
    let tan: THREE.Vector3;
    let upVec: THREE.Vector3 | null = null;

    if (canQuerySim && !curve) {
      const sample = simulation!.sampleTrackEdge!(edge.id, dist);
      if (sample) {
        pos = sample.position.clone();
        tan = sample.tangent.clone().normalize();
        upVec = sample.up.clone().normalize();
      } else {
        curve = buildEdgeCurve(edge);
        pos = curve.getPointAt(u);
        tan = curve.getTangentAt(u).normalize();
      }
    } else {
      const c = curve ?? buildEdgeCurve(edge);
      pos = c.getPointAt(u);
      tan = c.getTangentAt(u).normalize();
    }

    // Zero-twist horizontal right vector
    const right = new THREE.Vector3().crossVectors(tan, WORLD_UP);
    if (right.lengthSq() < 1e-6) {
      right.set(1, 0, 0);
    } else {
      right.normalize();
    }

    let up = new THREE.Vector3().crossVectors(right, tan).normalize();
    if (upVec && upVec.lengthSq() > 0.5) {
      // Blend toward simulation's canted up while keeping orthogonal frame
      up = upVec.clone();
      const orthoRight = new THREE.Vector3().crossVectors(tan, up);
      if (orthoRight.lengthSq() > 1e-6) {
        right.copy(orthoRight.normalize());
        up.crossVectors(right, tan).normalize();
      }
    }

    frames.push({
      position: pos,
      tangent: tan,
      right,
      up,
      distance: dist,
    });
  }

  return { frames, length: totalLength };
}

interface SweptProfileOptions {
  /** 2D points [lateralOffset, verticalOffset] ordered clockwise in (right, up) plane. */
  profile: ReadonlyArray<readonly [number, number]>;
  lateralShift?: number;
  verticalShift?: number;
  closed?: boolean;
  hardEdges?: boolean;
  capEnds?: boolean;
}

/**
 * Sweeps a 2D cross-section along sampled track frames into raw vertex arrays
 * for batch merging into minimal draw calls.
 */
function appendSweptProfile(
  target: {
    positions: number[];
    normals: number[];
    uvs: number[];
    indices: number[];
  },
  frames: readonly SampledTrackFrame[],
  options: SweptProfileOptions
): void {
  const {
    profile,
    lateralShift = 0,
    verticalShift = 0,
    closed = true,
    hardEdges = false,
    capEnds = false,
  } = options;

  const pCount = profile.length;
  const fCount = frames.length;
  if (pCount < 2 || fCount < 2) return;

  const segCount = closed ? pCount : pCount - 1;
  const tempPos = new THREE.Vector3();
  const tempNorm = new THREE.Vector3();

  if (hardEdges) {
    // Emit flat-shaded quads per profile segment so crisp bevels catch specular light
    for (let s = 0; s < segCount; s++) {
      const [rx0, ry0] = profile[s];
      const [rx1, ry1] = profile[(s + 1) % pCount];
      const drx = rx1 - rx0;
      const dry = ry1 - ry0;
      const segLen = Math.hypot(drx, dry) || 1;
      // Outward 2D normal for clockwise profile in (right, up) plane: (-dry, +drx)
      const nRight = -dry / segLen;
      const nUp = drx / segLen;

      const baseVert = target.positions.length / 3;
      const u0 = s / segCount;
      const u1 = (s + 1) / segCount;

      for (let i = 0; i < fCount; i++) {
        const f = frames[i];
        const vCoord = f.distance * 2.0;

        tempNorm
          .set(0, 0, 0)
          .addScaledVector(f.right, nRight)
          .addScaledVector(f.up, nUp)
          .normalize();

        // Point 0 of segment
        tempPos
          .copy(f.position)
          .addScaledVector(f.right, rx0 + lateralShift)
          .addScaledVector(f.up, ry0 + verticalShift);
        target.positions.push(tempPos.x, tempPos.y, tempPos.z);
        target.normals.push(tempNorm.x, tempNorm.y, tempNorm.z);
        target.uvs.push(u0, vCoord);

        // Point 1 of segment
        tempPos
          .copy(f.position)
          .addScaledVector(f.right, rx1 + lateralShift)
          .addScaledVector(f.up, ry1 + verticalShift);
        target.positions.push(tempPos.x, tempPos.y, tempPos.z);
        target.normals.push(tempNorm.x, tempNorm.y, tempNorm.z);
        target.uvs.push(u1, vCoord);
      }

      for (let i = 0; i < fCount - 1; i++) {
        const row0 = baseVert + i * 2;
        const row1 = baseVert + (i + 1) * 2;
        // Outward winding for clockwise profile
        target.indices.push(row0, row0 + 1, row1 + 1);
        target.indices.push(row0, row1 + 1, row1);
      }
    }
  } else {
    // Smooth averaged profile normals (ideal for rounded rail heads & handrails)
    const profileNormals: Array<[number, number]> = [];
    for (let j = 0; j < pCount; j++) {
      const prevIdx = (j - 1 + pCount) % pCount;
      const nextIdx = (j + 1) % pCount;
      let nx = 0;
      let ny = 0;
      if (closed || j > 0) {
        const drx = profile[j][0] - profile[prevIdx][0];
        const dry = profile[j][1] - profile[prevIdx][1];
        const len = Math.hypot(drx, dry) || 1;
        nx += -dry / len;
        ny += drx / len;
      }
      if (closed || j < pCount - 1) {
        const drx = profile[nextIdx][0] - profile[j][0];
        const dry = profile[nextIdx][1] - profile[j][1];
        const len = Math.hypot(drx, dry) || 1;
        nx += -dry / len;
        ny += drx / len;
      }
      const nLen = Math.hypot(nx, ny) || 1;
      profileNormals.push([nx / nLen, ny / nLen]);
    }

    const baseVert = target.positions.length / 3;
    for (let i = 0; i < fCount; i++) {
      const f = frames[i];
      const vCoord = f.distance * 2.0;
      for (let j = 0; j < pCount; j++) {
        const [rx, ry] = profile[j];
        const [nRight, nUp] = profileNormals[j];

        tempPos
          .copy(f.position)
          .addScaledVector(f.right, rx + lateralShift)
          .addScaledVector(f.up, ry + verticalShift);
        tempNorm
          .set(0, 0, 0)
          .addScaledVector(f.right, nRight)
          .addScaledVector(f.up, nUp)
          .normalize();

        target.positions.push(tempPos.x, tempPos.y, tempPos.z);
        target.normals.push(tempNorm.x, tempNorm.y, tempNorm.z);
        target.uvs.push(j / pCount, vCoord);
      }
    }

    for (let i = 0; i < fCount - 1; i++) {
      const r0 = baseVert + i * pCount;
      const r1 = baseVert + (i + 1) * pCount;
      for (let s = 0; s < segCount; s++) {
        const j0 = s;
        const j1 = (s + 1) % pCount;
        target.indices.push(r0 + j0, r0 + j1, r1 + j1);
        target.indices.push(r0 + j0, r1 + j1, r1 + j0);
      }
    }
  }

  if (capEnds && closed && pCount >= 3) {
    // Compute centroid of profile
    let cx = 0;
    let cy = 0;
    for (const [rx, ry] of profile) {
      cx += rx;
      cy += ry;
    }
    cx /= pCount;
    cy /= pCount;

    // Start cap (normal = -tangent)
    const startFrame = frames[0];
    const startCenterIdx = target.positions.length / 3;
    tempPos
      .copy(startFrame.position)
      .addScaledVector(startFrame.right, cx + lateralShift)
      .addScaledVector(startFrame.up, cy + verticalShift);
    target.positions.push(tempPos.x, tempPos.y, tempPos.z);
    target.normals.push(-startFrame.tangent.x, -startFrame.tangent.y, -startFrame.tangent.z);
    target.uvs.push(0.5, 0.5);

    for (let j = 0; j < pCount; j++) {
      const [rx, ry] = profile[j];
      tempPos
        .copy(startFrame.position)
        .addScaledVector(startFrame.right, rx + lateralShift)
        .addScaledVector(startFrame.up, ry + verticalShift);
      target.positions.push(tempPos.x, tempPos.y, tempPos.z);
      target.normals.push(-startFrame.tangent.x, -startFrame.tangent.y, -startFrame.tangent.z);
      target.uvs.push(0.5, 0.5);
    }
    for (let j = 0; j < pCount; j++) {
      const a = startCenterIdx + 1 + j;
      const b = startCenterIdx + 1 + ((j + 1) % pCount);
      target.indices.push(startCenterIdx, b, a);
    }

    // End cap (normal = +tangent)
    const endFrame = frames[fCount - 1];
    const endCenterIdx = target.positions.length / 3;
    tempPos
      .copy(endFrame.position)
      .addScaledVector(endFrame.right, cx + lateralShift)
      .addScaledVector(endFrame.up, cy + verticalShift);
    target.positions.push(tempPos.x, tempPos.y, tempPos.z);
    target.normals.push(endFrame.tangent.x, endFrame.tangent.y, endFrame.tangent.z);
    target.uvs.push(0.5, 0.5);

    for (let j = 0; j < pCount; j++) {
      const [rx, ry] = profile[j];
      tempPos
        .copy(endFrame.position)
        .addScaledVector(endFrame.right, rx + lateralShift)
        .addScaledVector(endFrame.up, ry + verticalShift);
      target.positions.push(tempPos.x, tempPos.y, tempPos.z);
      target.normals.push(endFrame.tangent.x, endFrame.tangent.y, endFrame.tangent.z);
      target.uvs.push(0.5, 0.5);
    }
    for (let j = 0; j < pCount; j++) {
      const a = endCenterIdx + 1 + j;
      const b = endCenterIdx + 1 + ((j + 1) % pCount);
      target.indices.push(endCenterIdx, a, b);
    }
  }
}

function finalizeMergedGeometry(data: {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(data.normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(data.uvs, 2));
  geom.setIndex(data.indices);
  geom.computeBoundingSphere();
  return geom;
}

function createBallastTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#39342e';
  ctx.fillRect(0, 0, 256, 256);

  const rng = new SeededRandom(90421);
  // Jagged, overlapping miniature granite chips and finer grit between them.
  for (let i = 0; i < 5700; i++) {
    const x = rng.next() * 256;
    const y = rng.next() * 256;
    const r = 0.55 + rng.next() * 2.9;
    const v = rng.int(46, 113);
    ctx.fillStyle = `rgb(${v + 4}, ${v}, ${v - 5})`;
    ctx.beginPath();
    ctx.moveTo(x - r, y);
    ctx.lineTo(x - r * 0.36, y - r * 0.8);
    ctx.lineTo(x + r * 0.46, y - r * 1.1);
    ctx.lineTo(x + r, y + r * 0.40);
    ctx.lineTo(x + r * 0.38, y + r * 0.87);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4.0, 1.0);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface RouteRibbonEntry {
  edgeId: string;
  blockId: string;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
}

/**
 * Builds the entire gleaming brass railway permanent way:
 * - Dual profiled Vignoles flat-bottom brass rails (polished crown + bronze web/foot)
 * - Instanced dark sleepers & miniature brass rail-fastening clips
 * - Recessed circuit ballast bed
 * - Ornate Grand Brass Viaduct (deck, fascia girders, balustrades, lanterns,
 *   collision-free piers, arched spandrels, and open monumental Central Arch)
 * - Trackside relay boxes, copper cable conduits, and siding buffer stop
 * - Restrained pulsing golden route-highlight ribbons on switchable corridors
 */
export class TrackGeometryBuilder {
  readonly group: THREE.Group;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly routeRibbons: RouteRibbonEntry[] = [];
  private readonly edgeFrames = new Map<string, SampledTrackFrame[]>();
  private envMaterials: EnvironmentalMaterialSet | null = null;

  constructor(simulation?: ISimulationEngine) {
    this.group = new THREE.Group();
    this.group.name = 'BrassTrackNetwork';
    this.buildAll(simulation);
  }

  getEdgeFrames(edgeId: string): readonly SampledTrackFrame[] | undefined {
    return this.edgeFrames.get(edgeId);
  }

  update(elapsedTime: number, snapshot: SimulationSnapshot): void {
    const sw1 = snapshot.switches['SW-1'];
    const sw3 = snapshot.switches['SW-3'];
    const pulse = 0.5 + 0.5 * Math.sin(elapsedTime * 3.4);

    for (const ribbon of this.routeRibbons) {
      const block = snapshot.blocks[ribbon.blockId];
      const isReserved = block?.reservedByTrainId !== null && block?.reservedByTrainId !== undefined;
      const isOccupied = block?.occupiedByTrainId !== null && block?.occupiedByTrainId !== undefined;

      // Subtle active route cue for switchable branches
      let isSelectedRoute = false;
      if (ribbon.edgeId === 'E_A_SOUTH_HERO' && sw1?.branch === 'main') isSelectedRoute = true;
      if (
        (ribbon.edgeId === 'E_B_DIV_APPROACH' || ribbon.edgeId === 'E_B_CENTRAL_HALL') &&
        sw1?.branch === 'diverge'
      ) {
        isSelectedRoute = true;
      }
      if (ribbon.edgeId === 'E_SIDING_MAIN' && sw3?.branch === 'diverge') isSelectedRoute = true;

      let targetOpacity = 0.025;
      if (isReserved) {
        targetOpacity = 0.24 + pulse * 0.22;
        ribbon.material.color.set('#ffd275');
      } else if (isOccupied) {
        targetOpacity = 0.14 + pulse * 0.1;
        ribbon.material.color.set('#f2b650');
      } else if (isSelectedRoute) {
        targetOpacity = 0.07 + pulse * 0.04;
        ribbon.material.color.set('#d8a64e');
      } else {
        ribbon.material.color.set('#b8893c');
      }

      ribbon.material.opacity += (targetOpacity - ribbon.material.opacity) * 0.12;
    }
  }

  setShadowsEnabled(enabled: boolean): void {
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (obj.userData['castsTrackShadow']) {
          obj.castShadow = enabled;
        }
        obj.receiveShadow = enabled;
      }
    });
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.envMaterials?.dispose();
    this.envMaterials = null;
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
    this.routeRibbons.length = 0;
  }

  private trackGeom<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private buildAll(simulation?: ISimulationEngine): void {
    // Shared high-craft PBR materials
    const railHeadMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#bdad92',
        metalness: 0.93,
        roughness: 0.23,
      })
    );
    const railWebMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#645344',
        metalness: 0.69,
        roughness: 0.49,
      })
    );
    const sleeperMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#49423d',
        metalness: 0.03,
        roughness: 0.87,
      })
    );
    const railClipMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#96918b',
        metalness: 0.79,
        roughness: 0.43,
      })
    );
    const ballastTex = createBallastTexture();
    if (ballastTex) this.textures.push(ballastTex);

    const ballastMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: ballastTex ? '#b4b2ad' : '#44413a',
        ...(ballastTex ? { map: ballastTex, bumpMap: ballastTex } : {}),
        bumpScale: 0.0041,
        metalness: 0.02,
        roughness: 0.91,
      })
    );
    if (ballastTex) {
      const contactStrength = { value: 0.51 };
      ballastMat.userData['sleeperContactStrength'] = contactStrength;
      ballastMat.onBeforeCompile = (shader) => {
        shader.uniforms['sleeperContactStrength'] = contactStrength;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float sleeperContactStrength;')
          .replace('#include <aomap_fragment>', `
            #include <aomap_fragment>
            // Ballast UV V stores twice the distance along the rail centerline.
            float sleeperSpacing = ${WORLD_SCALE.SLEEPER_SPACING.toFixed(4)};
            float trackDistance = vMapUv.y * 0.5;
            float distanceToTie = abs(fract(trackDistance / sleeperSpacing + 0.5) - 0.5) * sleeperSpacing;
            float toeShadow = 1.0 - smoothstep(0.028, 0.070, distanceToTie);
            float bedWidth = 1.0 - smoothstep(0.455, 0.5, abs(vMapUv.x - 0.5));
            // Fade unresolved sleepers on the skyline instead of aliasing.
            float resolved = 1.0 - smoothstep(0.025, 0.10, fwidth(trackDistance));
            float occlusion = 1.0 - sleeperContactStrength * toeShadow * bedWidth * resolved;
            reflectedLight.indirectDiffuse *= occlusion;
            reflectedLight.indirectSpecular *= occlusion;
          `);
      };
    }
    const envMaterials = createEnvironmentalMaterials();
    this.envMaterials = envMaterials;

    const structuralSteelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#464e58',
        metalness: 0.84,
        roughness: 0.36,
        ...(envMaterials.structuralSteel.roughnessMap
          ? { roughnessMap: envMaterials.structuralSteel.roughnessMap }
          : {}),
        ...(envMaterials.structuralSteel.bumpMap
          ? { bumpMap: envMaterials.structuralSteel.bumpMap, bumpScale: 0.0022 }
          : {}),
      })
    );
    const castIronMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#282d36',
        metalness: 0.68,
        roughness: 0.48,
        ...(envMaterials.darkIronCast.roughnessMap
          ? { roughnessMap: envMaterials.darkIronCast.roughnessMap }
          : {}),
        ...(envMaterials.darkIronCast.bumpMap
          ? { bumpMap: envMaterials.darkIronCast.bumpMap, bumpScale: 0.0028 }
          : {}),
      })
    );
    const viaductBrassMat = envMaterials.satinBrassAccent;
    const viaductBronzeMat = envMaterials.weatheredBronze;
    const stonePedestalMat = envMaterials.architecturalStone;
    const gratedCatwalkMat = envMaterials.gratedCatwalk;
    const safetyYellowMat = envMaterials.safetyStripeYellow;
    const viaductDarkDeckMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#22262e',
        metalness: 0.58,
        roughness: 0.52,
      })
    );
    const warmLampEmissiveMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#fff1cc',
        emissive: '#ffbe55',
        emissiveIntensity: 2.2,
        roughness: 0.2,
        metalness: 0.1,
      })
    );
    const copperConduitMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#c4713c',
        metalness: 0.86,
        roughness: 0.26,
      })
    );

    // 1. Sample every track edge once so rails, sleepers, viaduct, and ribbons align identically
    const groundTrackPoints: THREE.Vector3[] = [];
    for (const edge of TRACK_EDGES) {
      const { frames } = sampleTrackEdgeFrames(edge, simulation, 0.14);
      this.edgeFrames.set(edge.id, frames);
      if (edge.level !== 'elevated') {
        for (let i = 0; i < frames.length; i += 2) {
          groundTrackPoints.push(frames[i].position);
        }
      }
    }

    // 2. Build merged rails & ballast bed
    const headData = { positions: [] as number[], normals: [] as number[], uvs: [] as number[], indices: [] as number[] };
    const webData = { positions: [] as number[], normals: [] as number[], uvs: [] as number[], indices: [] as number[] };
    const ballastData = { positions: [] as number[], normals: [] as number[], uvs: [] as number[], indices: [] as number[] };

    // Realistic Vignoles flat-bottom rail cross-sections (top = WORLD_SCALE.RAIL_TOP_HEIGHT = 0.055)
    // Ordered clockwise in (right, up) plane for outward normals.
    const railFootWebProfile: ReadonlyArray<readonly [number, number]> = [
      [-0.0085, 0.043],
      [0.0085, 0.043],
      [0.009, 0.022],
      [0.025, 0.014],
      [-0.025, 0.014],
      [-0.009, 0.022],
    ];

    const railHeadProfile: ReadonlyArray<readonly [number, number]> = [
      [-0.010, 0.0555],
      [0.010, 0.0555],
      [0.0195, 0.051],
      [0.0185, 0.042],
      [-0.0185, 0.042],
      [-0.0195, 0.051],
    ];

    const ballastProfile: ReadonlyArray<readonly [number, number]> = [
      [-0.29, 0.007],
      [0.29, 0.007],
      [0.36, -0.003],
      [-0.36, -0.003],
    ];

    const halfGauge = WORLD_SCALE.RAIL_HALF_GAUGE; // 0.17

    for (const edge of TRACK_EDGES) {
      const frames = this.edgeFrames.get(edge.id)!;
      // Left and right rails
      for (const side of [-1, 1]) {
        const shift = side * halfGauge;
        appendSweptProfile(webData, frames, {
          profile: railFootWebProfile,
          lateralShift: shift,
          closed: true,
          hardEdges: true,
          capEnds: true,
        });
        appendSweptProfile(headData, frames, {
          profile: railHeadProfile,
          lateralShift: shift,
          closed: true,
          hardEdges: false,
          capEnds: true,
        });
      }

      if (!edge.isBridge) {
        appendSweptProfile(ballastData, frames, {
          profile: ballastProfile,
          closed: true,
          hardEdges: true,
          capEnds: false,
        });
      }
    }

    const railHeadMesh = new THREE.Mesh(finalizeMergedGeometry(headData), railHeadMat);
    railHeadMesh.name = 'PolishedRailHeads';
    railHeadMesh.castShadow = false;
    railHeadMesh.receiveShadow = true;
    this.trackGeom(railHeadMesh.geometry);

    const railWebMesh = new THREE.Mesh(finalizeMergedGeometry(webData), railWebMat);
    railWebMesh.name = 'DarkRailWebs';
    railWebMesh.castShadow = false;
    railWebMesh.receiveShadow = true;
    this.trackGeom(railWebMesh.geometry);

    const ballastMesh = new THREE.Mesh(finalizeMergedGeometry(ballastData), ballastMat);
    ballastMesh.name = 'CircuitBallastBed';
    ballastMesh.receiveShadow = true;
    this.trackGeom(ballastMesh.geometry);

    this.group.add(ballastMesh, railWebMesh, railHeadMesh);

    // 3. Instanced sleepers, ribbed tie-plates, Pandrol clips, and bolted rail fishplates
    this.buildInstancedSleepersAndClips(sleeperMat, railClipMat, castIronMat);
    this.buildInstancedRailFishplates(structuralSteelMat);

    // 4. Engineered Steel & Aged-Brass Grand Viaduct (all edge.isBridge === true edges)
    this.buildGrandViaduct(
      structuralSteelMat,
      castIronMat,
      viaductBrassMat,
      viaductBronzeMat,
      stonePedestalMat,
      gratedCatwalkMat,
      viaductDarkDeckMat,
      warmLampEmissiveMat,
      groundTrackPoints
    );

    // 5. Buffer stop at maintenance siding end + trackside relay cabinets, cable troughs & conduits
    this.buildBufferStop(structuralSteelMat, castIronMat, viaductBrassMat, warmLampEmissiveMat);
    this.buildTracksideDetails(
      structuralSteelMat,
      castIronMat,
      viaductBrassMat,
      copperConduitMat,
      stonePedestalMat,
      safetyYellowMat,
      warmLampEmissiveMat
    );

    // 6. Restrained glowing golden route-highlight ribbons on switchable edges
    this.buildRouteHighlightRibbons();
  }

  private buildInstancedSleepersAndClips(
    sleeperMat: THREE.Material,
    clipMat: THREE.Material,
    plateMat: THREE.Material
  ): void {
    const detailedEdgeIds = new Set([
      'E_A_SOUTH_HERO',
      'E_A_SE_CURVE',
      'E_B_DIV_APPROACH',
      'E_A_SW_LINK',
      'E_SIDING_MAIN',
      'E_B_CENTRAL_HALL',
    ]);

    const sleeperTransforms: THREE.Matrix4[] = [];
    const clipTransforms: THREE.Matrix4[] = [];
    const detailedClipTransforms: THREE.Matrix4[] = [];
    const plateTransforms: THREE.Matrix4[] = [];

    const basis = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const scaleOne = new THREE.Vector3(1, 1, 1);
    const quat = new THREE.Quaternion();
    const flipYQuat = new THREE.Quaternion().setFromAxisAngle(WORLD_UP, Math.PI);
    const clipQuat = new THREE.Quaternion();
    const clipSpecs: ReadonlyArray<{ lat: number; pointToPlusRight: boolean }> = [
      { lat: -WORLD_SCALE.RAIL_HALF_GAUGE - 0.028, pointToPlusRight: true },
      { lat: -WORLD_SCALE.RAIL_HALF_GAUGE + 0.028, pointToPlusRight: false },
      { lat: WORLD_SCALE.RAIL_HALF_GAUGE - 0.028, pointToPlusRight: true },
      { lat: WORLD_SCALE.RAIL_HALF_GAUGE + 0.028, pointToPlusRight: false },
    ];

    for (const edge of TRACK_EDGES) {
      const frames = this.edgeFrames.get(edge.id)!;
      if (frames.length < 2) continue;
      const hasPlate = detailedEdgeIds.has(edge.id);
      const totalLen = frames[frames.length - 1].distance;
      const spacing = WORLD_SCALE.SLEEPER_SPACING;
      const count = Math.max(2, Math.floor(totalLen / spacing));

      let fIdx = 0;
      for (let k = 0; k <= count; k++) {
        const targetDist = Math.min(totalLen, k * spacing);
        while (fIdx < frames.length - 2 && frames[fIdx + 1].distance < targetDist) {
          fIdx++;
        }
        const f0 = frames[fIdx];
        const f1 = frames[fIdx + 1];
        const span = Math.max(1e-5, f1.distance - f0.distance);
        const alpha = THREE.MathUtils.clamp((targetDist - f0.distance) / span, 0, 1);

        pos.lerpVectors(f0.position, f1.position, alpha);
        const right = f0.right.clone().lerp(f1.right, alpha).normalize();
        const up = f0.up.clone().lerp(f1.up, alpha).normalize();
        const tan = f0.tangent.clone().lerp(f1.tangent, alpha).normalize();

        const xAxis = new THREE.Vector3().crossVectors(up, tan).normalize();
        basis.makeBasis(xAxis, up, tan);
        quat.setFromRotationMatrix(basis);

        // Sleeper centered at y = +0.011 above deck
        const sPos = pos.clone().addScaledVector(up, 0.011);
        sleeperTransforms.push(new THREE.Matrix4().compose(sPos, quat, scaleOne));

        if (hasPlate) {
          for (const side of [-1, 1]) {
            const platePos = pos
              .clone()
              .addScaledVector(right, side * WORLD_SCALE.RAIL_HALF_GAUGE)
              .addScaledVector(up, 0.020);
            plateTransforms.push(new THREE.Matrix4().compose(platePos, quat, scaleOne));
          }
        }

        const frac = totalLen > 1e-4 ? targetDist / totalLen : 0;
        const detailedClip =
          edge.id === SIGNATURE_OVERLOOK.edgeId ||
          (edge.id === 'E_A_SOUTH_HERO' && frac >= 0.15 && frac <= 0.75);
        const clips = detailedClip ? detailedClipTransforms : clipTransforms;

        // Two fasteners clamping each rail foot onto its ribbed tie-plate.
        for (const spec of clipSpecs) {
          const cPos = pos
            .clone()
            .addScaledVector(right, spec.lat)
            .addScaledVector(up, 0.026);
          if (detailedClip && spec.pointToPlusRight) {
            clipQuat.copy(quat).multiply(flipYQuat);
          } else {
            clipQuat.copy(quat);
          }
          clips.push(new THREE.Matrix4().compose(cPos, clipQuat, scaleOne));
        }
      }
    }

    // Beveled sleeper cross-section (extruded along width = SLEEPER_WIDTH = 0.54)
    const sleeperProfile = new THREE.Shape();
    sleeperProfile.moveTo(-0.034, -0.010);
    sleeperProfile.lineTo(0.034, -0.010);
    sleeperProfile.lineTo(0.034, 0.003);
    sleeperProfile.lineTo(0.027, 0.011);
    sleeperProfile.lineTo(-0.027, 0.011);
    sleeperProfile.lineTo(-0.034, 0.003);
    sleeperProfile.closePath();
    const sleeperGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(sleeperProfile, {
        depth: WORLD_SCALE.SLEEPER_WIDTH,
        bevelEnabled: false,
      })
        .rotateY(Math.PI / 2)
        .translate(-WORLD_SCALE.SLEEPER_WIDTH / 2, 0, 0)
    );
    const sleeperInst = new THREE.InstancedMesh(
      sleeperGeom,
      sleeperMat,
      sleeperTransforms.length
    );
    sleeperInst.name = 'InstancedSleepers';
    sleeperInst.receiveShadow = true;
    const random = new SeededRandom(49302);
    const shade = new THREE.Color();
    for (let i = 0; i < sleeperTransforms.length; i++) {
      sleeperInst.setMatrixAt(i, sleeperTransforms[i]);
      const tone = random.range(0.67, 1);
      const difference = random.range(-0.06, 0.05);
      sleeperInst.setColorAt(
        i,
        shade.setRGB(tone, tone * (1 + difference * 0.45), tone * (1 + difference))
      );
    }
    sleeperInst.instanceMatrix.needsUpdate = true;
    sleeperInst.instanceColor!.needsUpdate = true;

    // Ribbed cast-iron tie-plate (pad + twin rail-seat shoulder ribs)
    const platePad = new THREE.BoxGeometry(0.104, 0.006, 0.054);
    const ribL = new THREE.BoxGeometry(0.011, 0.0055, 0.052).translate(-0.029, 0.0052, 0);
    const ribR = new THREE.BoxGeometry(0.011, 0.0055, 0.052).translate(0.029, 0.0052, 0);
    const plateGeom = this.trackGeom(mergeNormalizedGeometries([platePad, ribL, ribR])!);
    platePad.dispose();
    ribL.dispose();
    ribR.dispose();

    const plates = new THREE.InstancedMesh(plateGeom, plateMat, plateTransforms.length);
    plates.name = 'InstancedRailBaseplates';
    plates.receiveShadow = true;
    plateTransforms.forEach((transform, index) => plates.setMatrixAt(index, transform));
    plates.instanceMatrix.needsUpdate = true;

    // Detailed Pandrol spring clip + flared 5-sided hex bolt head (local +X points inward toward rail)
    const bolt = new THREE.CylinderGeometry(0.0062, 0.0095, 0.0095, 5).translate(0, -0.0005, 0);
    const pandrolLoop = new THREE.TorusGeometry(0.0095, 0.0027, 3, 5, Math.PI * 1.35)
      .rotateX(-Math.PI / 2)
      .rotateY(-Math.PI * 0.18)
      .translate(0.004, -0.0015, 0);
    const clipToe = new THREE.BoxGeometry(0.016, 0.0045, 0.011).translate(0.007, -0.003, 0);
    const clipGeom = this.trackGeom(
      mergeNormalizedGeometries([bolt, pandrolLoop, clipToe])!
    );
    bolt.dispose();
    pandrolLoop.dispose();
    clipToe.dispose();

    const simpleClipGeom = this.trackGeom(new THREE.BoxGeometry(0.022, 0.012, 0.037));
    // Remove bottom face (always buried inside sleeper) -> 10 tris per background clip
    const simpleIdx = simpleClipGeom.getIndex();
    if (simpleIdx) {
      const arr = Array.from(simpleIdx.array);
      // BoxGeometry faces: +x(0..5), -x(6..11), +y(12..17), -y(18..23), +z(24..29), -z(30..35)
      arr.splice(18, 6);
      simpleClipGeom.setIndex(arr);
    }
    const makeClips = (geom: THREE.BufferGeometry, transforms: THREE.Matrix4[], name: string) => {
      const instances = new THREE.InstancedMesh(geom, clipMat, transforms.length);
      instances.name = name;
      instances.receiveShadow = true;
      transforms.forEach((transform, index) => instances.setMatrixAt(index, transform));
      instances.instanceMatrix.needsUpdate = true;
      return instances;
    };
    this.group.add(
      sleeperInst,
      plates,
      makeClips(simpleClipGeom, clipTransforms, 'InstancedRailClips'),
      makeClips(clipGeom, detailedClipTransforms, 'MacroRailFastenings')
    );
  }

  private buildInstancedRailFishplates(steelMat: THREE.Material): void {
    const jointTransforms: THREE.Matrix4[] = [];
    const basis = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const scaleOne = new THREE.Vector3(1, 1, 1);
    const jointSpacing = 3.6;

    for (const edge of TRACK_EDGES) {
      if (edge.isBridge) continue;
      const frames = this.edgeFrames.get(edge.id);
      if (!frames || frames.length < 2) continue;
      const totalLen = frames[frames.length - 1].distance;
      for (let d = 1.8; d <= totalLen - 0.35; d += jointSpacing) {
        const f = this.sampleFrameAtDistance(frames, d);
        const xAxis = new THREE.Vector3().crossVectors(f.up, f.tangent).normalize();
        basis.makeBasis(xAxis, f.up, f.tangent);
        quat.setFromRotationMatrix(basis);

        for (const side of [-1, 1]) {
          const jPos = f.position
            .clone()
            .addScaledVector(f.right, side * WORLD_SCALE.RAIL_HALF_GAUGE)
            .addScaledVector(f.up, 0.031);
          jointTransforms.push(new THREE.Matrix4().compose(jPos, quat, scaleOne));
        }
      }
    }

    if (jointTransforms.length === 0) return;

    const plateOuter = new THREE.BoxGeometry(0.0055, 0.014, 0.092).translate(0.012, 0, 0);
    const plateInner = new THREE.BoxGeometry(0.0055, 0.014, 0.092).translate(-0.012, 0, 0);
    const parts: THREE.BufferGeometry[] = [plateOuter, plateInner];
    for (const bz of [-0.032, -0.011, 0.011, 0.032]) {
      parts.push(new THREE.BoxGeometry(0.031, 0.006, 0.006).translate(0, 0, bz));
    }
    const fishplateGeom = this.trackGeom(mergeNormalizedGeometries(parts)!);
    for (const p of parts) p.dispose();

    const inst = new THREE.InstancedMesh(fishplateGeom, steelMat, jointTransforms.length);
    inst.name = 'InstancedRailFishplates';
    inst.receiveShadow = true;
    jointTransforms.forEach((t, i) => inst.setMatrixAt(i, t));
    inst.instanceMatrix.needsUpdate = true;
    this.group.add(inst);
  }

  private buildGrandViaduct(
    steelMat: THREE.Material,
    castIronMat: THREE.Material,
    brassMat: THREE.Material,
    bronzeMat: THREE.Material,
    stoneMat: THREE.Material,
    gratedCatwalkMat: THREE.Material,
    darkDeckMat: THREE.Material,
    lampEmissiveMat: THREE.Material,
    groundTrackPoints: readonly THREE.Vector3[]
  ): void {
    const viaductGroup = new THREE.Group();
    viaductGroup.name = 'GrandSteelAndBrassViaduct';

    const bridgeEdges = TRACK_EDGES.filter((e) => e.isBridge);
    if (bridgeEdges.length === 0) return;

    const deckData = { positions: [] as number[], normals: [] as number[], uvs: [] as number[], indices: [] as number[] };
    const fasciaData = { positions: [] as number[], normals: [] as number[], uvs: [] as number[], indices: [] as number[] };
    const brassTrimData = { positions: [] as number[], normals: [] as number[], uvs: [] as number[], indices: [] as number[] };
    const steelRailData = { positions: [] as number[], normals: [] as number[], uvs: [] as number[], indices: [] as number[] };
    const catwalkGrateData = { positions: [] as number[], normals: [] as number[], uvs: [] as number[], indices: [] as number[] };

    // Slim recessed steel deck bed under elevated tracks
    const deckProfile: ReadonlyArray<readonly [number, number]> = [
      [-0.39, 0.004],
      [0.39, 0.004],
      [0.39, -0.112],
      [-0.39, -0.112],
    ];

    // Slender true I-beam side girder (top flange + recessed web + bottom cornice lip)
    const sideGirderProfile: ReadonlyArray<readonly [number, number]> = [
      [-0.028, 0.042],
      [0.028, 0.042],
      [0.032, 0.030],
      [0.032, 0.018],
      [0.010, 0.014],
      [0.010, -0.112],
      [0.034, -0.118],
      [0.034, -0.142],
      [-0.028, -0.142],
      [-0.028, -0.118],
      [-0.010, -0.112],
      [-0.010, 0.014],
      [-0.028, 0.018],
    ];

    // Delicate aged-brass upper coping trim bead
    const copingBeadProfile: ReadonlyArray<readonly [number, number]> = [
      [-0.007, 0.049],
      [0.007, 0.049],
      [0.007, 0.041],
      [-0.007, 0.041],
    ];

    // Slim diamond/bevel top handrail (aged brass) & mid rail (steel)
    const topRailProfile: ReadonlyArray<readonly [number, number]> = [
      [0.0, 0.010],
      [0.0105, 0.0],
      [0.0, -0.010],
      [-0.0105, 0.0],
    ];
    const midRailProfile: ReadonlyArray<readonly [number, number]> = [
      [0.0, 0.0072],
      [0.0075, 0.0],
      [0.0, -0.0072],
      [-0.0075, 0.0],
    ];

    // Cantilevered catwalk deck & outer rim channel
    const catwalkGrateProfile: ReadonlyArray<readonly [number, number]> = [
      [-0.115, 0.0],
      [0.115, 0.0],
    ];
    const catwalkEdgeChannelProfile: ReadonlyArray<readonly [number, number]> = [
      [-0.010, 0.016],
      [0.010, 0.016],
      [0.010, -0.022],
      [-0.010, -0.022],
    ];

    const catwalkSpecs: ReadonlyArray<{
      edgeId: string;
      side: 1 | -1;
      startFrac: number;
      endFrac: number;
    }> = [
      // Sweeping west/south-west viaduct curve (outer side, clear of central_station & signature_macro)
      { edgeId: 'E_C_WEST_ASCENT', side: -1, startFrac: 0.18, endFrac: 0.52 },
      // North rear viaduct deck (inner south side, clear of Silicon Central roof & backplane towers)
      NORTH_VIADUCT_CATWALK,
    ];

    const balusterMatrices: THREE.Matrix4[] = [];
    const stiffenerMatrices: THREE.Matrix4[] = [];
    const gussetMatrices: THREE.Matrix4[] = [];
    const catwalkBracketMatrices: THREE.Matrix4[] = [];
    const lampPositions: Array<{ pos: THREE.Vector3 }> = [];
    const basis = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const flipYQuat = new THREE.Quaternion().setFromAxisAngle(WORLD_UP, Math.PI);
    const instQuat = new THREE.Quaternion();
    const scaleOne = new THREE.Vector3(1, 1, 1);

    // Collect valid pier anchor frames along each bridge edge
    const pierFramesByEdge = new Map<string, SampledTrackFrame[]>();

    for (const edge of bridgeEdges) {
      const frames = this.edgeFrames.get(edge.id)!;
      const totalLen = frames[frames.length - 1].distance;
      const viaductFrames = frames.filter(
        (_, idx) => idx === 0 || idx === frames.length - 1 || idx % 2 === 0
      );
      appendSweptProfile(deckData, viaductFrames, {
        profile: deckProfile,
        closed: true,
        hardEdges: true,
      });

      for (const side of [-1, 1]) {
        const edgeX = side * 0.415;
        appendSweptProfile(fasciaData, viaductFrames, {
          profile: sideGirderProfile,
          lateralShift: edgeX,
          closed: true,
          hardEdges: true,
        });
        appendSweptProfile(brassTrimData, viaductFrames, {
          profile: copingBeadProfile,
          lateralShift: side * 0.432,
          closed: true,
          hardEdges: true,
        });
        // Slim aged-brass top handrail & steel mid rail
        appendSweptProfile(brassTrimData, viaductFrames, {
          profile: topRailProfile,
          lateralShift: side * 0.422,
          verticalShift: 0.255,
          closed: true,
          hardEdges: false,
        });
        appendSweptProfile(steelRailData, viaductFrames, {
          profile: midRailProfile,
          lateralShift: side * 0.422,
          verticalShift: 0.148,
          closed: true,
          hardEdges: false,
        });
      }

      // Cantilevered narrow grated service catwalk along selected unobstructed spans
      const catwalkSpec = catwalkSpecs.find((c) => c.edgeId === edge.id);
      if (catwalkSpec) {
        const minD = totalLen * catwalkSpec.startFrac;
        const maxD = totalLen * catwalkSpec.endFrac;
        const subFrames = viaductFrames.filter((f) => f.distance >= minD && f.distance <= maxD);
        if (subFrames.length >= 2) {
          const cs = catwalkSpec.side;
          appendSweptProfile(catwalkGrateData, subFrames, {
            profile: catwalkGrateProfile,
            lateralShift: cs * VIADUCT_CATWALK_SURFACE.lateralOffset,
            verticalShift: VIADUCT_CATWALK_SURFACE.heightOffset,
            closed: false,
            hardEdges: true,
          });
          appendSweptProfile(fasciaData, subFrames, {
            profile: catwalkEdgeChannelProfile,
            lateralShift: cs * 0.678,
            verticalShift: 0.015,
            closed: true,
            hardEdges: true,
            capEnds: true,
          });
          appendSweptProfile(brassTrimData, subFrames, {
            profile: topRailProfile,
            lateralShift: cs * 0.678,
            verticalShift: 0.232,
            closed: true,
            hardEdges: false,
            capEnds: true,
          });
          appendSweptProfile(steelRailData, subFrames, {
            profile: midRailProfile,
            lateralShift: cs * 0.678,
            verticalShift: 0.128,
            closed: true,
            hardEdges: false,
            capEnds: true,
          });

          // End return rails & cantilever support brackets every 0.48u
          for (const endFrame of [subFrames[0], subFrames[subFrames.length - 1]]) {
            const returnFrames: SampledTrackFrame[] = [
              {
                ...endFrame,
                position: endFrame.position.clone().addScaledVector(endFrame.right, cs * 0.422),
              },
              {
                ...endFrame,
                position: endFrame.position.clone().addScaledVector(endFrame.right, cs * 0.678),
                distance: endFrame.distance + 0.256,
              },
            ];
            // Adjust tangent along return direction for sweep
            const retTan = new THREE.Vector3()
              .subVectors(returnFrames[1].position, returnFrames[0].position)
              .normalize();
            const retRight = new THREE.Vector3().crossVectors(retTan, WORLD_UP).normalize();
            returnFrames[0].tangent = retTan;
            returnFrames[1].tangent = retTan;
            returnFrames[0].right = retRight;
            returnFrames[1].right = retRight;
            appendSweptProfile(brassTrimData, returnFrames, {
              profile: midRailProfile,
              verticalShift: 0.232,
              closed: true,
              hardEdges: false,
              capEnds: true,
            });
          }

          let nextBracketDist = subFrames[0].distance + 0.08;
          for (const f of subFrames) {
            if (f.distance >= nextBracketDist) {
              const xAxis = new THREE.Vector3().crossVectors(f.up, f.tangent).normalize();
              basis.makeBasis(xAxis, f.up, f.tangent);
              quat.setFromRotationMatrix(basis);
              if (cs === 1) {
                instQuat.copy(quat).multiply(flipYQuat);
              } else {
                instQuat.copy(quat);
              }
              const bPos = f.position
                .clone()
                .addScaledVector(f.right, cs * 0.435)
                .addScaledVector(f.up, 0.015);
              catwalkBracketMatrices.push(new THREE.Matrix4().compose(bPos, instQuat, scaleOne));
              nextBracketDist += 0.48;
            }
          }
        }
      }

      // Instanced balusters (0.24u), vertical web stiffeners (0.36u), rivet gussets (0.72u), & lamps
      let nextBalusterDist = 0.08;
      let nextStiffenerDist = 0.14;
      let nextGussetDist = 0.14;
      let nextLampDist = 0.9;

      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        const xAxis = new THREE.Vector3().crossVectors(f.up, f.tangent).normalize();
        basis.makeBasis(xAxis, f.up, f.tangent);
        quat.setFromRotationMatrix(basis);

        if (f.distance >= nextBalusterDist) {
          for (const side of [-1, 1]) {
            const bPos = f.position
              .clone()
              .addScaledVector(f.right, side * 0.422)
              .addScaledVector(f.up, 0.148);
            balusterMatrices.push(new THREE.Matrix4().compose(bPos, quat, scaleOne));
          }
          nextBalusterDist += 0.24;
        }

        if (f.distance >= nextStiffenerDist) {
          for (const side of [-1, 1]) {
            const sPos = f.position
              .clone()
              .addScaledVector(f.right, side * 0.431)
              .addScaledVector(f.up, -0.049);
            stiffenerMatrices.push(new THREE.Matrix4().compose(sPos, quat, scaleOne));
          }
          nextStiffenerDist += 0.36;
        }

        if (f.distance >= nextGussetDist) {
          for (const side of [-1, 1]) {
            const gPos = f.position
              .clone()
              .addScaledVector(f.right, side * 0.438)
              .addScaledVector(f.up, -0.095);
            gussetMatrices.push(new THREE.Matrix4().compose(gPos, quat, scaleOne));
          }
          nextGussetDist += 0.72;
        }

        if (f.distance >= nextLampDist && !edge.isTunnel) {
          const frac = totalLen > 1e-4 ? f.distance / totalLen : 0;
          const onOuterCatwalk =
            catwalkSpec?.side === -1 &&
            frac >= catwalkSpec.startFrac &&
            frac <= catwalkSpec.endFrac;
          const lampOffset = onOuterCatwalk ? -0.684 : -0.432;
          const lampY = onOuterCatwalk ? 0.248 : 0.268;
          const lampPos = f.position
            .clone()
            .addScaledVector(f.right, lampOffset)
            .addScaledVector(f.up, lampY);
          lampPositions.push({ pos: lampPos });
          nextLampDist += 2.6;
        }
      }

      // Select collision-free vertical piers for non-central-arch edges
      if (edge.id !== 'E_C_GRAND_ARCH') {
        const validPiers: SampledTrackFrame[] = [];
        const pierSpacing = 1.95;
        const count = Math.max(1, Math.floor(totalLen / pierSpacing));
        for (let k = 1; k < count; k++) {
          const targetD = (k / count) * totalLen;
          const f = this.sampleFrameAtDistance(frames, targetD);
          if (this.isPierPositionClear(f.position, groundTrackPoints)) {
            validPiers.push(f);
          }
        }
        pierFramesByEdge.set(edge.id, validPiers);
      }
    }

    // Add swept viaduct deck, steel girders, brass trim/handrails, steel mid-rails, & grated catwalk
    const deckMesh = new THREE.Mesh(finalizeMergedGeometry(deckData), darkDeckMat);
    deckMesh.name = 'ViaductDeck';
    deckMesh.userData['castsTrackShadow'] = true;
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    this.trackGeom(deckMesh.geometry);

    const fasciaMesh = new THREE.Mesh(finalizeMergedGeometry(fasciaData), steelMat);
    fasciaMesh.name = 'ViaductSideGirders';
    fasciaMesh.userData['castsTrackShadow'] = true;
    fasciaMesh.castShadow = true;
    fasciaMesh.receiveShadow = true;
    this.trackGeom(fasciaMesh.geometry);

    const brassTrimMesh = new THREE.Mesh(finalizeMergedGeometry(brassTrimData), brassMat);
    brassTrimMesh.name = 'ViaductBrassHandrailsAndTrim';
    this.trackGeom(brassTrimMesh.geometry);

    const steelRailMesh = new THREE.Mesh(finalizeMergedGeometry(steelRailData), steelMat);
    steelRailMesh.name = 'ViaductSteelMidRails';
    this.trackGeom(steelRailMesh.geometry);

    viaductGroup.add(deckMesh, fasciaMesh, brassTrimMesh, steelRailMesh);

    if (catwalkGrateData.positions.length > 0) {
      const catwalkGrateMesh = new THREE.Mesh(
        finalizeMergedGeometry(catwalkGrateData),
        gratedCatwalkMat
      );
      catwalkGrateMesh.name = 'ViaductCatwalkGrating';
      catwalkGrateMesh.receiveShadow = true;
      this.trackGeom(catwalkGrateMesh.geometry);
      viaductGroup.add(catwalkGrateMesh);
    }

    if (catwalkBracketMatrices.length > 0) {
      // Local +X points along -right (outward for side = -1; flipped by PI for side = +1)
      const beam = new THREE.BoxGeometry(0.245, 0.016, 0.016).translate(0.125, -0.010, 0);
      const brace = new THREE.BoxGeometry(0.014, 0.22, 0.014)
        .rotateZ(THREE.MathUtils.degToRad(56))
        .translate(0.10, -0.068, 0);
      const post = new THREE.CylinderGeometry(0.0065, 0.008, 0.228, 6).translate(0.242, 0.112, 0);
      const bracketGeom = this.trackGeom(mergeNormalizedGeometries([beam, brace, post])!);
      beam.dispose();
      brace.dispose();
      post.dispose();

      const bracketInst = new THREE.InstancedMesh(
        bracketGeom,
        steelMat,
        catwalkBracketMatrices.length
      );
      bracketInst.name = 'ViaductCatwalkBrackets';
      bracketInst.receiveShadow = true;
      catwalkBracketMatrices.forEach((m, i) => bracketInst.setMatrixAt(i, m));
      bracketInst.instanceMatrix.needsUpdate = true;
      viaductGroup.add(bracketInst);
    }

    // Instanced slender cast-iron balusters (square-section steel posts)
    const balusterGeom = this.trackGeom(new THREE.BoxGeometry(0.015, 0.215, 0.015));
    const balusterInst = new THREE.InstancedMesh(
      balusterGeom,
      castIronMat,
      balusterMatrices.length
    );
    balusterInst.name = 'ViaductBalusters';
    for (let i = 0; i < balusterMatrices.length; i++) {
      balusterInst.setMatrixAt(i, balusterMatrices[i]);
    }
    balusterInst.instanceMatrix.needsUpdate = true;
    viaductGroup.add(balusterInst);

    // Instanced vertical web stiffener ribs
    if (stiffenerMatrices.length > 0) {
      const stiffenerGeom = this.trackGeom(new THREE.BoxGeometry(0.021, 0.132, 0.014));

      const stiffenerInst = new THREE.InstancedMesh(
        stiffenerGeom,
        steelMat,
        stiffenerMatrices.length
      );
      stiffenerInst.name = 'ViaductWebStiffeners';
      stiffenerInst.receiveShadow = true;
      stiffenerMatrices.forEach((m, i) => stiffenerInst.setMatrixAt(i, m));
      stiffenerInst.instanceMatrix.needsUpdate = true;
      viaductGroup.add(stiffenerInst);
    }

    // Instanced selective aged-brass rivet gusset plates
    if (gussetMatrices.length > 0) {
      const plate = new THREE.BoxGeometry(0.006, 0.042, 0.040);
      const topRivets = new THREE.BoxGeometry(0.011, 0.005, 0.026).translate(0, 0.011, 0);
      const botRivets = new THREE.BoxGeometry(0.011, 0.005, 0.026).translate(0, -0.011, 0);
      const gussetGeom = this.trackGeom(mergeNormalizedGeometries([plate, topRivets, botRivets])!);
      plate.dispose();
      topRivets.dispose();
      botRivets.dispose();

      const gussetInst = new THREE.InstancedMesh(gussetGeom, brassMat, gussetMatrices.length);
      gussetInst.name = 'ViaductRivetGussets';
      gussetInst.receiveShadow = true;
      gussetMatrices.forEach((m, i) => gussetInst.setMatrixAt(i, m));
      gussetInst.instanceMatrix.needsUpdate = true;
      viaductGroup.add(gussetInst);
    }

    // Instanced miniature viaduct lamps (cast-iron/bronze stem + warm glowing globe + brass cap)
    if (lampPositions.length > 0) {
      const stemGeom = this.trackGeom(new THREE.CylinderGeometry(0.0085, 0.012, 0.15, 6));
      const globeGeom = this.trackGeom(new THREE.SphereGeometry(0.028, 8, 8));
      const capGeom = this.trackGeom(new THREE.ConeGeometry(0.038, 0.024, 8));

      const stemInst = new THREE.InstancedMesh(stemGeom, bronzeMat, lampPositions.length);
      const globeInst = new THREE.InstancedMesh(globeGeom, lampEmissiveMat, lampPositions.length);
      const capInst = new THREE.InstancedMesh(capGeom, brassMat, lampPositions.length);

      const m = new THREE.Matrix4();
      for (let i = 0; i < lampPositions.length; i++) {
        const p = lampPositions[i].pos;
        m.makeTranslation(p.x, p.y + 0.068, p.z);
        stemInst.setMatrixAt(i, m);
        m.makeTranslation(p.x, p.y + 0.16, p.z);
        globeInst.setMatrixAt(i, m);
        m.makeTranslation(p.x, p.y + 0.195, p.z);
        capInst.setMatrixAt(i, m);
      }
      stemInst.instanceMatrix.needsUpdate = true;
      globeInst.instanceMatrix.needsUpdate = true;
      capInst.instanceMatrix.needsUpdate = true;
      viaductGroup.add(stemInst, globeInst, capInst);
    }

    // Build Monumental Open Grand Central Arch + collision-free supporting piers & spandrel arches
    const staticArchesAndPiers = new THREE.Group();
    staticArchesAndPiers.name = 'ViaductPiersAndArchesRaw';

    this.buildGrandCentralArch(staticArchesAndPiers, steelMat, castIronMat, brassMat, stoneMat);

    for (const [, piers] of pierFramesByEdge) {
      for (const f of piers) {
        staticArchesAndPiers.add(
          this.createViaductPier(f, steelMat, castIronMat, brassMat, stoneMat)
        );
      }
      for (let i = 0; i < piers.length - 1; i++) {
        const dist = piers[i].position.distanceTo(piers[i + 1].position);
        if (dist >= 1.1 && dist <= 3.6) {
          this.addSpandrelArchBetween(
            staticArchesAndPiers,
            piers[i],
            piers[i + 1],
            steelMat,
            brassMat
          );
        }
      }
    }

    const mergedPiersAndArches = buildMergedGroupByMaterial(staticArchesAndPiers, {
      name: 'ViaductPiersAndArches',
      castShadowMaterials: new Set([steelMat, castIronMat]),
      receiveShadow: true,
      trackGeometry: (g) => this.trackGeom(g),
    });
    viaductGroup.add(mergedPiersAndArches);

    this.group.add(viaductGroup);
  }

  private addBracedStrut(
    parent: THREE.Group,
    pA: THREE.Vector3,
    pB: THREE.Vector3,
    thickness: number,
    mat: THREE.Material
  ): void {
    const dir = new THREE.Vector3().subVectors(pB, pA);
    const len = dir.length();
    if (len < 1e-4) return;
    const strut = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(thickness, len, thickness)),
      mat
    );
    strut.position.copy(pA).addScaledVector(dir, 0.5);
    strut.quaternion.setFromUnitVectors(WORLD_UP, dir.normalize());
    parent.add(strut);
  }

  /**
   * Builds the signature wide clear Grand Steel-and-Brass Arch spanning X ∈ [-2.62, +2.62]
   * at Z = 1.35 so Silicon Central's twin front staircases sit framed beneath it
   * with ZERO center pier (clear span X ∈ [-2.4, +2.4] preserved!).
   */
  private buildGrandCentralArch(
    parent: THREE.Group,
    steelMat: THREE.Material,
    castIronMat: THREE.Material,
    brassMat: THREE.Material,
    stoneMat: THREE.Material
  ): void {
    const archGroup = new THREE.Group();
    archGroup.name = 'GrandCentralArch';

    const zCenter = LANDMARKS.grandViaductCentralArch.z; // 1.35
    const deckY = LANDMARKS.grandViaductCentralArch.deckY; // 1.55
    const pierX = 2.76; // safely outside [-2.4, +2.4] clear span and CR-2!

    // Twin engineered steel-and-iron abutment piers at X = -2.76 and X = +2.76
    for (const side of [-1, 1]) {
      const px = side * pierX;
      const abutment = new THREE.Group();
      abutment.position.set(px, 0, zCenter);

      // Stepped stone footing + cast-iron anchor pedestal
      const stoneFoot = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.42, 0.075, 0.84)),
        stoneMat
      );
      stoneFoot.position.y = 0.0375;

      const ironPedestal = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.34, 0.075, 0.76)),
        castIronMat
      );
      ironPedestal.position.y = 0.1125;

      // Twin slender steel columns per abutment with cast-iron base collars & brass capital rings
      const colH = deckY - 0.36;
      for (const zOff of [-0.28, 0.28]) {
        const baseCollar = new THREE.Mesh(
          this.trackGeom(new THREE.CylinderGeometry(0.095, 0.11, 0.06, 8)),
          castIronMat
        );
        baseCollar.position.set(0, 0.19, zOff);

        const col = new THREE.Mesh(
          this.trackGeom(new THREE.CylinderGeometry(0.068, 0.082, colH, 8)),
          steelMat
        );
        col.position.set(0, 0.16 + colH * 0.5, zOff);
        col.userData['castsTrackShadow'] = true;
        col.castShadow = true;
        col.receiveShadow = true;

        const capRing = new THREE.Mesh(
          this.trackGeom(new THREE.CylinderGeometry(0.088, 0.076, 0.04, 8)),
          brassMat
        );
        capRing.position.set(0, deckY - 0.24, zOff);

        abutment.add(baseCollar, col, capRing);
      }

      // Open steel X-bracing & horizontal tie beams between abutment columns
      for (const ty of [0.46, 0.94]) {
        const tie = new THREE.Mesh(
          this.trackGeom(new THREE.BoxGeometry(0.07, 0.036, 0.54)),
          steelMat
        );
        tie.position.y = ty;
        abutment.add(tie);
      }
      this.addBracedStrut(
        abutment,
        new THREE.Vector3(0, 0.46, -0.25),
        new THREE.Vector3(0, 0.94, 0.25),
        0.022,
        steelMat
      );
      this.addBracedStrut(
        abutment,
        new THREE.Vector3(0, 0.46, 0.25),
        new THREE.Vector3(0, 0.94, -0.25),
        0.022,
        steelMat
      );
      const centerGusset = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.045, 0.09, 0.09)),
        brassMat
      );
      centerGusset.position.y = 0.70;

      // Riveted steel cross-head girder under viaduct girders
      const cap = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.38, 0.075, 0.92)),
        steelMat
      );
      cap.position.y = deckY - 0.195;

      // Articulated brass & cast-iron rocker bearing shoes under both viaduct girders
      for (const zOff of [-0.415, 0.415]) {
        const saddle = new THREE.Mesh(
          this.trackGeom(new THREE.BoxGeometry(0.14, 0.022, 0.09)),
          castIronMat
        );
        saddle.position.set(0, deckY - 0.155, zOff);

        const pin = new THREE.Mesh(
          this.trackGeom(new THREE.CylinderGeometry(0.015, 0.015, 0.15, 10)),
          brassMat
        );
        pin.rotation.z = Math.PI / 2;
        pin.position.set(0, deckY - 0.146, zOff);
        abutment.add(saddle, pin);
      }

      // Riveted abutment arch-spring bearing shoes facing inward
      for (const zOff of [-0.36, 0.36]) {
        const springShoe = new THREE.Mesh(
          this.trackGeom(new THREE.BoxGeometry(0.11, 0.12, 0.10)),
          castIronMat
        );
        springShoe.position.set(-side * 0.14, 0.46, zOff);
        const springBrassPin = new THREE.Mesh(
          this.trackGeom(new THREE.CylinderGeometry(0.018, 0.018, 0.11, 10)),
          brassMat
        );
        springBrassPin.rotation.x = Math.PI / 2;
        springBrassPin.position.set(-side * 0.14, 0.47, zOff);
        abutment.add(springShoe, springBrassPin);
      }

      abutment.add(stoneFoot, ironPedestal, centerGusset, cap);
      archGroup.add(abutment);
    }

    // Slender twin steel parabolic arch ribs with brass extrados trim & radial web bracing
    const halfSpan = pierX - 0.14; // 2.62
    const springY = 0.48;
    const crownY = deckY - 0.21; // 1.34

    // Ornamental beveled octagonal brass keystone medallion shape
    const keystoneShape = new THREE.Shape();
    const kw = 0.082;
    const kh = 0.095;
    const kc = 0.024;
    keystoneShape.moveTo(-kw + kc, -kh);
    keystoneShape.lineTo(kw - kc, -kh);
    keystoneShape.lineTo(kw, -kh + kc);
    keystoneShape.lineTo(kw, kh - kc);
    keystoneShape.lineTo(kw - kc, kh);
    keystoneShape.lineTo(-kw + kc, kh);
    keystoneShape.lineTo(-kw, kh - kc);
    keystoneShape.lineTo(-kw, -kh + kc);
    keystoneShape.closePath();

    for (const zOff of [-0.36, 0.36]) {
      const upperPts: THREE.Vector3[] = [];
      const lowerPts: THREE.Vector3[] = [];
      const extradosPts: THREE.Vector3[] = [];
      const steps = 28;
      for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * 2 - 1; // -1..+1
        const x = t * halfSpan;
        const y = crownY - (crownY - springY) * t * t;
        upperPts.push(new THREE.Vector3(x, y, zCenter + zOff));
        extradosPts.push(new THREE.Vector3(x, y + 0.028, zCenter + zOff));
        lowerPts.push(new THREE.Vector3(x, Math.max(0.35, y - 0.10), zCenter + zOff));
      }

      const upperCurve = new THREE.CatmullRomCurve3(upperPts);
      const upperRib = new THREE.Mesh(
        this.trackGeom(new THREE.TubeGeometry(upperCurve, 20, 0.028, 5, false)),
        steelMat
      );
      upperRib.userData['castsTrackShadow'] = true;
      upperRib.castShadow = true;
      archGroup.add(upperRib);

      const extradosCurve = new THREE.CatmullRomCurve3(extradosPts);
      const extradosTrim = new THREE.Mesh(
        this.trackGeom(new THREE.TubeGeometry(extradosCurve, 20, 0.010, 4, false)),
        brassMat
      );
      archGroup.add(extradosTrim);

      const lowerCurve = new THREE.CatmullRomCurve3(lowerPts);
      const lowerRib = new THREE.Mesh(
        this.trackGeom(new THREE.TubeGeometry(lowerCurve, 18, 0.019, 4, false)),
        steelMat
      );
      archGroup.add(lowerRib);

      // Delicate radial & diagonal truss web bracing between upper and lower arch ribs
      for (let i = 0; i < steps; i += 2) {
        if (Math.abs(i - steps / 2) <= 1) continue;
        this.addBracedStrut(archGroup, lowerPts[i], upperPts[i], 0.011, steelMat);
        if (i + 2 <= steps) {
          this.addBracedStrut(archGroup, lowerPts[i], upperPts[i + 2], 0.010, steelMat);
        }
      }

      // Slim vertical steel spandrel struts connecting upper arch rib to viaduct girder
      const strutCount = 12;
      for (let s = 1; s < strutCount; s++) {
        const t = (s / strutCount) * 2 - 1;
        if (Math.abs(t) < 0.14) continue; // Keep crown clear around keystone
        const x = t * halfSpan;
        const archY = crownY - (crownY - springY) * t * t;
        const topY = deckY - 0.14;
        const h = topY - archY;
        if (h > 0.05) {
          const strut = new THREE.Mesh(
            this.trackGeom(new THREE.CylinderGeometry(0.011, 0.013, h, 6)),
            steelMat
          );
          strut.position.set(x, archY + h * 0.5, zCenter + zOff);
          archGroup.add(strut);
        }
      }

      // Ornamental aged-brass central keystone medallion at X = 0
      const keystoneBack = new THREE.Mesh(
        this.trackGeom(
          new THREE.ExtrudeGeometry(keystoneShape, {
            depth: 0.055,
            bevelEnabled: true,
            bevelSize: 0.008,
            bevelThickness: 0.008,
            bevelSegments: 2,
          }).translate(0, 0, -0.0275)
        ),
        castIronMat
      );
      keystoneBack.position.set(0, crownY - 0.025, zCenter + zOff);

      const keystoneFace = new THREE.Mesh(
        this.trackGeom(
          new THREE.ExtrudeGeometry(keystoneShape, {
            depth: 0.068,
            bevelEnabled: true,
            bevelSize: 0.006,
            bevelThickness: 0.006,
            bevelSegments: 2,
          })
            .scale(0.82, 0.82, 1)
            .translate(0, 0, -0.034)
        ),
        brassMat
      );
      keystoneFace.position.set(0, crownY - 0.025, zCenter + zOff);

      const boss = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.028, 0.032, 0.088, 8)),
        brassMat
      );
      boss.rotation.x = Math.PI / 2;
      boss.position.set(0, crownY - 0.025, zCenter + zOff);

      archGroup.add(keystoneBack, keystoneFace, boss);
    }

    parent.add(archGroup);
  }

  private createViaductPier(
    frame: SampledTrackFrame,
    steelMat: THREE.Material,
    castIronMat: THREE.Material,
    brassMat: THREE.Material,
    stoneMat: THREE.Material
  ): THREE.Group {
    const pier = new THREE.Group();
    const deckY = frame.position.y;
    pier.position.set(frame.position.x, 0, frame.position.z);

    const xAxis = new THREE.Vector3().crossVectors(WORLD_UP, frame.tangent).normalize();
    const basis = new THREE.Matrix4().makeBasis(xAxis, WORLD_UP, frame.tangent);
    pier.quaternion.setFromRotationMatrix(basis);

    // Stepped stone + cast-iron pedestal footing seated cleanly at y = 0.0
    const stoneFooting = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.68, 0.065, 0.24)),
      stoneMat
    );
    stoneFooting.position.y = 0.0325;

    const ironPedestal = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.58, 0.045, 0.19)),
      castIronMat
    );
    ironPedestal.position.y = 0.0875;
    pier.add(stoneFooting, ironPedestal);

    // Slender twin structural steel columns
    const colHeight = Math.max(0.4, deckY - 0.30);
    const colBaseY = 0.11;
    const colTopY = colBaseY + colHeight;
    for (const side of [-1, 1]) {
      const colX = side * 0.25;
      const baseCollar = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.052, 0.062, 0.045, 8)),
        castIronMat
      );
      baseCollar.position.set(colX, 0.132, 0);

      const col = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.036, 0.044, colHeight, 8)),
        steelMat
      );
      col.position.set(colX, colBaseY + colHeight * 0.5, 0);
      col.userData['castsTrackShadow'] = true;
      col.castShadow = true;
      col.receiveShadow = true;

      pier.add(baseCollar, col);
    }

    // Horizontal tie struts & diagonal X-bracing between the twin steel columns
    const braceLowY = 0.34;
    const braceHighY = Math.max(0.7, colTopY - 0.06);
    for (const ty of [braceLowY, braceHighY]) {
      const tie = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.50, 0.032, 0.042)),
        steelMat
      );
      tie.position.y = ty;
      pier.add(tie);
    }
    this.addBracedStrut(
      pier,
      new THREE.Vector3(-0.24, braceLowY, 0),
      new THREE.Vector3(0.24, braceHighY, 0),
      0.019,
      steelMat
    );
    this.addBracedStrut(
      pier,
      new THREE.Vector3(0.24, braceLowY, 0),
      new THREE.Vector3(-0.24, braceHighY, 0),
      0.019,
      steelMat
    );
    const centerGusset = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.085, 0.085, 0.032)),
      brassMat
    );
    centerGusset.position.y = (braceLowY + braceHighY) * 0.5;
    pier.add(centerGusset);

    // Riveted steel cross-head girder + knee gussets + articulated rocker bearing shoes
    const capY = deckY - 0.205;
    const cap = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.86, 0.068, 0.15)),
      steelMat
    );
    cap.position.y = capY;
    pier.add(cap);

    for (const side of [-1, 1]) {
      // Knee brace under girder overhang
      this.addBracedStrut(
        pier,
        new THREE.Vector3(side * 0.25, capY - 0.14, 0),
        new THREE.Vector3(side * 0.39, capY - 0.02, 0),
        0.022,
        steelMat
      );

      // Articulated steel & brass rocker bearing shoe directly beneath viaduct side girder
      const shoeX = side * 0.415;
      const saddle = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.082, 0.020, 0.13)),
        castIronMat
      );
      saddle.position.set(shoeX, deckY - 0.165, 0);

      const rockerPin = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.014, 0.014, 0.125, 10)),
        brassMat
      );
      rockerPin.rotation.x = Math.PI / 2;
      rockerPin.position.set(shoeX, deckY - 0.153, 0);

      const bolster = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.072, 0.014, 0.12)),
        steelMat
      );
      bolster.position.set(shoeX, deckY - 0.145, 0);

      pier.add(saddle, rockerPin, bolster);
    }

    return pier;
  }

  private addSpandrelArchBetween(
    parent: THREE.Group,
    fA: SampledTrackFrame,
    fB: SampledTrackFrame,
    steelMat: THREE.Material,
    brassMat: THREE.Material
  ): void {
    const deckY = (fA.position.y + fB.position.y) * 0.5;
    const springY = deckY - 0.56;
    const crownY = deckY - 0.19;

    for (const side of [-1, 1]) {
      const p0 = fA.position.clone().addScaledVector(fA.right, side * 0.39);
      const p1 = fB.position.clone().addScaledVector(fB.right, side * 0.39);
      const upperPts: THREE.Vector3[] = [];
      const lowerPts: THREE.Vector3[] = [];
      const steps = 14;
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const t = u * 2 - 1;
        const p = new THREE.Vector3().lerpVectors(p0, p1, u);
        const y = crownY - (crownY - springY) * t * t;
        upperPts.push(new THREE.Vector3(p.x, y, p.z));
        lowerPts.push(new THREE.Vector3(p.x, y - 0.065, p.z));
      }
      const upperRib = new THREE.Mesh(
        this.trackGeom(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(upperPts), 8, 0.019, 4, false)),
        steelMat
      );
      const lowerRib = new THREE.Mesh(
        this.trackGeom(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(lowerPts), 8, 0.012, 4, false)),
        steelMat
      );
      parent.add(upperRib, lowerRib);

      // Vertical steel spandrel web struts & haunch brass bearing collars
      for (const u of [0.2, 0.4, 0.6, 0.8]) {
        const t = u * 2 - 1;
        const p = new THREE.Vector3().lerpVectors(p0, p1, u);
        const archY = crownY - (crownY - springY) * t * t;
        const topY = deckY - 0.14;
        const h = topY - archY;
        if (h > 0.03) {
          const strut = new THREE.Mesh(
            this.trackGeom(new THREE.CylinderGeometry(0.0085, 0.010, h, 5)),
            steelMat
          );
          strut.position.set(p.x, archY + h * 0.5, p.z);
          parent.add(strut);
        }
      }

      for (const endPt of [upperPts[0], upperPts[upperPts.length - 1]]) {
        const shoe = new THREE.Mesh(
          this.trackGeom(new THREE.BoxGeometry(0.055, 0.045, 0.055)),
          brassMat
        );
        shoe.position.copy(endPt);
        parent.add(shoe);
      }
    }
  }

  private isPierPositionClear(
    pos: THREE.Vector3,
    groundTrackPoints: readonly THREE.Vector3[]
  ): boolean {
    // 1. Strictly preserve Grand Central Arch clear span
    const arch = LANDMARKS.grandViaductCentralArch;
    if (
      Math.abs(pos.z - arch.z) < 0.9 &&
      pos.x > arch.clearSpanMinX - 0.4 &&
      pos.x < arch.clearSpanMaxX + 0.4
    ) {
      return false;
    }

    // 2. Keep clear of East Microchip Tunnel Portal mouth
    const portal = LANDMARKS.eastTunnelPortal.center;
    if (Math.hypot(pos.x - portal[0], pos.z - portal[2]) < 1.35) {
      return false;
    }

    // 3. Keep clear of Silicon Central front stairs & hall
    const sc = LANDMARKS.siliconCentralStation;
    if (
      pos.x > sc.minX - 0.25 &&
      pos.x < sc.maxX + 0.25 &&
      pos.z > sc.minZ - 0.25 &&
      pos.z < sc.stairsFrontZ + 0.3
    ) {
      return false;
    }

    // 4. Keep clear of ALL ground & siding track edges (minimum 0.76 horizontal radius)
    const minTrackDistSq = 0.76 * 0.76;
    for (let i = 0; i < groundTrackPoints.length; i++) {
      const gp = groundTrackPoints[i];
      const dx = pos.x - gp.x;
      const dz = pos.z - gp.z;
      if (dx * dx + dz * dz < minTrackDistSq) {
        return false;
      }
    }

    // 5. Keep clear of pedestrian crossings
    for (const cr of CROSSINGS) {
      const dx = pos.x - cr.position[0];
      const dz = pos.z - cr.position[2];
      if (dx * dx + dz * dz < 1.15 * 1.15) {
        return false;
      }
    }

    return true;
  }

  private buildBufferStop(
    steelMat: THREE.Material,
    castIronMat: THREE.Material,
    brassMat: THREE.Material,
    lampMat: THREE.Material
  ): void {
    const sidingFrames = this.edgeFrames.get('E_SIDING_MAIN');
    if (!sidingFrames || sidingFrames.length === 0) return;

    const endFrame = sidingFrames[sidingFrames.length - 1];
    const bufferGroup = new THREE.Group();
    bufferGroup.name = 'MaintenanceSidingBufferStop';
    bufferGroup.position.copy(endFrame.position);

    const xAxis = new THREE.Vector3().crossVectors(endFrame.up, endFrame.tangent).normalize();
    const basis = new THREE.Matrix4().makeBasis(xAxis, endFrame.up, endFrame.tangent);
    bufferGroup.quaternion.setFromRotationMatrix(basis);

    const gussetShape = new THREE.Shape();
    gussetShape.moveTo(-0.04, 0);
    gussetShape.lineTo(0.06, 0);
    gussetShape.lineTo(0, 0.08);
    gussetShape.closePath();
    const gussetGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(gussetShape, { depth: 0.014, bevelEnabled: false })
        .rotateY(Math.PI / 2)
        .translate(-0.007, 0, 0)
    );

    // Diagonal steel A-frame struts, rail-clamp shoes & spring-loaded brass buffers
    for (const side of [-1, 1]) {
      const x = side * WORLD_SCALE.RAIL_HALF_GAUGE;

      const frontShoe = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.056, 0.030, 0.072)),
        castIronMat
      );
      frontShoe.position.set(x, 0.032, -0.075);

      const rearShoe = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.056, 0.030, 0.072)),
        castIronMat
      );
      rearShoe.position.set(x, 0.032, 0.165);

      const frontStrut = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.034, 0.22, 0.036)),
        steelMat
      );
      frontStrut.position.set(x, 0.125, -0.052);
      frontStrut.rotation.x = 0.24;

      const rearStrut = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.034, 0.26, 0.036)),
        steelMat
      );
      rearStrut.position.set(x, 0.125, 0.092);
      rearStrut.rotation.x = -0.56;

      const shoeGusset = new THREE.Mesh(gussetGeom, castIronMat);
      shoeGusset.position.set(x, 0.042, 0.14);

      const topGusset = new THREE.Mesh(gussetGeom, steelMat);
      topGusset.position.set(x, 0.165, 0.0);

      // Twin spring-loaded round brass buffer heads facing approaching trains (-Z)
      const bufferSleeve = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.036, 0.042, 0.052, 10)),
        castIronMat
      );
      bufferSleeve.rotation.x = Math.PI / 2;
      bufferSleeve.position.set(x, 0.20, -0.088);

      const bufferPlunger = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.024, 0.024, 0.046, 10)),
        brassMat
      );
      bufferPlunger.rotation.x = Math.PI / 2;
      bufferPlunger.position.set(x, 0.20, -0.125);

      for (const sz of [-0.118, -0.132]) {
        const springRing = new THREE.Mesh(
          this.trackGeom(new THREE.TorusGeometry(0.027, 0.0045, 6, 12)),
          brassMat
        );
        springRing.position.set(x, 0.20, sz);
        bufferGroup.add(springRing);
      }

      const bufferPlate = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.050, 0.046, 0.016, 12)),
        brassMat
      );
      bufferPlate.rotation.x = Math.PI / 2;
      bufferPlate.position.set(x, 0.20, -0.152);

      bufferGroup.add(
        frontShoe,
        rearShoe,
        frontStrut,
        rearStrut,
        shoeGusset,
        topGusset,
        bufferSleeve,
        bufferPlunger,
        bufferPlate
      );
    }

    // Riveted steel I-beam cross-beam
    const beamWeb = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.52, 0.068, 0.038)),
      steelMat
    );
    beamWeb.position.set(0, 0.20, -0.04);
    const beamTopFlange = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.53, 0.014, 0.058)),
      steelMat
    );
    beamTopFlange.position.set(0, 0.236, -0.04);
    const beamBotFlange = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.53, 0.014, 0.058)),
      steelMat
    );
    beamBotFlange.position.set(0, 0.164, -0.04);
    bufferGroup.add(beamWeb, beamTopFlange, beamBotFlange);

    // Brass rivets on cross-beam front face
    const rivetGeom = this.trackGeom(new THREE.CylinderGeometry(0.005, 0.005, 0.010, 6));
    rivetGeom.rotateX(Math.PI / 2);
    for (const rx of [-0.22, -0.09, 0.09, 0.22]) {
      for (const ry of [0.184, 0.216]) {
        const rivet = new THREE.Mesh(rivetGeom, brassMat);
        rivet.position.set(rx, ry, -0.062);
        bufferGroup.add(rivet);
      }
    }

    // Red/amber end-of-track marker lamp with cast-iron hood & brass bezel
    const redMarkerMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ff4238',
        emissive: '#ff2b22',
        emissiveIntensity: 1.9,
        roughness: 0.25,
      })
    );
    const lampStem = new THREE.Mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.012, 0.015, 0.035, 8)),
      steelMat
    );
    lampStem.position.set(0, 0.256, -0.035);

    const lampHousing = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.068, 0.068, 0.058)),
      castIronMat
    );
    lampHousing.position.set(0, 0.298, -0.035);

    const lampHood = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.078, 0.012, 0.072)),
      steelMat
    );
    lampHood.position.set(0, 0.334, -0.040);

    const bezel = new THREE.Mesh(
      this.trackGeom(new THREE.TorusGeometry(0.023, 0.005, 6, 12)),
      brassMat
    );
    bezel.position.set(0, 0.298, -0.064);

    const lampLens = new THREE.Mesh(
      this.trackGeom(new THREE.SphereGeometry(0.020, 8, 8)),
      redMarkerMat
    );
    lampLens.position.set(0, 0.298, -0.062);

    const rearAmberLens = new THREE.Mesh(
      this.trackGeom(new THREE.SphereGeometry(0.012, 6, 6)),
      lampMat
    );
    rearAmberLens.position.set(0, 0.298, -0.005);

    bufferGroup.add(lampStem, lampHousing, lampHood, bezel, lampLens, rearAmberLens);

    const mergedBuffer = buildMergedGroupByMaterial(bufferGroup, {
      name: 'MaintenanceSidingBufferStop',
      receiveShadow: true,
      trackGeometry: (g) => this.trackGeom(g),
    });
    mergedBuffer.position.copy(bufferGroup.position);
    mergedBuffer.quaternion.copy(bufferGroup.quaternion);
    this.group.add(mergedBuffer);
  }

  private buildTracksideDetails(
    steelMat: THREE.Material,
    castIronMat: THREE.Material,
    brassMat: THREE.Material,
    copperMat: THREE.Material,
    stoneMat: THREE.Material,
    safetyYellowMat: THREE.Material,
    amberLedMat: THREE.Material
  ): void {
    const detailsGroup = new THREE.Group();
    detailsGroup.name = 'TracksideElectricalDetails';

    // 1. Recessed concrete & steel-lidded trackside cable troughs paralleling SW-1, CR-1, and SW-2
    const troughSpans: ReadonlyArray<{
      edgeId: string;
      side: 1 | -1;
      startFrac: number;
      endFrac: number;
      offset: number;
    }> = [
      { edgeId: 'E_A_SW_LINK', side: 1, startFrac: 0.36, endFrac: 0.84, offset: 0.44 },
      { edgeId: 'E_A_SOUTH_HERO', side: 1, startFrac: 0.08, endFrac: 0.36, offset: 0.44 },
      { edgeId: 'E_A_SOUTH_HERO', side: 1, startFrac: 0.66, endFrac: 0.92, offset: 0.44 },
      { edgeId: 'E_A_SE_CURVE', side: 1, startFrac: 0.64, endFrac: 0.86, offset: 0.44 },
    ];

    const troughBodyProfile: ReadonlyArray<readonly [number, number]> = [
      [-0.038, 0.014],
      [0.038, 0.014],
      [0.042, 0.0],
      [-0.042, 0.0],
    ];
    const troughData = { positions: [] as number[], normals: [] as number[], uvs: [] as number[], indices: [] as number[] };
    const lidGeom = this.trackGeom(new THREE.BoxGeometry(0.056, 0.005, 0.21));
    const troughBasis = new THREE.Matrix4();

    for (const span of troughSpans) {
      const frames = this.edgeFrames.get(span.edgeId);
      if (!frames || frames.length < 2) continue;
      const totalLen = frames[frames.length - 1].distance;
      const minD = totalLen * span.startFrac;
      const maxD = totalLen * span.endFrac;
      const subFrames = frames.filter((f) => f.distance >= minD && f.distance <= maxD);
      if (subFrames.length < 2) continue;

      appendSweptProfile(troughData, subFrames, {
        profile: troughBodyProfile,
        lateralShift: span.side * span.offset,
        closed: true,
        hardEdges: true,
        capEnds: true,
      });

      // Segmented steel checker-plate lid covers along trough
      for (let d = minD + 0.12; d <= maxD - 0.12; d += 0.24) {
        const f = this.sampleFrameAtDistance(frames, d);
        const lid = new THREE.Mesh(lidGeom, steelMat);
        lid.position.copy(f.position).addScaledVector(f.right, span.side * span.offset);
        lid.position.y = 0.0165;
        const xAxis = new THREE.Vector3().crossVectors(f.up, f.tangent).normalize();
        troughBasis.makeBasis(xAxis, f.up, f.tangent);
        lid.quaternion.setFromRotationMatrix(troughBasis);
        detailsGroup.add(lid);
      }
    }

    if (troughData.positions.length > 0) {
      const troughMesh = new THREE.Mesh(this.trackGeom(finalizeMergedGeometry(troughData)), stoneMat);
      troughMesh.receiveShadow = true;
      detailsGroup.add(troughMesh);
    }

    // 2. Richer trackside relay cabinets (louvers, door handles, padlock hasp, glands, warning plates, copper conduits)
    const rng = new SeededRandom(77312);
    const placements: Array<{ edgeId: string; frac: number; side: 1 | -1 }> = [
      { edgeId: 'E_A_SOUTH_HERO', frac: 0.16, side: 1 },
      { edgeId: 'E_A_SOUTH_HERO', frac: 0.78, side: 1 },
      { edgeId: SIGNATURE_OVERLOOK.edgeId, frac: 0.72, side: 1 },
      { edgeId: 'E_A_NORTH_MAIN', frac: 0.32, side: -1 },
      { edgeId: 'E_A_NORTH_MAIN', frac: 0.68, side: -1 },
      { edgeId: 'E_A_WEST_SOUTH', frac: 0.72, side: 1 },
      { edgeId: 'E_B_DIV_APPROACH', frac: 0.22, side: -1 },
      { edgeId: 'E_B_EAST_MERGE', frac: 0.48, side: 1 },
      { edgeId: 'E_SIDING_MAIN', frac: 0.55, side: 1 },
    ];

    const plinthGeom = this.trackGeom(new THREE.BoxGeometry(0.175, 0.022, 0.135));
    const bodyGeom = this.trackGeom(new THREE.BoxGeometry(0.156, 0.148, 0.116));
    const doorGeom = this.trackGeom(new THREE.BoxGeometry(0.010, 0.122, 0.094));
    const lidGeomCab = this.trackGeom(new THREE.BoxGeometry(0.178, 0.018, 0.138));
    const louverGeom = this.trackGeom(new THREE.BoxGeometry(0.056, 0.008, 0.008));
    const handleGeom = this.trackGeom(new THREE.BoxGeometry(0.012, 0.028, 0.009));
    const haspGeom = this.trackGeom(new THREE.CylinderGeometry(0.008, 0.008, 0.008, 6));
    haspGeom.rotateZ(Math.PI / 2);
    const warningGeom = this.trackGeom(new THREE.BoxGeometry(0.006, 0.024, 0.036));
    const glandGeom = this.trackGeom(new THREE.CylinderGeometry(0.014, 0.014, 0.022, 6));
    glandGeom.rotateZ(Math.PI / 2);
    const ledGeom = this.trackGeom(new THREE.SphereGeometry(0.010, 6, 6));
    const bootGeom = this.trackGeom(new THREE.CylinderGeometry(0.018, 0.022, 0.020, 8));

    for (const item of placements) {
      const frames = this.edgeFrames.get(item.edgeId);
      if (!frames || frames.length < 2) continue;
      const totalLen = frames[frames.length - 1].distance;
      const f = this.sampleFrameAtDistance(frames, totalLen * item.frac);

      // Avoid stations & crossings
      let tooClose = false;
      for (const cr of CROSSINGS) {
        if (Math.hypot(f.position.x - cr.position[0], f.position.z - cr.position[2]) < 0.85) {
          tooClose = true;
          break;
        }
      }
      for (const st of STATIONS) {
        if (Math.hypot(f.position.x - st.position[0], f.position.z - st.position[2]) < 0.95) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const lateral = item.side * (0.52 + rng.next() * 0.06);
      const boxGroup = new THREE.Group();
      boxGroup.position.copy(f.position).addScaledVector(f.right, lateral);
      const boxXAxis = new THREE.Vector3().crossVectors(f.up, f.tangent).normalize();
      const basis = new THREE.Matrix4().makeBasis(boxXAxis, f.up, f.tangent);
      boxGroup.quaternion.setFromRotationMatrix(basis);

      // Local +item.side faces the track (since boxXAxis = -f.right)
      const faceX = item.side;

      const plinth = new THREE.Mesh(plinthGeom, castIronMat);
      plinth.position.y = 0.011;

      const body = new THREE.Mesh(bodyGeom, steelMat);
      body.position.y = 0.095;
      body.castShadow = true;
      body.receiveShadow = true;

      const door = new THREE.Mesh(doorGeom, castIronMat);
      door.position.set(faceX * 0.077, 0.095, 0);

      const lid = new THREE.Mesh(lidGeomCab, brassMat);
      lid.position.y = 0.176;

      // Cooling louvers on both side panels
      for (const zSide of [-1, 1]) {
        for (let lv = 0; lv < 3; lv++) {
          const louver = new THREE.Mesh(louverGeom, castIronMat);
          louver.position.set(0, 0.058 + lv * 0.020, zSide * 0.059);
          louver.rotation.x = zSide * 0.35;
          boxGroup.add(louver);
        }
      }

      // Door handle, padlock hasp, warning stencil plate & status LED
      const handle = new THREE.Mesh(handleGeom, brassMat);
      handle.position.set(faceX * 0.084, 0.095, -0.032);

      const hasp = new THREE.Mesh(haspGeom, brassMat);
      hasp.position.set(faceX * 0.085, 0.072, -0.032);

      const warningPlate = new THREE.Mesh(warningGeom, safetyYellowMat);
      warningPlate.position.set(faceX * 0.083, 0.125, 0.012);

      const led = new THREE.Mesh(ledGeom, amberLedMat);
      led.position.set(faceX * 0.084, 0.145, -0.030);

      // Conduit entry gland + curved copper conduit routing cleanly to trough/signal
      const gland = new THREE.Mesh(glandGeom, brassMat);
      gland.position.set(faceX * 0.082, 0.042, 0.025);

      const conduitCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(faceX * 0.085, 0.042, 0.025),
        new THREE.Vector3(faceX * 0.13, 0.040, 0.025),
        new THREE.Vector3(faceX * 0.145, 0.016, 0.025),
        new THREE.Vector3(faceX * 0.21, 0.014, 0.025),
      ]);
      const conduitPipe = new THREE.Mesh(
        this.trackGeom(new THREE.TubeGeometry(conduitCurve, 12, 0.0085, 6, false)),
        copperMat
      );
      const boot = new THREE.Mesh(bootGeom, castIronMat);
      boot.position.set(faceX * 0.21, 0.010, 0.025);

      boxGroup.add(
        plinth,
        body,
        door,
        lid,
        handle,
        hasp,
        warningPlate,
        led,
        gland,
        conduitPipe,
        boot
      );

      // If a ground signal sits nearby on the same side, run a clean copper conduit pipe to its base!
      const boxWorldPos = boxGroup.position;
      for (const sig of SIGNALS) {
        if (sig.position[1] > 0.2 || sig.isDwarf) continue;
        const dSig = Math.hypot(sig.position[0] - boxWorldPos.x, sig.position[2] - boxWorldPos.z);
        if (dSig > 0.2 && dSig < 0.95) {
          const invQuat = boxGroup.quaternion.clone().invert();
          const localSig = new THREE.Vector3(
            sig.position[0] - boxWorldPos.x,
            0.015,
            sig.position[2] - boxWorldPos.z
          ).applyQuaternion(invQuat);
          const midPt = new THREE.Vector3(
            (faceX * 0.14 + localSig.x) * 0.5,
            0.015,
            localSig.z * 0.5
          );
          const sigCurve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(faceX * 0.082, 0.042, -0.022),
            new THREE.Vector3(faceX * 0.13, 0.018, -0.022),
            midPt,
            localSig,
          ]);
          const sigPipe = new THREE.Mesh(
            this.trackGeom(new THREE.TubeGeometry(sigCurve, 14, 0.008, 6, false)),
            copperMat
          );
          boxGroup.add(sigPipe);
          break;
        }
      }

      detailsGroup.add(boxGroup);
    }

    const mergedDetails = buildMergedGroupByMaterial(detailsGroup, {
      name: 'TracksideElectricalDetails',
      receiveShadow: true,
      trackGeometry: (g) => this.trackGeom(g),
    });
    this.group.add(mergedDetails);
  }

  private buildRouteHighlightRibbons(): void {
    const highlightEdgeIds = new Set([
      'E_A_SOUTH_HERO',
      'E_B_DIV_APPROACH',
      'E_B_CENTRAL_HALL',
      'E_SIDING_MAIN',
    ]);

    const ribbonProfile: ReadonlyArray<readonly [number, number]> = [
      [-0.036, 0.023],
      [0.036, 0.023],
    ];

    for (const edge of TRACK_EDGES) {
      if (!highlightEdgeIds.has(edge.id)) continue;
      const frames = this.edgeFrames.get(edge.id);
      if (!frames || frames.length < 2) continue;

      const data = {
        positions: [] as number[],
        normals: [] as number[],
        uvs: [] as number[],
        indices: [] as number[],
      };
      appendSweptProfile(data, frames, {
        profile: ribbonProfile,
        closed: false,
        hardEdges: true,
      });

      const geom = this.trackGeom(finalizeMergedGeometry(data));
      const mat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: '#ffd275',
          transparent: true,
          opacity: 0.03,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
        })
      );
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = `RouteRibbon_${edge.id}`;
      mesh.renderOrder = 2;
      this.group.add(mesh);
      this.routeRibbons.push({
        edgeId: edge.id,
        blockId: edge.blockId,
        mesh,
        material: mat,
      });
    }
  }

  private sampleFrameAtDistance(
    frames: readonly SampledTrackFrame[],
    dist: number
  ): SampledTrackFrame {
    if (dist <= frames[0].distance) return frames[0];
    const last = frames[frames.length - 1];
    if (dist >= last.distance) return last;

    let lo = 0;
    let hi = frames.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].distance <= dist) lo = mid;
      else hi = mid;
    }
    const f0 = frames[lo];
    const f1 = frames[hi];
    const span = Math.max(1e-5, f1.distance - f0.distance);
    const alpha = (dist - f0.distance) / span;

    return {
      position: f0.position.clone().lerp(f1.position, alpha),
      tangent: f0.tangent.clone().lerp(f1.tangent, alpha).normalize(),
      right: f0.right.clone().lerp(f1.right, alpha).normalize(),
      up: f0.up.clone().lerp(f1.up, alpha).normalize(),
      distance: dist,
    };
  }
}
