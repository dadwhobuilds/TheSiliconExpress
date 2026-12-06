import * as THREE from 'three';
import { SeededRandom } from '@/core/SeededRandom';
import {
  CASE_BOUNDS,
  CROSSINGS,
  LANDMARKS,
  SIGNALS,
  SIGNATURE_OVERLOOK,
  STATIONS,
  SWITCHES,
  TRACK_EDGES,
  WORLD_SCALE,
} from '@/core/WorldLayout';
import { PedestrianGraph } from '@/pedestrians/PedestrianGraph';
import type { TrackEdge } from '@/types/contracts';

/**
 * Ground train width is 0.58u (half = 0.29u). Adding rail overhang, sleepers,
 * and dynamic body sway yields a canonical 0.52u half-width swept corridor.
 */
export const TRACK_SWEPT_HALF_WIDTH = 0.52;

/** Minimum horizontal clearance from any ground PedestrianGraph walkway centerline. */
export const DEFAULT_WALKWAY_CLEARANCE = 0.28;

/** Clearance radii around trackside railway infrastructure. */
export const SWITCH_EXCLUSION_RADIUS = 0.85;
export const SIGNAL_EXCLUSION_RADIUS = 0.42;
export const CROSSING_EXCLUSION_RADIUS = 1.2;

/** Vertical clearance envelopes (world Y) for moving rolling stock. */
export const GROUND_TRAIN_ENVELOPE_MIN_Y = 0.0;
export const GROUND_TRAIN_ENVELOPE_MAX_Y = 0.95;
export const ELEVATED_TRAIN_ENVELOPE_MIN_Y = 1.45;
export const ELEVATED_TRAIN_ENVELOPE_MAX_Y = 2.65;

export interface ClearanceOptions {
  /** Relax track swept corridor to allow trackside equipment outside the ballast edge. */
  allowNearTracks?: boolean;
  /** Explicit horizontal track clearance override (defaults to 0.52, or 0.36 when allowNearTracks is true). */
  trackClearance?: number;
  /** Explicit horizontal pedestrian walkway clearance override (defaults to 0.28). */
  walkwayClearance?: number;
  /** Optional zone IDs to ignore (e.g. when a landmark validates its own track/walkway clearance). */
  ignoreZoneIds?: readonly string[];
}

export interface ProtectedZonesSummary {
  readonly groundTrackEdgeCount: number;
  readonly elevatedTrackEdgeCount: number;
  readonly groundTrackSegmentCount: number;
  readonly elevatedTrackSegmentCount: number;
  readonly switchCount: number;
  readonly groundSignalCount: number;
  readonly elevatedSignalCount: number;
  readonly crossingCount: number;
  readonly stationCount: number;
  readonly landmarkZoneCount: number;
  readonly pedestrianNodeCount: number;
  readonly pedestrianGroundEdgeCount: number;
  readonly exclusionBoxCount: number;
  readonly exclusionCircleCount: number;
  readonly trackSweptHalfWidth: number;
  readonly defaultWalkwayClearance: number;
}

interface Segment2D {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
}

interface ExclusionBox {
  readonly id: string;
  readonly kind: 'station' | 'landmark' | 'pier';
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

interface ExclusionCircle {
  readonly id: string;
  readonly kind: 'switch' | 'signal' | 'crossing' | 'landmark' | 'overlook';
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

interface ElevatedSignalZone {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly minY: number;
  readonly maxY: number;
  readonly radius: number;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const TRACK_SAMPLE_STEP = 0.08;
const TRACKSIDE_BALLAST_CLEARANCE = 0.36;

/**
 * Squared distance from 2D point (px, pz) to line segment (ax, az) -> (bx, bz).
 */
function pointToSegmentDistSq2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq <= 1e-10) {
    const dx = px - ax;
    const dz = pz - az;
    return dx * dx + dz * dz;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / lenSq));
  const cx = ax + t * abx;
  const cz = az + t * abz;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

/**
 * Squared distance from 2D point (px, pz) to axis-aligned box [minX, maxX] x [minZ, maxZ].
 */
function pointToBoxDistSq2D(
  px: number,
  pz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): number {
  const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
  const dz = pz < minZ ? minZ - pz : pz > maxZ ? pz - maxZ : 0;
  return dx * dx + dz * dz;
}

/**
 * Exact 2D segment-vs-AABB intersection test (Liang-Barsky slab clipping).
 */
function segmentIntersectsBox2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  let t0 = 0;
  let t1 = 1;

  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-10) {
      return q >= 0;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };

  return (
    clip(-dx, ax - minX) &&
    clip(dx, maxX - ax) &&
    clip(-dz, az - minZ) &&
    clip(dz, maxZ - az)
  );
}

