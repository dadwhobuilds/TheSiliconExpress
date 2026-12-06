import * as THREE from 'three';
import {
  CASE_BOUNDS,
  LANDMARKS,
  SIGNALS,
} from '@/core/WorldLayout';
import { SeededRandom } from '@/core/SeededRandom';
import type { PickableTarget, ScenarioConfig } from '@/types/contracts';
import { mergeStaticGroupMeshes, type MaterialLibrary } from '@/materials/MaterialLibrary';
import {
  createEnvironmentalMaterials,
  type EnvironmentalMaterialSet,
} from '@/materials/EnvironmentalMaterials';
import {
  buildPinHeaderConnector,
  buildSubIcPackage,
  buildTerminalBlock,
  createCrystalOscillatorGeometries,
  createDiodeGeometries,
  createDpakGeometries,
  createElectrolyticCapacitorGeometries,
  createMlccCapacitorGeometries,
  createShieldedInductorGeometries,
  createSmdResistorGeometries,
  createSot23Geometries,
  createStandoffGeometries,
  createToroidInductorGeometries,
  mergeNormalizedGeometries,
} from '@/world/ElectronicComponents';
import { SpatialExclusionRegistry, type ClearanceOptions } from '@/world/SpatialPlacement';

interface FootprintRect {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

interface DeckContact {
  readonly x: number;
  readonly z: number;
  readonly halfWidth: number;
  readonly halfDepth: number;
  readonly falloff: number;
  readonly round?: boolean;
}

interface SmdPlacement {
  readonly x: number;
  readonly z: number;
  readonly rotY: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly kind: 'resistor' | 'mlcc';
}

interface TraceSegment {
  readonly x: number;
  readonly z: number;
  readonly length: number;
  readonly width: number;
  readonly rotY: number;
}

/**
 * Horizontal motherboard transportation deck (y = 0.0, 20 x 12) and vertical
 * rear motherboard backplane (z = -5.6, 20 x 14) with high-res procedural PCB
 * traces, purposeful clustered electronic assemblies (SMDs, MLCCs, toroid &
 * shielded power inductors, SOT-23/DPAK MOSFETs, crystal oscillators, diodes,
 * fine-pitch QFP/SOIC sub-ICs, shrouded edge headers, terminal blocks, brass
 * standoffs, raised copper bus traces), hero gull-wing IC microchips, and
 * sculpted electrolytic capacitor banks.
 */
export class Motherboard {
  readonly group = new THREE.Group();

  private readonly materials: MaterialLibrary;
  private readonly envMaterials: EnvironmentalMaterialSet;
  private readonly ownsEnvMaterials: boolean;
  private readonly spatial: SpatialExclusionRegistry;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly pickables: PickableTarget[] = [];

  private readonly localOccupiedRects: FootprintRect[] = [];
  private readonly deckContacts: DeckContact[] = [];

  constructor(materials: MaterialLibrary, envMaterials?: EnvironmentalMaterialSet) {
    this.materials = materials;
    if (envMaterials) {
      this.envMaterials = envMaterials;
      this.ownsEnvMaterials = false;
    } else {
      this.envMaterials = createEnvironmentalMaterials(materials);
      this.ownsEnvMaterials = true;
    }

    this.spatial = new SpatialExclusionRegistry();
    this.group.name = 'Motherboard';

    // Belt-and-suspenders protection for CityBuilder workshop, delivery, trolley, console & plaza slabs
    this.registerOccupiedRect(-3.72, 4.88, 1.05, 0.62); // MaintenanceWorkshopYard
    this.registerOccupiedRect(-4.65, 4.88, 0.28, 0.25); // MaintenanceCabinet
    this.registerOccupiedRect(-2.36, 4.92, 0.95, 0.58); // FreightDeliveryZone
    this.registerOccupiedRect(-3.45, 4.48, 0.42, 0.32); // MaintenanceHandTrolley
    this.registerOccupiedRect(-2.42, 3.38, 0.55, 0.40); // Updated controlDesk
    this.registerOccupiedRect(1.20, 3.74, 1.05, 0.48);  // HeroCrossingWaitingPlaza

    // Keep static assembly geometry organized into one merged deck-assembly group
    const deckAssemblies = new THREE.Group();
    deckAssemblies.name = 'MotherboardDeckAssemblies';

    this.buildHorizontalDeck(deckAssemblies);
    this.buildVerticalBackplane();
    this.buildHeroMicrochips(deckAssemblies);
    this.buildForegroundCapacitors(deckAssemblies);
    this.buildPerimeterHeadersAndTerminals(deckAssemblies);
    this.buildClusteredElectronicAssemblies(deckAssemblies);
    this.buildDeckMicroSmdAndTraces();

    mergeStaticGroupMeshes(deckAssemblies, this.ownedGeometries);
    this.group.add(deckAssemblies);

    this.bakeDeckContactOcclusion();
    this.buildBackplaneSmdDetails();
  }

  getPickables(): readonly PickableTarget[] {
    return this.pickables;
  }

  update(_dt: number, elapsedTime: number, scenario: ScenarioConfig): void {
    const shimmer = 0.28 + Math.sin(elapsedTime * 1.4 * scenario.ramPulseSpeed) * 0.035;
    this.materials.pcbDeck.emissiveIntensity = shimmer * scenario.interiorLightMultiplier;
    this.materials.pcbBackplane.emissiveIntensity =
      (0.65 + scenario.cpuHeatIntensity * 0.25) * scenario.interiorLightMultiplier;
  }

  private trackGeom<T extends THREE.BufferGeometry>(geom: T): T {
    this.ownedGeometries.push(geom);
    return geom;
  }

  private registerOccupiedRect(x: number, z: number, halfW: number, halfD: number): void {
    this.localOccupiedRects.push({
      minX: x - halfW,
      maxX: x + halfW,
      minZ: z - halfD,
      maxZ: z + halfD,
    });
  }

  private overlapsLocalRects(minX: number, maxX: number, minZ: number, maxZ: number): boolean {
    for (let i = 0; i < this.localOccupiedRects.length; i++) {
      const r = this.localOccupiedRects[i];
      if (minX <= r.maxX && maxX >= r.minX && minZ <= r.maxZ && maxZ >= r.minZ) {
        return true;
      }
    }
    return false;
  }

  private isClearFootprint(
    x: number,
    z: number,
    halfW: number,
    halfD: number,
    pad = 0.04,
    options?: ClearanceOptions
  ): boolean {
    if (!this.spatial.isFootprintClear(x, z, halfW + pad, halfD + pad, options)) {
      return false;
    }
    return !this.overlapsLocalRects(
      x - halfW - pad,
      x + halfW + pad,
      z - halfD - pad,
      z + halfD + pad
    );
  }

  private isClearPoint(
    x: number,
    z: number,
    radius: number,
    options?: ClearanceOptions
  ): boolean {
    if (!this.spatial.isDeckPointClear(x, z, radius, options)) {
      return false;
    }
    return !this.overlapsLocalRects(x - radius, x + radius, z - radius, z + radius);
  }

