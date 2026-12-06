import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PASSENGER_DOOR_BAYS, PASSENGER_DOOR_SILL_Y, WORLD_SCALE } from '@/core/WorldLayout';
import { createStainlessSteelTextures } from '@/materials/ProceduralTextures';
import {
  buildMergedGroupByMaterial,
  mergeNormalizedGeometries,
  normalizeGeometryForMerge,
} from '@/railway/TrackGeometry';
import type { CarPose, QualityPreset, TrainConfig, TrainSnapshot } from '@/types/contracts';
import {
  CENTRAL_COMMUTER_TRAIN_ID, PREMIUM_PASSENGER_TRAIN_ID, SILICON_EXPRESS_TRAIN_ID,
  PremiumPassengerCar, selectPassengerLod, type PassengerLod,
} from './PremiumPassengerCar';
import { COPPER_FREIGHT_TRAIN_ID, CopperFreightCar } from './CopperFreightCar';

interface BogieInstanceSlot {
  frameIndex: number;
  wheelSetFrontIndex: number;
  wheelSetRearIndex: number;
  localZ: number;
}

interface CarVisualRig {
  group: THREE.Group;
  carIndex: number;
  isLead: boolean;
  isTail: boolean;
  bogieSlots: BogieInstanceSlot[];
  roofFanIndices: number[];
  passengerDoorSlot: number;
  doorSlideDistance: number;
  interiorMat: THREE.MeshStandardMaterial | null;
  headlightMat: THREE.MeshStandardMaterial | null;
  taillightMat: THREE.MeshStandardMaterial | null;
  beaconMat: THREE.MeshStandardMaterial | null;
  beaconGroup: THREE.Object3D | null;
  premiumLevels?: readonly [THREE.Group, THREE.Group, THREE.Group];
  passengerLod?: PassengerLod;
  freightLevels?: readonly [THREE.Group, THREE.Group, THREE.Group];
  freightLod?: PassengerLod;
}

interface BellowsInstanceSlot {
  instanceIndex: number;
  isFreight: boolean;
  carAIndex: number;
  carBIndex: number;
  halfLen: number;
}

export interface TrainVisualInstance {
  readonly id: string;
  readonly config: TrainConfig;
  readonly root: THREE.Group;
  readonly cars: CarVisualRig[];
  update(snapshot: TrainSnapshot, elapsedTime: number, quality?: QualityPreset, cameraPosition?: THREE.Vector3): void;
  setHighlight(hovered: boolean, selected: boolean): void;
}

function roundedPanel(
  path: THREE.Path, x: number, y: number, width: number, height: number, r: number
): void {
  const l = x - width / 2;
  const b = y - height / 2;
  const right = l + width;
  const top = b + height;
  path.moveTo(l + r, b);
  path.lineTo(right - r, b);
  path.quadraticCurveTo(right, b, right, b + r);
  path.lineTo(right, top - r);
  path.quadraticCurveTo(right, top, right - r, top);
  path.lineTo(l + r, top);
  path.quadraticCurveTo(l, top, l, top - r);
  path.lineTo(l, b + r);
  path.quadraticCurveTo(l, b, l + r, b);
}

