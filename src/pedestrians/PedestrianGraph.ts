import * as THREE from 'three';
import {
  CENTRAL_FORECOURT, CENTRAL_NORTH_RAMP, CROSSINGS, LANDMARKS, MEMORY_LOWER_PLATFORM, MEMORY_UPPER_PLATFORM,
  NORTH_VIADUCT_CATWALK, PROCESSOR_PLATFORM, SIGNATURE_OVERLOOK, TRACK_EDGES, VIADUCT_CATWALK_SURFACE,
} from '@/core/WorldLayout';
import { buildEdgeCurve, buildOverlookCurve, sampleOverlookPoint } from '@/railway/TrackGeometry';
import type { CrossingDefinition } from '@/types/contracts';
import { STAIR_BOTTOM_LANDING_Z, STAIR_TOP_LANDING_Z } from './StairMotion';

export type PedestrianZone =
  | 'crossing_hero'
  | 'crossing_plaza'
  | 'crossing_west'
  | 'foreground_south'
  | 'capacitor_overlook'
  | 'copper_junction'
  | 'cafe_plaza'
  | 'central_plaza'
  | 'central_south_platform'
  | 'central_north_platform'
  | 'west_promenade'
  | 'processor_square'
  | 'memory_gardens'
  | 'memory_gardens_upper'
  | 'upper_gallery';

export interface PedestrianNode {
  readonly id: string;
  readonly position: THREE.Vector3;
  readonly zone: PedestrianZone;
  readonly level: 'ground' | 'elevated';
  readonly isPlatform: boolean;
  readonly stationId?: string;
  readonly crossingId?: string;
  readonly crossingSide?: 1 | -1;
  readonly narrow?: boolean;
  readonly transitOnly?: boolean;
  readonly neighbors: string[];
}

export interface PedestrianEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly length: number;
  readonly crossingId?: string;
  readonly stairDirection?: 1 | -1;
}

function hasLateralClearance(node: PedestrianNode): boolean {
  return !node.narrow && !node.crossingId && node.zone !== 'foreground_south' && node.zone !== 'capacitor_overlook';
}

export function hasWalkwayLaneOffset(from: PedestrianNode, to: PedestrianNode): boolean {
  return hasLateralClearance(from) && hasLateralClearance(to);
}

export interface TrackIntersectionViolation {
  readonly pedestrianEdgeId: string;
  readonly trackEdgeId: string;
  readonly point: [number, number];
}

export interface ObstacleViolation {
  readonly pedestrianId: string;
  readonly obstacleName: string;
}

interface CircleObstacle {
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

interface BoxObstacle {
  readonly name: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * Connected waypoint network for all pedestrian movement across the PC diorama.
 * Strictly forbids non-crossing ground walkways from intersecting any rail track
 * or clipping foreground IC microchips, the control console, or station buildings.
 * Pedestrians cross tracks ONLY through CR-1, CR-2, and CR-3.
 */
export class PedestrianGraph {
  private readonly nodes = new Map<string, PedestrianNode>();
  private readonly edges = new Map<string, PedestrianEdge>();
  private readonly crossingApproaches = new Map<string, { plus: string; minus: string }>();

  constructor() {
    this.buildCanonicalNetwork();
  }

  private addNode(
    id: string,
    x: number,
    y: number,
    z: number,
    zone: PedestrianZone,
    options: {
      level?: 'ground' | 'elevated';
      isPlatform?: boolean;
      stationId?: string;
      crossingId?: string;
      crossingSide?: 1 | -1;
      narrow?: boolean;
      transitOnly?: boolean;
    } = {}
  ): void {
    this.nodes.set(id, {
      id,
      position: new THREE.Vector3(x, y, z),
      zone,
      level: options.level ?? (y > 1.0 ? 'elevated' : 'ground'),
      isPlatform: options.isPlatform ?? false,
      stationId: options.stationId,
      crossingId: options.crossingId,
      crossingSide: options.crossingSide,
      narrow: options.narrow,
      transitOnly: options.transitOnly,
      neighbors: [],
    });
  }