  private buildHorizontalDeck(deckAssemblies: THREE.Group): void {
    const deckW = CASE_BOUNDS.interiorMaxX - CASE_BOUNDS.interiorMinX; // 20
    const deckD = CASE_BOUNDS.interiorMaxZ - CASE_BOUNDS.interiorMinZ; // 12

    // Main horizontal PCB slab with top surface precisely at y = 0.0
    const deckGeom = this.trackGeom(new THREE.BoxGeometry(deckW, 0.14, deckD));
    const uv = deckGeom.attributes.uv;
    const aoUv = new Float32Array(uv.count * 2);
    for (let index = 0; index < uv.count; index++) {
      if (deckGeom.attributes.normal.getY(index) > 0.5) {
        aoUv[index * 2] = uv.getX(index);
        aoUv[index * 2 + 1] = uv.getY(index);
      }
    }
    deckGeom.setAttribute('uv1', new THREE.BufferAttribute(aoUv, 2));
    const deck = new THREE.Mesh(deckGeom, this.materials.pcbDeck);
    deck.name = 'MotherboardDeck';
    deck.position.set(0, -0.07, 0);
    deck.receiveShadow = true;
    this.group.add(deck);

    // Gleaming brass hex standoffs & domed Phillips screws around perimeter mounting holes
    const standoffSet = createStandoffGeometries(1);
    this.ownedGeometries.push(
      standoffSet.brassHex,
      standoffSet.screwHead,
      standoffSet.screwSlot
    );

    const standoffCoords: Array<[number, number]> = [
      [-9.55, 5.55],
      [0.0, 5.55],
      [9.55, 5.55],
      [-9.55, 0.0],
      [9.55, 0.0],
      [-9.55, -5.3],
      [0.0, -5.3],
      [9.55, -5.3],
    ];
    // Additional interior board mounting standoffs where clear
    for (const [cx, cz] of [
      [-4.6, 5.18],
      [4.8, 5.18],
      [-9.2, -3.4],
      [9.2, -4.4],
    ] as const) {
      if (this.isClearFootprint(cx, cz, 0.18, 0.18, 0.02)) {
        standoffCoords.push([cx, cz]);
      }
    }

    for (const [sx, sz] of standoffCoords) {
      this.deckContacts.push({
        x: sx,
        z: sz,
        halfWidth: 0.15,
        halfDepth: 0.15,
        falloff: 0.085,
        round: true,
      });
      this.registerOccupiedRect(sx, sz, 0.17, 0.17);

      const hexMesh = new THREE.Mesh(standoffSet.brassHex, this.envMaterials.satinBrassAccent);
      hexMesh.position.set(sx, 0, sz);
      hexMesh.scale.set(0.15, 0.11, 0.15);

      const headMesh = new THREE.Mesh(standoffSet.screwHead, this.envMaterials.tinnedSolder);
      headMesh.position.set(sx, 0, sz);
      headMesh.scale.set(0.15, 0.11, 0.15);

      const slotMesh = new THREE.Mesh(standoffSet.screwSlot, this.envMaterials.resistorBody);
      slotMesh.position.set(sx, 0, sz);
      slotMesh.scale.set(0.15, 0.11, 0.15);

      deckAssemblies.add(hexMesh, headMesh, slotMesh);
    }

    // Front gold edge connector fingers strip along z = +5.72 (merged via goldContacts)
    const pinGeom = this.trackGeom(new THREE.BoxGeometry(0.08, 0.018, 0.34));
    const pinCount = 64;
    for (let i = 0; i < pinCount; i++) {
      const px = -5.6 + (i / (pinCount - 1)) * 11.2;
      const pin = new THREE.Mesh(pinGeom, this.materials.goldContacts);
      pin.position.set(px, 0.01, 5.72);
      deckAssemblies.add(pin);
    }
  }

  private buildVerticalBackplane(): void {
    const bpW = 20.0;
    const bpH = 14.0;
    const bpZ = CASE_BOUNDS.rearBackplaneZ; // -5.6

    const bpGeom = this.trackGeom(new THREE.BoxGeometry(bpW, bpH, 0.18));
    const bp = new THREE.Mesh(bpGeom, this.materials.pcbBackplane);
    bp.name = 'MotherboardBackplane';
    bp.position.set(0, bpH / 2, bpZ - 0.09);
    bp.receiveShadow = true;
    this.group.add(bp);
  }

  private buildHeroMicrochips(deckAssemblies: THREE.Group): void {
    // 1. Primary Hero IC Chip (foreground-left, pickable)
    const leftCfg = LANDMARKS.foregroundLeftChip;
    const leftChipRes = buildSubIcPackage({
      name: 'HeroChip_Northbridge',
      width: leftCfg.size[0],
      height: leftCfg.size[1],
      depth: leftCfg.size[2],
      pinsX: 14,
      pinsZ: 10,
      partNumber: 'SX82801-ICH',
      legend: ['NORTHBRIDGE HUB', '2640   REV A2'],
      bodyMaterial: this.materials.icPackageDark,
      leadMaterial: this.materials.brushedSilver,
      padMaterial: this.materials.goldContacts,
      dotMaterial: this.materials.goldContacts,
      lod: 0,
    });
    this.trackSubIcResult(leftChipRes);
    const leftChip = leftChipRes.group;
    leftChip.position.set(...leftCfg.center);
    mergeStaticGroupMeshes(leftChip, this.ownedGeometries);
    this.group.add(leftChip);
    this.pickables.push({
      type: 'hardware',
      id: 'hw_chip_left',
      label: 'Southbridge Controller IC',
      object: leftChip,
      worldPosition: leftCfg.center,
    });

    // 2. Front-Center Hero IC Chip (pickable)
    const centerChipRes = buildSubIcPackage({
      name: 'HeroChip_SignalDSP',
      width: 1.65,
      height: 0.34,
      depth: 1.28,
      pinsX: 11,
      pinsZ: 8,
      partNumber: 'SX-DSP9400',
      legend: ['SIGNAL INTERLOCK', 'CORE   2629B'],
      bodyMaterial: this.materials.icPackageDark,
      leadMaterial: this.materials.brushedSilver,
      padMaterial: this.materials.goldContacts,
      dotMaterial: this.materials.goldContacts,
      lod: 0,
    });
    this.trackSubIcResult(centerChipRes);
    const centerChip = centerChipRes.group;
    centerChip.position.set(-0.5, 0.0, 4.72);
    mergeStaticGroupMeshes(centerChip, this.ownedGeometries);
    this.group.add(centerChip);
    this.pickables.push({
      type: 'hardware',
      id: 'hw_chip_center',
      label: 'Signal Interlocking DSP Chip',
      object: centerChip,
      worldPosition: [-0.5, 0.18, 4.72],
    });

    // 3. Secondary Macro IC Chips + Timing Buffer U34 (batched into deckAssemblies at LOD 1)
    const sec1Res = buildSubIcPackage({
      name: 'HeroChip_ClockGen',
      width: 1.12,
      height: 0.24,
      depth: 0.92,
      pinsX: 8,
      pinsZ: 6,
      bodyMaterial: this.envMaterials.epoxyPackage,
      leadMaterial: this.envMaterials.tinnedSolder,
      padMaterial: this.materials.goldContacts,
      dotMaterial: this.envMaterials.satinBrassAccent,
      fallbackPlateMaterial: this.envMaterials.resistorBody,
      lod: 1,
    });
    this.trackSubIcResult(sec1Res);
    sec1Res.group.position.set(4.15, 0.0, 4.45);
    deckAssemblies.add(sec1Res.group);
    this.registerOccupiedRect(4.15, 4.45, 0.78, 0.68);

    const sec2Res = buildSubIcPackage({
      name: 'HeroChip_PowerReg',
      width: 0.95,
      height: 0.22,
      depth: 0.82,
      pinsX: 6,
      pinsZ: 5,
      bodyMaterial: this.envMaterials.epoxyPackage,
      leadMaterial: this.envMaterials.tinnedSolder,
      padMaterial: this.materials.goldContacts,
      dotMaterial: this.envMaterials.satinBrassAccent,
      fallbackPlateMaterial: this.envMaterials.resistorBody,
      lod: 1,
    });
    this.trackSubIcResult(sec2Res);
    sec2Res.group.position.set(-5.35, 0.0, 4.65);
    deckAssemblies.add(sec2Res.group);
    this.registerOccupiedRect(-5.35, 4.65, 0.68, 0.62);

    const timingBufferRes = buildSubIcPackage({
      name: 'TimingBufferU34',
      width: 1.02,
      height: 0.204,
      depth: 0.82,
      pinsX: 9,
      pinsZ: 7,
      partNumber: 'SX74HCT244',
      legend: ['TIMING BUFFER', '2629   A04'],
      bodyMaterial: this.envMaterials.epoxyPackage,
      leadMaterial: this.envMaterials.tinnedSolder,
      padMaterial: this.materials.goldContacts,
      dotMaterial: this.envMaterials.satinBrassAccent,
      lod: 1,
    });
    this.trackSubIcResult(timingBufferRes);
    timingBufferRes.group.position.set(5.58, 0.0, 3.98);
    timingBufferRes.group.rotation.y = Math.PI / 2;
    timingBufferRes.group.scale.setScalar(0.59);
    deckAssemblies.add(timingBufferRes.group);
    this.registerOccupiedRect(5.58, 3.98, 0.42, 0.48);

    const box = new THREE.Box3();
    const centre = new THREE.Vector3();
    const size = new THREE.Vector3();
    for (const chip of [
      leftChip,
      centerChip,
      sec1Res.group,
      sec2Res.group,
      timingBufferRes.group,
    ]) {
      const packageBody = chip.children[0];
      packageBody.updateWorldMatrix(true, false);
      box.setFromObject(packageBody);
      box.getCenter(centre);
      box.getSize(size);
      this.deckContacts.push({
        x: centre.x,
        z: centre.z,
        halfWidth: size.x * 0.5,
        halfDepth: size.z * 0.5,
        falloff: 0.15,
      });
    }
  }