/** Longitudinal stainless shell with smooth normals and tangential brush UVs. */
function sweepPassengerPanel(profile: THREE.Shape, start: number, end: number): THREE.BufferGeometry {
  const points = profile.getPoints(12);
  const ringSize = points.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const profileY = (Math.min(...points.map(p => p.y)) + Math.max(...points.map(p => p.y))) / 2;
  const bevel = Math.min(0.032, (end - start) * 0.2);
  const rings = [
    [start, 0.962], [start + bevel * 0.32, 0.986], [start + bevel, 1],
    [end - bevel, 1], [end - bevel * 0.32, 0.986], [end, 0.962],
  ];
  for (const [z, scale] of rings) {
    let length = 0;
    points.forEach((point, index) => {
      if (index > 0) length += point.distanceTo(points[index - 1]);
      positions.push(point.x * scale, profileY + (point.y - profileY) * scale, z);
      uvs.push(z * 0.9, length * 2.2);
    });
  }
  for (let ring = 0; ring < rings.length - 1; ring++) {
    for (let i = 0; i < ringSize - 1; i++) {
      const a = ring * ringSize + i;
      const b = a + ringSize;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function createDestinationSignTexture(text: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 48;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#120f0b';
  ctx.fillRect(0, 0, 256, 48);

  ctx.strokeStyle = '#6c532c';
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, 252, 44);

  ctx.fillStyle = '#ffbe55';
  ctx.font = 'bold 20px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 25);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const WHEEL_RADIUS = 0.052;
const WHEEL_AXLE_Y = WORLD_SCALE.RAIL_TOP_HEIGHT + WHEEL_RADIUS; // 0.107
const WHEEL_AXIS = new THREE.Vector3(1, 0, 0);
const MAX_BOGIES = 48;
const MAX_WHEELSETS = 96;
const MAX_ROOF_FANS = 48;
const MAX_BELLOWS = 24;
const MAX_PASSENGER_CARS = 24;
const DOOR_LEAF_OFFSET = 0.0535;

/**
 * Procedural museum-grade train factory producing articulated passenger metro
 * consists and the industrial Copper Freight 05 maintenance train.
 *
 * Performance architecture:
 * - Static carriage geometry merged by material (~6 static meshes/car).
 * - Sliding door leaves merged into 2 animated meshes per passenger car (left/right).
 * - All bogie frames, rotating wheelsets, spinning rooftop HVAC fans, and
 *   articulated accordion bellows share 4 global InstancedMeshes across all trains!
 * - Only main carriage body & roof shells cast shadows.
 *
 * Coordinate convention (aligned with @simulation CarPose):
 * - Local +Z = forward along track tangent
 * - Local +Y = up (deck centerline at local y = 0, rail top at y = 0.055)
 * - Local +X = right = up × forward
 */
export class TrainFactory {
  readonly sharedInstancesGroup: THREE.Group;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly stainlessSteel = createStainlessSteelTextures();

  private readonly wheelMetalMat: THREE.MeshStandardMaterial;
  private readonly darkChassisMat: THREE.MeshStandardMaterial;
  private readonly glassMat: THREE.MeshPhysicalMaterial;
  private readonly windshieldMat: THREE.MeshPhysicalMaterial;

  private readonly bogieFrameInst: THREE.InstancedMesh;
  private readonly wheelSetInst: THREE.InstancedMesh;
  private readonly roofFanInst: THREE.InstancedMesh;
  private readonly bellowsInst: THREE.InstancedMesh;
  private readonly leftDoorsInst: THREE.InstancedMesh;
  private readonly rightDoorsInst: THREE.InstancedMesh;
  private readonly doorGlassInst: THREE.InstancedMesh;
  private readonly passengerInteriorInst: THREE.InstancedMesh;
  private readonly passengerGlassInst: THREE.InstancedMesh;
  private readonly sharedInteriorMat: THREE.MeshStandardMaterial;
  private readonly cabinTrimMat: THREE.MeshStandardMaterial;
  private readonly gasketMat: THREE.MeshStandardMaterial;

  private bogieCount = 0;
  private wheelSetCount = 0;
  private roofFanCount = 0;
  private bellowsCount = 0;
  private passengerCarCount = 0;
  private premiumCar: PremiumPassengerCar | null = null;
  private expressCar: PremiumPassengerCar | null = null;
  private commuterCar: PremiumPassengerCar | null = null;
  private freightCar: CopperFreightCar | null = null;

  // Scratch math objects for zero-GC per-frame updates
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpTan = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpOrthoUp = new THREE.Vector3();
  private readonly tmpBasis = new THREE.Matrix4();
  private readonly tmpCarMat = new THREE.Matrix4();
  private readonly tmpLocalMat = new THREE.Matrix4();
  private readonly tmpWorldMat = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);
  private readonly tmpZeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly tmpCarPosA = new THREE.Vector3();
  private readonly tmpCarPosB = new THREE.Vector3();
  private readonly tmpDirA = new THREE.Vector3();
  private readonly tmpDirB = new THREE.Vector3();
  private readonly tmpRearAnchor = new THREE.Vector3();
  private readonly tmpFrontAnchor = new THREE.Vector3();
  private readonly tmpMid = new THREE.Vector3();
  private readonly tmpDelta = new THREE.Vector3();
  private readonly tmpBogieTarget = new THREE.Vector3();
  private readonly tmpBogieVec = new THREE.Vector3();

  constructor() {
    this.sharedInstancesGroup = new THREE.Group();
    this.sharedInstancesGroup.name = 'TrainDynamicInstances';
    for (const texture of new Set([
      this.stainlessSteel.map, this.stainlessSteel.bumpMap, this.stainlessSteel.roughnessMap,
    ])) {
      if (texture) this.textures.push(texture);
    }

    this.wheelMetalMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#9ba3ad',
        metalness: 0.86,
        roughness: 0.3,
      })
    );
    this.darkChassisMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#1b1f26',
        metalness: 0.52,
        roughness: 0.58,
      })
    );
    this.glassMat = this.trackMat(new THREE.MeshPhysicalMaterial({
      color: '#3a4542', metalness: 0, roughness: 0.24,
      reflectivity: 0.48, clearcoat: 0.19, clearcoatRoughness: 0.19,
      transparent: true, depthWrite: false, opacity: 0.42,
      side: THREE.DoubleSide, forceSinglePass: true,
    }));
    // The thin dielectric reflects more of the studio at grazing angles
    // without a transmission render or obscuring the cabin at its center.
    this.glassMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `float viewCosine = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
        diffuseColor.a += (1.0 - diffuseColor.a) * 0.59 * pow(1.0 - viewCosine, 4.0);
        #include <opaque_fragment>`
      );
    };
    this.windshieldMat = this.trackMat(this.glassMat.clone());
    this.windshieldMat.side = THREE.FrontSide;
    this.windshieldMat.opacity = 0.55;
    this.windshieldMat.roughness = 0.27;
    this.windshieldMat.onBeforeCompile = this.glassMat.onBeforeCompile;
    this.cabinTrimMat = this.trackMat(new THREE.MeshStandardMaterial({
      color: '#3f403a', metalness: 0, roughness: 0.77,
      // Bake a restrained wash of the cabin's warm light into its furnishings.
      emissive: '#4c4031', emissiveIntensity: 0.42,
    }));
    this.gasketMat = this.trackMat(new THREE.MeshStandardMaterial({
      color: '#151619', metalness: 0.04, roughness: 0.81,
    }));

    this.sharedInteriorMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#aca28a',
        emissive: '#ffd6a1',
        emissiveIntensity: 0.65,
        roughness: 0.45,
      })
    );
    const sharedDoorMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#b9c0c5',
        metalness: 0.72,
        roughness: 0.42,
        vertexColors: true,
      })
    );

    // Build the shared merged geometries for the dynamic carriage parts.
    const bogieFrameGeom = this.buildMergedBogieFrameGeometry();
    const wheelSetGeom = this.buildMergedWheelSetGeometry();
    const roofFanGeom = this.buildMergedRoofFanGeometry();
    const bellowsGeom = this.buildMergedBellowsGeometry();
    const leftDoorGeom = this.buildMergedPassengerDoorBankGeometry(-1);
    const rightDoorGeom = this.buildMergedPassengerDoorBankGeometry(1);
    const passengerInteriorGeom = this.trackGeom(
      new THREE.BoxGeometry(
        WORLD_SCALE.TRAIN_CAR_WIDTH * 0.54,
        0.018,
        WORLD_SCALE.TRAIN_CAR_LENGTH * 0.78
      )
    );
    passengerInteriorGeom.translate(0, 0.602, 0);
    const passengerGlassGeom = this.buildSidePanes(
      [[-0.66, 0.30], [0.0, 0.34], [0.66, 0.30]], 0.175, 0.026, 0.515
    );
    const doorGlassGeom = this.buildSidePanes(PASSENGER_DOOR_BAYS.map(z => [z, 0.072]), 0.158, 0.011, 0.506);

    this.bogieFrameInst = new THREE.InstancedMesh(bogieFrameGeom, this.darkChassisMat, MAX_BOGIES);
    this.bogieFrameInst.name = 'InstancedTrainBogies';
    this.bogieFrameInst.frustumCulled = false;

    this.wheelSetInst = new THREE.InstancedMesh(wheelSetGeom, this.wheelMetalMat, MAX_WHEELSETS);
    this.wheelSetInst.name = 'InstancedTrainWheelsets';
    this.wheelSetInst.frustumCulled = false;

    this.roofFanInst = new THREE.InstancedMesh(roofFanGeom, this.wheelMetalMat, MAX_ROOF_FANS);
    this.roofFanInst.name = 'InstancedTrainRoofFans';
    this.roofFanInst.frustumCulled = false;

    this.bellowsInst = new THREE.InstancedMesh(bellowsGeom, this.darkChassisMat, MAX_BELLOWS);
    this.bellowsInst.name = 'InstancedTrainBellows';
    this.bellowsInst.frustumCulled = false;

    this.leftDoorsInst = new THREE.InstancedMesh(leftDoorGeom, sharedDoorMat, MAX_PASSENGER_CARS);
    this.leftDoorsInst.name = 'InstancedPassengerLeftDoors';
    this.leftDoorsInst.frustumCulled = false;

    this.rightDoorsInst = new THREE.InstancedMesh(
      rightDoorGeom,
      sharedDoorMat,
      MAX_PASSENGER_CARS
    );
    this.rightDoorsInst.name = 'InstancedPassengerRightDoors';
    this.rightDoorsInst.frustumCulled = false;

    this.doorGlassInst = new THREE.InstancedMesh(doorGlassGeom, this.glassMat, MAX_PASSENGER_CARS * 2);
    this.doorGlassInst.name = 'InstancedPassengerDoorGlazing';
    this.doorGlassInst.frustumCulled = false;

    this.passengerInteriorInst = new THREE.InstancedMesh(
      passengerInteriorGeom,
      this.sharedInteriorMat,
      MAX_PASSENGER_CARS
    );
    this.passengerInteriorInst.name = 'InstancedPassengerInteriors';
    this.passengerInteriorInst.frustumCulled = false;

    this.passengerGlassInst = new THREE.InstancedMesh(
      passengerGlassGeom,
      this.glassMat,
      MAX_PASSENGER_CARS
    );
    this.passengerGlassInst.name = 'InstancedPassengerGlass';
    this.passengerGlassInst.frustumCulled = false;

    for (let i = 0; i < MAX_BOGIES; i++) this.bogieFrameInst.setMatrixAt(i, this.tmpZeroMat);
    for (let i = 0; i < MAX_WHEELSETS; i++) this.wheelSetInst.setMatrixAt(i, this.tmpZeroMat);
    for (let i = 0; i < MAX_ROOF_FANS; i++) this.roofFanInst.setMatrixAt(i, this.tmpZeroMat);
    for (let i = 0; i < MAX_BELLOWS; i++) this.bellowsInst.setMatrixAt(i, this.tmpZeroMat);
    for (let i = 0; i < MAX_PASSENGER_CARS; i++) {
      this.leftDoorsInst.setMatrixAt(i, this.tmpZeroMat);
      this.rightDoorsInst.setMatrixAt(i, this.tmpZeroMat);
      this.doorGlassInst.setMatrixAt(i * 2, this.tmpZeroMat);
      this.doorGlassInst.setMatrixAt(i * 2 + 1, this.tmpZeroMat);
      this.passengerInteriorInst.setMatrixAt(i, this.tmpZeroMat);
      this.passengerGlassInst.setMatrixAt(i, this.tmpZeroMat);
    }

    this.sharedInstancesGroup.add(
      this.bogieFrameInst,
      this.wheelSetInst,
      this.roofFanInst,
      this.bellowsInst,
      this.leftDoorsInst,
      this.rightDoorsInst,
      this.doorGlassInst,
      this.passengerInteriorInst,
      this.passengerGlassInst
    );
  }

  /** Flushes updated instance matrices once per frame after all trains update. */
  flushDynamicInstances(): void {
    this.bogieFrameInst.count = this.bogieCount;
    this.wheelSetInst.count = this.wheelSetCount;
    this.roofFanInst.count = this.roofFanCount;
    this.bellowsInst.count = this.bellowsCount;
    this.leftDoorsInst.count = this.passengerCarCount;
    this.rightDoorsInst.count = this.passengerCarCount;
    this.doorGlassInst.count = this.passengerCarCount * 2;
    this.passengerInteriorInst.count = this.passengerCarCount;
    this.passengerGlassInst.count = this.passengerCarCount;

    this.bogieFrameInst.instanceMatrix.needsUpdate = true;
    this.wheelSetInst.instanceMatrix.needsUpdate = true;
    this.roofFanInst.instanceMatrix.needsUpdate = true;
    this.bellowsInst.instanceMatrix.needsUpdate = true;
    this.leftDoorsInst.instanceMatrix.needsUpdate = true;
    this.rightDoorsInst.instanceMatrix.needsUpdate = true;
    this.doorGlassInst.instanceMatrix.needsUpdate = true;
    this.passengerInteriorInst.instanceMatrix.needsUpdate = true;
    this.passengerGlassInst.instanceMatrix.needsUpdate = true;
  }

  createTrain(config: TrainConfig): TrainVisualInstance {
    const root = new THREE.Group();
    root.name = `Train_${config.id}`;
    root.userData['pickable'] = {
      type: 'train',
      id: config.id,
      label: config.name,
    };

    const isFreight = config.serviceType === 'freight_maintenance';
    const isExpress = config.id === SILICON_EXPRESS_TRAIN_ID;
    const isCommuter = config.id === CENTRAL_COMMUTER_TRAIN_ID;
    const isCacheExpress = config.id === 'TRN-04';
    let premium: PremiumPassengerCar | null = null;
    if (isExpress) premium = this.expressCar ??= new PremiumPassengerCar(this.glassMat, 'express');
    if (isCommuter) premium = this.commuterCar ??= new PremiumPassengerCar(this.glassMat, 'commuter');
    if (config.id === PREMIUM_PASSENGER_TRAIN_ID) premium = this.premiumCar ??= new PremiumPassengerCar(this.glassMat);
    const freight = isFreight && config.id === COPPER_FREIGHT_TRAIN_ID
      ? this.freightCar ??= new CopperFreightCar(this.glassMat)
      : null;
    const premiumDoorDetails = premium?.createDoorDetails(config.carCount);
    const bogieDetails = premium?.createBogieDetails(config.carCount * 2)
      ?? freight?.createBogieDetails(config.carCount * 2);
    const freightCouplings = freight?.createCouplings(config.carCount - 1);
    for (const batch of [premiumDoorDetails, bogieDetails, freightCouplings]) {
      if (!batch) continue;
      for (let slot = 0; slot < batch.count; slot++) batch.setMatrixAt(slot, this.tmpZeroMat);
      root.add(batch);
    }
    if (bogieDetails) bogieDetails.visible = false;

    const brushed = this.stainlessSteel;
    const livery = new THREE.Color(config.liveryPrimary);
    if (!isFreight && !isCacheExpress && !isCommuter) {
      const luminance = livery.r * 0.2126 + livery.g * 0.7152 + livery.b * 0.0722;
      livery.lerp(new THREE.Color().setScalar(luminance), 0.65);
    }
    if (config.id === PREMIUM_PASSENGER_TRAIN_ID) livery.set('#d9d3c9');

    // Longitudinal satin stainless reflects softboxes along the carriage shell.
    const bodyMat = this.trackMat(
      new THREE.MeshPhysicalMaterial({
        color: livery,
        map: isCommuter ? null : brushed.map,
        bumpMap: isCommuter ? null : brushed.bumpMap,
        roughnessMap: isCommuter ? null : brushed.roughnessMap,
        bumpScale: 0.00068,
        metalness: isCommuter ? 0.38 : isFreight ? 0.7 : 0.88,
        roughness: isCommuter ? 0.34 : isFreight ? 0.48 : premium ? 0.39 : 0.425,
        anisotropy: isFreight || isCommuter ? 0 : 0.27,
        clearcoat: isCommuter ? 0.22 : 0,
      })
    );

    // Roof panels are more diffuse than the sides and running trim.
    const roofMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: isFreight || isCacheExpress || isCommuter ? config.liveryRoof : isExpress ? '#798b9e' : '#b1b4b4',
        map: isFreight ? null : brushed.map,
        bumpMap: brushed.bumpMap,
        roughnessMap: brushed.roughnessMap,
        bumpScale: 0.00075,
        metalness: 0.84,
        roughness: 0.53,
      })
    );

    const accentMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: isFreight || isCacheExpress ? config.liveryAccent : '#838d94',
        metalness: 0.84,
        roughness: 0.3,
        emissive: new THREE.Color('#000000'),
        emissiveIntensity: 0.0,
      })
    );

    const destLabel =
      config.serviceType === 'express'
        ? 'SILICON EXPRESS'
        : config.routeLoop === 'loop_b'
          ? 'SILICON CENTRAL'
          : 'COPPER LINE';
    const destTex = createDestinationSignTexture(destLabel);
    if (destTex) this.textures.push(destTex);

    const destSignMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        ...(destTex ? { map: destTex, emissiveMap: destTex } : {}),
        emissive: '#ffaa38',
        emissiveIntensity: 0.78,
        roughness: 0.35,
      })
    );

    const cars: CarVisualRig[] = [];
    for (let i = 0; i < config.carCount; i++) {
      const isLead = i === 0;
      const isTail = i === config.carCount - 1;
      const carRig = freight
        ? this.buildFreightCar(freight, config, i, isLead, isTail)
        : premium
          ? this.buildPremiumCar(premium, config, i, isLead, isTail, bodyMat, roofMat, destSignMat)
          : this.buildPassengerCar(
            config,
            i,
            isLead,
            isTail,
            bodyMat,
            roofMat,
            accentMat,
            destSignMat
          );
      root.add(carRig.group);
      cars.push(carRig);
    }

    // Allocate instanced bellows slots between adjacent cars
    const bellowsSlots: BellowsInstanceSlot[] = [];
    for (let i = 0; i < config.carCount - 1; i++) {
      if (this.bellowsCount < MAX_BELLOWS) {
        bellowsSlots.push({
          instanceIndex: this.bellowsCount++,
          isFreight,
          carAIndex: i,
          carBIndex: i + 1,
          halfLen: config.carLength * 0.5,
        });
      }
    }

    const factory = this;

    const instance: TrainVisualInstance = {
      id: config.id,
      config,
      root,
      cars,

      update(snapshot: TrainSnapshot, elapsedTime: number, quality = 'medium', cameraPosition?: THREE.Vector3): void {
        const wheelAngle = (snapshot.totalDistanceTraveled / WHEEL_RADIUS) * snapshot.direction;
        const carCount = Math.min(cars.length, snapshot.cars.length);
        let hasHeroBogie = false;

        for (let i = 0; i < carCount; i++) {
          const rig = cars[i];
          const pose: CarPose = snapshot.cars[i];

          factory.tmpPos.set(pose.position[0], pose.position[1], pose.position[2]);
          rig.group.position.copy(factory.tmpPos);
          const levels = rig.premiumLevels ?? rig.freightLevels;
          if (levels) {
            const previous = rig.passengerLod ?? rig.freightLod ?? 1;
            const distanceSquared = cameraPosition?.distanceToSquared(factory.tmpPos) ?? 4 ** 2;
            const lod = selectPassengerLod(quality, distanceSquared, previous);
            if (rig.freightLevels) rig.freightLod = lod;
            else rig.passengerLod = lod;
            if (lod !== previous) {
              levels[previous].visible = false;
              levels[lod].visible = true;
            }
            hasHeroBogie ||= lod === 0;
          }

          factory.tmpTan.set(pose.tangent[0], pose.tangent[1], pose.tangent[2]);
          factory.tmpUp.set(pose.up[0], pose.up[1], pose.up[2]);
          if (factory.tmpTan.lengthSq() > 1e-6 && factory.tmpUp.lengthSq() > 1e-6) {
            factory.tmpTan.normalize();
            factory.tmpUp.normalize();
            factory.tmpRight.crossVectors(factory.tmpUp, factory.tmpTan);
            if (factory.tmpRight.lengthSq() < 1e-6) {
              factory.tmpRight.set(1, 0, 0);
            } else {
              factory.tmpRight.normalize();
            }
            factory.tmpOrthoUp.crossVectors(factory.tmpTan, factory.tmpRight).normalize();
            factory.tmpBasis.makeBasis(factory.tmpRight, factory.tmpOrthoUp, factory.tmpTan);
            rig.group.quaternion.setFromRotationMatrix(factory.tmpBasis);
          } else {
            rig.group.quaternion.set(
              pose.quaternion[0],
              pose.quaternion[1],
              pose.quaternion[2],
              pose.quaternion[3]
            );
          }

          // Compose car world transform matrix for instanced bogies, wheels & roof fans
          factory.tmpCarMat.compose(rig.group.position, rig.group.quaternion, factory.tmpScale);

          // Update instanced pivoting bogies & rotating flanged wheelsets
          for (const [bogieIndex, slot] of rig.bogieSlots.entries()) {
            const front = slot.localZ > 0;
            factory.tmpBogieTarget.set(...(front ? pose.bogieFrontPos : pose.bogieRearPos));
            const tangent = front ? pose.bogieFrontTangent : pose.bogieRearTangent;
            factory.tmpQuat.copy(rig.group.quaternion);
            if (tangent) {
              const bogieForward = factory.tmpBogieVec.set(...tangent).normalize();
              if (bogieForward.dot(factory.tmpTan) < 0) bogieForward.negate();
              factory.tmpRight.crossVectors(factory.tmpUp, bogieForward).normalize();
              factory.tmpOrthoUp.crossVectors(bogieForward, factory.tmpRight).normalize();
              factory.tmpBasis.makeBasis(factory.tmpRight, factory.tmpOrthoUp, bogieForward);
              factory.tmpQuat.setFromRotationMatrix(factory.tmpBasis);
            }
            factory.tmpWorldMat.compose(factory.tmpBogieTarget, factory.tmpQuat, factory.tmpScale);
            factory.bogieFrameInst.setMatrixAt(slot.frameIndex, factory.tmpWorldMat);
            bogieDetails?.setMatrixAt(2 * i + bogieIndex,
              (rig.passengerLod ?? rig.freightLod) === 0 ? factory.tmpWorldMat : factory.tmpZeroMat);

            // Front & rear rotating wheelsets inside this bogie
            const wheelQuat = factory.tmpQuat.setFromAxisAngle(
              WHEEL_AXIS,
              wheelAngle
            );
            // Front axle (+0.115 in bogie local Z)
            factory.tmpLocalMat.compose(
              factory.tmpBogieVec.set(0, WHEEL_AXLE_Y, 0.115),
              wheelQuat,
              factory.tmpScale
            );
            factory.tmpBasis.multiplyMatrices(factory.tmpWorldMat, factory.tmpLocalMat);
            factory.wheelSetInst.setMatrixAt(slot.wheelSetFrontIndex, factory.tmpBasis);

            // Rear axle (-0.115 in bogie local Z)
            factory.tmpLocalMat.compose(
              factory.tmpBogieVec.set(0, WHEEL_AXLE_Y, -0.115),
              wheelQuat,
              factory.tmpScale
            );
            factory.tmpBasis.multiplyMatrices(factory.tmpWorldMat, factory.tmpLocalMat);
            factory.wheelSetInst.setMatrixAt(slot.wheelSetRearIndex, factory.tmpBasis);
          }

          // Update instanced spinning rooftop HVAC ventilation fans
          const fanPositions = [-0.46, 0.46];
          for (let f = 0; f < rig.roofFanIndices.length; f++) {
            const fanAngle = elapsedTime * 5.2 + i * 1.1 + f * 0.7;
            factory.tmpQuat.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, fanAngle);
            factory.tmpLocalMat.compose(
              factory.tmpBogieVec.set(0, 0.832, fanPositions[f]),
              factory.tmpQuat,
              factory.tmpScale
            );
            factory.tmpWorldMat.multiplyMatrices(factory.tmpCarMat, factory.tmpLocalMat);
            factory.roofFanInst.setMatrixAt(rig.roofFanIndices[f],
              rig.passengerLod === 2 ? factory.tmpZeroMat : factory.tmpWorldMat);
          }

          // Update instanced sliding doors, warm interior glow & side window glass
          if (rig.passengerDoorSlot >= 0) {
            const doorOpen = THREE.MathUtils.clamp(pose.doorOpenAmount, 0, 1);
            const slide = doorOpen * rig.doorSlideDistance;

            factory.tmpLocalMat.makeTranslation(0, 0, -slide);
            factory.tmpWorldMat.multiplyMatrices(factory.tmpCarMat, factory.tmpLocalMat);
            if (!rig.premiumLevels) factory.leftDoorsInst.setMatrixAt(rig.passengerDoorSlot, factory.tmpWorldMat);

            factory.tmpLocalMat.makeTranslation(0, 0, slide);
            factory.tmpWorldMat.multiplyMatrices(factory.tmpCarMat, factory.tmpLocalMat);
            if (!rig.premiumLevels) factory.rightDoorsInst.setMatrixAt(rig.passengerDoorSlot, factory.tmpWorldMat);

            const glazeSlot = rig.passengerDoorSlot * 2;
            factory.tmpLocalMat.makeTranslation(0, 0, -slide - DOOR_LEAF_OFFSET);
            factory.tmpWorldMat.multiplyMatrices(factory.tmpCarMat, factory.tmpLocalMat);
            factory.doorGlassInst.setMatrixAt(glazeSlot, factory.tmpWorldMat);
            premiumDoorDetails?.setMatrixAt(2 * i, factory.tmpWorldMat);
            factory.tmpLocalMat.makeTranslation(0, 0, slide + DOOR_LEAF_OFFSET);
            factory.tmpWorldMat.multiplyMatrices(factory.tmpCarMat, factory.tmpLocalMat);
            factory.doorGlassInst.setMatrixAt(glazeSlot + 1, factory.tmpWorldMat);
            premiumDoorDetails?.setMatrixAt(2 * i + 1, factory.tmpWorldMat);

            if (!rig.premiumLevels) {
              factory.passengerInteriorInst.setMatrixAt(rig.passengerDoorSlot, factory.tmpCarMat);
              factory.passengerGlassInst.setMatrixAt(rig.passengerDoorSlot, factory.tmpCarMat);
            }
            factory.sharedInteriorMat.emissiveIntensity =
              0.28 + pose.interiorLightIntensity * 0.62;
          }

          // Dynamic interior lighting (freight cab), headlights, taillights, and beacon
          if (rig.interiorMat) {
            rig.interiorMat.emissiveIntensity = 0.28 + pose.interiorLightIntensity * 0.62;
          }
          if (rig.headlightMat) {
            rig.headlightMat.emissiveIntensity = pose.headlightIntensity * (premium ? 1.45 : 1.7);
          }
          if (rig.taillightMat) {
            rig.taillightMat.emissiveIntensity = pose.taillightIntensity * 1.5;
          }
          if (rig.beaconGroup && rig.beaconMat) {
            rig.beaconGroup.rotation.y = elapsedTime * 6.5;
            const flash = 0.5 + 0.5 * Math.sin(elapsedTime * 8.5);
            rig.beaconMat.emissiveIntensity = 0.35 + flash * 0.8;
          }
        }
        if (premiumDoorDetails) {
          premiumDoorDetails.count = carCount * 2;
          premiumDoorDetails.instanceMatrix.needsUpdate = true;
        }
        if (bogieDetails) {
          bogieDetails.count = carCount * 2;
          bogieDetails.visible = hasHeroBogie;
          if (hasHeroBogie) bogieDetails.instanceMatrix.needsUpdate = true;
        }
        if (freightCouplings) freightCouplings.count = Math.max(0, carCount - 1);

        // Articulate each coupling or accordion bellows between adjacent car ends.
        for (const bel of bellowsSlots) {
          if (bel.carAIndex >= carCount || bel.carBIndex >= carCount) continue;
          const poseA = snapshot.cars[bel.carAIndex];
          const poseB = snapshot.cars[bel.carBIndex];

          factory.tmpCarPosA.set(...poseA.position);
          factory.tmpCarPosB.set(...poseB.position);
          factory.tmpDirA.set(...poseA.tangent).normalize();
          factory.tmpDirB.set(...poseB.tangent).normalize();

          factory.tmpRearAnchor
            .copy(factory.tmpCarPosA)
            .addScaledVector(factory.tmpDirA, -bel.halfLen + 0.02);
          factory.tmpFrontAnchor
            .copy(factory.tmpCarPosB)
            .addScaledVector(factory.tmpDirB, bel.halfLen - 0.02);

          factory.tmpMid
            .addVectors(factory.tmpRearAnchor, factory.tmpFrontAnchor)
            .multiplyScalar(0.5);
          factory.tmpDelta.subVectors(factory.tmpRearAnchor, factory.tmpFrontAnchor);
          const span = factory.tmpDelta.length();

          if (span > 1e-4) {
            factory.tmpTan.copy(factory.tmpDelta).normalize();
            factory.tmpUp
              .set(
                (poseA.up[0] + poseB.up[0]) * 0.5,
                (poseA.up[1] + poseB.up[1]) * 0.5,
                (poseA.up[2] + poseB.up[2]) * 0.5
              )
              .normalize();
            factory.tmpRight.crossVectors(factory.tmpUp, factory.tmpTan).normalize();
            factory.tmpOrthoUp.crossVectors(factory.tmpTan, factory.tmpRight).normalize();
            factory.tmpBasis.makeBasis(factory.tmpRight, factory.tmpOrthoUp, factory.tmpTan);
            factory.tmpQuat.setFromRotationMatrix(factory.tmpBasis);
          }

          const scaleZ = THREE.MathUtils.clamp(span / 0.14, 0.5, 1.8);
          const scaleX = bel.isFreight && !freightCouplings ? 0.16 : 1.0;
          const scaleY = bel.isFreight && !freightCouplings ? 0.1 : 1.0;
          if (bel.isFreight) {
            factory.tmpMid.y += freightCouplings ? 0.153 : 0.185;
          } else {
            factory.tmpMid.y += 0.49;
          }
          factory.tmpWorldMat.compose(
            factory.tmpMid,
            factory.tmpQuat,
            factory.tmpBogieVec.set(scaleX, scaleY, scaleZ)
          );
          if (freightCouplings) freightCouplings.setMatrixAt(bel.carAIndex, factory.tmpWorldMat);
          else factory.bellowsInst.setMatrixAt(bel.instanceIndex, factory.tmpWorldMat);
        }
        if (freightCouplings) freightCouplings.instanceMatrix.needsUpdate = true;
      },

      setHighlight(hovered: boolean, selected: boolean): void {
        const intensity = selected ? 0.52 : hovered ? 0.25 : 0.0;
        const tint = selected ? '#ffca66' : '#e8b35a';
        accentMat.emissive.set(tint);
        accentMat.emissiveIntensity = intensity;
        premium?.setHighlight(hovered, selected);
        freight?.setHighlight(hovered, selected);
      },
    };

    return instance;
  }

  private allocateBogieSlot(localZ: number): BogieInstanceSlot | null {
    if (this.bogieCount >= MAX_BOGIES || this.wheelSetCount + 1 >= MAX_WHEELSETS) {
      return null;
    }
    return {
      frameIndex: this.bogieCount++,
      wheelSetFrontIndex: this.wheelSetCount++,
      wheelSetRearIndex: this.wheelSetCount++,
      localZ,
    };
  }

  private buildPremiumCar(
    premium: PremiumPassengerCar, config: TrainConfig, carIndex: number, isLead: boolean, isTail: boolean,
    steel: THREE.MeshStandardMaterial, roof: THREE.MeshStandardMaterial, display: THREE.MeshStandardMaterial,
  ): CarVisualRig {
    const group = new THREE.Group();
    group.name = `${config.id}_Car_${carIndex}`;
    const cab = isLead || isTail;
    const isCommuter = config.id === CENTRAL_COMMUTER_TRAIN_ID;
    const headlightMat = cab ? this.trackMat(new THREE.MeshStandardMaterial({
      color: isCommuter ? '#c7dde5' : '#cabc9e',
      emissive: isCommuter ? '#b5edff' : '#ffe4b4',
      roughness: 0.24, metalness: 0.12,
    })) : null;
    const taillightMat = cab ? this.trackMat(new THREE.MeshStandardMaterial({
      color: '#561c18', emissive: '#ff4029', roughness: 0.26,
    })) : null;
    const code = createDestinationSignTexture(`SX · ${config.id.slice(-2)}${carIndex + 1}`);
    if (code) this.textures.push(code);
    const identification = this.trackMat(new THREE.MeshStandardMaterial({
      color: '#d8c7a9', map: code, roughness: 0.52, metalness: 0.32,
    }));
    const premiumLevels = premium.build(carIndex, isLead, isTail, {
      steel, roof, display, identification, headlights: headlightMat, markers: taillightMat,
    });
    group.add(...premiumLevels);
    const bogieSlots: BogieInstanceSlot[] = [];
    for (const sign of [-1, 1]) {
      const slot = this.allocateBogieSlot(sign * config.bogieSpacing / 2);
      if (slot) bogieSlots.push(slot);
    }
    const roofFanIndices: number[] = [];
    for (let fan = 0; fan < 2 && this.roofFanCount < MAX_ROOF_FANS; fan++) {
      roofFanIndices.push(this.roofFanCount++);
    }
    return {
      group, carIndex, isLead, isTail, bogieSlots, roofFanIndices,
      passengerDoorSlot: this.passengerCarCount < MAX_PASSENGER_CARS ? this.passengerCarCount++ : -1,
      doorSlideDistance: 0.088, interiorMat: null, headlightMat, taillightMat,
      beaconMat: null, beaconGroup: null, premiumLevels, passengerLod: 1,
    };
  }

  private buildPassengerCar(
    config: TrainConfig,
    carIndex: number,
    isLead: boolean,
    isTail: boolean,
    bodyMat: THREE.MeshStandardMaterial,
    roofMat: THREE.MeshStandardMaterial,
    accentMat: THREE.MeshStandardMaterial,
    destSignMat: THREE.MeshStandardMaterial
  ): CarVisualRig {
    const group = new THREE.Group();
    group.name = `${config.id}_Car_${carIndex}`;

    const W = config.carWidth; // 0.58
    const L = config.carLength; // 1.95
    const halfW = W * 0.5;
    const halfL = L * 0.5;
    const bodyInnerLen = L - 0.08;

    // Temporary assembly group for static sub-parts (merged by material at end!)
    const staticRaw = new THREE.Group();
    const tempGeoms: THREE.BufferGeometry[] = [];
    const tmp = <T extends THREE.BufferGeometry>(g: T): T => {
      tempGeoms.push(g);
      return g;
    };

    // 1. Undercarriage & Equipment Boxes
    const underframe = new THREE.Mesh(
      tmp(new THREE.BoxGeometry(W * 0.86, 0.06, L * 0.94)),
      this.darkChassisMat
    );
    underframe.position.y = 0.175;
    staticRaw.add(underframe);

    const eqBox = new THREE.Mesh(
      tmp(new THREE.BoxGeometry(W * 0.68, 0.065, L * 0.34)),
      this.darkChassisMat
    );
    eqBox.position.set(0, 0.125, 0);
    staticRaw.add(eqBox);

    const tankGeom = tmp(new THREE.CylinderGeometry(0.024, 0.024, 0.28, 8));
    tankGeom.rotateX(Math.PI / 2);
    for (const side of [-1, 1]) {
      const tank = new THREE.Mesh(tankGeom, this.darkChassisMat);
      tank.position.set(side * (halfW - 0.07), 0.13, 0.26);
      staticRaw.add(tank);
    }

    // Allocate 2 instanced bogie slots
    const bogieSlots: BogieInstanceSlot[] = [];
    const bogieZ = config.bogieSpacing * 0.5;
    for (const zSign of [1, -1]) {
      const slot = this.allocateBogieSlot(zSign * bogieZ);
      if (slot) bogieSlots.push(slot);
    }

    // 2. Sculpted Lower Body Sill & Tumblehome (ExtrudeGeometry)
    const lowerShape = new THREE.Shape();
    lowerShape.moveTo(-halfW + 0.028, 0.195);
    lowerShape.lineTo(halfW - 0.028, 0.195);
    lowerShape.quadraticCurveTo(halfW - 0.006, 0.203, halfW - 0.002, 0.265);
    lowerShape.quadraticCurveTo(halfW + 0.004, 0.344, halfW - 0.001, 0.416);
    lowerShape.lineTo(-halfW + 0.001, 0.416);
    lowerShape.quadraticCurveTo(-halfW - 0.004, 0.344, -halfW + 0.002, 0.265);
    lowerShape.quadraticCurveTo(-halfW + 0.006, 0.203, -halfW + 0.028, 0.195);
    lowerShape.closePath();

    const shellEnd = halfL - 0.026;
    // The doorways interrupt the lower cladding all the way down to the step sill.
    for (const [start, end] of [[-shellEnd, -0.447], [-0.233, 0.233], [0.447, shellEnd]]) {
      staticRaw.add(new THREE.Mesh(tmp(sweepPassengerPanel(lowerShape, start, end)), bodyMat));
      const fluting = tmp(new RoundedBoxGeometry(0.011, 0.008, end - start - 0.05, 1, 0.003));
      for (const side of [-1, 1]) {
        for (const y of [0.244, 0.264, 0.284, 0.304, 0.324]) {
          const rib = new THREE.Mesh(fluting, bodyMat);
          rib.position.set(side * (halfW - 0.002), y, (start + end) / 2);
          staticRaw.add(rib);
        }
      }
    }
    const stepGeom = tmp(new RoundedBoxGeometry(W * 1.007, 0.022, 0.233, 1, 0.005));
    for (const doorCenter of PASSENGER_DOOR_BAYS) {
      const step = new THREE.Mesh(stepGeom, accentMat);
      step.position.set(0, PASSENGER_DOOR_SILL_Y - 0.011, doorCenter);
      staticRaw.add(step);
    }

    // 3. Sculpted Rounded-Shoulder Upper Roof Shell (matte-satin roofMat — zero bloom hotspot!)
    const roofShape = new THREE.Shape();
    roofShape.moveTo(-halfW, 0.615);
    roofShape.lineTo(halfW, 0.615);
    roofShape.lineTo(halfW, 0.646);
    roofShape.bezierCurveTo(halfW, 0.744, halfW - 0.049, 0.778, halfW - 0.111, 0.793);
    roofShape.quadraticCurveTo(0, 0.831, -halfW + 0.111, 0.793);
    roofShape.bezierCurveTo(-halfW + 0.049, 0.778, -halfW, 0.744, -halfW, 0.646);
    roofShape.closePath();

    const roofGeom = tmp(sweepPassengerPanel(roofShape, -shellEnd, shellEnd));
    staticRaw.add(new THREE.Mesh(roofGeom, roofMat));

    const roofRibGeom = tmp(new THREE.BoxGeometry(0.008, 0.006, bodyInnerLen - 0.18));
    for (const x of [-0.195, -0.151, 0.151, 0.195]) {
      const rib = new THREE.Mesh(roofRibGeom, accentMat);
      rib.position.set(x, Math.abs(x) > 0.18 ? 0.790 : 0.800, 0);
      staticRaw.add(rib);
    }

    // Pressed stainless vent covers sit over the existing animated fan rotors.
    const roofFanIndices: number[] = [];
    const ventBaseGeom = tmp(new RoundedBoxGeometry(0.282, 0.023, 0.51, 2, 0.010));
    const ventWellGeom = tmp(new RoundedBoxGeometry(0.249, 0.011, 0.466, 1, 0.005));
    const finProfile = new THREE.Shape();
    finProfile.moveTo(-0.0075, -0.004);
    finProfile.lineTo(0.0075, -0.004);
    finProfile.lineTo(0.004, 0.004);
    finProfile.lineTo(-0.0055, 0.004);
    finProfile.closePath();
    const finGeom = tmp(new THREE.ExtrudeGeometry(finProfile, {
      depth: 0.24, bevelEnabled: false,
    }).rotateY(Math.PI / 2).translate(-0.12, 0, 0));
    const screwGeom = tmp(new THREE.CylinderGeometry(0.007, 0.007, 0.004, 6));
    for (const hz of [-0.46, 0.46]) {
      const shroud = new THREE.Mesh(ventBaseGeom, roofMat);
      shroud.position.set(0, 0.813, hz);
      const well = new THREE.Mesh(ventWellGeom, this.darkChassisMat);
      well.position.set(0, 0.826, hz);
      staticRaw.add(shroud, well);
      for (let fin = -10; fin <= 10; fin++) {
        const blade = new THREE.Mesh(finGeom, roofMat);
        blade.position.set(0, 0.842 - 0.000024 * fin * fin, hz + fin * 0.021);
        staticRaw.add(blade);
      }
      for (const x of [-0.126, 0.126]) {
        for (const z of [-0.232, 0.232]) {
          const screw = new THREE.Mesh(screwGeom, accentMat);
          screw.position.set(x, 0.832, hz + z);
          staticRaw.add(screw);
        }
      }
      if (this.roofFanCount < MAX_ROOF_FANS) {
        roofFanIndices.push(this.roofFanCount++);
      }
    }
    const hatch = new THREE.Mesh(tmp(new RoundedBoxGeometry(0.21, 0.012, 0.22, 2, 0.006)), roofMat);
    hatch.position.set(0, 0.812, 0);
    staticRaw.add(hatch);

    // 4. Visible Warm-Lit Interior Cabin (ceiling glow & side glass handled via shared InstancedMeshes!)
    const cabinFloor = new THREE.Mesh(
      tmp(new THREE.BoxGeometry(W * 0.84, 0.014, L * 0.82)),
      this.darkChassisMat
    );
    cabinFloor.position.y = 0.418;
    staticRaw.add(cabinFloor);

    const seatGeom = tmp(new RoundedBoxGeometry(0.104, 0.027, 0.127, 1, 0.01));
    const backrestGeom = tmp(new RoundedBoxGeometry(0.025, 0.081, 0.125, 1, 0.012));
    const torsoGeom = tmp(new THREE.CylinderGeometry(0.026, 0.032, 0.095, 6));
    const headGeom = tmp(new THREE.SphereGeometry(0.022, 6, 6));
    const poleGeom = tmp(new THREE.CylinderGeometry(0.006, 0.006, 0.2, 5));

    for (const sz of [-0.66, -0.05, 0.05, 0.66]) {
      for (const side of [-1, 1]) {
        const seat = new THREE.Mesh(seatGeom, this.cabinTrimMat);
        seat.position.set(side * 0.166, 0.459, sz);
        const backrest = new THREE.Mesh(backrestGeom, this.cabinTrimMat);
        backrest.position.set(side * 0.218, 0.486, sz);
        backrest.rotation.z = side * -0.11;
        staticRaw.add(seat, backrest);

        if ((Math.round(sz * 10) + side + carIndex) % 2 === 0) {
          const torso = new THREE.Mesh(torsoGeom, this.darkChassisMat);
          torso.position.set(side * 0.165, 0.505, sz);
          const head = new THREE.Mesh(headGeom, this.darkChassisMat);
          head.position.set(side * 0.165, 0.568, sz);
          staticRaw.add(torso, head);
        }
      }
    }
    for (const pz of [-0.48, 0.0, 0.48]) {
      for (const side of [-1, 1]) {
        const pole = new THREE.Mesh(poleGeom, accentMat);
        pole.position.set(side * 0.08, 0.51, pz);
        staticRaw.add(pole);
      }
    }

    // 5. Recessed Side Windows & Structural Mullions (sliding doors & glass instanced globally!)
    const pillarSpecs: Array<[number, number]> = [
      [-0.885, 0.11],
      [-0.48, 0.05],
      [-0.2, 0.05],
      [0.2, 0.05],
      [0.48, 0.05],
      [0.885, 0.11],
    ];
    const windowSpecs: Array<[number, number]> = [
      [-0.66, 0.3],
      [0.0, 0.34],
      [0.66, 0.3],
    ];

    for (const side of [-1, 1]) {
      const wallX = side * (halfW - 0.015);
      const frameX = side * (halfW - 0.012);

      for (const [pz, pLen] of pillarSpecs) {
        const pillar = new THREE.Mesh(tmp(new THREE.BoxGeometry(0.032, 0.204, pLen)), bodyMat);
        pillar.position.set(wallX, 0.515, pz);
        staticRaw.add(pillar);
      }

      for (const [wz, wLen] of windowSpecs) {
        const hBar = tmp(new THREE.BoxGeometry(0.019, 0.012, wLen + 0.016));
        const topBar = new THREE.Mesh(hBar, this.gasketMat);
        topBar.position.set(frameX + side * 0.002, 0.606, wz);
        const botBar = new THREE.Mesh(hBar, this.gasketMat);
        botBar.position.set(frameX, 0.424, wz);

        const vBar = tmp(new THREE.BoxGeometry(0.019, 0.188, 0.014));
        const leftBar = new THREE.Mesh(vBar, this.gasketMat);
        leftBar.position.set(frameX, 0.515, wz - wLen * 0.5);
        const rightBar = new THREE.Mesh(vBar, this.gasketMat);
        rightBar.position.set(frameX, 0.515, wz + wLen * 0.5);
        staticRaw.add(topBar, botBar, leftBar, rightBar);
      }
    }

    const passengerDoorSlot =
      this.passengerCarCount < MAX_PASSENGER_CARS ? this.passengerCarCount++ : -1;

    // 6. Detailed Front & Rear Driver Cabs (3-pane recessed fascia matching ref-d!)
    let headlightMat: THREE.MeshStandardMaterial | null = null;
    let taillightMat: THREE.MeshStandardMaterial | null = null;

    const endShape = new THREE.Shape();
    endShape.moveTo(-halfW + 0.025, 0.2);
    endShape.lineTo(halfW - 0.025, 0.2);
    endShape.quadraticCurveTo(halfW, 0.23, halfW, 0.29);
    endShape.lineTo(halfW, 0.65);
    endShape.bezierCurveTo(halfW, 0.74, halfW - 0.049, 0.770, halfW - 0.11, 0.785);
    endShape.quadraticCurveTo(0, 0.823, -halfW + 0.11, 0.785);
    endShape.bezierCurveTo(-halfW + 0.049, 0.770, -halfW, 0.74, -halfW, 0.65);
    endShape.lineTo(-halfW, 0.29);
    endShape.quadraticCurveTo(-halfW, 0.23, -halfW + 0.025, 0.2);

    const windowCenters = [-0.164, 0, 0.164];
    const cabShape = endShape.clone();
    for (const x of windowCenters) {
      const hole = new THREE.Path();
      roundedPanel(hole, x, 0.548, x === 0 ? 0.107 : 0.117, 0.184, 0.022);
      cabShape.holes.push(hole);
    }
    const bulkhead = (profile: THREE.Shape) => tmp(new THREE.ExtrudeGeometry(profile, {
      depth: 0.028, bevelEnabled: true, bevelThickness: 0.011,
      bevelSize: 0.007, bevelSegments: 3, curveSegments: 12,
    }).translate(0, 0, -0.022));
    const bulkheadGeom = bulkhead(endShape);
    const cabGeom = isLead || isTail ? bulkhead(cabShape) : bulkheadGeom;
    const gangwayGeom = tmp(new RoundedBoxGeometry(0.20, 0.43, 0.031, 2, 0.013));
    const destinationBackGeom = tmp(new RoundedBoxGeometry(0.201, 0.049, 0.013, 2, 0.005));
    const destPlateGeom = tmp(new THREE.PlaneGeometry(0.182, 0.034));
    const bezelRingGeom = tmp(new THREE.TorusGeometry(0.021, 0.004, 6, 16));
    const lensGeom = tmp(new THREE.SphereGeometry(0.017, 14, 8).scale(1, 1, 0.29));
    const bumperGeom = tmp(new RoundedBoxGeometry(W * 0.92, 0.043, 0.048, 2, 0.009));
    const couplerArmGeom = tmp(new THREE.BoxGeometry(0.055, 0.045, 0.08));
    const couplerHeadGeom = tmp(new THREE.CylinderGeometry(0.034, 0.034, 0.04, 8));
    couplerHeadGeom.rotateX(Math.PI / 2);

    const buildEndFace = (zSign: 1 | -1, isCabEnd: boolean) => {
      const faceGroup = new THREE.Group();
      faceGroup.position.set(0, 0, zSign * (halfL - 0.02));
      if (zSign < 0) faceGroup.rotation.y = Math.PI;

      faceGroup.add(new THREE.Mesh(isCabEnd ? cabGeom : bulkheadGeom, bodyMat));

      if (isCabEnd) {
        const dash = new THREE.Mesh(
          tmp(new RoundedBoxGeometry(0.44, 0.025, 0.091, 1, 0.007)), this.cabinTrimMat
        );
        dash.position.set(0, 0.487, -0.075);
        dash.rotation.x = -0.12;
        faceGroup.add(dash);
        for (const x of windowCenters) {
          const w = x === 0 ? 0.108 : 0.118;
          const sealShape = new THREE.Shape();
          roundedPanel(sealShape, x, 0.548, w + 0.002, 0.187, 0.022);
          const opening = new THREE.Path();
          roundedPanel(opening, x, 0.548, w - 0.015, 0.169, 0.017);
          sealShape.holes.push(opening);
          const seal = new THREE.Mesh(tmp(new THREE.ShapeGeometry(sealShape, 8)), this.gasketMat);
          seal.position.z = 0.014;
          faceGroup.add(seal);

          const paneShape = new THREE.Shape();
          roundedPanel(paneShape, x, 0.548, w + 0.008, 0.189, 0.021);
          const pane = new THREE.Mesh(tmp(new THREE.ShapeGeometry(paneShape, 8)), this.windshieldMat);
          pane.position.z = 0.010;
          faceGroup.add(pane);
          if (x !== 0) {
            const wiper = new THREE.Mesh(tmp(new THREE.BoxGeometry(0.007, 0.088, 0.004)), this.gasketMat);
            wiper.position.set(x + 0.017, 0.522, 0.018);
            wiper.rotation.z = -0.36;
            faceGroup.add(wiper);
          }
        }
        const doorSeam = new THREE.Shape();
        roundedPanel(doorSeam, 0, 0.456, 0.153, 0.418, 0.022);
        const doorInside = new THREE.Path();
        roundedPanel(doorInside, 0, 0.456, 0.144, 0.409, 0.020);
        doorSeam.holes.push(doorInside);
        const seam = new THREE.Mesh(tmp(new THREE.ShapeGeometry(doorSeam, 8)), this.gasketMat);
        seam.position.z = 0.0175;
        const handle = new THREE.Mesh(tmp(new RoundedBoxGeometry(0.024, 0.009, 0.008, 1, 0.003)), accentMat);
        handle.position.set(0.046, 0.413, 0.021);
        const destBack = new THREE.Mesh(destinationBackGeom, this.gasketMat);
        destBack.position.set(0, 0.706, 0.017);
        const destPlate = new THREE.Mesh(destPlateGeom, destSignMat);
        destPlate.position.set(0, 0.706, 0.024);
        faceGroup.add(seam, handle, destBack, destPlate);

        const activeLampMat = this.trackMat(
          zSign > 0
            ? new THREE.MeshStandardMaterial({
                color: '#fff8e2',
                emissive: '#ffe7b3',
                emissiveIntensity: isLead ? 1.7 : 0.0,
                roughness: 0.18,
              })
            : new THREE.MeshStandardMaterial({
                color: '#ff3830',
                emissive: '#ff221a',
                emissiveIntensity: isTail ? 1.5 : 0.0,
                roughness: 0.22,
              })
        );
        if (zSign > 0 && isLead) headlightMat = activeLampMat;
        if (zSign < 0 && isTail) taillightMat = activeLampMat;

        for (const side of [-1, 1]) {
          const ring = new THREE.Mesh(bezelRingGeom, accentMat);
          ring.position.set(side * 0.204, 0.298, 0.020);
          const lens = new THREE.Mesh(lensGeom, activeLampMat);
          lens.position.set(side * 0.204, 0.298, 0.019);

          const marker = new THREE.Mesh(lensGeom, zSign > 0 ? this.gasketMat : activeLampMat);
          marker.scale.setScalar(0.56);
          marker.position.set(side * 0.146, 0.298, 0.019);
          const markerRing = new THREE.Mesh(bezelRingGeom, accentMat);
          markerRing.scale.setScalar(0.49);
          markerRing.position.copy(marker.position);
          faceGroup.add(ring, lens, marker, markerRing);
        }

        const bumper = new THREE.Mesh(bumperGeom, this.darkChassisMat);
        bumper.position.set(0, 0.205, 0.032);
        const couplerArm = new THREE.Mesh(couplerArmGeom, this.darkChassisMat);
        couplerArm.position.set(0, 0.155, 0.055);
        const couplerHead = new THREE.Mesh(couplerHeadGeom, accentMat);
        couplerHead.position.set(0, 0.155, 0.095);
        faceGroup.add(bumper, couplerArm, couplerHead);
      } else {
        const gangway = new THREE.Mesh(gangwayGeom, this.gasketMat);
        gangway.position.set(0, 0.455, 0.022);
        faceGroup.add(gangway);
      }

      staticRaw.add(faceGroup);
    };

    buildEndFace(1, isLead);
    buildEndFace(-1, isTail);

    // Collapse all static carriage parts by material into ~6–8 draw calls!
    const mergedStatic = buildMergedGroupByMaterial(staticRaw, {
      name: `${config.id}_Car${carIndex}_Static`,
      castShadowMaterials: new Set<THREE.Material>([bodyMat, roofMat]),
      receiveShadow: true,
      trackGeometry: (g) => this.trackGeom(g),
    });
    mergedStatic.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.userData['castsTrainShadow'] = obj.castShadow;
      }
    });
    group.add(mergedStatic);

    // Free temporary source geometries
    for (const g of tempGeoms) g.dispose();

    return {
      group,
      carIndex,
      isLead,
      isTail,
      bogieSlots,
      roofFanIndices,
      passengerDoorSlot,
      doorSlideDistance: 0.088,
      interiorMat: null,
      headlightMat,
      taillightMat,
      beaconMat: null,
      beaconGroup: null,
    };
  }

  private buildFreightCar(
    freight: CopperFreightCar,
    config: TrainConfig,
    carIndex: number,
    isLead: boolean,
    isTail: boolean,
  ): CarVisualRig {
    const group = new THREE.Group();
    group.name = `${config.id}_Freight_${carIndex}`;
    const freightLevels = freight.build(config, carIndex, isTail);
    group.add(...freightLevels);
    const beaconGroup = isLead ? freight.buildBeacon() : null;
    if (beaconGroup) group.add(beaconGroup);

    const bogieSlots: BogieInstanceSlot[] = [];
    for (const side of [-1, 1]) {
      const slot = this.allocateBogieSlot(side * config.bogieSpacing / 2);
      if (slot) bogieSlots.push(slot);
    }

    return {
      group, carIndex, isLead, isTail, bogieSlots, roofFanIndices: [],
      passengerDoorSlot: -1, doorSlideDistance: 0,
      interiorMat: isLead ? freight.cabLight : null,
      headlightMat: isLead ? freight.headlights : null,
      taillightMat: isLead ? freight.rearCabMarkers : isTail ? freight.tailMarkers : null,
      beaconMat: isLead ? freight.beaconMaterial : null, beaconGroup,
      freightLevels, freightLod: 1,
    };
  }

  private buildMergedBogieFrameGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const sideGeom = new THREE.BoxGeometry(0.032, 0.068, 0.34);
    const bolsterGeom = new THREE.BoxGeometry(0.42, 0.052, 0.11);
    const bearingGeom = new THREE.BoxGeometry(0.039, 0.046, 0.057);
    const damperGeom = new THREE.CylinderGeometry(0.016, 0.018, 0.065, 8);
    const m = new THREE.Matrix4();

    for (const side of [-1, 1]) {
      m.makeTranslation(side * (WORLD_SCALE.RAIL_HALF_GAUGE + 0.044), WHEEL_AXLE_Y + 0.015, 0);
      parts.push(normalizeGeometryForMerge(sideGeom, m));
      for (const z of [-0.115, 0.115]) {
        m.makeTranslation(side * (WORLD_SCALE.RAIL_HALF_GAUGE + 0.056), WHEEL_AXLE_Y, z);
        parts.push(normalizeGeometryForMerge(bearingGeom, m));
      }
      m.makeTranslation(side * (WORLD_SCALE.RAIL_HALF_GAUGE + 0.054), WHEEL_AXLE_Y + 0.024, 0);
      parts.push(normalizeGeometryForMerge(damperGeom, m));
    }
    m.makeTranslation(0, WHEEL_AXLE_Y + 0.032, 0);
    parts.push(normalizeGeometryForMerge(bolsterGeom, m));

    sideGeom.dispose();
    bolsterGeom.dispose();
    bearingGeom.dispose();
    damperGeom.dispose();

    const merged = mergeNormalizedGeometries(parts)!;
    for (const p of parts) p.dispose();
    return this.trackGeom(merged);
  }

  private buildMergedWheelSetGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const axleGeom = new THREE.CylinderGeometry(0.014, 0.014, WORLD_SCALE.TRACK_GAUGE + 0.04, 8);
    axleGeom.rotateZ(Math.PI / 2);

    const treadGeom = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.024, 14);
    treadGeom.rotateZ(Math.PI / 2);

    const flangeGeom = new THREE.CylinderGeometry(
      WHEEL_RADIUS + 0.011,
      WHEEL_RADIUS + 0.011,
      0.008,
      14
    );
    flangeGeom.rotateZ(Math.PI / 2);

    const m = new THREE.Matrix4();
    parts.push(normalizeGeometryForMerge(axleGeom));
    for (const side of [-1, 1]) {
      m.makeTranslation(side * WORLD_SCALE.RAIL_HALF_GAUGE, 0, 0);
      parts.push(normalizeGeometryForMerge(treadGeom, m));
      m.makeTranslation(side * (WORLD_SCALE.RAIL_HALF_GAUGE - 0.015), 0, 0);
      parts.push(normalizeGeometryForMerge(flangeGeom, m));
    }

    axleGeom.dispose();
    treadGeom.dispose();
    flangeGeom.dispose();

    const merged = mergeNormalizedGeometries(parts)!;
    for (const p of parts) p.dispose();
    return this.trackGeom(merged);
  }

  private buildMergedRoofFanGeometry(): THREE.BufferGeometry {
    const b1 = new THREE.BoxGeometry(0.14, 0.005, 0.022);
    const b2 = new THREE.BoxGeometry(0.022, 0.005, 0.14);
    const merged = mergeNormalizedGeometries([b1, b2])!;
    b1.dispose();
    b2.dispose();
    return this.trackGeom(merged);
  }

  private buildMergedBellowsGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const w = WORLD_SCALE.TRAIN_CAR_WIDTH * 0.72;
    const h = 0.52;
    const pleatCount = 5;
    const pleatGeom = new THREE.BoxGeometry(w, h, 0.02);
    const m = new THREE.Matrix4();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();

    for (let i = 0; i < pleatCount; i++) {
      const frac = i / (pleatCount - 1) - 0.5;
      const scale = i % 2 === 0 ? 1.0 : 0.94;
      p.set(0, 0, frac * 0.12);
      s.set(scale, scale, 1);
      m.compose(p, q, s);
      parts.push(normalizeGeometryForMerge(pleatGeom, m));
    }
    pleatGeom.dispose();

    const merged = mergeNormalizedGeometries(parts)!;
    for (const g of parts) g.dispose();
    return this.trackGeom(merged);
  }

  private buildMergedPassengerDoorBankGeometry(leafSign: -1 | 1): THREE.BufferGeometry {
    const halfW = WORLD_SCALE.TRAIN_CAR_WIDTH * 0.5;
    const parts: THREE.BufferGeometry[] = [];
    const lowerPanelGeom = new RoundedBoxGeometry(0.018, 0.204, 0.105, 1, 0.004);
    const upperFrameGeom = new RoundedBoxGeometry(0.018, 0.037, 0.105, 1, 0.004);
    const edgePostGeom = new THREE.BoxGeometry(0.018, 0.183, 0.014);
    const horizontalGasket = new THREE.BoxGeometry(0.01, 0.012, 0.083);
    const verticalGasket = new THREE.BoxGeometry(0.01, 0.153, 0.009);
    const m = new THREE.Matrix4();
    const add = (geometry: THREE.BufferGeometry, x: number, y: number, z: number, color: number) => {
      const part = normalizeGeometryForMerge(geometry, m.makeTranslation(x, y, z));
      const rgb = new THREE.Color(color);
      const colors = new Float32Array(part.getAttribute('position').count * 3);
      for (let i = 0; i < colors.length; i += 3) rgb.toArray(colors, i);
      part.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      parts.push(part);
    };

    for (const side of [-1, 1]) {
      const doorX = side * (halfW - 0.003);
      for (const doorCenterZ of PASSENGER_DOOR_BAYS) {
        const zCenter = doorCenterZ + leafSign * DOOR_LEAF_OFFSET;
        add(lowerPanelGeom, doorX, 0.324, zCenter, 0xffffff);
        add(upperFrameGeom, doorX, 0.599, zCenter, 0xffffff);
        add(edgePostGeom, doorX, 0.505, zCenter - 0.044, 0xffffff);
        add(edgePostGeom, doorX, 0.505, zCenter + 0.044, 0xffffff);
        const gasketX = doorX - side * 0.003;
        for (const end of [-1, 1]) {
          add(horizontalGasket, gasketX, 0.506 + end * 0.082, zCenter, 0x30362e);
          add(verticalGasket, gasketX, 0.506, zCenter + end * 0.037, 0x30362e);
        }
      }
    }

    for (const geometry of [lowerPanelGeom, upperFrameGeom, edgePostGeom, horizontalGasket, verticalGasket]) {
      geometry.dispose();
    }
    const merged = mergeGeometries(parts)!;
    for (const g of parts) g.dispose();
    return this.trackGeom(merged);
  }

  private buildSidePanes(
    windowSpecs: ReadonlyArray<readonly [number, number]>,
    height: number,
    inset: number,
    y: number,
  ): THREE.BufferGeometry {
    const halfW = WORLD_SCALE.TRAIN_CAR_WIDTH * 0.5;
    const parts: THREE.BufferGeometry[] = [];
    const m = new THREE.Matrix4();
    const rotPos = new THREE.Matrix4().makeRotationY(Math.PI / 2);
    const rotNeg = new THREE.Matrix4().makeRotationY(-Math.PI / 2);

    // Side passenger window panes
    for (const side of [-1, 1]) {
      const glassX = side * (halfW - inset);
      const rot = side > 0 ? rotPos : rotNeg;
      for (const [wz, wLen] of windowSpecs) {
        const p = new THREE.PlaneGeometry(wLen, height);
        m.makeTranslation(glassX, y, wz).multiply(rot);
        parts.push(normalizeGeometryForMerge(p, m));
        p.dispose();
      }
    }

    const merged = mergeNormalizedGeometries(parts)!;
    for (const g of parts) g.dispose();
    return this.trackGeom(merged);
  }

  dispose(): void {
    this.premiumCar?.dispose();
    this.premiumCar = null;
    this.expressCar?.dispose();
    this.expressCar = null;
    this.commuterCar?.dispose();
    this.commuterCar = null;
    this.freightCar?.dispose();
    this.freightCar = null;
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
  }

  private trackGeom<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }
}
