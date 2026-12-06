import * as THREE from 'three';
import { SWITCHES, TRACK_EDGES, WORLD_SCALE } from '@/core/WorldLayout';
import {
  createEnvironmentalMaterials,
  type EnvironmentalMaterialSet,
} from '@/materials/EnvironmentalMaterials';
import {
  buildEdgeCurve,
  buildMergedGroupByMaterial,
  mergeNormalizedGeometries,
  normalizeGeometryForMerge,
} from '@/railway/TrackGeometry';
import type {
  PickableTarget,
  SimulationSnapshot,
  SwitchDefinition,
} from '@/types/contracts';

interface SwitchRig {
  def: SwitchDefinition;
  root: THREE.Group;
  leftBladePivot: THREE.Group;
  rightBladePivot: THREE.Group;
  movingLinkageMesh: THREE.Mesh;
  bellCrankPivot: THREE.Group;
  targetVanePivot: THREE.Group;
  indicatorMat: THREE.MeshStandardMaterial;
  lockLedMat: THREE.MeshStandardMaterial;
  haloMesh: THREE.Mesh;
  haloMat: THREE.MeshBasicMaterial;
  hitbox: THREE.Mesh;
  divergeSign: 1 | -1;
  currentBladePos: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Builds detailed, mechanically animated railway turnout switches at SW-1, SW-2,
 * and SW-3 with cast slide-chair rail plates, articulated twin bell-crank linkages,
 * point-machine inspection covers, copper conduit glands, and rotating counterweight
 * target vanes. All static parts merge by material into minimal draw calls.
 */
export class SwitchVisuals {
  readonly group: THREE.Group;

  private readonly rigs = new Map<string, SwitchRig>();
  private readonly pickables: PickableTarget[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private envMaterials: EnvironmentalMaterialSet | null = null;

  private hoveredId: string | null = null;
  private selectedId: string | null = null;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'RailwaySwitches';
    this.buildSwitches();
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
    const pulse = 0.5 + 0.5 * Math.sin(elapsedTime * 4.5);
    const lerpFactor = Math.min(1, dt * 14);

    for (const [id, rig] of this.rigs) {
      const state = snapshot.switches[id];
      const targetBlade = state ? THREE.MathUtils.clamp(state.bladePosition, 0, 1) : 0;
      rig.currentBladePos += (targetBlade - rig.currentBladePos) * lerpFactor;

      const b = rig.currentBladePos;
      const maxThrow = 0.046;
      const throwShift = (b - 0.5) * maxThrow * rig.divergeSign;

      const yawRange = 0.068 * rig.divergeSign;
      rig.leftBladePivot.rotation.y = (b - 0.5) * yawRange;
      rig.rightBladePivot.rotation.y = (b - 0.5) * yawRange;

      // Single merged reciprocating tie-bar + throw/lock rod linkage + articulated bell-crank & target vane
      rig.movingLinkageMesh.position.x = throwShift;
      rig.bellCrankPivot.rotation.y = (b - 0.5) * 0.56 * rig.divergeSign;
      rig.targetVanePivot.rotation.y = (b - 0.5) * THREE.MathUtils.degToRad(84) * rig.divergeSign;

      const isDiverge = (state?.branch ?? 'main') === 'diverge';
      if (isDiverge) {
        rig.indicatorMat.color.set('#ffbb38');
        rig.indicatorMat.emissive.set('#ff9918');
        rig.indicatorMat.emissiveIntensity = 2.6;
      } else {
        rig.indicatorMat.color.set('#46ff8a');
        rig.indicatorMat.emissive.set('#28e06c');
        rig.indicatorMat.emissiveIntensity = 2.5;
      }

      const locked = state?.locked ?? false;
      rig.lockLedMat.color.set(locked ? '#ff4438' : '#33221a');
      rig.lockLedMat.emissive.set(locked ? '#ff2a1e' : '#000000');
      rig.lockLedMat.emissiveIntensity = locked ? 2.4 + pulse * 0.8 : 0.05;

      const isHovered = this.hoveredId === id;
      const isSelected = this.selectedId === id;
      if (isSelected) {
        rig.haloMesh.visible = true;
        rig.haloMat.color.set('#ffd268');
        rig.haloMat.opacity = 0.62 + pulse * 0.22;
      } else if (isHovered) {
        rig.haloMesh.visible = true;
        rig.haloMat.color.set('#ffe4a0');
        rig.haloMat.opacity = 0.48;
      } else if (state?.manualOverride) {
        rig.haloMesh.visible = true;
        rig.haloMat.color.set('#ffaa38');
        rig.haloMat.opacity = 0.24 + pulse * 0.2;
      } else {
        rig.haloMesh.visible = false;
      }
    }
  }