  private trackSubIcResult(res: ReturnType<typeof buildSubIcPackage>): void {
    this.ownedGeometries.push(...res.geometries);
    this.ownedMaterials.push(...res.materials);
    this.ownedTextures.push(...res.textures);
  }

  private buildForegroundCapacitors(deckAssemblies: THREE.Group): void {
    const capCluster = new THREE.Group();
    capCluster.name = 'ForegroundRightCapacitors';

    const capGeoms = createElectrolyticCapacitorGeometries(0);
    const miniCapGeoms = createElectrolyticCapacitorGeometries(2);
    this.ownedGeometries.push(
      capGeoms.sleeve,
      capGeoms.topDisc,
      capGeoms.kVent,
      capGeoms.polarityStripe,
      capGeoms.baseRing,
      miniCapGeoms.sleeve,
      miniCapGeoms.topDisc,
      miniCapGeoms.kVent,
      miniCapGeoms.polarityStripe,
      miniCapGeoms.baseRing
    );

    const addElectrolyticCap = (
      targetGroup: THREE.Group,
      geoms: typeof capGeoms,
      x: number,
      y: number,
      z: number,
      r: number,
      h: number,
      stripeYaw: number,
      castShadow: boolean
    ): void => {
      this.deckContacts.push({
        x,
        z,
        halfWidth: r,
        halfDepth: r,
        falloff: 0.13,
        round: true,
      });
      this.registerOccupiedRect(x, z, r + 0.08, r + 0.08);

      const cap = new THREE.Group();
      cap.position.set(x, y, z);
      cap.rotation.y = stripeYaw;
      cap.scale.set(r, h, r);

      const sleeve = new THREE.Mesh(geoms.sleeve, this.materials.capacitorBody);
      sleeve.castShadow = castShadow;
      sleeve.receiveShadow = true;

      const topDisc = new THREE.Mesh(geoms.topDisc, this.materials.capacitorTopAluminum);
      const kVent = new THREE.Mesh(geoms.kVent, this.materials.darkGunmetal);
      const stripe = new THREE.Mesh(geoms.polarityStripe, this.materials.brushedSilver);
      const baseRing = new THREE.Mesh(geoms.baseRing, this.materials.agedBrass);

      cap.add(sleeve, topDisc, kVent, stripe, baseRing);
      targetGroup.add(cap);
    };

    const stripeYaws = [-0.4, 0.25, -0.65, 0.15];
    LANDMARKS.foregroundRightCapacitors.forEach((spec, idx) => {
      addElectrolyticCap(
        capCluster,
        capGeoms,
        spec.position[0],
        spec.position[1],
        spec.position[2],
        spec.radius,
        spec.height,
        stripeYaws[idx % stripeYaws.length],
        true
      );
    });

    // Additional solid-polymer & miniature electrolytic capacitors around the bank base (LOD 2)
    const miniCandidates: ReadonlyArray<[number, number, number, number, number]> = [
      [6.85, 4.75, 0.24, 0.62, -0.35],
      [7.15, 5.1, 0.22, 0.52, 0.2],
      [9.25, 2.75, 0.26, 0.72, -0.5],
      [6.92, 3.35, 0.19, 0.44, 0.4],
      [7.48, 5.05, 0.20, 0.48, -0.2],
      [9.18, 3.62, 0.18, 0.42, 0.1],
    ];
    for (const [mx, mz, mr, mh, yaw] of miniCandidates) {
      if (!this.isClearPoint(mx, mz, mr + 0.04)) continue;
      addElectrolyticCap(capCluster, miniCapGeoms, mx, 0, mz, mr, mh, yaw, true);
    }

    mergeStaticGroupMeshes(capCluster, this.ownedGeometries);
    this.group.add(capCluster);
    this.pickables.push({
      type: 'hardware',
      id: 'hw_capacitors',
      label: 'Electrolytic Capacitor Bank',
      object: capCluster,
      worldPosition: [8.2, 0.75, 4.0],
    });

    // Surround capacitor bank base with power regulation components (inductors, toroids, DPAKs)
    this.buildPowerRegulationBank(deckAssemblies);
  }

  private buildPowerRegulationBank(deckAssemblies: THREE.Group): void {
    const toroidGeoms = createToroidInductorGeometries(1);
    const shieldGeoms = createShieldedInductorGeometries(1);
    const dpakGeoms = createDpakGeometries(1);
    this.ownedGeometries.push(
      toroidGeoms.core,
      toroidGeoms.copperWinding,
      toroidGeoms.pads,
      shieldGeoms.shieldCore,
      shieldGeoms.copperBand,
      shieldGeoms.terminals,
      dpakGeoms.body,
      dpakGeoms.leads,
      dpakGeoms.heatsinkTab
    );

    const placeToroid = (x: number, z: number, scale: number, rotY: number): void => {
      const r = scale * 0.48;
      if (!this.isClearFootprint(x, z, r, r, 0.03)) return;
      this.registerOccupiedRect(x, z, r, r);
      this.deckContacts.push({ x, z, halfWidth: r, halfDepth: r, falloff: 0.08, round: true });

      const g = new THREE.Group();
      g.position.set(x, 0, z);
      g.rotation.y = rotY;
      g.scale.setScalar(scale);
      g.add(
        new THREE.Mesh(toroidGeoms.core, this.envMaterials.ferriteCore),
        new THREE.Mesh(toroidGeoms.copperWinding, this.envMaterials.oxidizedCopperPipe),
        new THREE.Mesh(toroidGeoms.pads, this.envMaterials.tinnedSolder)
      );
      deckAssemblies.add(g);
    };

    const placeShieldedInductor = (
      x: number,
      z: number,
      sx: number,
      sy: number,
      sz: number,
      rotY: number
    ): void => {
      const hw = (Math.abs(Math.cos(rotY)) * sx + Math.abs(Math.sin(rotY)) * sz) * 0.52;
      const hd = (Math.abs(Math.sin(rotY)) * sx + Math.abs(Math.cos(rotY)) * sz) * 0.52;
      if (!this.isClearFootprint(x, z, hw, hd, 0.03)) return;
      this.registerOccupiedRect(x, z, hw, hd);
      this.deckContacts.push({ x, z, halfWidth: hw, halfDepth: hd, falloff: 0.08 });

      const g = new THREE.Group();
      g.position.set(x, 0, z);
      g.rotation.y = rotY;
      g.scale.set(sx, sy, sz);
      g.add(
        new THREE.Mesh(shieldGeoms.shieldCore, this.envMaterials.ferriteCore),
        new THREE.Mesh(shieldGeoms.copperBand, this.envMaterials.oxidizedCopperPipe),
        new THREE.Mesh(shieldGeoms.terminals, this.envMaterials.tinnedSolder)
      );
      deckAssemblies.add(g);
    };

    const placeDpak = (x: number, z: number, scale: number, rotY: number): void => {
      const r = scale * 0.55;
      if (!this.isClearFootprint(x, z, r, r, 0.03)) return;
      this.registerOccupiedRect(x, z, r, r);
      this.deckContacts.push({ x, z, halfWidth: r * 0.85, halfDepth: r * 0.85, falloff: 0.065 });

      const g = new THREE.Group();
      g.position.set(x, 0, z);
      g.rotation.y = rotY;
      g.scale.set(scale, scale * 0.42, scale);
      g.add(
        new THREE.Mesh(dpakGeoms.body, this.envMaterials.epoxyPackage),
        new THREE.Mesh(dpakGeoms.leads, this.envMaterials.tinnedSolder),
        new THREE.Mesh(dpakGeoms.heatsinkTab, this.envMaterials.oxidizedCopperPipe)
      );
      deckAssemblies.add(g);
    };

    // Copper-wound toroid coils flanking the foreground capacitor bank
    for (const [tx, tz, sc, rot] of [
      [6.95, 2.72, 0.42, 0.4],
      [7.72, 2.68, 0.44, -0.35],
      [6.68, 4.18, 0.38, 1.2],
      [8.58, 5.12, 0.40, -0.9],
    ] as const) {
      placeToroid(tx, tz, sc, rot);
    }

    // Shielded ferrite power inductors arranged in a crisp power-stage row
    for (const [ix, iz, sx, sy, sz, rot] of [
      [7.12, 4.18, 0.38, 0.24, 0.38, 0],
      [7.42, 4.55, 0.36, 0.22, 0.36, 0],
      [8.42, 2.66, 0.40, 0.26, 0.40, Math.PI / 2],
      [9.35, 3.92, 0.34, 0.22, 0.34, 0],
    ] as const) {
      placeShieldedInductor(ix, iz, sx, sy, sz, rot);
    }

    // DPAK MOSFET power switches beside the power inductors
    for (const [dx, dz, sc, rot] of [
      [6.68, 3.65, 0.32, Math.PI / 2],
      [6.72, 5.18, 0.32, 0],
      [8.02, 5.22, 0.34, 0],
      [9.18, 5.12, 0.30, -Math.PI / 2],
    ] as const) {
      placeDpak(dx, dz, sc, rot);
    }
  }