  private connect(fromId: string, toId: string, crossingId?: string, stairs = false): void {
    const a = this.nodes.get(fromId);
    const b = this.nodes.get(toId);
    if (!a || !b) {
      throw new Error(`PedestrianGraph.connect missing node: ${fromId} -> ${toId}`);
    }
    if (!a.neighbors.includes(toId)) a.neighbors.push(toId);
    if (!b.neighbors.includes(fromId)) b.neighbors.push(fromId);

    const length = a.position.distanceTo(b.position);
    const keyAB = `${fromId}->${toId}`;
    const keyBA = `${toId}->${fromId}`;
    this.edges.set(keyAB, { id: keyAB, from: fromId, to: toId, length, crossingId, stairDirection: stairs ? 1 : undefined });
    this.edges.set(keyBA, { id: keyBA, from: toId, to: fromId, length, crossingId, stairDirection: stairs ? -1 : undefined });
  }

  private getCrossingDef(id: string): CrossingDefinition {
    const def = CROSSINGS.find((c) => c.id === id);
    if (!def) {
      throw new Error(`Missing crossing definition: ${id}`);
    }
    return def;
  }

  private buildCanonicalNetwork(): void {
    const BARRIER_NODE_OFFSET = 0.68;

    // -----------------------------------------------------------------------
    // 1. Crossing Approach Nodes (CR-1, CR-2, CR-3) derived directly from WorldLayout
    // -----------------------------------------------------------------------
    const registerCrossingNodes = (
      crossingId: string,
      plusId: string,
      minusId: string,
      zone: PedestrianZone,
      plusY = 0.04,
      minusY = 0.04
    ) => {
      const def = this.getCrossingDef(crossingId);
      const n = new THREE.Vector3(...def.walkwayNormal).normalize();
      const c = new THREE.Vector3(...def.position);

      const pPlus = c.clone().addScaledVector(n, BARRIER_NODE_OFFSET);
      const pMinus = c.clone().addScaledVector(n, -BARRIER_NODE_OFFSET);
      if (crossingId === 'CR-2') {
        pMinus.addScaledVector(new THREE.Vector3(...def.trackTangent).normalize(), 0.18);
      }

      this.addNode(plusId, pPlus.x, plusY, pPlus.z, zone, {
        crossingId,
        crossingSide: 1,
      });
      this.addNode(minusId, pMinus.x, minusY, pMinus.z, zone, {
        crossingId,
        crossingSide: -1,
      });

      this.connect(plusId, minusId, crossingId);
      this.crossingApproaches.set(crossingId, { plus: plusId, minus: minusId });
    };

    registerCrossingNodes('CR-1', 'CR1_SOUTH', 'CR1_NORTH', 'crossing_hero', 0.06, 0.04);
    registerCrossingNodes('CR-2', 'CR2_EAST', 'CR2_WEST', 'crossing_plaza', 0.04, 0.04);
    registerCrossingNodes('CR-3', 'CR3_EAST', 'CR3_WEST', 'crossing_west', 0.04, 0.04);

    // -----------------------------------------------------------------------
    // 2. Foreground South Plaza & Sidewalk (strictly clear of IC microchip [-0.5, 4.72],
    //    control desk [-2.2, 3.62], hand trolley [-1.38, 3.44], and copper conduits!)
    // -----------------------------------------------------------------------
    this.addNode('FG_S_SW', 0.78, 0.06, 3.96, 'foreground_south');
    this.addNode('FG_S_MID', 1.32, 0.06, 3.96, 'foreground_south');
    this.addNode('FG_S_EAST', 2.35, 0.04, 3.62, 'foreground_south');
    this.addNode('FG_S_SE', 3.45, 0.04, 3.72, 'foreground_south');

    this.connect('CR1_SOUTH', 'FG_S_SW');
    this.connect('FG_S_SW', 'FG_S_MID');
    this.connect('FG_S_MID', 'CR1_SOUTH');
    this.connect('CR1_SOUTH', 'FG_S_EAST');
    this.connect('FG_S_EAST', 'FG_S_SE');
    this.connect('FG_S_SE', 'FG_S_MID');

    const overlook = SIGNATURE_OVERLOOK;
    const curve = buildOverlookCurve();
    const overlookNodes = ['OVERLOOK_WEST', 'OVERLOOK_MID', 'OVERLOOK_EAST'];
    overlookNodes.forEach((id, i) => {
      const fraction = THREE.MathUtils.lerp(overlook.startFraction, overlook.endFraction, 0.06 + i * 0.44);
      // Outer walkway lane sits ~0.22u radially behind the standing railing viewers (zero overlap)
      const point = sampleOverlookPoint(curve, fraction, overlook.innerOffset + overlook.width * 0.78, overlook.height);
      this.addNode(id, point.x, point.y, point.z, 'capacitor_overlook');
    });
    this.connect('FG_S_SE', 'OVERLOOK_WEST');
    this.connect('OVERLOOK_WEST', 'OVERLOOK_MID');
    this.connect('OVERLOOK_MID', 'OVERLOOK_EAST');

    // -----------------------------------------------------------------------
    // 3. Copper Junction Platform (aligned to LANDMARKS.copperJunctionPlatform [-0.58, 0, 2.22])
    // -----------------------------------------------------------------------
    const copper = LANDMARKS.copperJunctionPlatform;
    const copperEast = copper.center[0] + copper.length / 2;
    this.addNode('COPPER_RAMP_BOTTOM', copperEast + copper.rampRun, 0.04, copper.aisleZ, 'copper_junction', { narrow: true });
    this.addNode('COPPER_RAMP_TOP', copperEast, copper.height, copper.aisleZ, 'copper_junction', { narrow: true });
    this.addNode('COPPER_PLAT_E', -0.08, copper.height, copper.aisleZ, 'copper_junction', {
      isPlatform: true,
      stationId: 'STN_COPPER_JUNCTION',
      narrow: true,
    });
    this.addNode('COPPER_PLAT_C', -0.58, copper.height, copper.aisleZ, 'copper_junction', {
      isPlatform: true,
      stationId: 'STN_COPPER_JUNCTION',
      narrow: true,
    });
    this.addNode('COPPER_PLAT_W', -1.12, copper.height, copper.aisleZ, 'copper_junction', {
      isPlatform: true,
      stationId: 'STN_COPPER_JUNCTION',
      narrow: true,
    });

    this.connect('CR1_NORTH', 'COPPER_RAMP_BOTTOM');
    this.connect('COPPER_RAMP_BOTTOM', 'COPPER_RAMP_TOP');
    this.connect('COPPER_RAMP_TOP', 'COPPER_PLAT_E');
    this.connect('COPPER_PLAT_E', 'COPPER_PLAT_C');
    this.connect('COPPER_PLAT_C', 'COPPER_PLAT_W');

    // -----------------------------------------------------------------------
    // 4. East Plaza & Overlook (North of E_A_SOUTH_HERO, clear of East Pier [+2.76, 1.35])
    // -----------------------------------------------------------------------
    this.addNode('CAFE_WEST', 1.85, 0.04, 2.08, 'cafe_plaza');
    this.addNode('CAFE_EAST', 3.25, 0.04, 2.02, 'cafe_plaza');
    this.addNode('CAFE_PIER_E', 3.70, 0.04, 1.35, 'cafe_plaza', { narrow: true });
    this.addNode('CAFE_PIER_NE', 3.68, 0.04, 0.76, 'cafe_plaza', { narrow: true });
    this.addNode('CAFE_NORTH_E', 2.76, 0.05, 0.76, 'cafe_plaza', { narrow: true });
    this.addNode('CAFE_NORTH_INNER', 2.13, 0.05, 0.76, 'cafe_plaza', { narrow: true });
    this.addNode('CAFE_NORTH', 2.02, 0.05, 1.18, 'cafe_plaza', { narrow: true });

    this.connect('CR1_NORTH', 'CAFE_WEST');
    this.connect('CAFE_WEST', 'CAFE_EAST');
    this.connect('CAFE_EAST', 'CAFE_PIER_E');
    this.connect('CAFE_PIER_E', 'CAFE_PIER_NE');
    this.connect('CAFE_PIER_NE', 'CAFE_NORTH_E');
    this.connect('CAFE_NORTH_E', 'CAFE_NORTH_INNER');
    this.connect('CAFE_NORTH_INNER', 'CAFE_NORTH');
    this.connect('CAFE_NORTH', 'CAFE_WEST');

    // -----------------------------------------------------------------------
    // 5. Silicon Central Front Plaza, Grand Stairs & South Platform
    // -----------------------------------------------------------------------
    this.addNode('PLAZA_SE', CENTRAL_FORECOURT.flights[1].x, CENTRAL_FORECOURT.plazaHeight, 1.91, 'central_plaza', { narrow: true });
    this.addNode('PLAZA_CENTER', 0.0, CENTRAL_FORECOURT.plazaHeight, 1.91, 'central_plaza', { narrow: true });
    this.addNode('PLAZA_SW', -1.25, CENTRAL_FORECOURT.plazaHeight, 1.91, 'central_plaza', { narrow: true });
    for (const flight of CENTRAL_FORECOURT.flights) {
      const foot = `CENTRAL_STAIRS_${flight.side}`;
      const top = `CENTRAL_STAIRS_TOP_${flight.side}`;
      const approach = flight.side === 'E' ? 'PLAZA_SE' : 'CENTRAL_STAIRS_APPROACH_W';
      if (flight.side === 'W') {
        this.addNode(approach, flight.x, CENTRAL_FORECOURT.plazaHeight, 1.91, 'central_plaza', { narrow: true });
      }
      this.addNode(foot, flight.x, CENTRAL_FORECOURT.plazaHeight, STAIR_BOTTOM_LANDING_Z, 'central_plaza', { narrow: true, transitOnly: true });
      this.addNode(top, flight.x, CENTRAL_FORECOURT.terraceHeight, STAIR_TOP_LANDING_Z, 'central_south_platform', { narrow: true, transitOnly: true });
      this.connect(approach, foot);
      this.connect(foot, top, undefined, true);
    }

    // South terrace of Silicon Central (track E_B_CENTRAL_HALL is at z = -0.7, terrace top y = 0.44)
    this.addNode('CENTRAL_S_W', -1.18, 0.44, 0.12, 'central_south_platform', {
      isPlatform: true,
      stationId: 'STN_SILICON_CENTRAL',
    });
    this.addNode('CENTRAL_S_C', 0.0, 0.44, 0.12, 'central_south_platform', {
      isPlatform: true,
      stationId: 'STN_SILICON_CENTRAL',
    });
    this.addNode('CENTRAL_S_E', 1.39, 0.44, 0.12, 'central_south_platform', {
      isPlatform: true,
      stationId: 'STN_SILICON_CENTRAL',
    });

    this.connect('CR1_NORTH', 'PLAZA_SE');
    this.connect('PLAZA_SE', 'PLAZA_CENTER');
    this.connect('PLAZA_CENTER', 'CENTRAL_STAIRS_APPROACH_W');
    this.connect('CENTRAL_STAIRS_APPROACH_W', 'PLAZA_SW');
    this.connect('PLAZA_SW', 'CR2_EAST');

    this.connect('CENTRAL_STAIRS_TOP_W', 'CENTRAL_S_W');
    this.connect('CENTRAL_STAIRS_TOP_W', 'CENTRAL_S_C');
    this.connect('CENTRAL_STAIRS_TOP_E', 'CENTRAL_S_C');
    this.connect('CENTRAL_STAIRS_TOP_E', 'CENTRAL_S_E');
    this.connect('CENTRAL_S_W', 'CENTRAL_S_C');
    this.connect('CENTRAL_S_C', 'CENTRAL_S_E');

    // -----------------------------------------------------------------------
    // 6. West Promenade & Station Café Patio (routed cleanly around café walls & west pier!)
    // -----------------------------------------------------------------------
    this.addNode('WEST_PROM_NE', -2.5, 0.04, 0.76, 'west_promenade', { narrow: true });
    this.addNode('WEST_PROM_E', -3.86, 0.04, 0.77, 'west_promenade');
    this.addNode('WEST_PROM_C', -5.1, 0.04, 1.02, 'west_promenade');
    this.addNode('CAFE_PATIO_S', -3.86, 0.05, -0.52, 'west_promenade', { narrow: true });
    this.addNode('WEST_NORTH_LINK', -2.62, 0.05, -0.48, 'west_promenade');
    this.addNode('WEST_NORTH_PROM', -5.1, 0.05, -0.55, 'west_promenade');

    this.connect('CR2_WEST', 'WEST_PROM_NE');
    this.connect('WEST_PROM_NE', 'WEST_PROM_E');
    this.connect('WEST_PROM_E', 'WEST_PROM_C');
    this.connect('WEST_PROM_C', 'CR3_EAST');
    this.connect('WEST_PROM_E', 'CAFE_PATIO_S');
    this.connect('CAFE_PATIO_S', 'WEST_NORTH_LINK');
    this.connect('CAFE_PATIO_S', 'WEST_NORTH_PROM');
    this.connect('WEST_NORTH_PROM', 'WEST_PROM_C');

    // -----------------------------------------------------------------------
    // 7. Silicon Central North Platform & Concourse (y = 0.22 matching northPlat; colonnade at y = 0.04)
    // -----------------------------------------------------------------------
    this.addNode('CENTRAL_N_W', -1.5, 0.22, -1.42, 'central_north_platform', {
      isPlatform: true,
      stationId: 'STN_SILICON_CENTRAL',
    });
    this.addNode('CENTRAL_N_C', 0.0, 0.22, -1.42, 'central_north_platform', {
      isPlatform: true,
      stationId: 'STN_SILICON_CENTRAL',
    });
    this.addNode('CENTRAL_N_E', 1.6, 0.22, -1.42, 'central_north_platform', {
      isPlatform: true,
      stationId: 'STN_SILICON_CENTRAL',
    });
    const ramp = CENTRAL_NORTH_RAMP;
    this.addNode('CENTRAL_HALL_NW', ramp.lowX, ramp.lowY, ramp.z, 'central_north_platform', { narrow: true });
    this.addNode('CENTRAL_HALL_ENTRY', ramp.highX, ramp.highY, ramp.z, 'central_north_platform', { narrow: true });
    this.addNode('CENTRAL_HALL_AISLE', -1.86, 0.22, -2.37, 'central_north_platform', { narrow: true });
    this.addNode('CENTRAL_HALL_N', 0.0, 0.22, -2.35, 'central_north_platform');
    this.addNode('CENTRAL_HALL_NE', 1.60, 0.22, -2.23, 'central_north_platform', { narrow: true });

    this.connect('CENTRAL_N_W', 'CENTRAL_N_C');
    this.connect('CENTRAL_N_C', 'CENTRAL_N_E');
    this.connect('CENTRAL_N_E', 'CENTRAL_HALL_NE');
    this.connect('CENTRAL_HALL_NE', 'CENTRAL_HALL_N');
    this.connect('CENTRAL_HALL_NW', 'CENTRAL_HALL_ENTRY');
    this.connect('CENTRAL_HALL_ENTRY', 'CENTRAL_HALL_AISLE');
    this.connect('CENTRAL_HALL_AISLE', 'CENTRAL_N_W');
    this.connect('CENTRAL_HALL_AISLE', 'CENTRAL_HALL_N');
    this.connect('CENTRAL_N_C', 'CENTRAL_HALL_N');

    // Track-free & cafe-clear corridor linking West Promenade to Silicon Central North Hall
    this.connect('WEST_NORTH_LINK', 'CENTRAL_HALL_NW');

    // -----------------------------------------------------------------------
    // 8. Processor Square's loading deck and the lookout across CR-3.
    // -----------------------------------------------------------------------
    this.addNode('PROC_SW_OUTLOOK', -8.45, 0.04, 1.92, 'processor_square');
    const processor = PROCESSOR_PLATFORM;
    const processorSouthEdge = processor.z + processor.length / 2;
    this.addNode('PROC_RAMP_BOTTOM', processor.rampX, 0.04, processorSouthEdge + processor.rampRun, 'processor_square', { narrow: true });
    this.addNode('PROC_RAMP_TOP', processor.rampX, processor.height, processorSouthEdge, 'processor_square', { narrow: true });
    this.addNode('PROC_PLAT_S', processor.x, processor.height, 0.24, 'processor_square', {
      isPlatform: true,
      stationId: 'STN_PROCESSOR_SQUARE',
      narrow: true,
    });
    this.addNode('PROC_PLAT_C', processor.x, processor.height, -0.60, 'processor_square', {
      isPlatform: true,
      stationId: 'STN_PROCESSOR_SQUARE',
      narrow: true,
    });
    this.addNode('PROC_PLAT_N', processor.x, processor.height, -1.55, 'processor_square', {
      isPlatform: true,
      stationId: 'STN_PROCESSOR_SQUARE',
      narrow: true,
    });

    this.connect('PROC_SW_OUTLOOK', 'CR3_WEST');
    this.connect('CR3_EAST', 'PROC_RAMP_BOTTOM');
    this.connect('PROC_RAMP_BOTTOM', 'PROC_RAMP_TOP');
    this.connect('PROC_RAMP_TOP', 'PROC_PLAT_S');
    this.connect('PROC_PLAT_S', 'PROC_PLAT_C');
    this.connect('PROC_PLAT_C', 'PROC_PLAT_N');

    // -----------------------------------------------------------------------
    // 9. Memory Gardens lower deck, between the screens and clear of the benches.
    // -----------------------------------------------------------------------
    const lower = MEMORY_LOWER_PLATFORM;
    this.addNode('MEM_PLAT_W', 3.49, lower.height, lower.aisleZ, 'memory_gardens', {
      isPlatform: true,
      stationId: 'STN_MEMORY_GARDENS',
      narrow: true,
    });
    this.addNode('MEM_PLAT_C', lower.x, lower.height, lower.aisleZ, 'memory_gardens', {
      isPlatform: true,
      stationId: 'STN_MEMORY_GARDENS',
      narrow: true,
    });
    this.addNode('MEM_PLAT_E', 4.91, lower.height, lower.aisleZ, 'memory_gardens', {
      isPlatform: true,
      stationId: 'STN_MEMORY_GARDENS',
      narrow: true,
    });

    this.connect('MEM_PLAT_W', 'MEM_PLAT_C');
    this.connect('MEM_PLAT_C', 'MEM_PLAT_E');

    // -----------------------------------------------------------------------
    // 10. Elevated Express Platform & Upper Station Gallery (y = 1.55+)
    // -----------------------------------------------------------------------
    const upperY = MEMORY_UPPER_PLATFORM.baseY + MEMORY_UPPER_PLATFORM.deckHeight;
    const upperZ = MEMORY_UPPER_PLATFORM.aisleZ;
    this.addNode('MEM_UP_W', 2.8, upperY, upperZ, 'memory_gardens_upper', {
      level: 'elevated',
      isPlatform: true,
      stationId: 'STN_MEMORY_GARDENS_UPPER',
      narrow: true,
    });
    this.addNode('MEM_UP_C', 4.2, upperY, upperZ, 'memory_gardens_upper', {
      level: 'elevated',
      isPlatform: true,
      stationId: 'STN_MEMORY_GARDENS_UPPER',
      narrow: true,
    });
    this.addNode('MEM_UP_E', 5.6, upperY, upperZ, 'memory_gardens_upper', {
      level: 'elevated',
      isPlatform: true,
      stationId: 'STN_MEMORY_GARDENS_UPPER',
      narrow: true,
    });
    this.connect('MEM_UP_W', 'MEM_UP_C');
    this.connect('MEM_UP_C', 'MEM_UP_E');

    const catwalk = NORTH_VIADUCT_CATWALK;
    const catwalkCurve = buildEdgeCurve(TRACK_EDGES.find(edge => edge.id === catwalk.edgeId)!);
    for (const [id, span] of [['UPPER_WALK_W', 0.15], ['UPPER_WALK_C', 0.50], ['UPPER_WALK_E', 0.85]] as const) {
      const fraction = THREE.MathUtils.lerp(catwalk.startFrac, catwalk.endFrac, span);
      const right = catwalkCurve.getTangentAt(fraction).cross(THREE.Object3D.DEFAULT_UP).normalize();
      const point = catwalkCurve.getPointAt(fraction).addScaledVector(right, catwalk.side * VIADUCT_CATWALK_SURFACE.lateralOffset);
      this.addNode(id, point.x, point.y + VIADUCT_CATWALK_SURFACE.heightOffset, point.z, 'upper_gallery', { narrow: true });
    }
    this.connect('UPPER_WALK_W', 'UPPER_WALK_C');
    this.connect('UPPER_WALK_C', 'UPPER_WALK_E');
  }