  setShadowsEnabled(enabled: boolean): void {
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.userData['castsSwitchShadow']) {
        obj.castShadow = enabled;
        obj.receiveShadow = enabled;
      }
    });
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.envMaterials?.dispose();
    this.envMaterials = null;
    this.geometries.length = 0;
    this.materials.length = 0;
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

  private buildSwitches(): void {
    const envMaterials = createEnvironmentalMaterials();
    this.envMaterials = envMaterials;

    const polishedBrassMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#e2bb62',
        metalness: 0.9,
        roughness: 0.22,
      })
    );
    const agedBrassMat = envMaterials.satinBrassAccent;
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
    const steelRodMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#b6bec8',
        metalness: 0.86,
        roughness: 0.3,
      })
    );
    const copperMat = envMaterials.oxidizedCopperPipe;
    const safetyYellowMat = envMaterials.safetyStripeYellow;
    const hitboxMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        visible: false,
      })
    );

    const edgeById = new Map(TRACK_EDGES.map((e) => [e.id, e]));

    // Persistent animated blade geometry
    const bladeShape = new THREE.Shape();
    bladeShape.moveTo(-0.015, 0);
    bladeShape.lineTo(0.015, 0);
    bladeShape.lineTo(0.004, 0.56);
    bladeShape.lineTo(-0.004, 0.56);
    bladeShape.closePath();

    const bladeGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(bladeShape, {
        depth: 0.036,
        bevelEnabled: false,
      })
    );
    bladeGeom.rotateX(Math.PI / 2);
    bladeGeom.translate(0, 0.055, 0);

    const tempGeoms: THREE.BufferGeometry[] = [];
    const tmp = <T extends THREE.BufferGeometry>(g: T): T => {
      tempGeoms.push(g);
      return g;
    };

    const tieBarGeom = tmp(new THREE.BoxGeometry(0.42, 0.012, 0.024));
    const clevisYokeGeom = tmp(new THREE.BoxGeometry(0.028, 0.018, 0.034));
    const throwRodGeom = tmp(new THREE.CylinderGeometry(0.009, 0.009, 0.38, 6));
    throwRodGeom.rotateZ(Math.PI / 2);
    const lockRodGeom = tmp(new THREE.CylinderGeometry(0.0055, 0.0055, 0.38, 6));
    lockRodGeom.rotateZ(Math.PI / 2);

    // Cast slide-chair tie-plate assembly parts
    const slideBasePlateGeom = tmp(new THREE.BoxGeometry(0.58, 0.008, 0.068));
    const slideChairPadGeom = tmp(new THREE.BoxGeometry(0.088, 0.006, 0.052));
    const railBraceJawGeom = tmp(new THREE.BoxGeometry(0.036, 0.015, 0.044));
    const boltHexGeom = tmp(new THREE.CylinderGeometry(0.0055, 0.0055, 0.008, 6));

    // Switch timber & bell-crank pedestal parts
    const extSleeperGeom = tmp(new THREE.BoxGeometry(0.40, 0.018, 0.064));
    const crankPedestalGeom = tmp(new THREE.BoxGeometry(0.11, 0.024, 0.13));
    const crankPinGeom = tmp(new THREE.CylinderGeometry(0.0085, 0.0085, 0.034, 8));
    const crankArmGeom = tmp(new THREE.BoxGeometry(0.086, 0.010, 0.016));

    const frogCastingGeom = tmp(new THREE.ConeGeometry(0.062, 0.26, 4));
    frogCastingGeom.rotateX(-Math.PI / 2);
    const frogNoseGeom = tmp(new THREE.ConeGeometry(0.024, 0.12, 4));
    frogNoseGeom.rotateX(-Math.PI / 2);
    const checkRailGeom = tmp(new THREE.BoxGeometry(0.018, 0.034, 0.42));

    // Point-machine housing, inspection cover, bolts, warning plate, and conduit gland
    const motorPlinthGeom = tmp(new THREE.BoxGeometry(0.22, 0.024, 0.26));
    const motorBodyGeom = tmp(new THREE.BoxGeometry(0.195, 0.116, 0.235));
    const coolingFinGeom = tmp(new THREE.BoxGeometry(0.205, 0.010, 0.016));
    const motorLidGeom = tmp(new THREE.BoxGeometry(0.184, 0.016, 0.222));
    const inspectHatchGeom = tmp(new THREE.BoxGeometry(0.136, 0.008, 0.168));
    const warningPlateGeom = tmp(new THREE.BoxGeometry(0.056, 0.006, 0.038));
    const glandHexGeom = tmp(new THREE.CylinderGeometry(0.015, 0.015, 0.026, 6));
    glandHexGeom.rotateZ(Math.PI / 2);
    const conduitBootGeom = tmp(new THREE.CylinderGeometry(0.018, 0.022, 0.018, 8));

    const lanternPostGeom = tmp(new THREE.CylinderGeometry(0.014, 0.018, 0.14, 8));
    const lanternCapGeom = tmp(new THREE.ConeGeometry(0.040, 0.030, 8));

    // Counterweight target vane parts (reused across switches)
    const vaneShaftGeom = tmp(new THREE.CylinderGeometry(0.007, 0.009, 0.165, 6));
    const vaneFrameGeom = tmp(new THREE.BoxGeometry(0.056, 0.056, 0.008));
    vaneFrameGeom.rotateZ(Math.PI / 4);
    const vaneArmGeom = tmp(new THREE.BoxGeometry(0.072, 0.011, 0.011));
    const vaneWeightGeom = this.trackGeom(new THREE.SphereGeometry(0.020, 8, 8));
    const vaneInsertGeom = this.trackGeom(new THREE.BoxGeometry(0.038, 0.038, 0.011));
    vaneInsertGeom.rotateZ(Math.PI / 4);

    const lanternLampGeom = this.trackGeom(new THREE.SphereGeometry(0.030, 10, 8));
    const lockLedGeom = this.trackGeom(new THREE.SphereGeometry(0.016, 6, 6));
    const haloGeom = this.trackGeom(new THREE.RingGeometry(0.32, 0.42, 24));
    const hitboxGeom = this.trackGeom(new THREE.CylinderGeometry(0.46, 0.46, 0.62, 10));

    const staticRaw = new THREE.Group();
    staticRaw.name = 'SwitchesStaticRaw';

    for (const def of SWITCHES) {
      const mainEdge = edgeById.get(def.mainEdgeId);
      const divEdge = edgeById.get(def.divergeEdgeId);
      if (!mainEdge || !divEdge) continue;

      const mainCurve = buildEdgeCurve(mainEdge);
      const divCurve = buildEdgeCurve(divEdge);

      const isConv = Boolean(def.isConverging);
      const mainTan = (
        isConv ? mainCurve.getTangentAt(0.95).negate() : mainCurve.getTangentAt(0.05)
      ).normalize();
      const divTan = (
        isConv ? divCurve.getTangentAt(0.95).negate() : divCurve.getTangentAt(0.05)
      ).normalize();

      const right = new THREE.Vector3().crossVectors(WORLD_UP, mainTan).normalize();
      const divergeSign: 1 | -1 = divTan.dot(right) >= 0 ? 1 : -1;

      const basis = new THREE.Matrix4().makeBasis(right, WORLD_UP, mainTan);
      const quat = new THREE.Quaternion().setFromRotationMatrix(basis);

      // Static switch hardware group (merged globally across all 3 switches!)
      const swStatic = new THREE.Group();
      swStatic.position.set(def.position[0], def.position[1], def.position[2]);
      swStatic.quaternion.copy(quat);

      // Detailed cast slide-chair rail plates beneath moving switch blades
      for (const zPos of [0.12, 0.3, 0.48, 0.66]) {
        const basePlate = new THREE.Mesh(slideBasePlateGeom, castIronMat);
        basePlate.position.set(0, 0.017, zPos);
        swStatic.add(basePlate);

        for (const side of [-1, 1]) {
          const slidePad = new THREE.Mesh(slideChairPadGeom, steelRodMat);
          slidePad.position.set(side * 0.135, 0.023, zPos);
          const braceJaw = new THREE.Mesh(railBraceJawGeom, castIronMat);
          braceJaw.position.set(side * 0.215, 0.026, zPos);
          const bolt = new THREE.Mesh(boltHexGeom, agedBrassMat);
          bolt.position.set(side * 0.232, 0.034, zPos);
          swStatic.add(slidePad, braceJaw, bolt);
        }
      }

      const halfGauge = WORLD_SCALE.RAIL_HALF_GAUGE;
      const frog = new THREE.Mesh(frogCastingGeom, castIronMat);
      frog.position.set(divergeSign * 0.04, 0.039, 0.78);
      frog.scale.set(1.1, 0.45, 1.0);
      const frogNose = new THREE.Mesh(frogNoseGeom, agedBrassMat);
      frogNose.position.set(divergeSign * 0.04, 0.046, 0.73);
      frogNose.scale.set(0.9, 0.45, 1.0);
      swStatic.add(frog, frogNose);

      for (const side of [-1, 1]) {
        const checkRail = new THREE.Mesh(checkRailGeom, polishedBrassMat);
        checkRail.position.set(side * (halfGauge - 0.038), 0.039, 0.78);
        swStatic.add(checkRail);
      }

      const motorSide = -divergeSign;
      const motorX = motorSide * 0.5;

      // Extended switch timbers & bell-crank pivot pedestal
      for (const tz of [0.22, 0.38]) {
        const extSleeper = new THREE.Mesh(extSleeperGeom, castIronMat);
        extSleeper.position.set(motorSide * 0.44, 0.009, tz);
        swStatic.add(extSleeper);
      }

      const crankPedestal = new THREE.Mesh(crankPedestalGeom, castIronMat);
      crankPedestal.position.set(motorSide * 0.285, 0.022, 0.30);
      swStatic.add(crankPedestal);
      for (const pz of [0.258, 0.342]) {
        const pin = new THREE.Mesh(crankPinGeom, agedBrassMat);
        pin.position.set(motorSide * 0.285, 0.036, pz);
        swStatic.add(pin);
      }

      // Point-machine housing, bolted inspection cover, warning plate & copper conduit gland
      const motorPlinth = new THREE.Mesh(motorPlinthGeom, castIronMat);
      motorPlinth.position.set(motorX, 0.020, 0.3);
      const motorBody = new THREE.Mesh(motorBodyGeom, castIronMat);
      motorBody.position.set(motorX, 0.088, 0.3);
      swStatic.add(motorPlinth, motorBody);

      for (const fz of [0.23, 0.30, 0.37]) {
        const fin = new THREE.Mesh(coolingFinGeom, steelMat);
        fin.position.set(motorX, 0.088, fz);
        swStatic.add(fin);
      }

      const motorLid = new THREE.Mesh(motorLidGeom, steelMat);
      motorLid.position.set(motorX, 0.151, 0.3);
      const inspectHatch = new THREE.Mesh(inspectHatchGeom, agedBrassMat);
      inspectHatch.position.set(motorX, 0.160, 0.3);
      const warningPlate = new THREE.Mesh(warningPlateGeom, safetyYellowMat);
      warningPlate.position.set(motorX, 0.165, 0.35);
      swStatic.add(motorLid, inspectHatch, warningPlate);

      // 6 hex perimeter bolt heads on point-machine inspection cover
      for (const bx of [-0.072, 0.072]) {
        for (const bz of [-0.088, 0.0, 0.088]) {
          const coverBolt = new THREE.Mesh(boltHexGeom, castIronMat);
          coverBolt.position.set(motorX + bx, 0.161, 0.3 + bz);
          swStatic.add(coverBolt);
        }
      }

      // Copper conduit entry gland & curved copper pipe into ground boot
      const gland = new THREE.Mesh(glandHexGeom, agedBrassMat);
      gland.position.set(motorX + motorSide * 0.102, 0.048, 0.36);
      const pipeCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(motorX + motorSide * 0.108, 0.048, 0.36),
        new THREE.Vector3(motorX + motorSide * 0.155, 0.044, 0.375),
        new THREE.Vector3(motorX + motorSide * 0.175, 0.015, 0.39),
        new THREE.Vector3(motorX + motorSide * 0.21, 0.012, 0.40),
      ]);
      const conduitPipe = new THREE.Mesh(
        this.trackGeom(new THREE.TubeGeometry(pipeCurve, 10, 0.008, 6, false)),
        copperMat
      );
      const conduitBoot = new THREE.Mesh(conduitBootGeom, castIronMat);
      conduitBoot.position.set(motorX + motorSide * 0.21, 0.009, 0.40);
      swStatic.add(gland, conduitPipe, conduitBoot);

      // Switch lantern mast & cap
      const lanternPost = new THREE.Mesh(lanternPostGeom, bronzeMat);
      lanternPost.position.set(motorX, 0.228, 0.3);
      const lanternCap = new THREE.Mesh(lanternCapGeom, agedBrassMat);
      lanternCap.position.set(motorX, 0.34, 0.3);
      swStatic.add(lanternPost, lanternCap);

      staticRaw.add(swStatic);

      // Dynamic switch rig (2 animated point blades + merged linkage + rotating bell-crank & target vane + lamps)
      const root = new THREE.Group();
      root.name = `Switch_${def.id}`;
      root.position.set(def.position[0], def.position[1], def.position[2]);
      root.quaternion.copy(quat);

      const leftBladePivot = new THREE.Group();
      leftBladePivot.position.set(-halfGauge + 0.025, 0, 0.08);
      leftBladePivot.add(new THREE.Mesh(bladeGeom, polishedBrassMat));

      const rightBladePivot = new THREE.Group();
      rightBladePivot.position.set(halfGauge - 0.025, 0, 0.08);
      rightBladePivot.add(new THREE.Mesh(bladeGeom, polishedBrassMat));

      // Merge both stretcher tie-bars, clevis yokes, throw rod, & lock-detection rod into 1 animated mesh!
      const m = new THREE.Matrix4();
      const linkageParts: THREE.BufferGeometry[] = [];
      for (const tz of [0.22, 0.44]) {
        m.makeTranslation(0, 0.025, tz);
        linkageParts.push(normalizeGeometryForMerge(tieBarGeom, m));
        for (const cx of [-0.14, 0.14]) {
          m.makeTranslation(cx, 0.028, tz);
          linkageParts.push(normalizeGeometryForMerge(clevisYokeGeom, m));
        }
      }
      m.makeTranslation(motorSide * 0.34, 0.032, 0.3);
      linkageParts.push(normalizeGeometryForMerge(throwRodGeom, m));
      m.makeTranslation(motorSide * 0.34, 0.028, 0.36);
      linkageParts.push(normalizeGeometryForMerge(lockRodGeom, m));

      const mergedLinkageGeom = this.trackGeom(mergeNormalizedGeometries(linkageParts)!);
      for (const p of linkageParts) p.dispose();
      const movingLinkageMesh = new THREE.Mesh(mergedLinkageGeom, steelRodMat);

      // Rotating twin bell-crank lever arm assembly
      const bellCrankPivot = new THREE.Group();
      bellCrankPivot.position.set(motorSide * 0.285, 0.042, 0.30);
      const crankParts: THREE.BufferGeometry[] = [];
      for (const cz of [-0.034, 0.034]) {
        m.makeRotationY(cz > 0 ? 0.36 : -0.36);
        m.setPosition(motorSide * 0.028, 0, cz);
        crankParts.push(normalizeGeometryForMerge(crankArmGeom, m));
      }
      const mergedCrankGeom = this.trackGeom(mergeNormalizedGeometries(crankParts)!);
      for (const p of crankParts) p.dispose();
      bellCrankPivot.add(new THREE.Mesh(mergedCrankGeom, steelRodMat));

      // Rotating counterweight switch-stand target vane mounted forward of lantern mast
      const targetVanePivot = new THREE.Group();
      targetVanePivot.position.set(motorX, 0.158, 0.195);
      const vaneParts: THREE.BufferGeometry[] = [];
      m.makeTranslation(0, 0.082, 0);
      vaneParts.push(normalizeGeometryForMerge(vaneShaftGeom, m));
      m.makeTranslation(0, 0.152, 0);
      vaneParts.push(normalizeGeometryForMerge(vaneFrameGeom, m));
      m.makeTranslation(motorSide * 0.036, 0.048, 0);
      vaneParts.push(normalizeGeometryForMerge(vaneArmGeom, m));
      const mergedVaneGeom = this.trackGeom(mergeNormalizedGeometries(vaneParts)!);
      for (const p of vaneParts) p.dispose();

      const vaneFrameMesh = new THREE.Mesh(mergedVaneGeom, steelMat);
      const vaneInsertMesh = new THREE.Mesh(vaneInsertGeom, safetyYellowMat);
      vaneInsertMesh.position.set(0, 0.152, 0);
      const vaneWeightMesh = new THREE.Mesh(vaneWeightGeom, agedBrassMat);
      vaneWeightMesh.position.set(motorSide * 0.072, 0.048, 0);
      targetVanePivot.add(vaneFrameMesh, vaneInsertMesh, vaneWeightMesh);

      const indicatorMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: '#46ff8a',
          emissive: '#28e06c',
          emissiveIntensity: 2.5,
          roughness: 0.2,
        })
      );
      const lanternLamp = new THREE.Mesh(lanternLampGeom, indicatorMat);
      lanternLamp.position.set(motorX, 0.305, 0.3);

      const lockLedMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: '#33221a',
          emissive: '#000000',
          emissiveIntensity: 0.05,
          roughness: 0.2,
        })
      );
      const lockLed = new THREE.Mesh(lockLedGeom, lockLedMat);
      lockLed.position.set(motorX - motorSide * 0.102, 0.11, 0.36);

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
      const haloMesh = new THREE.Mesh(haloGeom, haloMat);
      haloMesh.rotation.x = -Math.PI / 2;
      haloMesh.position.set(0, 0.016, 0.32);
      haloMesh.visible = false;

      const hitbox = new THREE.Mesh(hitboxGeom, hitboxMat);
      hitbox.name = `SwitchHitbox_${def.id}`;
      hitbox.position.set(motorSide * 0.16, 0.28, 0.32);
      hitbox.userData['pickable'] = {
        type: 'switch',
        id: def.id,
        label: def.label,
      };

      root.add(
        leftBladePivot,
        rightBladePivot,
        movingLinkageMesh,
        bellCrankPivot,
        targetVanePivot,
        lanternLamp,
        lockLed,
        haloMesh,
        hitbox
      );
      this.group.add(root);

      this.rigs.set(def.id, {
        def,
        root,
        leftBladePivot,
        rightBladePivot,
        movingLinkageMesh,
        bellCrankPivot,
        targetVanePivot,
        indicatorMat,
        lockLedMat,
        haloMesh,
        haloMat,
        hitbox,
        divergeSign,
        currentBladePos: def.defaultBranch === 'diverge' ? 1 : 0,
      });

      this.pickables.push({
        type: 'switch',
        id: def.id,
        label: def.label,
        object: hitbox,
        worldPosition: def.position,
      });
    }

    const mergedStatic = buildMergedGroupByMaterial(staticRaw, {
      name: 'SwitchesStaticMerged',
      castShadowMaterials: new Set<THREE.Material>([castIronMat, steelMat]),
      receiveShadow: true,
      trackGeometry: (g) => this.trackGeom(g),
    });
    mergedStatic.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.userData['castsSwitchShadow'] = obj.castShadow;
      }
    });
    this.group.add(mergedStatic);

    for (const g of tempGeoms) g.dispose();
  }
}