/**
 * Exact squared distance between 2D segment (ax, az)->(bx, bz) and AABB [minX, maxX] x [minZ, maxZ].
 */
function segmentToBoxDistSq2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): number {
  if (segmentIntersectsBox2D(ax, az, bx, bz, minX, maxX, minZ, maxZ)) {
    return 0;
  }
  let minSq = Math.min(
    pointToBoxDistSq2D(ax, az, minX, maxX, minZ, maxZ),
    pointToBoxDistSq2D(bx, bz, minX, maxX, minZ, maxZ)
  );
  minSq = Math.min(minSq, pointToSegmentDistSq2D(minX, minZ, ax, az, bx, bz));
  minSq = Math.min(minSq, pointToSegmentDistSq2D(maxX, minZ, ax, az, bx, bz));
  minSq = Math.min(minSq, pointToSegmentDistSq2D(minX, maxZ, ax, az, bx, bz));
  minSq = Math.min(minSq, pointToSegmentDistSq2D(maxX, maxZ, ax, az, bx, bz));
  return minSq;
}

/**
 * Builds canonical centripetal Catmull-Rom curve matching TrackGeometry & TrackGraph.
 */
function buildCanonicalEdgeCurve(edge: TrackEdge): THREE.CatmullRomCurve3 {
  const pts = edge.waypoints.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  return new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
}

/**
 * Deterministic, shared spatial clearance & placement registry for Silicon Express.
 * Protects all ground/siding/elevated rail corridors, switches, signals, crossings,
 * stations, hardware landmarks, and PedestrianGraph commuter walkways so added props
 * and sculpted components never obstruct trains or pedestrians.
 */
export class SpatialExclusionRegistry {
  private readonly groundTrackSegments: Segment2D[] = [];
  private readonly elevatedTrackSegments: Segment2D[] = [];
  private readonly walkwaySegments: Segment2D[] = [];
  private readonly walkwayPoints: Array<{ x: number; z: number }> = [];
  private readonly exclusionBoxes: ExclusionBox[] = [];
  private readonly exclusionCircles: ExclusionCircle[] = [];
  private readonly elevatedSignalZones: ElevatedSignalZone[] = [];

  private readonly groundTrackEdgeCount: number;
  private readonly elevatedTrackEdgeCount: number;
  private readonly groundSignalCount: number;
  private readonly elevatedSignalCount: number;
  private readonly pedestrianNodeCount: number;
  private readonly pedestrianGroundEdgeCount: number;
  private readonly landmarkZoneCount: number;