  getNode(id: string): PedestrianNode | undefined {
    return this.nodes.get(id);
  }

  getAllNodes(): PedestrianNode[] {
    return Array.from(this.nodes.values());
  }

  getAllEdges(): PedestrianEdge[] {
    return Array.from(this.edges.values());
  }

  getEdge(fromId: string, toId: string): PedestrianEdge | undefined {
    return this.edges.get(`${fromId}->${toId}`);
  }

  getNodesByZone(zone: PedestrianZone): PedestrianNode[] {
    const out: PedestrianNode[] = [];
    for (const node of this.nodes.values()) {
      if (node.zone === zone && !node.transitOnly) out.push(node);
    }
    return out;
  }

  getStationPlatformNodes(stationId: string): PedestrianNode[] {
    const out: PedestrianNode[] = [];
    for (const node of this.nodes.values()) {
      if (node.isPlatform && node.stationId === stationId) {
        out.push(node);
      }
    }
    return out;
  }

  getCrossingApproachNodeIds(crossingId: string): { plus: string; minus: string } | undefined {
    return this.crossingApproaches.get(crossingId);
  }

  /**
   * Finds shortest node path from startId to goalId using A* search.
   */
  findPath(startId: string, goalId: string): string[] {
    if (startId === goalId) return [startId];
    const start = this.nodes.get(startId);
    const goal = this.nodes.get(goalId);
    if (!start || !goal) return [];

    const openSet = new Set<string>([startId]);
    const cameFrom = new Map<string, string>();
    const gScore = new Map<string, number>([[startId, 0]]);
    const fScore = new Map<string, number>([
      [startId, start.position.distanceTo(goal.position)],
    ]);

    while (openSet.size > 0) {
      let current = '';
      let lowestF = Infinity;
      for (const id of openSet) {
        const f = fScore.get(id) ?? Infinity;
        if (f < lowestF) {
          lowestF = f;
          current = id;
        }
      }

      if (current === goalId) {
        const path: string[] = [current];
        let step = cameFrom.get(current);
        while (step) {
          path.push(step);
          step = cameFrom.get(step);
        }
        path.reverse();
        return path;
      }

      openSet.delete(current);
      const currNode = this.nodes.get(current);
      if (!currNode) continue;

      const currG = gScore.get(current) ?? Infinity;
      for (const neighborId of currNode.neighbors) {
        const edge = this.getEdge(current, neighborId);
        const neighborNode = this.nodes.get(neighborId);
        if (!edge || !neighborNode) continue;

        const tentativeG = currG + edge.length;
        if (tentativeG < (gScore.get(neighborId) ?? Infinity)) {
          cameFrom.set(neighborId, current);
          gScore.set(neighborId, tentativeG);
          fScore.set(neighborId, tentativeG + neighborNode.position.distanceTo(goal.position));
          openSet.add(neighborId);
        }
      }
    }

    return [];
  }