  private buildPerimeterHeadersAndTerminals(deckAssemblies: THREE.Group): void {
    const headers: Array<{ x: number; z: number; cols: number; rows: number; rotY: number }> = [
      // South front perimeter diagnostic headers
      { x: -6.8, z: 5.18, cols: 6, rows: 2, rotY: 0 },
      { x: -3.2, z: 5.22, cols: 8, rows: 2, rotY: 0 },
      { x: 2.15, z: 5.22, cols: 8, rows: 2, rotY: 0 },
      { x: 5.85, z: 5.22, cols: 6, rows: 2, rotY: 0 },
      // West perimeter headers
      { x: -9.18, z: -4.1, cols: 6, rows: 2, rotY: Math.PI / 2 },
      { x: -9.18, z: 1.35, cols: 6, rows: 2, rotY: Math.PI / 2 },
      // East perimeter headers
      { x: 9.18, z: -4.75, cols: 6, rows: 2, rotY: -Math.PI / 2 },
      { x: 9.18, z: 1.35, cols: 6, rows: 2, rotY: -Math.PI / 2 },
      // North rear perimeter headers
      { x: -3.1, z: -5.16, cols: 8, rows: 2, rotY: Math.PI },
      { x: 1.5, z: -5.16, cols: 8, rows: 2, rotY: Math.PI },
    ];

    headers.forEach((h, idx) => {
      const pitch = 0.095;
      const w = (h.cols - 1) * pitch + 0.24;
      const d = (h.rows - 1) * pitch + 0.22;
      const hw = (Math.abs(Math.cos(h.rotY)) * w + Math.abs(Math.sin(h.rotY)) * d) * 0.5;
      const hd = (Math.abs(Math.sin(h.rotY)) * w + Math.abs(Math.cos(h.rotY)) * d) * 0.5;
      if (!this.isClearFootprint(h.x, h.z, hw, hd, 0.03)) return;

      this.registerOccupiedRect(h.x, h.z, hw, hd);
      this.deckContacts.push({ x: h.x, z: h.z, halfWidth: hw, halfDepth: hd, falloff: 0.07 });

      const built = buildPinHeaderConnector({
        name: `EdgeHeader_${idx}`,
        cols: h.cols,
        rows: h.rows,
        pitch,
        housingHeight: 0.22,
        housingMaterial: this.envMaterials.epoxyPackage,
        pinMaterial: this.materials.goldContacts,
        lod: 1,
      });
      this.ownedGeometries.push(...built.geometries);
      built.group.position.set(h.x, 0, h.z);
      built.group.rotation.y = h.rotY;
      deckAssemblies.add(built.group);
    });

    // Multi-pole screw terminal blocks along power & edge bus corridors
    const terminals: Array<{ x: number; z: number; poles: number; rotY: number }> = [
      { x: -8.95, z: 5.08, poles: 4, rotY: 0 },
      { x: 7.45, z: 5.26, poles: 3, rotY: 0 },
      { x: 9.18, z: 2.08, poles: 3, rotY: -Math.PI / 2 },
      { x: -9.18, z: -2.25, poles: 4, rotY: Math.PI / 2 },
      { x: -5.4, z: -5.14, poles: 4, rotY: Math.PI },
    ];

    terminals.forEach((t, idx) => {
      const pitch = 0.16;
      const w = t.poles * pitch + 0.08;
      const d = 0.24;
      const hw = (Math.abs(Math.cos(t.rotY)) * w + Math.abs(Math.sin(t.rotY)) * d) * 0.5;
      const hd = (Math.abs(Math.sin(t.rotY)) * w + Math.abs(Math.cos(t.rotY)) * d) * 0.5;
      if (!this.isClearFootprint(t.x, t.z, hw, hd, 0.03)) return;

      this.registerOccupiedRect(t.x, t.z, hw, hd);
      this.deckContacts.push({ x: t.x, z: t.z, halfWidth: hw, halfDepth: hd, falloff: 0.08 });

      const built = buildTerminalBlock({
        name: `TerminalBlock_${idx}`,
        poles: t.poles,
        pitch,
        height: 0.24,
        depth: d,
        housingMaterial: this.envMaterials.epoxyPackage,
        screwMaterial: this.envMaterials.tinnedSolder,
        clampMaterial: this.envMaterials.satinBrassAccent,
        lod: 1,
      });
      this.ownedGeometries.push(...built.geometries);
      built.group.position.set(t.x, 0, t.z);
      built.group.rotation.y = t.rotY;
      deckAssemblies.add(built.group);
    });
  }

