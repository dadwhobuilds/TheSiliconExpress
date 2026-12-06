import * as THREE from 'three';
import { CROSSINGS, WORLD_SCALE } from '@/core/WorldLayout';
import {
  createEnvironmentalMaterials,
  type EnvironmentalMaterialSet,
} from '@/materials/EnvironmentalMaterials';
import {
  buildMergedGroupByMaterial,
  mergeNormalizedGeometries,
  normalizeGeometryForMerge,
} from '@/railway/TrackGeometry';
import type {
  CrossingDefinition,
  PickableTarget,
  SimulationSnapshot,
} from '@/types/contracts';

interface CrossingGateArm {
  pivot: THREE.Group;
  raiseSign: 1 | -1;
}

interface CrossingRig {
  def: CrossingDefinition;
  root: THREE.Group;
  arms: CrossingGateArm[];
  currentGateRatio: number;
  warningLampMatA: THREE.MeshStandardMaterial;
  warningLampMatB: THREE.MeshStandardMaterial;
  edgeLedMat: THREE.MeshStandardMaterial;
  walkMat: THREE.MeshStandardMaterial;
  stopMat: THREE.MeshStandardMaterial;
  requestRingMat: THREE.MeshStandardMaterial;
  haloMesh: THREE.Mesh;
  haloMat: THREE.MeshBasicMaterial;
  hitbox: THREE.Mesh;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const GATE_OPEN_ANGLE = THREE.MathUtils.degToRad(82);

function createStripeBarrierTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#f2ede4';
  ctx.fillRect(0, 0, 256, 64);