  /**
   * Geometric invariant check: verifies that NO non-crossing ground walkway edge
   * intersects any ground/siding rail track segment.
   */
  findUnauthorizedTrackIntersections(): TrackIntersectionViolation[] {
    const violations: TrackIntersectionViolation[] = [];
    const seenUndirected = new Set<string>();
    const groundTracks = TRACK_EDGES.filter((e) => e.level !== 'elevated');

    for (const edge of this.edges.values()) {
      if (edge.crossingId) continue;

      const canonicalKey =
        edge.from < edge.to ? `${edge.from}|${edge.to}` : `${edge.to}|${edge.from}`;
      if (seenUndirected.has(canonicalKey)) continue;
      seenUndirected.add(canonicalKey);

      const nA = this.nodes.get(edge.from);
      const nB = this.nodes.get(edge.to);
      if (!nA || !nB || nA.level !== 'ground' || nB.level !== 'ground') continue;

      const ax = nA.position.x;
      const az = nA.position.z;
      const bx = nB.position.x;
      const bz = nB.position.z;

      for (const track of groundTracks) {
        const pts = track.waypoints;
        for (let i = 0; i < pts.length - 1; i++) {
          const hit = segmentIntersect2D(
            ax,
            az,
            bx,
            bz,
            pts[i][0],
            pts[i][2],
            pts[i + 1][0],
            pts[i + 1][2]
          );
          if (hit) {
            violations.push({
              pedestrianEdgeId: canonicalKey,
              trackEdgeId: track.id,
              point: hit,
            });
          }
        }
      }
    }

    return violations;
  }