  private buildClusteredElectronicAssemblies(deckAssemblies: THREE.Group): void {
    const crystalGeoms = createCrystalOscillatorGeometries(1);
    const sotGeoms = createSot23Geometries(1);
    const diodeGeoms = createDiodeGeometries(1);
    const shieldGeoms = createShieldedInductorGeometries(1);
    const toroidGeoms = createToroidInductorGeometries(1);

    this.ownedGeometries.push(
      crystalGeoms.can,
      crystalGeoms.collar,
      crystalGeoms.pads,
      sotGeoms.body,
      sotGeoms.leads,
      diodeGeoms.body,
      diodeGeoms.cathodeBand,
      diodeGeoms.leads,
      shieldGeoms.shieldCore,
      shieldGeoms.copperBand,
      shieldGeoms.terminals,
      toroidGeoms.core,
      toroidGeoms.copperWinding,
      toroidGeoms.pads
    );

    // 1. Fine-pitch Sub-IC QFP / SOIC packages in Signature Macro & Copper Junction pockets
    const subIcs: Array<{
      x: number;
      z: number;
      w: number;
      h: number;
      d: number;
      px: number;
      pz: number;
      rotY: number;
      partNumber?: string;
      legend?: readonly [string, string];
    }> = [
      // Signature Macro & Capacitor Curve pocket (X in [2.2..6.8], Z in [0.8..4.6])
      {
        x: 3.15,
        z: 3.85,
        w: 0.64,
        h: 0.14,
        d: 0.44,
        px: 8,
        pz: 0,
        rotY: 0,
        partNumber: 'SX74LV245',
        legend: ['BUS TRANSCEIVER', '2641  B12'],
      },
      { x: 2.38, z: 3.92, w: 0.48, h: 0.11, d: 0.34, px: 6, pz: 0, rotY: Math.PI / 2 },
      { x: 4.92, z: 4.65, w: 0.56, h: 0.12, d: 0.38, px: 7, pz: 0, rotY: 0 },
      { x: 6.45, z: 2.48, w: 0.46, h: 0.11, d: 0.36, px: 5, pz: 4, rotY: Math.PI / 2 },
      { x: 3.55, z: 2.02, w: 0.52, h: 0.12, d: 0.42, px: 6, pz: 5, rotY: 0 },
      // Copper Junction & SW-1 / CR-1 / Siding foreground pocket (X in [-4.5..2.8], Z in [1.8..5.3])
      { x: -3.72, z: 4.78, w: 0.62, h: 0.14, d: 0.44, px: 8, pz: 0, rotY: 0 },
      { x: -2.62, z: 4.82, w: 0.48, h: 0.11, d: 0.36, px: 6, pz: 0, rotY: Math.PI / 2 },
      { x: 1.48, z: 4.55, w: 0.58, h: 0.13, d: 0.48, px: 7, pz: 6, rotY: 0 },
      { x: 1.65, z: 3.72, w: 0.44, h: 0.11, d: 0.32, px: 6, pz: 0, rotY: Math.PI / 2 },
      { x: -0.95, z: 3.58, w: 0.42, h: 0.10, d: 0.30, px: 5, pz: 0, rotY: 0 },
      // West & North clear deck pockets
      { x: -8.62, z: 1.85, w: 0.54, h: 0.12, d: 0.38, px: 7, pz: 0, rotY: Math.PI / 2 },
      { x: -8.45, z: -3.45, w: 0.56, h: 0.12, d: 0.42, px: 6, pz: 5, rotY: 0 },
      { x: 1.85, z: -4.65, w: 0.52, h: 0.11, d: 0.36, px: 7, pz: 0, rotY: 0 },
    ];

    subIcs.forEach((spec, idx) => {
      const fullW = spec.w + 0.24;
      const fullD = spec.d + 0.24;
      const hw = (Math.abs(Math.cos(spec.rotY)) * fullW + Math.abs(Math.sin(spec.rotY)) * fullD) * 0.5;
      const hd = (Math.abs(Math.sin(spec.rotY)) * fullW + Math.abs(Math.cos(spec.rotY)) * fullD) * 0.5;
      if (!this.isClearFootprint(spec.x, spec.z, hw, hd, 0.03, { allowNearTracks: true })) return;

      this.registerOccupiedRect(spec.x, spec.z, hw, hd);
      this.deckContacts.push({
        x: spec.x,
        z: spec.z,
        halfWidth: hw * 0.86,
        halfDepth: hd * 0.86,
        falloff: 0.075,
      });

      const res = buildSubIcPackage({
        name: `SubIC_${idx}`,
        width: spec.w,
        height: spec.h,
        depth: spec.d,
        pinsX: spec.px,
        pinsZ: spec.pz,
        partNumber: spec.partNumber,
        legend: spec.legend,
        bodyMaterial: this.envMaterials.epoxyPackage,
        leadMaterial: this.envMaterials.tinnedSolder,
        padMaterial: this.materials.goldContacts,
        dotMaterial: this.envMaterials.satinBrassAccent,
        fallbackPlateMaterial: this.envMaterials.resistorBody,
        lod: 1,
      });
      this.trackSubIcResult(res);
      res.group.position.set(spec.x, 0, spec.z);
      res.group.rotation.y = spec.rotY;
      deckAssemblies.add(res.group);
    });

    // 2. Crystal Oscillators beside timing & clock ICs
    const crystalCoords: ReadonlyArray<[number, number, number, number]> = [
      [5.05, 4.18, 0.32, Math.PI / 2],
      [3.52, 4.58, 0.30, 0],
      [6.18, 3.68, 0.28, Math.PI / 2],
      [-1.55, 4.62, 0.32, 0],
      [0.92, 4.55, 0.30, Math.PI / 2],
      [-6.32, 4.22, 0.32, 0],
      [-8.55, 2.38, 0.28, Math.PI / 2],
      [2.52, -4.65, 0.30, 0],
    ];
    for (const [cx, cz, sc, rotY] of crystalCoords) {
      const hw = (Math.abs(Math.cos(rotY)) * 0.56 + Math.abs(Math.sin(rotY)) * 0.30) * sc;
      const hd = (Math.abs(Math.sin(rotY)) * 0.56 + Math.abs(Math.cos(rotY)) * 0.30) * sc;
      if (!this.isClearFootprint(cx, cz, hw, hd, 0.025, { allowNearTracks: true })) continue;
      this.registerOccupiedRect(cx, cz, hw, hd);
      this.deckContacts.push({ x: cx, z: cz, halfWidth: hw, halfDepth: hd, falloff: 0.055 });

      const g = new THREE.Group();
      g.position.set(cx, 0, cz);
      g.rotation.y = rotY;
      g.scale.set(sc, sc * 0.55, sc);
      g.add(
        new THREE.Mesh(crystalGeoms.can, this.envMaterials.tinnedSolder),
        new THREE.Mesh(crystalGeoms.collar, this.envMaterials.resistorBody),
        new THREE.Mesh(crystalGeoms.pads, this.envMaterials.tinnedSolder)
      );
      deckAssemblies.add(g);
    }

    // 3. Clustered Shielded Inductors & Toroids in Macro / Junction / West zones
    const inductorCoords: ReadonlyArray<[number, number, number, number]> = [
      [6.45, 3.12, 0.28, 0],
      [4.75, 3.92, 0.26, Math.PI / 2],
      [2.68, 4.45, 0.28, 0],
      [-3.95, 4.35, 0.28, 0],
      [-4.28, 4.35, 0.26, Math.PI / 2],
      [2.05, 4.52, 0.28, 0],
      [-6.05, 4.82, 0.30, 0],
      [-8.78, 3.25, 0.28, Math.PI / 2],
    ];
    for (const [ix, iz, sc, rotY] of inductorCoords) {
      if (!this.isClearFootprint(ix, iz, sc * 0.54, sc * 0.54, 0.025, { allowNearTracks: true })) {
        continue;
      }
      this.registerOccupiedRect(ix, iz, sc * 0.54, sc * 0.54);
      this.deckContacts.push({ x: ix, z: iz, halfWidth: sc * 0.5, halfDepth: sc * 0.5, falloff: 0.06 });

      const g = new THREE.Group();
      g.position.set(ix, 0, iz);
      g.rotation.y = rotY;
      g.scale.set(sc, sc * 0.68, sc);
      g.add(
        new THREE.Mesh(shieldGeoms.shieldCore, this.envMaterials.ferriteCore),
        new THREE.Mesh(shieldGeoms.copperBand, this.envMaterials.oxidizedCopperPipe),
        new THREE.Mesh(shieldGeoms.terminals, this.envMaterials.tinnedSolder)
      );
      deckAssemblies.add(g);
    }

    // Mini copper-wound toroids near Junction & South-West power stage
    for (const [tx, tz, sc, rot] of [
      [-4.45, 4.92, 0.34, 0.3],
      [-5.95, 4.22, 0.34, -0.5],
      [2.95, 4.92, 0.34, 0.8],
      [6.42, 4.68, 0.36, -0.2],
    ] as const) {
      const r = sc * 0.46;
      if (!this.isClearFootprint(tx, tz, r, r, 0.025)) continue;
      this.registerOccupiedRect(tx, tz, r, r);
      this.deckContacts.push({ x: tx, z: tz, halfWidth: r, halfDepth: r, falloff: 0.065, round: true });

      const g = new THREE.Group();
      g.position.set(tx, 0, tz);
      g.rotation.y = rot;
      g.scale.setScalar(sc);
      g.add(
        new THREE.Mesh(toroidGeoms.core, this.envMaterials.ferriteCore),
        new THREE.Mesh(toroidGeoms.copperWinding, this.envMaterials.oxidizedCopperPipe),
        new THREE.Mesh(toroidGeoms.pads, this.envMaterials.tinnedSolder)
      );
      deckAssemblies.add(g);
    }

    // 4. SOT-23 Transistors & Glass/Epoxy Diodes in purposeful rows near ICs
    const sotSpots: ReadonlyArray<[number, number, number]> = [
      [3.78, 3.82, 0],
      [3.98, 3.82, 0],
      [6.28, 3.12, Math.PI / 2],
      [6.28, 3.35, Math.PI / 2],
      [2.65, 3.55, 0],
      [-3.18, 4.55, 0],
      [-2.96, 4.55, 0],
      [1.18, 3.85, Math.PI / 2],
      [1.18, 4.08, Math.PI / 2],
      [-5.95, 3.72, 0],
      [-5.72, 3.72, 0],
      [-8.75, 2.78, Math.PI / 2],
      [6.55, 4.25, 0],
      [7.15, 3.12, 0],
    ];
    for (const [sx, sz, rotY] of sotSpots) {
      const sc = 0.165;
      if (!this.isClearFootprint(sx, sz, sc * 0.65, sc * 0.65, 0.02, { allowNearTracks: true })) {
        continue;
      }
      this.registerOccupiedRect(sx, sz, sc * 0.6, sc * 0.6);
      this.deckContacts.push({ x: sx, z: sz, halfWidth: 0.08, halfDepth: 0.08, falloff: 0.04 });

      const g = new THREE.Group();
      g.position.set(sx, 0, sz);
      g.rotation.y = rotY;
      g.scale.set(sc, sc * 0.45, sc);
      g.add(
        new THREE.Mesh(sotGeoms.body, this.envMaterials.epoxyPackage),
        new THREE.Mesh(sotGeoms.leads, this.envMaterials.tinnedSolder)
      );
      deckAssemblies.add(g);
    }

    const diodeSpots: ReadonlyArray<[number, number, number]> = [
      [5.98, 4.52, 0],
      [6.18, 4.52, 0],
      [6.38, 4.52, 0],
      [4.55, 3.52, Math.PI / 2],
      [4.75, 3.52, Math.PI / 2],
      [-3.45, 4.25, 0],
      [-3.22, 4.25, 0],
      [2.28, 3.45, 0],
      [2.52, 3.45, 0],
      [7.32, 4.92, Math.PI / 2],
      [7.52, 4.92, Math.PI / 2],
      [-6.55, 4.82, 0],
      [-6.32, 4.82, 0],
    ];
    for (const [dx, dz, rotY] of diodeSpots) {
      const sc = 0.18;
      if (!this.isClearFootprint(dx, dz, sc * 0.62, sc * 0.48, 0.02, { allowNearTracks: true })) {
        continue;
      }
      this.registerOccupiedRect(dx, dz, sc * 0.58, sc * 0.44);
      this.deckContacts.push({ x: dx, z: dz, halfWidth: 0.08, halfDepth: 0.07, falloff: 0.04 });

      const g = new THREE.Group();
      g.position.set(dx, 0, dz);
      g.rotation.y = rotY;
      g.scale.set(sc, sc * 0.48, sc * 0.72);
      g.add(
        new THREE.Mesh(diodeGeoms.body, this.envMaterials.resistorBody),
        new THREE.Mesh(diodeGeoms.cathodeBand, this.envMaterials.tinnedSolder),
        new THREE.Mesh(diodeGeoms.leads, this.envMaterials.tinnedSolder)
      );
      deckAssemblies.add(g);
    }
  }