  constructor(pedestrianGraph: PedestrianGraph = new PedestrianGraph()) {
    let groundEdges = 0;
    let elevatedEdges = 0;

    // 1. Densely sample ALL TRACK_EDGES (ground, siding, and elevated)
    for (const edge of TRACK_EDGES) {
      const curve = buildCanonicalEdgeCurve(edge);
      const length = curve.getLength();
      const steps = Math.max(32, Math.ceil(length / TRACK_SAMPLE_STEP));
      const target =
        edge.level === 'elevated' ? this.elevatedTrackSegments : this.groundTrackSegments;

      if (edge.level === 'elevated') {
        elevatedEdges++;
      } else {
        groundEdges++;
      }

      let prev = curve.getPointAt(0);
      for (let i = 1; i <= steps; i++) {
        const curr = curve.getPointAt(i / steps);
        target.push({ ax: prev.x, az: prev.z, bx: curr.x, bz: curr.z });
        prev = curr;
      }
    }
    this.groundTrackEdgeCount = groundEdges;
    this.elevatedTrackEdgeCount = elevatedEdges;

    // 2. Switches, Signals, and Pedestrian Crossings
    for (const sw of SWITCHES) {
      this.exclusionCircles.push({
        id: sw.id,
        kind: 'switch',
        x: sw.position[0],
        z: sw.position[2],
        radius: SWITCH_EXCLUSION_RADIUS,
      });
    }

    let groundSigs = 0;
    let elevatedSigs = 0;
    for (const sig of SIGNALS) {
      if (sig.position[1] >= 0.5) {
        elevatedSigs++;
        this.elevatedSignalZones.push({
          id: sig.id,
          x: sig.position[0],
          z: sig.position[2],
          minY: sig.position[1] - 0.1,
          maxY: sig.position[1] + 0.9,
          radius: SIGNAL_EXCLUSION_RADIUS,
        });
      } else {
        groundSigs++;
        this.exclusionCircles.push({
          id: sig.id,
          kind: 'signal',
          x: sig.position[0],
          z: sig.position[2],
          radius: SIGNAL_EXCLUSION_RADIUS,
        });
      }
    }
    this.groundSignalCount = groundSigs;
    this.elevatedSignalCount = elevatedSigs;

    for (const cr of CROSSINGS) {
      this.exclusionCircles.push({
        id: cr.id,
        kind: 'crossing',
        x: cr.position[0],
        z: cr.position[2],
        radius: CROSSING_EXCLUSION_RADIUS,
      });
    }

    // 3. Stations (canonical STATIONS + LANDMARKS footprints)
    for (const stn of STATIONS) {
      if (stn.level === 'elevated') continue;
      const halfL = stn.platformLength * 0.5 + 0.12;
      const halfW = stn.platformWidth * 0.5 + 0.15;
      // Stations align primarily along X except Processor Square (aligned along Z)
      const isZAligned = stn.id === 'STN_PROCESSOR_SQUARE';
      const hx = isZAligned ? halfW : halfL;
      const hz = isZAligned ? halfL : halfW;
      this.exclusionBoxes.push({
        id: stn.id,
        kind: 'station',
        minX: stn.position[0] - hx,
        maxX: stn.position[0] + hx,
        minZ: stn.position[2] - hz,
        maxZ: stn.position[2] + hz,
      });
    }

    const sc = LANDMARKS.siliconCentralStation;
    this.exclusionBoxes.push(
      {
        id: 'LANDMARK_SILICON_CENTRAL',
        kind: 'station',
        minX: sc.minX - 0.15,
        maxX: sc.maxX + 0.15,
        minZ: sc.minZ - 0.15,
        maxZ: sc.stairsFrontZ + 0.25,
      },
      {
        id: 'LANDMARK_COPPER_JUNCTION',
        kind: 'station',
        minX: LANDMARKS.copperJunctionPlatform.center[0] - LANDMARKS.copperJunctionPlatform.length * 0.5 - 0.12,
        maxX: LANDMARKS.copperJunctionPlatform.center[0] + LANDMARKS.copperJunctionPlatform.length * 0.5 + 0.12,
        minZ: LANDMARKS.copperJunctionPlatform.center[2] - LANDMARKS.copperJunctionPlatform.width * 0.5 - 0.12,
        maxZ: LANDMARKS.copperJunctionPlatform.center[2] + LANDMARKS.copperJunctionPlatform.width * 0.5 + 0.12,
      },
      {
        id: 'LANDMARK_MEMORY_GARDENS_LOWER',
        kind: 'station',
        minX: LANDMARKS.memoryGardensStation.center[0] - 1.55,
        maxX: LANDMARKS.memoryGardensStation.center[0] + 1.55,
        minZ: LANDMARKS.memoryGardensStation.center[2] - 0.55,
        maxZ: LANDMARKS.memoryGardensStation.center[2] + 1.15,
      },
      {
        id: 'LANDMARK_MEMORY_GARDENS_UPPER_PIERS',
        kind: 'station',
        minX: LANDMARKS.memoryGardensStation.upperCenter[0] - 1.7,
        maxX: LANDMARKS.memoryGardensStation.upperCenter[0] + 1.7,
        minZ: LANDMARKS.memoryGardensStation.upperCenter[2] - 0.98,
        maxZ: LANDMARKS.memoryGardensStation.upperCenter[2] - 0.22,
      },
      {
        id: 'LANDMARK_PROCESSOR_SQUARE',
        kind: 'station',
        minX: LANDMARKS.processorSquareStation.center[0] - 0.85,
        maxX: -4.55,
        minZ: -2.42,
        maxZ: 0.72,
      }
    );

    // 4. Landmark hardware, architectural props, piers & overlook
    let landmarks = 0;
    const addLandmarkBox = (
      id: string,
      minX: number,
      maxX: number,
      minZ: number,
      maxZ: number,
      kind: 'landmark' | 'pier' = 'landmark'
    ) => {
      landmarks++;
      this.exclusionBoxes.push({ id, kind, minX, maxX, minZ, maxZ });
    };

    const leftChip = LANDMARKS.foregroundLeftChip;
    addLandmarkBox(
      'LANDMARK_FOREGROUND_LEFT_CHIP',
      leftChip.center[0] - leftChip.size[0] * 0.5 - 0.35,
      leftChip.center[0] + leftChip.size[0] * 0.5 + 0.35,
      leftChip.center[2] - leftChip.size[2] * 0.5 - 0.35,
      leftChip.center[2] + leftChip.size[2] * 0.5 + 0.35
    );

    // Front-center IC chip [-0.5, 4.72] (body 1.65 x 1.28 + gull-wing leads)
    addLandmarkBox('LANDMARK_FRONT_CENTER_CHIP', -1.65, 0.65, 3.85, 5.55);

    // Timing buffer U34 [5.58, 3.96] + gull-wing leads
    addLandmarkBox('LANDMARK_TIMING_BUFFER', 5.16, 6.0, 3.54, 4.38);

    // Control desk [-2.35, 3.30] + maintenance trolley [-3.45, 4.48] + south workshop & freight yard
    addLandmarkBox('LANDMARK_CONTROL_DESK', -2.9, -1.8, 2.9, 3.7);
    addLandmarkBox('LANDMARK_MAINTENANCE_TROLLEY', -3.87, -3.03, 4.16, 4.8);
    addLandmarkBox('LANDMARK_MAINTENANCE_WORKSHOP_YARD', -4.77, -2.67, 4.26, 5.5);
    addLandmarkBox('LANDMARK_FREIGHT_DELIVERY_ZONE', -3.31, -1.41, 4.34, 5.5);

    // Station Cafe [-3.55, -1.55] + patio
    addLandmarkBox('LANDMARK_STATION_CAFE', -4.38, -2.72, -2.25, -0.48);

    // East Tunnel Portal [7.8, 0, -2.0]
    addLandmarkBox('LANDMARK_EAST_TUNNEL_PORTAL', 6.55, 9.3, -3.3, -0.65);

    // Grand Central Arch monumental abutment piers at [+-2.76, 1.35]
    for (const side of [-1, 1]) {
      const px = side * 2.76;
      const pz = LANDMARKS.grandViaductCentralArch.z;
      addLandmarkBox(
        `LANDMARK_GRAND_ARCH_PIER_${side > 0 ? 'E' : 'W'}`,
        px - 0.34,
        px + 0.34,
        pz - 0.58,
        pz + 0.58,
        'pier'
      );
      this.exclusionCircles.push({
        id: `LANDMARK_GRAND_ARCH_PIER_CIRCLE_${side > 0 ? 'E' : 'W'}`,
        kind: 'landmark',
        x: px,
        z: pz,
        radius: 0.52,
      });
    }

    // Foreground right capacitor bank
    LANDMARKS.foregroundRightCapacitors.forEach((cap, idx) => {
      landmarks++;
      this.exclusionCircles.push({
        id: `LANDMARK_CAPACITOR_${idx}`,
        kind: 'landmark',
        x: cap.position[0],
        z: cap.position[2],
        radius: cap.radius + 0.22,
      });
    });

    // Signature Overlook walkway/deck along E_A_SE_CURVE
    const overlookEdge = TRACK_EDGES.find((e) => e.id === SIGNATURE_OVERLOOK.edgeId);
    if (overlookEdge) {
      const curve = buildCanonicalEdgeCurve(overlookEdge);
      const overlookCenterOffset =
        SIGNATURE_OVERLOOK.innerOffset + SIGNATURE_OVERLOOK.width * 0.5;
      const overlookRadius = SIGNATURE_OVERLOOK.width * 0.5 + 0.14;
      const sampleCount = 14;
      for (let i = 0; i <= sampleCount; i++) {
        const frac = THREE.MathUtils.lerp(
          SIGNATURE_OVERLOOK.startFraction,
          SIGNATURE_OVERLOOK.endFraction,
          i / sampleCount
        );
        const tangent = curve.getTangentAt(frac);
        const outward = tangent.clone().cross(WORLD_UP).normalize();
        const pt = curve.getPointAt(frac).addScaledVector(outward, overlookCenterOffset);
        this.exclusionCircles.push({
          id: `LANDMARK_OVERLOOK_${i}`,
          kind: 'overlook',
          x: pt.x,
          z: pt.z,
          radius: overlookRadius,
        });
      }
      landmarks++;
    }
    this.landmarkZoneCount = landmarks;

    // 5. ALL PedestrianGraph ground walkable nodes & edges
    const nodes = pedestrianGraph.getAllNodes();
    let groundNodeCount = 0;
    for (const node of nodes) {
      if (node.level === 'ground') {
        groundNodeCount++;
        this.walkwayPoints.push({ x: node.position.x, z: node.position.z });
      }
    }
    this.pedestrianNodeCount = groundNodeCount;

    const seenUndirected = new Set<string>();
    let groundEdgeCount = 0;
    for (const edge of pedestrianGraph.getAllEdges()) {
      const key = edge.from < edge.to ? `${edge.from}|${edge.to}` : `${edge.to}|${edge.from}`;
      if (seenUndirected.has(key)) continue;
      seenUndirected.add(key);

      const nA = pedestrianGraph.getNode(edge.from);
      const nB = pedestrianGraph.getNode(edge.to);
      if (!nA || !nB || nA.level !== 'ground' || nB.level !== 'ground') continue;

      groundEdgeCount++;
      this.walkwaySegments.push({
        ax: nA.position.x,
        az: nA.position.z,
        bx: nB.position.x,
        bz: nB.position.z,
      });
    }
    this.pedestrianGroundEdgeCount = groundEdgeCount;
  }