  /**
   * Checks the ground route corridors, including their lateral walking lanes,
   * against the foreground hardware, stair structure and station approaches.
   */
  findObstacleViolations(): ObstacleViolation[] {
    const violations: ObstacleViolation[] = [];
    const leftChip = LANDMARKS.foregroundLeftChip;
    const desk = LANDMARKS.controlDesk.position;

    const circleObstacles: CircleObstacle[] = [
      { name: 'foreground_ic_chip', x: -0.5, z: 4.72, radius: 1.15 },
      { name: 'control_desk_landmark', x: desk[0], z: desk[2], radius: 0.65 },
      { name: 'control_desk_shifted', x: -2.2, z: 3.62, radius: 0.65 },
    ];
    const stairsBack = CENTRAL_FORECOURT.topZ;
    const stairsFront = stairsBack + CENTRAL_FORECOURT.run;
    for (const flight of CENTRAL_FORECOURT.flights) {
      for (const side of [-1, 1]) circleObstacles.push({
        name: `central_stair_newel_${flight.side}`, x: flight.x + side * (flight.width / 2 + 0.036),
        z: stairsFront + 0.04, radius: 0.12,
      });
    }

    const boxObstacles: BoxObstacle[] = [
      {
        name: 'foreground_left_chip',
        minX: leftChip.center[0] - leftChip.size[0] / 2,
        maxX: leftChip.center[0] + leftChip.size[0] / 2,
        minZ: leftChip.center[2] - leftChip.size[2] / 2,
        maxZ: leftChip.center[2] + leftChip.size[2] / 2,
      },
      {
        name: 'station_cafe_building',
        minX: -3.55 - 0.63,
        maxX: -3.55 + 0.63,
        minZ: -1.67 - 0.46,
        maxZ: -1.67 + 0.46,
      },
    ];
    for (const side of [-1, 1]) {
      const x = side * 2.76;
      boxObstacles.push({ name: 'viaduct_footing', minX: x - 0.26, maxX: x + 0.26, minZ: 0.88, maxZ: 1.82 });
      boxObstacles.push({ name: 'central_front_tower', minX: side > 0 ? 2.17 : -3.55,
        maxX: side > 0 ? 3.55 : -2.17, minZ: -0.17, maxZ: 0.65 });
    }

    const checkPoint = (id: string, x: number, z: number) => {
      for (const c of circleObstacles) {
        if (Math.hypot(x - c.x, z - c.z) < c.radius) {
          violations.push({ pedestrianId: id, obstacleName: c.name });
        }
      }
      for (const b of boxObstacles) {
        if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
          violations.push({ pedestrianId: id, obstacleName: b.name });
        }
      }
    };