  private buildDeckMicroSmdAndTraces(): void {
    const rng = new SeededRandom(88421);
    const smds: SmdPlacement[] = [];

    const tryPushSmd = (
      x: number,
      z: number,
      rotY: number,
      sx: number,
      sy: number,
      sz: number,
      kind: 'resistor' | 'mlcc',
      allowNearTracks = false
    ): boolean => {
      const turned = Math.abs(Math.sin(rotY)) > 0.5;
      const hw = (turned ? sz : sx) * 0.5;
      const hd = (turned ? sx : sz) * 0.5;
      if (!this.isClearFootprint(x, z, hw, hd, 0.015, { allowNearTracks })) {
        return false;
      }
      this.registerOccupiedRect(x, z, hw, hd);
      smds.push({ x, z, rotY, sx, sy, sz, kind });
      return true;
    };

    // 1. Fine-pitch decoupling banks around Timing Buffer U34, Signature Macro & Capacitor Curve
    const structuredBanks: ReadonlyArray<{
      x: number;
      z: number;
      count: number;
      stepX: number;
      stepZ: number;
      rotY: number;
      sx: number;
      sy: number;
      sz: number;
      kind: 'resistor' | 'mlcc';
    }> = [
      // Timing Buffer U34 flanks (ref-a macro)
      { x: 4.98, z: 3.74, count: 7, stepX: 0, stepZ: 0.072, rotY: 0, sx: 0.13, sy: 0.036, sz: 0.048, kind: 'mlcc' },
      { x: 6.20, z: 3.56, count: 7, stepX: 0.072, stepZ: 0, rotY: Math.PI / 2, sx: 0.13, sy: 0.038, sz: 0.048, kind: 'mlcc' },
      { x: 6.52, z: 2.02, count: 6, stepX: 0.078, stepZ: 0, rotY: Math.PI / 2, sx: 0.14, sy: 0.04, sz: 0.055, kind: 'resistor' },
      // Around SubIC Bus Transceiver [3.15, 3.85]
      { x: 2.78, z: 3.42, count: 6, stepX: 0.12, stepZ: 0, rotY: Math.PI / 2, sx: 0.15, sy: 0.044, sz: 0.06, kind: 'resistor' },
      { x: 2.78, z: 4.28, count: 6, stepX: 0.12, stepZ: 0, rotY: Math.PI / 2, sx: 0.14, sy: 0.046, sz: 0.065, kind: 'mlcc' },
      // Power Capacitor Bank decoupling arrays (X in [6.6..9.5], Z in [2.4..5.4])
      { x: 7.05, z: 4.78, count: 6, stepX: 0.13, stepZ: 0, rotY: Math.PI / 2, sx: 0.16, sy: 0.052, sz: 0.072, kind: 'mlcc' },
      { x: 8.42, z: 4.98, count: 5, stepX: 0.14, stepZ: 0, rotY: Math.PI / 2, sx: 0.16, sy: 0.048, sz: 0.068, kind: 'resistor' },
      { x: 7.38, z: 2.38, count: 6, stepX: 0.13, stepZ: 0, rotY: Math.PI / 2, sx: 0.15, sy: 0.048, sz: 0.065, kind: 'mlcc' },
      // Copper Junction & Front-Center DSP chip flanks (X in [-4.5..2.8], Z in [1.8..5.3])
      { x: -4.18, z: 4.35, count: 6, stepX: 0.13, stepZ: 0, rotY: Math.PI / 2, sx: 0.16, sy: 0.048, sz: 0.07, kind: 'resistor' },
      { x: -3.28, z: 5.02, count: 7, stepX: 0.12, stepZ: 0, rotY: Math.PI / 2, sx: 0.15, sy: 0.044, sz: 0.065, kind: 'mlcc' },
      { x: 1.05, z: 4.95, count: 6, stepX: 0.13, stepZ: 0, rotY: Math.PI / 2, sx: 0.16, sy: 0.05, sz: 0.068, kind: 'mlcc' },
      { x: 1.15, z: 3.45, count: 5, stepX: 0.14, stepZ: 0, rotY: Math.PI / 2, sx: 0.15, sy: 0.045, sz: 0.062, kind: 'resistor' },
      // South-West Hero Chip flanks
      { x: -6.15, z: 3.15, count: 6, stepX: 0, stepZ: 0.13, rotY: 0, sx: 0.17, sy: 0.052, sz: 0.072, kind: 'mlcc' },
      { x: -6.15, z: 4.55, count: 5, stepX: 0, stepZ: 0.13, rotY: 0, sx: 0.16, sy: 0.048, sz: 0.068, kind: 'resistor' },
    ];

    for (const bank of structuredBanks) {
      for (let i = 0; i < bank.count; i++) {
        tryPushSmd(
          bank.x + i * bank.stepX,
          bank.z + i * bank.stepZ,
          bank.rotY,
          bank.sx,
          bank.sy + (i % 2) * 0.005,
          bank.sz,
          bank.kind,
          true
        );
      }
    }

    // 2. Deterministic clustered banks across Signature Macro, Junction, and open PCB deck pockets
    const clusterCenters: ReadonlyArray<{ x: number; z: number; sx: number; sz: number; n: number; scale: number }> = [
      { x: 4.4, z: 3.6, sx: 1.8, sz: 1.1, n: 26, scale: 0.65 },
      { x: 6.5, z: 2.8, sx: 0.8, sz: 1.4, n: 18, scale: 0.65 },
      { x: 2.6, z: 4.4, sx: 1.6, sz: 0.8, n: 22, scale: 0.8 },
      { x: -3.5, z: 4.8, sx: 1.4, sz: 0.6, n: 20, scale: 0.85 },
      { x: 1.4, z: 4.2, sx: 1.0, sz: 1.0, n: 20, scale: 0.8 },
      { x: 7.9, z: 3.9, sx: 1.4, sz: 1.4, n: 24, scale: 0.85 },
      { x: -5.8, z: 4.3, sx: 1.3, sz: 0.9, n: 18, scale: 0.9 },
      { x: -8.6, z: 2.5, sx: 0.7, sz: 1.4, n: 14, scale: 0.85 },
      { x: 0.0, z: 0.0, sx: 9.2, sz: 5.1, n: 70, scale: 0.9 },
    ];

    for (const c of clusterCenters) {
      let placed = 0;
      let tries = 0;
      while (placed < c.n && tries < c.n * 16) {
        tries++;
        const bx = c.x + rng.range(-c.sx, c.sx);
        const bz = c.z + rng.range(-c.sz, c.sz);
        const rotY = rng.chance(0.5) ? 0 : Math.PI / 2;
        const kind: 'resistor' | 'mlcc' = rng.chance(0.45) ? 'mlcc' : 'resistor';
        const sx = rng.range(0.14, 0.24) * c.scale;
        const sy = rng.range(0.05, 0.10) * c.scale;
        const sz = rng.range(0.08, 0.14) * c.scale;
        const pairCount = rng.chance(0.55) ? 2 : 1;

        for (let k = 0; k < pairCount; k++) {
          const ox = rotY === 0 ? 0 : k * (sz + 0.045);
          const oz = rotY === 0 ? k * (sz + 0.045) : 0;
          if (tryPushSmd(bx + ox, bz + oz, rotY, sx, sy, sz, kind, false)) {
            placed++;
          }
        }
      }
    }

    // Build lean LOD 1 SMD Resistor & MLCC InstancedMeshes (sharing tinnedSolder end-cap batch!)
    const resistors = smds.filter((s) => s.kind === 'resistor');
    const mlccs = smds.filter((s) => s.kind === 'mlcc');
    const resistorGeom = createSmdResistorGeometries(1);
    const mlccGeom = createMlccCapacitorGeometries(1);
    this.ownedGeometries.push(
      resistorGeom.body,
      resistorGeom.endCaps,
      resistorGeom.silkscreenBar,
      mlccGeom.body,
      mlccGeom.endCaps
    );

    const silkscreenMat = new THREE.MeshStandardMaterial({
      color: '#a9a295',
      metalness: 0.04,
      roughness: 0.65,
    });
    this.ownedMaterials.push(silkscreenMat);

    const dummy = new THREE.Object3D();

    if (resistors.length > 0) {
      const rBodyInst = new THREE.InstancedMesh(
        resistorGeom.body,
        this.envMaterials.resistorBody,
        resistors.length
      );
      const rBarInst = new THREE.InstancedMesh(
        resistorGeom.silkscreenBar,
        silkscreenMat,
        resistors.length
      );
      rBodyInst.castShadow = false;
      rBodyInst.receiveShadow = true;
      rBarInst.castShadow = false;

      resistors.forEach((s, i) => {
        const turned = Math.abs(Math.sin(s.rotY)) > 0.5;
        this.deckContacts.push({
          x: s.x,
          z: s.z,
          halfWidth: (turned ? s.sz : s.sx) * 0.5,
          halfDepth: (turned ? s.sx : s.sz) * 0.5,
          falloff: 0.036,
        });
        dummy.position.set(s.x, 0, s.z);
        dummy.rotation.set(0, s.rotY, 0);
        dummy.scale.set(s.sx, s.sy, s.sz);
        dummy.updateMatrix();
        rBodyInst.setMatrixAt(i, dummy.matrix);
        rBarInst.setMatrixAt(i, dummy.matrix);
      });
      rBodyInst.instanceMatrix.needsUpdate = true;
      rBarInst.instanceMatrix.needsUpdate = true;
      this.group.add(rBodyInst, rBarInst);
    }

    if (mlccs.length > 0) {
      const mBodyInst = new THREE.InstancedMesh(
        mlccGeom.body,
        this.envMaterials.ceramicTan,
        mlccs.length
      );
      mBodyInst.castShadow = false;
      mBodyInst.receiveShadow = true;
      mlccs.forEach((s, i) => {
        const turned = Math.abs(Math.sin(s.rotY)) > 0.5;
        this.deckContacts.push({
          x: s.x,
          z: s.z,
          halfWidth: (turned ? s.sz : s.sx) * 0.5,
          halfDepth: (turned ? s.sx : s.sz) * 0.5,
          falloff: 0.036,
        });
        dummy.position.set(s.x, 0, s.z);
        dummy.rotation.set(0, s.rotY, 0);
        dummy.scale.set(s.sx, s.sy, s.sz);
        dummy.updateMatrix();
        mBodyInst.setMatrixAt(i, dummy.matrix);
      });
      mBodyInst.instanceMatrix.needsUpdate = true;
      this.group.add(mBodyInst);
    }

    // Shared tinnedSolder end-cap InstancedMesh across ALL SMDs + MLCCs (cuts 1 draw call!)
    if (smds.length > 0) {
      const capInst = new THREE.InstancedMesh(
        mlccGeom.endCaps,
        this.envMaterials.tinnedSolder,
        smds.length
      );
      capInst.castShadow = false;
      smds.forEach((s, i) => {
        dummy.position.set(s.x, 0, s.z);
        dummy.rotation.set(0, s.rotY, 0);
        dummy.scale.set(s.sx, s.sy, s.sz);
        dummy.updateMatrix();
        capInst.setMatrixAt(i, dummy.matrix);
      });
      capInst.instanceMatrix.needsUpdate = true;
      this.group.add(capInst);
    }

    // 3. Non-Emissive Raised Copper Bus Traces (height = 0.004) connecting assemblies
    const traceSegments = this.generateCopperBusTraces();
    if (traceSegments.length > 0) {
      const traceGeom = this.trackGeom(new THREE.BoxGeometry(1, 0.004, 1));
      const traceInst = new THREE.InstancedMesh(
        traceGeom,
        this.envMaterials.oxidizedCopperPipe,
        traceSegments.length
      );
      traceInst.castShadow = false;
      traceInst.receiveShadow = true;
      traceSegments.forEach((t, i) => {
        dummy.position.set(t.x, 0.002, t.z);
        dummy.rotation.set(0, t.rotY, 0);
        dummy.scale.set(t.length, 1, t.width);
        dummy.updateMatrix();
        traceInst.setMatrixAt(i, dummy.matrix);
      });
      traceInst.instanceMatrix.needsUpdate = true;
      this.group.add(traceInst);
    }

    // 4. Gold micro-vias & tiny restrained meaningful status LEDs
    const viaPositions: Array<{ x: number; z: number; glow: boolean }> = [];
    let viaAttempts = 0;
    while (viaPositions.length < 150 && viaAttempts < 2400) {
      viaAttempts++;
      const x = rng.range(-9.4, 9.4);
      const z = rng.range(-5.1, 5.4);
      if (!this.isClearPoint(x, z, 0.12)) continue;
      viaPositions.push({ x, z, glow: rng.chance(0.065) });
    }

    const viaGeom = this.trackGeom(new THREE.CylinderGeometry(0.024, 0.028, 0.012, 6));
    const goldVias = viaPositions.filter((v) => !v.glow);
    const glowVias = viaPositions.filter((v) => v.glow);

    if (goldVias.length > 0) {
      const goldInst = new THREE.InstancedMesh(viaGeom, this.materials.goldContacts, goldVias.length);
      goldInst.castShadow = false;
      goldVias.forEach((v, i) => {
        dummy.position.set(v.x, 0.006, v.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        goldInst.setMatrixAt(i, dummy.matrix);
      });
      goldInst.instanceMatrix.needsUpdate = true;
      this.group.add(goldInst);
    }

    if (glowVias.length > 0) {
      const ledGeom = this.trackGeom(new THREE.BoxGeometry(0.048, 0.022, 0.032));
      const glowInst = new THREE.InstancedMesh(
        ledGeom,
        this.materials.warmAmberEmissive,
        glowVias.length
      );
      glowInst.castShadow = false;
      glowVias.forEach((v, i) => {
        dummy.position.set(v.x, 0.011, v.z);
        dummy.rotation.set(0, rng.chance(0.5) ? 0 : Math.PI / 2, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        glowInst.setMatrixAt(i, dummy.matrix);
      });
      glowInst.instanceMatrix.needsUpdate = true;
      this.group.add(glowInst);
    }
  }

  private generateCopperBusTraces(): TraceSegment[] {
    const traces: TraceSegment[] = [];

    const addBusBundle = (
      x1: number,
      z1: number,
      x2: number,
      z2: number,
      laneCount: number,
      spacing = 0.055,
      width = 0.026
    ): void => {
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      if (len < 0.1) return;
      const rotY = -Math.atan2(dz, dx);
      const nx = -dz / len;
      const nz = dx / len;

      for (let lane = 0; lane < laneCount; lane++) {
        const offset = (lane - (laneCount - 1) * 0.5) * spacing;
        const cx = (x1 + x2) * 0.5 + nx * offset;
        const cz = (z1 + z2) * 0.5 + nz * offset;
        // Sample start, mid, end points so bus lines stay off tracks/walkways/overlook
        const pStartX = x1 + nx * offset;
        const pStartZ = z1 + nz * offset;
        const pEndX = x2 + nx * offset;
        const pEndZ = z2 + nz * offset;
        if (
          !this.spatial.isDeckPointClear(cx, cz, 0.02, { allowNearTracks: true, walkwayClearance: 0.14 }) ||
          !this.spatial.isDeckPointClear(pStartX, pStartZ, 0.02, { allowNearTracks: true, walkwayClearance: 0.14 }) ||
          !this.spatial.isDeckPointClear(pEndX, pEndZ, 0.02, { allowNearTracks: true, walkwayClearance: 0.14 }) ||
          this.overlapsLocalRects(cx - 0.02, cx + 0.02, cz - 0.02, cz + 0.02) ||
          this.overlapsLocalRects(pStartX - 0.02, pStartX + 0.02, pStartZ - 0.02, pStartZ + 0.02) ||
          this.overlapsLocalRects(pEndX - 0.02, pEndX + 0.02, pEndZ - 0.02, pEndZ + 0.02)
        ) {
          continue;
        }
        traces.push({ x: cx, z: cz, length: len, width, rotY });
      }
    };

    // Macro Zone bus traces linking Sub-ICs, Timing Buffer U34, and Power Cap Bank
    addBusBundle(3.52, 3.85, 5.18, 3.92, 4, 0.052, 0.024);
    addBusBundle(5.95, 3.98, 6.95, 3.98, 4, 0.052, 0.026);
    addBusBundle(4.62, 4.45, 6.72, 4.45, 5, 0.055, 0.026);
    addBusBundle(6.95, 2.75, 8.38, 2.75, 4, 0.06, 0.028);
    addBusBundle(6.48, 2.45, 6.48, 3.65, 3, 0.052, 0.024);
    addBusBundle(7.15, 4.72, 8.85, 4.98, 4, 0.058, 0.028);

    // Copper Junction / South Foreground bus traces
    addBusBundle(0.35, 4.72, 3.45, 4.52, 5, 0.055, 0.026);
    addBusBundle(-4.65, 4.72, -1.35, 4.72, 5, 0.055, 0.026);
    addBusBundle(-3.72, 4.95, -3.20, 5.18, 4, 0.05, 0.024);
    addBusBundle(1.55, 4.65, 2.15, 5.18, 4, 0.05, 0.024);
    addBusBundle(-6.52, 3.85, -5.85, 4.52, 4, 0.055, 0.025);

    // West & North perimeter power bus traces
    addBusBundle(-8.62, 1.95, -8.62, 3.15, 4, 0.055, 0.026);
    addBusBundle(1.55, -4.75, 3.25, -4.75, 4, 0.055, 0.024);

    return traces;
  }

  private bakeDeckContactOcclusion(): void {
    const width = 1024;
    const height = 640;
    const xScale = width / (CASE_BOUNDS.interiorMaxX - CASE_BOUNDS.interiorMinX);
    const zScale = height / (CASE_BOUNDS.interiorMaxZ - CASE_BOUNDS.interiorMinZ);
    const pixels = new Uint8Array(width * height).fill(255);
    for (const signal of SIGNALS) {
      const [x, y, z] = signal.position;
      if (Math.abs(y) < 0.02) {
        this.deckContacts.push({ x, z, halfWidth: 0.094, halfDepth: 0.094, falloff: 0.09 });
      }
    }
    for (const { x, z, halfWidth, halfDepth, falloff, round } of this.deckContacts) {
      const reachX = halfWidth + falloff;
      const reachZ = halfDepth + falloff;
      const centerX = (x - CASE_BOUNDS.interiorMinX) * xScale;
      const centerY = (CASE_BOUNDS.interiorMaxZ - z) * zScale;
      const minX = Math.max(0, Math.floor(centerX - reachX * xScale));
      const maxX = Math.min(width - 1, Math.ceil(centerX + reachX * xScale));
      const minY = Math.max(0, Math.floor(centerY - reachZ * zScale));
      const maxY = Math.min(height - 1, Math.ceil(centerY + reachZ * zScale));
      for (let row = minY; row <= maxY; row++) {
        const dz = Math.abs(row + 0.5 - centerY) / zScale;
        for (let col = minX; col <= maxX; col++) {
          const dx = Math.abs(col + 0.5 - centerX) / xScale;
          const distance = round
            ? Math.hypot(dx, dz) - halfWidth
            : Math.hypot(Math.max(0, dx - halfWidth), Math.max(0, dz - halfDepth));
          const fade = THREE.MathUtils.smoothstep(distance, 0, falloff);
          const index = row * width + col;
          pixels[index] = Math.min(pixels[index], Math.round(255 - 151 * (1 - fade)));
        }
      }
    }
    this.deckContacts.length = 0;
    const contact = new THREE.DataTexture(pixels, width, height, THREE.RedFormat);
    contact.name = 'Motherboard footprint occlusion';
    contact.channel = 1;
    contact.generateMipmaps = true;
    contact.minFilter = THREE.LinearMipmapLinearFilter;
    contact.magFilter = THREE.LinearFilter;
    contact.needsUpdate = true;
    this.ownedTextures.push(contact);
    this.materials.pcbDeck.aoMap = contact;
    this.materials.pcbDeck.aoMapIntensity = 0.88;
  }

  private buildBackplaneSmdDetails(): void {
    const rng = new SeededRandom(99317);
    const bpZ = CASE_BOUNDS.rearBackplaneZ;

    const backplaneDetails = new THREE.Group();
    backplaneDetails.name = 'MotherboardBackplaneDetails';

    // Dark-graphite motherboard architectural I/O armor bar
    const railGeom = this.trackGeom(new THREE.BoxGeometry(19.6, 0.24, 0.14));
    const topRail = new THREE.Mesh(railGeom, this.materials.darkGunmetal);
    topRail.position.set(0, 13.75, bpZ + 0.05);
    backplaneDetails.add(topRail);

    // Vertical copper power bus ribs along backplane flanks
    const busGeom = this.trackGeom(new THREE.CylinderGeometry(0.045, 0.045, 11.2, 10));
    for (const bx of [-4.2, -1.35, 2.75, 6.25]) {
      const bus = new THREE.Mesh(busGeom, this.envMaterials.oxidizedCopperPipe);
      bus.position.set(bx, 7.6, bpZ + 0.06);
      backplaneDetails.add(bus);
    }

    // Dense surface-mount chokes, voltage regulators & micro-caps on rear vertical PCB (merged!)
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    const smdParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 140; i++) {
      const x = rng.range(-9.4, 9.4);
      const y = rng.range(2.6, 13.4);

      if (x > -1.4 && x < 2.6 && y > 6.1 && y < 10.3) continue; // CPU socket
      if (x > 2.9 && x < 6.1 && y > 3.5 && y < 11.9) continue; // RAM towers
      if (x > -9.9 && x < -5.6 && y > 6.8 && y < 11.6) continue; // Rear cooling fan
      if (x > -4.2 && x < -1.4 && y > 6.0 && y < 10.8) continue; // VRM heatsink

      const sx = rng.range(0.14, 0.36);
      const sy = rng.range(0.14, 0.38);
      const sz = rng.range(0.08, 0.22);
      const part = unitBox.clone();
      part.scale(sx, sy, sz);
      part.translate(x, y, bpZ + sz * 0.5);
      smdParts.push(part);
    }
    unitBox.dispose();

    if (smdParts.length > 0) {
      const mergedSmds = this.trackGeom(mergeNormalizedGeometries(smdParts));
      const smdMesh = new THREE.Mesh(mergedSmds, this.materials.darkGunmetal);
      smdMesh.castShadow = false;
      backplaneDetails.add(smdMesh);
    }

    // Row of 6 metallic VRM power chokes right between VRM heatsink and CPU socket
    const chokeGeom = this.trackGeom(new THREE.BoxGeometry(0.46, 0.44, 0.38));
    const chokeTrimGeom = this.trackGeom(new THREE.BoxGeometry(0.48, 0.1, 0.4));
    for (let i = 0; i < 6; i++) {
      const cy = 6.6 + i * 0.68;
      const choke = new THREE.Mesh(chokeGeom, this.materials.darkGunmetal);
      choke.position.set(-1.52, cy, bpZ + 0.19);
      const trim = new THREE.Mesh(chokeTrimGeom, this.materials.chamferTrimMetal);
      trim.position.set(-1.52, cy + 0.18, bpZ + 0.2);
      backplaneDetails.add(choke, trim);
    }

    mergeStaticGroupMeshes(backplaneDetails, this.ownedGeometries);
    this.group.add(backplaneDetails);
  }

  dispose(): void {
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    if (this.ownsEnvMaterials) {
      this.envMaterials.dispose();
    }
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
  }
}