  /**
   * Minimum horizontal XZ distance from (x, z) to any ground or siding track centerline.
   */
  getGroundTrackDistance(x: number, z: number): number {
    return Math.sqrt(this.minSegmentSetDistSq(x, z, this.groundTrackSegments));
  }

  /**
   * Minimum horizontal XZ distance from (x, z) to any elevated track centerline.
   */
  getElevatedTrackDistance(x: number, z: number): number {
    return Math.sqrt(this.minSegmentSetDistSq(x, z, this.elevatedTrackSegments));
  }

  /**
   * Minimum horizontal XZ distance from (x, z) to any ground PedestrianGraph node or walkway edge.
   */
  getWalkwayDistance(x: number, z: number): number {
    let minSq = this.minSegmentSetDistSq(x, z, this.walkwaySegments);
    for (let i = 0; i < this.walkwayPoints.length; i++) {
      const wp = this.walkwayPoints[i];
      const dx = x - wp.x;
      const dz = z - wp.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < minSq) minSq = dSq;
    }
    return Math.sqrt(minSq);
  }

  /**
   * Checks whether a circular ground-deck footprint centered at (x, z) with radius `radius`
   * is strictly clear of motherboard edges, tracks, switches, signals, crossings, stations,
   * landmarks, and PedestrianGraph commuter walkways.
   */
  isDeckPointClear(
    x: number,
    z: number,
    radius = 0,
    options?: ClearanceOptions
  ): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius) || radius < 0) {
      return false;
    }

    // Keep inside usable PCB deck perimeter (clear of front glass/edge pins & rear backplane)
    if (
      x - radius < CASE_BOUNDS.interiorMinX + 0.35 ||
      x + radius > CASE_BOUNDS.interiorMaxX - 0.35 ||
      z - radius < CASE_BOUNDS.rearBackplaneZ + 0.25 ||
      z + radius > CASE_BOUNDS.interiorMaxZ - 0.45
    ) {
      return false;
    }

    // Check track swept corridor
    const trackClearance = this.resolveTrackClearance(options);
    if (trackClearance > 0) {
      const minTrackSq = (trackClearance + radius) * (trackClearance + radius);
      if (this.minSegmentSetDistSq(x, z, this.groundTrackSegments) < minTrackSq) {
        return false;
      }
    }

    // Check pedestrian walkways
    const walkwayClearance = options?.walkwayClearance ?? DEFAULT_WALKWAY_CLEARANCE;
    if (walkwayClearance > 0) {
      const minWalkSq = (walkwayClearance + radius) * (walkwayClearance + radius);
      if (this.minSegmentSetDistSq(x, z, this.walkwaySegments) < minWalkSq) {
        return false;
      }
      for (let i = 0; i < this.walkwayPoints.length; i++) {
        const wp = this.walkwayPoints[i];
        const dx = x - wp.x;
        const dz = z - wp.z;
        if (dx * dx + dz * dz < minWalkSq) {
          return false;
        }
      }
    }

    const ignored = options?.ignoreZoneIds?.length
      ? new Set(options.ignoreZoneIds)
      : null;

    // Check protected circles (switches, ground signals, crossings, capacitors, overlook)
    for (let i = 0; i < this.exclusionCircles.length; i++) {
      const c = this.exclusionCircles[i];
      if (ignored?.has(c.id)) continue;
      const req = c.radius + radius;
      const dx = x - c.x;
      const dz = z - c.z;
      if (dx * dx + dz * dz < req * req) {
        return false;
      }
    }

    // Check protected boxes (stations, hero ICs, control desk, cafe, tunnel, viaduct piers)
    const rSq = radius * radius;
    for (let i = 0; i < this.exclusionBoxes.length; i++) {
      const b = this.exclusionBoxes[i];
      if (ignored?.has(b.id)) continue;
      if (pointToBoxDistSq2D(x, z, b.minX, b.maxX, b.minZ, b.maxZ) <= rSq) {
        return false;
      }
    }

    return true;
  }

  /**
   * Checks whether an axis-aligned ground-deck rectangular footprint
   * [x - halfW, x + halfW] x [z - halfD, z + halfD] is strictly clear of all protected zones.
   */
  isFootprintClear(
    x: number,
    z: number,
    halfW: number,
    halfD: number,
    options?: ClearanceOptions
  ): boolean {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(z) ||
      !Number.isFinite(halfW) ||
      !Number.isFinite(halfD) ||
      halfW < 0 ||
      halfD < 0
    ) {
      return false;
    }

    const minX = x - halfW;
    const maxX = x + halfW;
    const minZ = z - halfD;
    const maxZ = z + halfD;

    if (
      minX < CASE_BOUNDS.interiorMinX + 0.35 ||
      maxX > CASE_BOUNDS.interiorMaxX - 0.35 ||
      minZ < CASE_BOUNDS.rearBackplaneZ + 0.25 ||
      maxZ > CASE_BOUNDS.interiorMaxZ - 0.45
    ) {
      return false;
    }

    // Exact segment-vs-AABB distance against ground/siding tracks
    const trackClearance = this.resolveTrackClearance(options);
    if (trackClearance > 0) {
      const reqSq = trackClearance * trackClearance;
      for (let i = 0; i < this.groundTrackSegments.length; i++) {
        const s = this.groundTrackSegments[i];
        if (segmentToBoxDistSq2D(s.ax, s.az, s.bx, s.bz, minX, maxX, minZ, maxZ) < reqSq) {
          return false;
        }
      }
    }

    // Exact segment-vs-AABB distance against PedestrianGraph walkways
    const walkwayClearance = options?.walkwayClearance ?? DEFAULT_WALKWAY_CLEARANCE;
    if (walkwayClearance > 0) {
      const reqSq = walkwayClearance * walkwayClearance;
      for (let i = 0; i < this.walkwaySegments.length; i++) {
        const s = this.walkwaySegments[i];
        if (segmentToBoxDistSq2D(s.ax, s.az, s.bx, s.bz, minX, maxX, minZ, maxZ) < reqSq) {
          return false;
        }
      }
      for (let i = 0; i < this.walkwayPoints.length; i++) {
        const wp = this.walkwayPoints[i];
        if (pointToBoxDistSq2D(wp.x, wp.z, minX, maxX, minZ, maxZ) < reqSq) {
          return false;
        }
      }
    }

    const ignored = options?.ignoreZoneIds?.length
      ? new Set(options.ignoreZoneIds)
      : null;

    // Circles vs AABB
    for (let i = 0; i < this.exclusionCircles.length; i++) {
      const c = this.exclusionCircles[i];
      if (ignored?.has(c.id)) continue;
      if (pointToBoxDistSq2D(c.x, c.z, minX, maxX, minZ, maxZ) < c.radius * c.radius) {
        return false;
      }
    }

    // AABB vs protected boxes
    for (let i = 0; i < this.exclusionBoxes.length; i++) {
      const b = this.exclusionBoxes[i];
      if (ignored?.has(b.id)) continue;
      if (minX <= b.maxX && maxX >= b.minX && minZ <= b.maxZ && maxZ >= b.minZ) {
        return false;
      }
    }

    return true;
  }

  /**
   * Verifies that vertical/elevated infrastructure at (x, y, z) with sphere radius `radius`
   * never collides with the ground train envelope (y in [0.0, 0.95]) or the elevated viaduct
   * train envelope (y in [1.45, 2.65]) or elevated viaduct signals.
   * Upper service balconies (y >= 2.7) and structures behind the backplane (z <= -5.6) are allowed.
   */
  isElevatedPointClear(x: number, y: number, z: number, radius = 0): boolean {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z) ||
      !Number.isFinite(radius) ||
      radius < 0
    ) {
      return false;
    }

    if (
      x - radius < CASE_BOUNDS.interiorMinX ||
      x + radius > CASE_BOUNDS.interiorMaxX ||
      y - radius < CASE_BOUNDS.interiorMinY ||
      y + radius > CASE_BOUNDS.interiorMaxY ||
      z - radius < CASE_BOUNDS.interiorMinZ ||
      z + radius > CASE_BOUNDS.interiorMaxZ
    ) {
      return false;
    }

    // Behind the vertical motherboard backplane (e.g. rear cable channels) does not obstruct trains
    if (z + radius <= CASE_BOUNDS.rearBackplaneZ) {
      return true;
    }

    const yMin = y - radius;
    const yMax = y + radius;
    const horizClearSq = (TRACK_SWEPT_HALF_WIDTH + radius) * (TRACK_SWEPT_HALF_WIDTH + radius);

    // Check ground train dynamic envelope: y in [0.0, 0.95]
    if (yMin < GROUND_TRAIN_ENVELOPE_MAX_Y && yMax > GROUND_TRAIN_ENVELOPE_MIN_Y) {
      if (this.minSegmentSetDistSq(x, z, this.groundTrackSegments) < horizClearSq) {
        return false;
      }
    }

    // Check elevated viaduct train dynamic envelope: y in [1.45, 2.65]
    if (yMin < ELEVATED_TRAIN_ENVELOPE_MAX_Y && yMax > ELEVATED_TRAIN_ENVELOPE_MIN_Y) {
      if (this.minSegmentSetDistSq(x, z, this.elevatedTrackSegments) < horizClearSq) {
        return false;
      }
    }

    // Check elevated signal masts
    for (let i = 0; i < this.elevatedSignalZones.length; i++) {
      const sig = this.elevatedSignalZones[i];
      if (yMin < sig.maxY && yMax > sig.minY) {
        const req = sig.radius + radius;
        const dx = x - sig.x;
        const dz = z - sig.z;
        if (dx * dx + dz * dz < req * req) {
          return false;
        }
      }
    }

    return true;
  }

  /**
   * Deterministically samples up to `count` cluster positions around (centerX, centerZ)
   * within +/- (spreadX, spreadZ), guaranteeing both mutual spacing >= minSpacing and
   * strict clearance from all tracks, walkways, and protected landmarks.
   */
  sampleClusterPositions(
    rng: SeededRandom,
    centerX: number,
    centerZ: number,
    spreadX: number,
    spreadZ: number,
    count: number,
    minSpacing: number,
    itemRadius: number,
    options?: ClearanceOptions
  ): Array<{ x: number; z: number }> {
    if (count <= 0) return [];

    const effectiveSpacing = Math.max(0, minSpacing, itemRadius * 2);
    const spacingSq = effectiveSpacing * effectiveSpacing;
    const results: Array<{ x: number; z: number }> = [];
    const maxAttempts = Math.max(count * 48, 480);

    for (let attempt = 0; attempt < maxAttempts && results.length < count; attempt++) {
      const x = centerX + rng.range(-spreadX, spreadX);
      const z = centerZ + rng.range(-spreadZ, spreadZ);

      if (!this.isDeckPointClear(x, z, itemRadius, options)) {
        continue;
      }

      let tooClose = false;
      for (let i = 0; i < results.length; i++) {
        const dx = x - results[i].x;
        const dz = z - results[i].z;
        if (dx * dx + dz * dz < spacingSq) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      results.push({ x, z });
    }

    return results;
  }

  getProtectedZonesSummary(): ProtectedZonesSummary {
    return {
      groundTrackEdgeCount: this.groundTrackEdgeCount,
      elevatedTrackEdgeCount: this.elevatedTrackEdgeCount,
      groundTrackSegmentCount: this.groundTrackSegments.length,
      elevatedTrackSegmentCount: this.elevatedTrackSegments.length,
      switchCount: SWITCHES.length,
      groundSignalCount: this.groundSignalCount,
      elevatedSignalCount: this.elevatedSignalCount,
      crossingCount: CROSSINGS.length,
      stationCount: STATIONS.length,
      landmarkZoneCount: this.landmarkZoneCount,
      pedestrianNodeCount: this.pedestrianNodeCount,
      pedestrianGroundEdgeCount: this.pedestrianGroundEdgeCount,
      exclusionBoxCount: this.exclusionBoxes.length,
      exclusionCircleCount: this.exclusionCircles.length,
      trackSweptHalfWidth: TRACK_SWEPT_HALF_WIDTH,
      defaultWalkwayClearance: DEFAULT_WALKWAY_CLEARANCE,
    };
  }

  private resolveTrackClearance(options?: ClearanceOptions): number {
    if (options?.trackClearance !== undefined) {
      return Math.max(0, options.trackClearance);
    }
    if (options?.allowNearTracks) {
      return TRACKSIDE_BALLAST_CLEARANCE;
    }
    return TRACK_SWEPT_HALF_WIDTH;
  }

  private minSegmentSetDistSq(x: number, z: number, segments: readonly Segment2D[]): number {
    let minSq = Infinity;
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const dSq = pointToSegmentDistSq2D(x, z, s.ax, s.az, s.bx, s.bz);
      if (dSq < minSq) {
        minSq = dSq;
      }
    }
    return minSq;
  }
}

/** Convenience constant for ground rolling-stock half-width clearance reference. */
export const TRAIN_CAR_HALF_WIDTH = WORLD_SCALE.TRAIN_CAR_WIDTH * 0.5;