    const seenEdges = new Set<string>();
    for (const edge of this.edges.values()) {
      const key = edge.from < edge.to ? `${edge.from}|${edge.to}` : `${edge.to}|${edge.from}`;
      if (seenEdges.has(key)) continue;
      seenEdges.add(key);

      const nA = this.nodes.get(edge.from);
      const nB = this.nodes.get(edge.to);
      if (!nA || !nB || nA.level !== 'ground' || nB.level !== 'ground' || edge.stairDirection) continue;

      const dx = nB.position.x - nA.position.x;
      const dz = nB.position.z - nA.position.z;
      const lane = hasWalkwayLaneOffset(nA, nB) ? 0.09 / (Math.hypot(dx, dz) || 1) : 0;
      for (let s = 0; s <= 20; s++) {
        const t = s / 20;
        const x = nA.position.x + dx * t;
        const z = nA.position.z + dz * t;
        const offsets = lane ? [0, -lane * Math.sin(t * Math.PI), lane * Math.sin(t * Math.PI)] : [0];
        for (const offset of offsets) {
          const walkX = x - dz * offset;
          const walkZ = z + dx * offset;
          checkPoint(key, walkX, walkZ);
          if (walkZ > stairsBack + 0.03 && walkZ < stairsFront + 0.024) {
            for (const flight of CENTRAL_FORECOURT.flights) {
              if (Math.abs(walkX - flight.x) < flight.width / 2 + 0.10) {
                violations.push({ pedestrianId: key, obstacleName: `central_stair_${flight.side}` });
              }
            }
          }
        }
      }
    }

    return violations;
  }
}

function segmentIntersect2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): [number, number] | null {
  const rX = bx - ax;
  const rZ = bz - az;
  const sX = dx - cx;
  const sZ = dz - cz;

  const denom = rX * sZ - rZ * sX;
  if (Math.abs(denom) < 1e-8) return null;

  const qpX = cx - ax;
  const qpZ = cz - az;
  const t = (qpX * sZ - qpZ * sX) / denom;
  const u = (qpX * rZ - qpZ * rX) / denom;

  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return [ax + t * rX, az + t * rZ];
  }
  return null;
}
