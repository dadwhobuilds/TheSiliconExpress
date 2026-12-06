import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { QualitySettings } from '@/types/contracts';
import {
  createAntiqueGlobeTexture,
  createArchitecturalWindowTexture,
  createBrushedMetalTextures,
  createGlassReflectionTexture,
  createHoneycombTextures,
  createMicrofinishTexture,
  createMotherboardTextures,
  createPlatformStoneTextures,
  createRainyWindowTexture,
  createWalnutWoodTextures,
  type TextureBundle,
} from '@/materials/ProceduralTextures';

/**
 * Normalizes a BufferGeometry (non-indexed, position + normal + uv only)
 * so Three.js mergeGeometries succeeds cleanly across mixed primitives.
 */
function normalizeGeometryForMerge(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geom = source.index ? source.toNonIndexed() : source.clone();
  if (!geom.attributes.normal) {
    geom.computeVertexNormals();
  }
  const posCount = geom.attributes.position.count;
  if (!geom.attributes.uv) {
    geom.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
  }
  for (const attrName of Object.keys(geom.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      geom.deleteAttribute(attrName);
    }
  }
  return geom;
}

/**
 * Merges all static Mesh descendants inside `container` grouped by
 * (material, castShadow, receiveShadow), preserving lights, InstancedMeshes,
 * and any objects listed in `skipSet`. Dramatically cuts draw calls while
 * keeping the parent container's bounding box intact for raycast picking.
 */