  ctx.fillStyle = '#d62d26';
  const stripeW = 24;
  for (let x = -64; x < 320; x += stripeW * 2) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + stripeW, 0);
    ctx.lineTo(x + stripeW - 22, 64);
    ctx.lineTo(x - 22, 64);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = '#c89b44';
  ctx.fillRect(0, 58, 256, 6);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createStoneWalkwayTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#383d44';
  ctx.fillRect(0, 0, 256, 256);

  let seed = 31991;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  const tileW = 64;
  const tileH = 42;
  for (let row = 0; row < 7; row++) {
    const offset = (row % 2) * (tileW * 0.5);
    for (let col = -1; col < 5; col++) {
      const shade = 52 + Math.floor(rand() * 20);
      ctx.fillStyle = `rgb(${shade}, ${shade + 3}, ${shade + 6})`;
      ctx.fillRect(col * tileW + offset + 2, row * tileH + 2, tileW - 4, tileH - 4);
    }
  }

  for (let i = 0; i < 900; i++) {
    const x = rand() * 256;
    const y = rand() * 256;
    const v = 35 + Math.floor(rand() * 45);
    ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
    ctx.fillRect(x, y, 2, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1.5, 2.2);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Builds all 3 interactive pedestrian crossings (CR-1 Hero, CR-2, CR-3).
 *
 * Performance architecture:
 * - All static paving, brass guard railings, pedestals, rest posts, signal masts,
 *   and button housings across all 3 crossings merge into 4 static draw calls.
 * - All crossing edge LED studs merge into 1 mesh per crossing.
 * - Only animated barrier arms and live indicator lamps remain separate (~34 rendered meshes total).
 */
export class CrossingVisuals {
  readonly group: THREE.Group;

  private readonly rigs = new Map<string, CrossingRig>();
  private readonly pickables: PickableTarget[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private envMaterials: EnvironmentalMaterialSet | null = null;

  private hoveredId: string | null = null;
  private selectedId: string | null = null;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'PedestrianCrossings';
    this.buildCrossings();
  }

  getPickables(): readonly PickableTarget[] {
    return this.pickables;
  }

  setHoveredId(id: string | null): void {
    this.hoveredId = id;
  }

  setSelectedId(id: string | null): void {
    this.selectedId = id;
  }

  update(dt: number, elapsedTime: number, snapshot: SimulationSnapshot): void {
    const lerpAlpha = Math.min(1, dt * 10);
    const slowPulse = 0.5 + 0.5 * Math.sin(elapsedTime * 3.6);
    const fastFlash = Math.sin(elapsedTime * 11.0) > 0;

    for (const [id, rig] of this.rigs) {
      const state = snapshot.crossings[id];
      const targetGate = state ? THREE.MathUtils.clamp(state.gateOpenRatio, 0, 1) : 0;
      rig.currentGateRatio += (targetGate - rig.currentGateRatio) * lerpAlpha;

      const angle = rig.currentGateRatio * GATE_OPEN_ANGLE;
      for (const arm of rig.arms) {
        arm.pivot.rotation.z = arm.raiseSign * angle;
      }

      const flashActive = state?.warningFlashOn ?? false;
      if (flashActive) {
        const lampAOn = fastFlash;
        const lampBOn = !fastFlash;
        rig.warningLampMatA.color.set(lampAOn ? '#ffaa2a' : '#4a2410');
        rig.warningLampMatA.emissive.set(lampAOn ? '#ff6a18' : '#2a0d04');
        rig.warningLampMatA.emissiveIntensity = lampAOn ? 3.2 : 0.2;

        rig.warningLampMatB.color.set(lampBOn ? '#ff4428' : '#4a1810');
        rig.warningLampMatB.emissive.set(lampBOn ? '#ff2c18' : '#2a0a04');
        rig.warningLampMatB.emissiveIntensity = lampBOn ? 3.0 : 0.2;
      } else {
        rig.warningLampMatA.color.set('#ffd078');
        rig.warningLampMatA.emissive.set('#ffaa38');
        rig.warningLampMatA.emissiveIntensity = 1.05;

        rig.warningLampMatB.color.set('#ffd078');
        rig.warningLampMatB.emissive.set('#ffaa38');
        rig.warningLampMatB.emissiveIntensity = 1.05;
      }

      const crossingState = state?.state ?? 'rail_permitted';
      const isPedCrossing =
        crossingState === 'pedestrians_crossing' || crossingState === 'pedestrians_clearing';
      const isPending =
        crossingState === 'pedestrian_requested' ||
        crossingState === 'train_clearing' ||
        crossingState === 'gates_opening';

      rig.edgeLedMat.emissiveIntensity = isPedCrossing
        ? 2.1 + slowPulse * 0.7
        : flashActive
          ? 1.9 + (fastFlash ? 0.8 : 0.0)
          : 1.3;

      if (crossingState === 'pedestrians_crossing') {
        rig.walkMat.color.set('#5effa0');
        rig.walkMat.emissive.set('#38ff84');
        rig.walkMat.emissiveIntensity = 2.8;
        rig.stopMat.color.set('#381414');
        rig.stopMat.emissive.set('#000000');
        rig.stopMat.emissiveIntensity = 0.05;
      } else if (crossingState === 'pedestrians_clearing') {
        rig.walkMat.color.set(fastFlash ? '#5effa0' : '#183824');
        rig.walkMat.emissive.set(fastFlash ? '#38ff84' : '#000000');
        rig.walkMat.emissiveIntensity = fastFlash ? 2.6 : 0.05;
        rig.stopMat.color.set(fastFlash ? '#381414' : '#ff4030');
        rig.stopMat.emissive.set(fastFlash ? '#000000' : '#ff281e');
        rig.stopMat.emissiveIntensity = fastFlash ? 0.05 : 2.5;
      } else {
        rig.walkMat.color.set('#143220');
        rig.walkMat.emissive.set('#000000');
        rig.walkMat.emissiveIntensity = 0.05;
        rig.stopMat.color.set('#ff3e32');
        rig.stopMat.emissive.set('#ff261c');
        rig.stopMat.emissiveIntensity = 2.6;
      }

      if (isPending) {
        rig.requestRingMat.color.set('#ffe28a');
        rig.requestRingMat.emissive.set('#ffae28');
        rig.requestRingMat.emissiveIntensity = 2.2 + slowPulse * 1.4;
      } else if (isPedCrossing) {
        rig.requestRingMat.color.set('#78ffb4');
        rig.requestRingMat.emissive.set('#34f082');
        rig.requestRingMat.emissiveIntensity = 2.0;
      } else {
        rig.requestRingMat.color.set('#ffca64');
        rig.requestRingMat.emissive.set('#e89928');
        rig.requestRingMat.emissiveIntensity = 1.1 + slowPulse * 0.35;
      }

      const isHovered = this.hoveredId === id;
      const isSelected = this.selectedId === id;
      if (isSelected) {
        rig.haloMesh.visible = true;
        rig.haloMat.color.set('#ffd268');
        rig.haloMat.opacity = 0.55 + slowPulse * 0.2;
      } else if (isHovered) {
        rig.haloMesh.visible = true;
        rig.haloMat.color.set('#ffe4a0');
        rig.haloMat.opacity = 0.44;
      } else {
        rig.haloMesh.visible = false;
      }
    }
  }

  setShadowsEnabled(enabled: boolean): void {
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.userData['castsCrossingShadow']) {
        obj.castShadow = enabled;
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
    this.rigs.clear();
    this.pickables.length = 0;
  }

  private trackGeom<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private buildCrossings(): void {
    const envMaterials = createEnvironmentalMaterials();
    this.envMaterials = envMaterials;

    const stripeTex = createStripeBarrierTexture();
    const stoneTex = createStoneWalkwayTexture();
    if (stripeTex) this.textures.push(stripeTex);
    if (stoneTex) this.textures.push(stoneTex);

    const brassMat = envMaterials.satinBrassAccent;
    const bronzeMat = envMaterials.weatheredBronze;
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
    const steelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#464e58',
        metalness: 0.84,
        roughness: 0.36,
        ...(envMaterials.structuralSteel.roughnessMap
          ? { roughnessMap: envMaterials.structuralSteel.roughnessMap }
          : {}),
        ...(envMaterials.structuralSteel.bumpMap
          ? { bumpMap: envMaterials.structuralSteel.bumpMap, bumpScale: 0.002 }
          : {}),
      })
    );
    const copperMat = envMaterials.oxidizedCopperPipe;
    const tactileYellowMat = envMaterials.safetyStripeYellow;
    const rubberFlangewayMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#1c1f24',
        metalness: 0.06,
        roughness: 0.80,
      })
    );
    const crossingMarkMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ded8ca',
        metalness: 0.02,
        roughness: 0.76,
      })
    );
    const stoneDeckMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: stoneTex ? '#ffffff' : '#4a5058',
        ...(stoneTex ? { map: stoneTex } : {}),
        metalness: 0.14,
        roughness: 0.8,
      })
    );
    const barrierArmMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: stripeTex ? '#ffffff' : '#d6332c',
        ...(stripeTex ? { map: stripeTex } : {}),
        metalness: 0.18,
        roughness: 0.42,
      })
    );
    const hitboxMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        visible: false,
      })
    );

    const tempGeoms: THREE.BufferGeometry[] = [];
    const tmp = <T extends THREE.BufferGeometry>(g: T): T => {
      tempGeoms.push(g);
      return g;
    };

    const studGeom = tmp(new THREE.BoxGeometry(0.026, 0.012, 0.026));
    const postGeom = tmp(new THREE.CylinderGeometry(0.0115, 0.0135, 0.214, 8));
    const postFlangeGeom = tmp(new THREE.CylinderGeometry(0.022, 0.025, 0.012, 8));
    const teeCollarVertGeom = tmp(new THREE.CylinderGeometry(0.0155, 0.0155, 0.028, 8));
    const teeCollarHorizGeom = tmp(new THREE.CylinderGeometry(0.0155, 0.0155, 0.032, 8));
    teeCollarHorizGeom.rotateX(Math.PI / 2);
    const elbowRadius = 0.018;
    const elbowPlusZGeom = tmp(new THREE.TorusGeometry(elbowRadius, 0.0115, 6, 8, Math.PI / 2));
    elbowPlusZGeom.rotateY(Math.PI / 2);
    const elbowMinusZGeom = tmp(new THREE.TorusGeometry(elbowRadius, 0.0115, 6, 8, Math.PI / 2));
    elbowMinusZGeom.rotateY(-Math.PI / 2);
    const elbowCollarGeom = tmp(new THREE.CylinderGeometry(0.0145, 0.0145, 0.012, 8));

    const pedBaseGeom = tmp(new THREE.BoxGeometry(0.186, 0.034, 0.168));
    const pedHousingGeom = tmp(new THREE.BoxGeometry(0.138, 0.24, 0.122));
    const pedCoverPlateGeom = tmp(new THREE.BoxGeometry(0.012, 0.155, 0.088));
    const pedRivetGeom = tmp(new THREE.CylinderGeometry(0.004, 0.004, 0.016, 6));
    pedRivetGeom.rotateZ(Math.PI / 2);
    const pedAnchorBoltGeom = tmp(new THREE.CylinderGeometry(0.006, 0.006, 0.010, 6));
    const pedCapGeom = tmp(new THREE.BoxGeometry(0.158, 0.024, 0.142));
    const pedCapCrownGeom = tmp(new THREE.BoxGeometry(0.136, 0.012, 0.120));
    const pedGlandGeom = tmp(new THREE.CylinderGeometry(0.013, 0.013, 0.022, 6));
    pedGlandGeom.rotateZ(Math.PI / 2);

    const lampBigGeom = tmp(new THREE.SphereGeometry(0.032, 8, 8));
    const lampMedGeom = tmp(new THREE.SphereGeometry(0.026, 8, 8));
    const cornerLampGeom = tmp(new THREE.CylinderGeometry(0.02, 0.024, 0.055, 8));
    const restPostGeom = tmp(new THREE.CylinderGeometry(0.018, 0.022, 0.21, 6));
    const restForkGeom = tmp(new THREE.BoxGeometry(0.045, 0.035, 0.045));
    const mastGeom = tmp(new THREE.CylinderGeometry(0.014, 0.018, 0.44, 6));
    const pedHeadGeom = tmp(new THREE.BoxGeometry(0.072, 0.135, 0.056));
    const walkLensGeom = tmp(new THREE.BoxGeometry(0.042, 0.042, 0.012));
    const reqStandGeom = tmp(new THREE.CylinderGeometry(0.02, 0.028, 0.26, 8));
    const reqHousingGeom = tmp(new THREE.BoxGeometry(0.078, 0.095, 0.068));
    const reqButtonGeom = tmp(new THREE.CylinderGeometry(0.018, 0.018, 0.016, 10));
    reqButtonGeom.rotateX(Math.PI / 2);

    const hubGeom = tmp(new THREE.CylinderGeometry(0.032, 0.032, 0.048, 10));
    hubGeom.rotateX(Math.PI / 2);
    const yokeClampGeom = tmp(new THREE.BoxGeometry(0.105, 0.050, 0.034));
    const armTipCapGeom = tmp(new THREE.BoxGeometry(0.016, 0.044, 0.030));
    const counterweightBlockGeom = tmp(new THREE.BoxGeometry(0.125, 0.052, 0.042));
    const counterweightDrumGeom = tmp(new THREE.CylinderGeometry(0.031, 0.031, 0.052, 10));
    counterweightDrumGeom.rotateX(Math.PI / 2);

    const reqRingGeom = this.trackGeom(new THREE.TorusGeometry(0.026, 0.007, 8, 14));

    // Global static collector across ALL 3 crossings -> collapses into ~6 static draw calls!
    const staticRaw = new THREE.Group();
    staticRaw.name = 'CrossingsStaticRaw';

    const m = new THREE.Matrix4();

    for (const def of CROSSINGS) {
      const xAxis = new THREE.Vector3(...def.trackTangent).normalize();
      const zAxis = new THREE.Vector3().crossVectors(xAxis, WORLD_UP).normalize();
      const desiredZ = new THREE.Vector3(...def.walkwayNormal).normalize();
      if (zAxis.dot(desiredZ) < 0) {
        xAxis.negate();
        zAxis.negate();
      }
      const basis = new THREE.Matrix4().makeBasis(xAxis, WORLD_UP, zAxis);
      const quat = new THREE.Quaternion().setFromRotationMatrix(basis);

      const crStatic = new THREE.Group();
      crStatic.position.set(def.position[0], def.position[1], def.position[2]);
      crStatic.quaternion.copy(quat);

      const root = new THREE.Group();
      root.name = `Crossing_${def.id}`;
      root.position.set(def.position[0], def.position[1], def.position[2]);
      root.quaternion.copy(quat);

      const W = def.width;
      const halfW = W * 0.5;
      const apronDepth = def.isHero ? 0.92 : 0.72;
      const railHalfGauge = WORLD_SCALE.RAIL_HALF_GAUGE; // 0.17
      const deckHeight = 0.052;

      // 1. Stone walkway slabs, beveled rubber flangeway filler strips, tactile yellow plates & painted markings
      const centerSlab = new THREE.Mesh(
        tmp(new THREE.BoxGeometry(W, deckHeight, 0.242)),
        stoneDeckMat
      );
      centerSlab.position.set(0, deckHeight * 0.5, 0);
      crStatic.add(centerSlab);

      // Beveled rubber/timber flangeway filler strips flanking both rails (preserving ±0.145..0.195 flangeway gap!)
      const gaugeFillerShape = new THREE.Shape();
      gaugeFillerShape.moveTo(-0.013, 0);
      gaugeFillerShape.lineTo(0.013, 0);
      gaugeFillerShape.lineTo(0.011, 0.049);
      gaugeFillerShape.lineTo(-0.011, 0.049);
      gaugeFillerShape.closePath();
      const fillerGeom = tmp(
        new THREE.ExtrudeGeometry(gaugeFillerShape, { depth: W, bevelEnabled: false })
          .rotateY(Math.PI / 2)
          .translate(-W / 2, 0, 0)
      );
      for (const zSide of [-1, 1]) {
        const gaugeFiller = new THREE.Mesh(fillerGeom, rubberFlangewayMat);
        gaugeFiller.position.set(0, 0, zSide * 0.132);
        const fieldFiller = new THREE.Mesh(fillerGeom, rubberFlangewayMat);
        fieldFiller.position.set(0, 0, zSide * 0.207);
        crStatic.add(gaugeFiller, fieldFiller);
      }

      const outerSlabGeom = tmp(new THREE.BoxGeometry(W + 0.16, deckHeight, apronDepth));
      const curbGeom = tmp(new THREE.BoxGeometry(0.028, 0.016, apronDepth));
      const tactilePlateGeom = tmp(new THREE.BoxGeometry(W - 0.06, 0.005, 0.082));
      const tactileRibGeom = tmp(new THREE.BoxGeometry(W - 0.10, 0.0025, 0.010));
      const edgeStripeGeom = tmp(new THREE.BoxGeometry(0.024, 0.0025, apronDepth - 0.12));
      const zebraStripeGeom = tmp(new THREE.BoxGeometry(0.075, 0.0025, 0.18));

      for (const zSide of [-1, 1]) {
        const outerSlab = new THREE.Mesh(outerSlabGeom, stoneDeckMat);
        outerSlab.position.set(0, deckHeight * 0.5, zSide * (0.218 + apronDepth * 0.5));
        crStatic.add(outerSlab);

        // Tactile yellow warning threshold plate & raised tactile rib rows
        const tactilePlate = new THREE.Mesh(tactilePlateGeom, tactileYellowMat);
        tactilePlate.position.set(0, deckHeight + 0.002, zSide * 0.34);
        crStatic.add(tactilePlate);
        for (const rOff of [-0.022, 0.0, 0.022]) {
          const rib = new THREE.Mesh(tactileRibGeom, tactileYellowMat);
          rib.position.set(0, deckHeight + 0.0052, zSide * 0.34 + rOff);
          crStatic.add(rib);
        }

        for (const xSide of [-1, 1]) {
          const curb = new THREE.Mesh(curbGeom, bronzeMat);
          curb.position.set(
            xSide * (halfW + 0.065),
            deckHeight + 0.006,
            zSide * (0.218 + apronDepth * 0.5)
          );
          const edgeStripe = new THREE.Mesh(edgeStripeGeom, crossingMarkMat);
          edgeStripe.position.set(
            xSide * (halfW - 0.055),
            deckHeight + 0.0014,
            zSide * (0.26 + apronDepth * 0.5)
          );
          crStatic.add(curb, edgeStripe);
        }
      }

      // Crisp painted crossing zebra bars across the central track slab
      const zebraCount = def.isHero ? 5 : 4;
      for (let zb = 0; zb < zebraCount; zb++) {
        const zx = -halfW + 0.12 + (zb / (zebraCount - 1)) * (W - 0.24);
        const zebra = new THREE.Mesh(zebraStripeGeom, crossingMarkMat);
        zebra.position.set(zx, deckHeight + 0.0015, 0);
        crStatic.add(zebra);
      }

      // 2. Warm illuminated crossing edge LEDs -> merged into 1 mesh per crossing!
      const edgeLedMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: '#ffe6a8',
          emissive: '#ffbe48',
          emissiveIntensity: 1.3,
          roughness: 0.25,
        })
      );
      const edgeLedParts: THREE.BufferGeometry[] = [];
      const studCountAlongZ = def.isHero ? 11 : 8;
      const zSpan = 0.21 + apronDepth - 0.08;
      for (const xSide of [-1, 1]) {
        for (let i = 0; i < studCountAlongZ; i++) {
          const zVal = -zSpan + (i / (studCountAlongZ - 1)) * (zSpan * 2);
          if (Math.abs(Math.abs(zVal) - railHalfGauge) < 0.055) continue;
          m.makeTranslation(xSide * (halfW - 0.025), deckHeight + 0.005, zVal);
          edgeLedParts.push(normalizeGeometryForMerge(studGeom, m));
        }
      }
      const tactileCount = def.isHero ? 9 : 7;
      for (const zSide of [-1, 1]) {
        for (let i = 0; i < tactileCount; i++) {
          const xVal = -halfW + 0.08 + (i / (tactileCount - 1)) * (W - 0.16);
          m.makeTranslation(xVal, deckHeight + 0.005, zSide * 0.40);
          edgeLedParts.push(normalizeGeometryForMerge(studGeom, m));
        }
      }
      const mergedEdgeLeds = this.trackGeom(mergeNormalizedGeometries(edgeLedParts)!);
      for (const g of edgeLedParts) g.dispose();
      root.add(new THREE.Mesh(mergedEdgeLeds, edgeLedMat));

      // 3. Tubular Brass Guard Railings with crisp pipe-elbow joints & floor flanges
      const railStartZ = 0.52;
      const railEndZ = 0.218 + apronDepth - 0.05;
      const railLen = Math.max(0.28, railEndZ - railStartZ);
      const topBarLen = Math.max(0.22, railLen - elbowRadius * 2);
      const topBarGeom = tmp(new THREE.CylinderGeometry(0.011, 0.011, topBarLen, 8));
      topBarGeom.rotateX(Math.PI / 2);
      const midBarGeom = tmp(new THREE.CylinderGeometry(0.009, 0.009, railLen, 8));
      midBarGeom.rotateX(Math.PI / 2);

      for (const zSide of [-1, 1]) {
        const midZ = zSide * ((railStartZ + railEndZ) * 0.5);
        for (const xSide of [-1, 1]) {
          const rx = xSide * (halfW + 0.02);
          const topBar = new THREE.Mesh(topBarGeom, brassMat);
          topBar.position.set(rx, deckHeight + 0.23, midZ);
          const midBar = new THREE.Mesh(midBarGeom, bronzeMat);
          midBar.position.set(rx, deckHeight + 0.125, midZ);
          crStatic.add(topBar, midBar);

          for (let p = 0; p < 3; p++) {
            const pz = zSide * (railStartZ + (p / 2) * railLen);
            const flange = new THREE.Mesh(postFlangeGeom, castIronMat);
            flange.position.set(rx, deckHeight + 0.006, pz);

            const postH = p === 1 ? 0.23 : 0.214;
            const post = new THREE.Mesh(postGeom, brassMat);
            post.scale.y = postH / 0.214;
            post.position.set(rx, deckHeight + postH * 0.5, pz);

            const teeVert = new THREE.Mesh(teeCollarVertGeom, brassMat);
            teeVert.position.set(rx, deckHeight + 0.125, pz);
            const teeHoriz = new THREE.Mesh(teeCollarHorizGeom, brassMat);
            teeHoriz.position.set(rx, deckHeight + 0.125, pz);

            crStatic.add(flange, post, teeVert, teeHoriz);

            if (p === 1) {
              const topTee = new THREE.Mesh(teeCollarHorizGeom, brassMat);
              topTee.position.set(rx, deckHeight + 0.23, pz);
              const topCap = new THREE.Mesh(elbowCollarGeom, brassMat);
              topCap.position.set(rx, deckHeight + 0.236, pz);
              crStatic.add(topTee, topCap);
            } else {
              // 90-degree brass pipe elbow turning cleanly from vertical post into horizontal top bar
              const towardMidZ = p === 0 ? zSide : -zSide;
              const elbow = new THREE.Mesh(
                towardMidZ > 0 ? elbowPlusZGeom : elbowMinusZGeom,
                brassMat
              );
              elbow.position.set(rx, deckHeight + 0.23 - elbowRadius, pz + towardMidZ * elbowRadius);

              const collarLow = new THREE.Mesh(elbowCollarGeom, brassMat);
              collarLow.position.set(rx, deckHeight + 0.23 - elbowRadius, pz);
              const collarHigh = new THREE.Mesh(elbowCollarGeom, brassMat);
              collarHigh.rotation.x = Math.PI / 2;
              collarHigh.position.set(rx, deckHeight + 0.23, pz + towardMidZ * elbowRadius);
              crStatic.add(elbow, collarLow, collarHigh);
            }
          }
        }
      }

      // 4. Dual Red-and-White Striped Barrier Arms & Detailed Cast-Iron/Brass Gate Pedestals
      const warningLampMatA = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: '#ffd078',
          emissive: '#ffaa38',
          emissiveIntensity: 1.05,
          roughness: 0.22,
        })
      );
      const warningLampMatB = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: '#ffd078',
          emissive: '#ffaa38',
          emissiveIntensity: 1.05,
          roughness: 0.22,
        })
      );

      const lampAParts: THREE.BufferGeometry[] = [];
      const lampBParts: THREE.BufferGeometry[] = [];
      const arms: CrossingGateArm[] = [];
      const gateZ = 0.44;
      const armLength = def.gateSpan;

      for (const zSide of [-1, 1]) {
        const pedSide: 1 | -1 = zSide > 0 ? -1 : 1;
        const pedX = pedSide * (halfW - 0.04);
        const pedZ = zSide * gateZ;

        // Detailed cast-iron & steel gate pedestal housing with riveted cover plates & copper conduit
        const base = new THREE.Mesh(pedBaseGeom, castIronMat);
        base.position.set(pedX, deckHeight + 0.017, pedZ);
        for (const ax of [-0.072, 0.072]) {
          for (const az of [-0.064, 0.064]) {
            const anchorBolt = new THREE.Mesh(pedAnchorBoltGeom, brassMat);
            anchorBolt.position.set(pedX + ax, deckHeight + 0.036, pedZ + az);
            crStatic.add(anchorBolt);
          }
        }

        const housing = new THREE.Mesh(pedHousingGeom, steelMat);
        housing.position.set(pedX, deckHeight + 0.154, pedZ);

        // Riveted cast-iron inspection cover plates on both left/right faces of pedestal
        for (const faceSide of [-1, 1]) {
          const coverPlate = new THREE.Mesh(pedCoverPlateGeom, castIronMat);
          coverPlate.position.set(pedX + faceSide * 0.070, deckHeight + 0.145, pedZ);
          crStatic.add(coverPlate);

          for (const ry of [-0.060, 0.060]) {
            for (const rz of [-0.030, 0.030]) {
              const rivet = new THREE.Mesh(pedRivetGeom, brassMat);
              rivet.position.set(pedX + faceSide * 0.073, deckHeight + 0.145 + ry, pedZ + rz);
              crStatic.add(rivet);
            }
          }
        }

        const cap = new THREE.Mesh(pedCapGeom, castIronMat);
        cap.position.set(pedX, deckHeight + 0.285, pedZ);
        const capCrown = new THREE.Mesh(pedCapCrownGeom, brassMat);
        capCrown.position.set(pedX, deckHeight + 0.302, pedZ);

        const gland = new THREE.Mesh(pedGlandGeom, brassMat);
        gland.position.set(pedX + pedSide * 0.072, deckHeight + 0.055, pedZ);
        const pipeCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(pedX + pedSide * 0.078, deckHeight + 0.055, pedZ),
          new THREE.Vector3(pedX + pedSide * 0.112, deckHeight + 0.050, pedZ),
          new THREE.Vector3(pedX + pedSide * 0.125, deckHeight + 0.010, pedZ),
        ]);
        const pedPipe = new THREE.Mesh(
          this.trackGeom(new THREE.TubeGeometry(pipeCurve, 8, 0.007, 6, false)),
          copperMat
        );

        const restPost = new THREE.Mesh(restPostGeom, castIronMat);
        restPost.position.set(-pedX, deckHeight + 0.105, pedZ);
        const restFork = new THREE.Mesh(restForkGeom, brassMat);
        restFork.position.set(-pedX, deckHeight + 0.215, pedZ);
        crStatic.add(base, housing, cap, capCrown, gland, pedPipe, restPost, restFork);

        // Merge warning pedestal lamps by alternating channel A / B!
        const frontList = zSide > 0 ? lampAParts : lampBParts;
        const rearList = zSide > 0 ? lampBParts : lampAParts;
        m.makeTranslation(pedX, deckHeight + 0.2, pedZ + zSide * 0.064);
        frontList.push(normalizeGeometryForMerge(lampBigGeom, m));
        m.makeTranslation(pedX, deckHeight + 0.2, pedZ - zSide * 0.064);
        rearList.push(normalizeGeometryForMerge(lampMedGeom, m));
        m.makeTranslation(pedX + pedSide * 0.085, deckHeight + 0.06, pedZ + zSide * 0.035);
        rearList.push(normalizeGeometryForMerge(cornerLampGeom, m));

        // Animated barrier arm pivot (striped bar + brass yoke + cast-iron counterbalance tail)
        const pivot = new THREE.Group();
        pivot.position.set(pedX, deckHeight + 0.21, pedZ);

        const dirX = -pedSide;
        const armBar = new THREE.Mesh(
          this.trackGeom(new THREE.BoxGeometry(armLength, 0.042, 0.026)),
          barrierArmMat
        );
        armBar.position.set(dirX * (armLength * 0.5), 0, 0);
        armBar.userData['castsCrossingShadow'] = true;
        armBar.castShadow = true;

        const armHwParts: THREE.BufferGeometry[] = [];
        m.makeTranslation(0, 0, 0);
        armHwParts.push(normalizeGeometryForMerge(hubGeom, m));
        m.makeTranslation(dirX * 0.048, 0, 0);
        armHwParts.push(normalizeGeometryForMerge(yokeClampGeom, m));
        m.makeTranslation(dirX * (armLength + 0.006), 0, 0);
        armHwParts.push(normalizeGeometryForMerge(armTipCapGeom, m));
        const armHwGeom = this.trackGeom(mergeNormalizedGeometries(armHwParts)!);
        for (const g of armHwParts) g.dispose();
        const armHwMesh = new THREE.Mesh(armHwGeom, brassMat);

        // Heavy cast-iron counterbalance weights bolted to barrier arm tail
        const cwParts: THREE.BufferGeometry[] = [];
        m.makeTranslation(-dirX * 0.075, 0, 0);
        cwParts.push(normalizeGeometryForMerge(counterweightBlockGeom, m));
        m.makeTranslation(-dirX * 0.125, 0, 0);
        cwParts.push(normalizeGeometryForMerge(counterweightDrumGeom, m));
        const cwGeom = this.trackGeom(mergeNormalizedGeometries(cwParts)!);
        for (const g of cwParts) g.dispose();
        const cwMesh = new THREE.Mesh(cwGeom, castIronMat);

        pivot.add(armBar, armHwMesh, cwMesh);
        root.add(pivot);

        arms.push({
          pivot,
          raiseSign: dirX > 0 ? 1 : -1,
        });
      }

      const mergedLampA = this.trackGeom(mergeNormalizedGeometries(lampAParts)!);
      const mergedLampB = this.trackGeom(mergeNormalizedGeometries(lampBParts)!);
      for (const g of lampAParts) g.dispose();
      for (const g of lampBParts) g.dispose();
      root.add(
        new THREE.Mesh(mergedLampA, warningLampMatA),
        new THREE.Mesh(mergedLampB, warningLampMatB)
      );

      // 5. Miniature Pedestrian Walk / Stop Signal Posts (masts/heads merged statically, lenses merged per aspect!)
      const walkMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: '#143220',
          emissive: '#000000',
          emissiveIntensity: 0.05,
          roughness: 0.22,
        })
      );
      const stopMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: '#ff3e32',
          emissive: '#ff261c',
          emissiveIntensity: 2.6,
          roughness: 0.22,
        })
      );

      const walkParts: THREE.BufferGeometry[] = [];
      const stopParts: THREE.BufferGeometry[] = [];
      for (const zSide of [-1, 1]) {
        const px = zSide > 0 ? halfW + 0.06 : -(halfW + 0.06);
        const pz = zSide * 0.56;

        const mast = new THREE.Mesh(mastGeom, brassMat);
        mast.position.set(px, deckHeight + 0.22, pz);
        const head = new THREE.Mesh(pedHeadGeom, castIronMat);
        head.position.set(px, deckHeight + 0.44, pz);
        crStatic.add(mast, head);

        const faceOff = zSide > 0 ? 0.028 : -0.028;
        m.makeTranslation(px, deckHeight + 0.472, pz + faceOff);
        stopParts.push(normalizeGeometryForMerge(walkLensGeom, m));
        m.makeTranslation(px, deckHeight + 0.412, pz + faceOff);
        walkParts.push(normalizeGeometryForMerge(walkLensGeom, m));
      }
      const mergedWalk = this.trackGeom(mergeNormalizedGeometries(walkParts)!);
      const mergedStop = this.trackGeom(mergeNormalizedGeometries(stopParts)!);
      for (const g of walkParts) g.dispose();
      for (const g of stopParts) g.dispose();
      root.add(new THREE.Mesh(mergedWalk, walkMat), new THREE.Mesh(mergedStop, stopMat));

      // 6. Clickable Physical Crossing Request Button Post
      const requestRingMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: '#ffca64',
          emissive: '#e89928',
          emissiveIntensity: 1.2,
          roughness: 0.22,
        })
      );
      const reqX = halfW + 0.08;
      const reqZ = 0.78;
      const reqStand = new THREE.Mesh(reqStandGeom, bronzeMat);
      reqStand.position.set(reqX, deckHeight + 0.13, reqZ);
      const reqHousing = new THREE.Mesh(reqHousingGeom, brassMat);
      reqHousing.position.set(reqX, deckHeight + 0.28, reqZ);
      const reqButton = new THREE.Mesh(reqButtonGeom, castIronMat);
      reqButton.position.set(reqX, deckHeight + 0.28, reqZ + 0.038);
      crStatic.add(reqStand, reqHousing, reqButton);

      const reqRing = new THREE.Mesh(reqRingGeom, requestRingMat);
      reqRing.position.set(reqX, deckHeight + 0.28, reqZ + 0.038);
      root.add(reqRing);

      // 7. Hover / Selection Highlight Ring & Generous Invisible Hitbox
      const haloMat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: '#ffd268',
          transparent: true,
          opacity: 0.0,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      const haloMesh = new THREE.Mesh(
        this.trackGeom(new THREE.RingGeometry(halfW * 0.85, halfW * 0.98, 28)),
        haloMat
      );
      haloMesh.rotation.x = -Math.PI / 2;
      haloMesh.position.y = deckHeight + 0.009;
      haloMesh.visible = false;
      root.add(haloMesh);

      const hitbox = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(W + 0.35, 0.72, (0.21 + apronDepth) * 2)),
        hitboxMat
      );
      hitbox.name = `CrossingHitbox_${def.id}`;
      hitbox.position.y = 0.36;
      hitbox.userData['pickable'] = {
        type: 'crossing',
        id: def.id,
        label: def.label,
      };
      root.add(hitbox);

      staticRaw.add(crStatic);
      this.group.add(root);

      this.rigs.set(def.id, {
        def,
        root,
        arms,
        currentGateRatio: 0,
        warningLampMatA,
        warningLampMatB,
        edgeLedMat,
        walkMat,
        stopMat,
        requestRingMat,
        haloMesh,
        haloMat,
        hitbox,
      });

      this.pickables.push({
        type: 'crossing',
        id: def.id,
        label: def.label,
        object: hitbox,
        worldPosition: def.position,
      });
    }

    // Merge all static stone, flangeway rubber, markings, tactile yellow, steel, iron, brass, bronze across ALL 3 crossings
    const mergedStatic = buildMergedGroupByMaterial(staticRaw, {
      name: 'CrossingsStaticMerged',
      castShadowMaterials: new Set<THREE.Material>([brassMat, steelMat, castIronMat]),
      receiveShadow: true,
      trackGeometry: (g) => this.trackGeom(g),
    });
    mergedStatic.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.userData['castsCrossingShadow'] = obj.castShadow;
      }
    });
    this.group.add(mergedStatic);

    for (const g of tempGeoms) g.dispose();
  }
}