export function mergeStaticGroupMeshes(
  container: THREE.Group,
  trackedGeometries: THREE.BufferGeometry[],
  skipSet?: ReadonlySet<THREE.Object3D>
): void {
  container.updateMatrixWorld(true);
  const invRoot = container.matrixWorld.clone().invert();

  const isSkipped = (obj: THREE.Object3D): boolean => {
    if (!skipSet) return false;
    let cur: THREE.Object3D | null = obj;
    while (cur && cur !== container) {
      if (skipSet.has(cur)) return true;
      cur = cur.parent;
    }
    return false;
  };

  interface Bucket {
    material: THREE.Material;
    castShadow: boolean;
    receiveShadow: boolean;
    geometries: THREE.BufferGeometry[];
  }

  const buckets = new Map<string, Bucket>();
  const meshesToRemove: THREE.Mesh[] = [];

  container.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj instanceof THREE.InstancedMesh) return;
    if (Array.isArray(obj.material)) return;
    if (isSkipped(obj)) return;

    const mat = obj.material;
    const key = `${mat.uuid}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: mat,
        castShadow: obj.castShadow,
        receiveShadow: obj.receiveShadow,
        geometries: [],
      };
      buckets.set(key, bucket);
    }

    const relMatrix = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
    const cloned = normalizeGeometryForMerge(obj.geometry);
    cloned.applyMatrix4(relMatrix);
    bucket.geometries.push(cloned);
    meshesToRemove.push(obj);
  });

  if (meshesToRemove.length <= buckets.size) {
    // Nothing worthwhile to merge — clean up temp clones
    for (const b of buckets.values()) {
      for (const g of b.geometries) g.dispose();
    }
    return;
  }

  for (const mesh of meshesToRemove) {
    mesh.parent?.remove(mesh);
  }

  // Prune empty non-skipped sub-groups left behind
  const pruneEmpty = (node: THREE.Object3D): void => {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (child instanceof THREE.Group && !isSkipped(child)) {
        pruneEmpty(child);
        if (child.children.length === 0) {
          node.remove(child);
        }
      }
    }
  };
  pruneEmpty(container);

  for (const bucket of buckets.values()) {
    const merged = mergeGeometries(bucket.geometries, false);
    for (const g of bucket.geometries) g.dispose();
    if (!merged) continue;
    trackedGeometries.push(merged);
    const mergedMesh = new THREE.Mesh(merged, bucket.material);
    mergedMesh.castShadow = bucket.castShadow;
    mergedMesh.receiveShadow = bucket.receiveShadow;
    container.add(mergedMesh);
  }
}

/**
 * Shared PBR material library enforcing the museum-grade warm architectural palette:
 * - Dark brushed graphite: #1f242c
 * - Dark slate-green PCB: #0d221c
 * - Gleaming aged brass: #cfa04a
 * - Polished / oxidized copper: #c8743d
 * - Brushed silver: #c9d0d8
 * - Warm amber glow: #ffbe66
 * - Cream architectural glass glow: #ffe6b3
 */
export class MaterialLibrary {
  // Core structural metals
  readonly brushedGraphite: THREE.MeshStandardMaterial;
  readonly darkChassisInner: THREE.MeshStandardMaterial;
  readonly chamferTrimMetal: THREE.MeshStandardMaterial;
  readonly agedBrass: THREE.MeshStandardMaterial;
  readonly antiqueDarkBrass: THREE.MeshStandardMaterial;
  readonly polishedCopper: THREE.MeshStandardMaterial;
  readonly oxidizedCopper: THREE.MeshStandardMaterial;
  readonly brushedSilver: THREE.MeshStandardMaterial;
  readonly darkGunmetal: THREE.MeshStandardMaterial;
  readonly matteBlackRubber: THREE.MeshStandardMaterial;
  readonly honeycombGrille: THREE.MeshStandardMaterial;

  // Electronics & PCB
  readonly pcbDeck: THREE.MeshStandardMaterial;
  readonly pcbBackplane: THREE.MeshStandardMaterial;
  readonly icPackageDark: THREE.MeshStandardMaterial;
  readonly capacitorBody: THREE.MeshStandardMaterial;
  readonly capacitorTopAluminum: THREE.MeshStandardMaterial;
  readonly goldContacts: THREE.MeshStandardMaterial;
  readonly braidedCableSheath: THREE.MeshStandardMaterial;

  // Glass & luminous elements
  readonly temperedCaseGlass: THREE.MeshPhysicalMaterial;
  readonly glassSheenTexture: THREE.Texture;
  readonly stationVaultGlass: THREE.MeshPhysicalMaterial;
  readonly canopyGlass: THREE.MeshPhysicalMaterial;
  readonly warmAmberEmissive: THREE.MeshStandardMaterial;
  readonly stairRiserGlow: THREE.MeshStandardMaterial;
  readonly creamGlowEmissive: THREE.MeshStandardMaterial;
  readonly cpuEdgeGlow: THREE.MeshStandardMaterial;
  readonly ramLightStrip: THREE.MeshStandardMaterial;
  readonly fanRimGlow: THREE.MeshStandardMaterial;
  readonly chandelierBulb: THREE.MeshStandardMaterial;
  readonly canopyBulb: THREE.MeshStandardMaterial;

  // Architecture & environment
  readonly walnutDesk: THREE.MeshStandardMaterial;
  readonly deskMatFabric: THREE.MeshStandardMaterial;
  readonly keycapMatte: THREE.MeshStandardMaterial;
  readonly ceramicEspresso: THREE.MeshStandardMaterial;
  readonly espressoLiquid: THREE.MeshStandardMaterial;
  readonly platformStone: THREE.MeshStandardMaterial;
  readonly benchWood: THREE.MeshStandardMaterial;
  readonly foliageDarkGreen: THREE.MeshStandardMaterial;
  readonly foliageMidGreen: THREE.MeshStandardMaterial;
  readonly terracottaPlanter: THREE.MeshStandardMaterial;
  readonly stationFacadeStone: THREE.MeshStandardMaterial;
  readonly buildingWindows: THREE.MeshStandardMaterial;
  readonly maintenanceYellow: THREE.MeshStandardMaterial;
  readonly cafeAwning: THREE.MeshStandardMaterial;
  readonly rainyWindowBackdrop: THREE.MeshStandardMaterial;
  readonly antiqueGlobe: THREE.MeshStandardMaterial;
  readonly studioWallDark: THREE.MeshStandardMaterial;
  readonly bookCovers: readonly THREE.MeshStandardMaterial[];

  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  constructor() {
    const walnut = this.trackBundle(createWalnutWoodTextures(101));
    const brushedH = this.trackBundle(createBrushedMetalTextures(202, false));
    const brushedV = this.trackBundle(createBrushedMetalTextures(209, true));
    const pcbDeckTex = this.trackBundle(createMotherboardTextures('deck', 303));
    const pcbBackTex = this.trackBundle(createMotherboardTextures('backplane', 309));
    const stone = this.trackBundle(createPlatformStoneTextures(404));
    const honeycomb = this.trackBundle(createHoneycombTextures());
    const rainyWin = this.trackBundle(createRainyWindowTexture(505));
    const globeTex = this.trackBundle(createAntiqueGlobeTexture(606));
    const windowGrid = this.trackBundle(createArchitecturalWindowTexture(707));
    const glassSheen = this.trackBundle(createGlassReflectionTexture());
    const copperFinish = createMicrofinishTexture('copper');
    const paintFinish = createMicrofinishTexture('paint');
    const rubberFinish = createMicrofinishTexture('rubber');
    const ceramicFinish = createMicrofinishTexture('ceramic');
    for (const texture of [copperFinish, paintFinish, rubberFinish, ceramicFinish]) {
      if (texture) this.ownedTextures.push(texture);
    }
    this.glassSheenTexture = glassSheen.map;

    // Structural metals (brightened brushed aluminum bezel so case silhouette pops crisply!)
    this.brushedGraphite = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#3c434e',
        metalness: 0.8,
        roughness: 0.3,
        roughnessMap: brushedH.roughnessMap,
        bumpMap: brushedH.bumpMap,
        bumpScale: 0.008,
      })
    );

    this.darkChassisInner = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#1b2028',
        metalness: 0.68,
        roughness: 0.46,
        roughnessMap: paintFinish,
        bumpMap: paintFinish,
        bumpScale: 0.002,
        side: THREE.DoubleSide,
      })
    );

    this.chamferTrimMetal = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#88929e',
        metalness: 0.9,
        roughness: 0.22,
        roughnessMap: brushedH.roughnessMap,
      })
    );

    this.agedBrass = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#bf9b5e',
        metalness: 0.9,
        roughness: 0.39,
        roughnessMap: brushedH.roughnessMap,
        bumpMap: brushedH.bumpMap,
        bumpScale: 0.0016,
      })
    );

    this.antiqueDarkBrass = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#806a48',
        metalness: 0.74,
        roughness: 0.51,
      })
    );

    this.polishedCopper = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ca875f',
        metalness: 0.92,
        roughness: 0.3,
        roughnessMap: brushedV.roughnessMap,
        bumpMap: brushedV.bumpMap,
        bumpScale: 0.0011,
      })
    );

    this.oxidizedCopper = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#98684d',
        metalness: 0.73,
        roughness: 0.58,
        roughnessMap: copperFinish,
        metalnessMap: copperFinish,
        bumpMap: copperFinish,
        bumpScale: 0.0015,
      })
    );

    this.brushedSilver = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#c9d0d8',
        metalness: 0.9,
        roughness: 0.31,
        roughnessMap: brushedH.roughnessMap,
        bumpMap: brushedH.bumpMap,
        bumpScale: 0.0013,
      })
    );

    this.darkGunmetal = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#2e343e',
        metalness: 0.8,
        roughness: 0.38,
      })
    );

    this.matteBlackRubber = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#16181c',
        metalness: 0,
        roughness: 0.86,
        roughnessMap: rubberFinish,
        bumpMap: rubberFinish,
        bumpScale: 0.002,
      })
    );

    this.honeycombGrille = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#1b2028',
        metalness: 0.78,
        roughness: 0.42,
        alphaMap: honeycomb.alphaMap,
        bumpMap: honeycomb.bumpMap,
        bumpScale: 0.02,
        transparent: true,
        alphaTest: 0.35,
        side: THREE.DoubleSide,
      })
    );

    // PCB & Hardware
    this.pcbDeck = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: pcbDeckTex.map,
        emissive: new THREE.Color('#ffbe66'),
        emissiveMap: pcbDeckTex.emissiveMap,
        emissiveIntensity: 0.28,
        roughnessMap: pcbDeckTex.roughnessMap,
        bumpMap: pcbDeckTex.bumpMap,
        metalnessMap: pcbDeckTex.metalnessMap,
        bumpScale: 0.0022,
        metalness: pcbDeckTex.metalnessMap ? 0.66 : 0,
        roughness: 0.81,
      })
    );

    this.pcbBackplane = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: pcbBackTex.map,
        emissive: new THREE.Color('#ffb85c'),
        emissiveMap: pcbBackTex.emissiveMap,
        emissiveIntensity: 0.7,
        roughnessMap: pcbBackTex.roughnessMap,
        bumpMap: pcbBackTex.bumpMap,
        metalnessMap: pcbBackTex.metalnessMap,
        bumpScale: 0.004,
        metalness: pcbBackTex.metalnessMap ? 0.7 : 0,
        roughness: 0.78,
      })
    );

    this.icPackageDark = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#292a2b',
        metalness: 0.02,
        roughness: 0.76,
      })
    );

    this.capacitorBody = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#363b42',
        metalness: 0.22,
        roughness: 0.48,
        roughnessMap: brushedV.roughnessMap,
      })
    );

    this.capacitorTopAluminum = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#bbc1c5',
        metalness: 0.9,
        roughness: 0.29,
        roughnessMap: brushedH.roughnessMap,
      })
    );

    this.goldContacts = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#c3a477',
        metalness: 0.89,
        roughness: 0.27,
      })
    );

    this.braidedCableSheath = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#464b54',
        metalness: 0.62,
        roughness: 0.46,
        bumpMap: brushedH.bumpMap,
        bumpScale: 0.015,
      })
    );

    // Glass & Emissives (crystal-clear architectural glass + photographic bloom-safe emissives!)
    this.temperedCaseGlass = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#d8e4f0',
        metalness: 0.05,
        roughness: 0.06,
        transmission: 0.92,
        ior: 1.5,
        thickness: 0.1,
        reflectivity: 0.65,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
      })
    );

    this.stationVaultGlass = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#fff5e0',
        emissive: new THREE.Color('#ffd38c'),
        emissiveIntensity: 0.04,
        metalness: 0.1,
        roughness: 0.12,
        transmission: 0.65,
        transparent: true,
        opacity: 0.28,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );

    this.canopyGlass = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        color: '#fff6e4',
        emissive: new THREE.Color('#000000'),
        emissiveIntensity: 0.0,
        metalness: 0.14,
        roughness: 0.1,
        reflectivity: 0.65,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );

    this.warmAmberEmissive = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#f2c174',
        emissive: new THREE.Color('#ee9f40'),
        emissiveIntensity: 1.25,
        roughness: 0.25,
        metalness: 0.1,
      })
    );

    this.stairRiserGlow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#f0b868',
        emissive: new THREE.Color('#e89a3e'),
        emissiveIntensity: 0.9,
        roughness: 0.28,
        metalness: 0.1,
      })
    );

    this.creamGlowEmissive = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#f2cc84',
        emissive: new THREE.Color('#e8b662'),
        emissiveIntensity: 0.85,
        roughness: 0.26,
        metalness: 0.08,
      })
    );

    this.cpuEdgeGlow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#f5c26e',
        emissive: new THREE.Color('#ea9634'),
        emissiveIntensity: 1.35,
        roughness: 0.22,
        metalness: 0.1,
      })
    );

    this.ramLightStrip = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#f5cf84',
        emissive: new THREE.Color('#e5a442'),
        emissiveIntensity: 1.15,
        roughness: 0.2,
        metalness: 0.12,
      })
    );

    this.fanRimGlow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#f5cc82',
        emissive: new THREE.Color('#e8a248'),
        emissiveIntensity: 1.2,
        roughness: 0.24,
        metalness: 0.1,
      })
    );

    this.chandelierBulb = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#fff1cc',
        emissive: new THREE.Color('#f2bc64'),
        emissiveIntensity: 1.45,
        roughness: 0.18,
      })
    );

    this.canopyBulb = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ffefc8',
        emissive: new THREE.Color('#eeb65e'),
        emissiveIntensity: 1.0,
        roughness: 0.22,
      })
    );

    // Desk & Architectural Materials
    this.walnutDesk = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: walnut.map,
        roughnessMap: walnut.roughnessMap,
        bumpMap: walnut.bumpMap,
        bumpScale: 0.014,
        roughness: 0.36,
        metalness: 0.06,
      })
    );

    this.deskMatFabric = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#1b1d22',
        roughness: 0.88,
        metalness: 0.04,
      })
    );

    this.keycapMatte = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#20242c',
        roughness: 0.62,
        metalness: 0.12,
      })
    );

    this.ceramicEspresso = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#22201e',
        roughness: 0.18,
        metalness: 0,
        roughnessMap: ceramicFinish,
        bumpMap: ceramicFinish,
        bumpScale: 0.001,
      })
    );

    this.espressoLiquid = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#3c2111',
        emissive: new THREE.Color('#281206'),
        emissiveIntensity: 0.3,
        roughness: 0.12,
        metalness: 0.05,
      })
    );

    this.platformStone = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: stone.map,
        roughnessMap: stone.roughnessMap,
        bumpMap: stone.bumpMap,
        bumpScale: 0.012,
        roughness: 0.62,
        metalness: 0.12,
      })
    );

    this.benchWood = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#6b4226',
        roughness: 0.56,
        metalness: 0.05,
      })
    );

    this.foliageDarkGreen = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#264428',
        roughness: 0.8,
        metalness: 0.02,
      })
    );

    this.foliageMidGreen = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#3a6134',
        roughness: 0.76,
        metalness: 0.02,
      })
    );

    this.terracottaPlanter = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#4b4036',
        roughness: 0.7,
        metalness: 0.1,
      })
    );

    this.stationFacadeStone = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#3d3934',
        roughness: 0.54,
        metalness: 0.22,
      })
    );

    this.buildingWindows = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: windowGrid.map,
        emissive: new THREE.Color('#f0be74'),
        emissiveMap: windowGrid.emissiveMap,
        emissiveIntensity: 0.82,
        roughness: 0.22,
        metalness: 0.36,
      })
    );

    this.maintenanceYellow = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#cfa134',
        roughness: 0.42,
        metalness: 0.32,
      })
    );

    this.cafeAwning = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#6e3222',
        roughness: 0.76,
        metalness: 0.04,
      })
    );

    this.rainyWindowBackdrop = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: rainyWin.map,
        emissive: new THREE.Color('#ffe0a8'),
        emissiveMap: rainyWin.emissiveMap,
        emissiveIntensity: 0.75,
        roughness: 0.2,
        metalness: 0.1,
      })
    );

    this.antiqueGlobe = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: globeTex.map,
        emissive: new THREE.Color('#ffcf84'),
        emissiveMap: globeTex.emissiveMap,
        emissiveIntensity: 0.95,
        roughness: 0.32,
        metalness: 0.08,
      })
    );

    this.studioWallDark = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#111318',
        roughness: 0.88,
        metalness: 0.05,
      })
    );

    this.bookCovers = [
      this.trackMat(new THREE.MeshStandardMaterial({ color: '#3b2419', roughness: 0.72 })),
      this.trackMat(new THREE.MeshStandardMaterial({ color: '#1f2b29', roughness: 0.72 })),
      this.trackMat(new THREE.MeshStandardMaterial({ color: '#2b2431', roughness: 0.72 })),
      this.trackMat(new THREE.MeshStandardMaterial({ color: '#4c341d', roughness: 0.72 })),
    ];
  }

  applyQuality(quality: QualitySettings): void {
    // Toggle expensive physical transmission on lower quality tiers
    if (quality.glassTransmission) {
      this.temperedCaseGlass.transmission = 0.92;
      this.temperedCaseGlass.opacity = 0.14;
      this.stationVaultGlass.transmission = 0.65;
      this.stationVaultGlass.opacity = 0.28;
    } else {
      this.temperedCaseGlass.transmission = 0.0;
      this.stationVaultGlass.transmission = 0.0;
      this.stationVaultGlass.opacity = 0.24;
    }
    this.temperedCaseGlass.needsUpdate = true;
    this.stationVaultGlass.needsUpdate = true;
  }

  private trackBundle(bundle: TextureBundle): TextureBundle {
    const candidates = [
      bundle.map,
      bundle.roughnessMap,
      bundle.bumpMap,
      bundle.metalnessMap,
      bundle.emissiveMap,
      bundle.alphaMap,
    ];
    for (const tex of candidates) {
      if (tex && !this.ownedTextures.includes(tex)) {
        this.ownedTextures.push(tex);
      }
    }
    return bundle;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  dispose(): void {
    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    for (const tex of this.ownedTextures) {
      tex.dispose();
    }
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
  }
}
