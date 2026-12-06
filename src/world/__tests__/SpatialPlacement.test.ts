import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SeededRandom } from '@/core/SeededRandom';
import {
  CASE_BOUNDS,
  CROSSINGS,
  LANDMARKS,
  MEMORY_LOWER_PLATFORM,
  MEMORY_UPPER_PLATFORM,
  PROCESSOR_PLATFORM,
  SIGNALS,
  STATIONS,
  SWITCHES,
  TRACK_EDGES,
} from '@/core/WorldLayout';
import { createEnvironmentalMaterials } from '@/materials/EnvironmentalMaterials';
import { BARRIER_LINE_OFFSET } from '@/pedestrians/CrossingController';
import { PedestrianGraph } from '@/pedestrians/PedestrianGraph';
import {
  DEFAULT_WALKWAY_CLEARANCE,
  SpatialExclusionRegistry,
  TRACK_SWEPT_HALF_WIDTH,
} from '../SpatialPlacement';

describe('SpatialExclusionRegistry', () => {
  const graph = new PedestrianGraph();
  const registry = new SpatialExclusionRegistry(graph);

  it('reports complete summary counts matching canonical WorldLayout and PedestrianGraph', () => {
    const summary = registry.getProtectedZonesSummary();
    const expectedGroundEdges = TRACK_EDGES.filter((e) => e.level !== 'elevated').length;
    const expectedElevatedEdges = TRACK_EDGES.filter((e) => e.level === 'elevated').length;

    expect(summary.groundTrackEdgeCount).toBe(expectedGroundEdges);
    expect(summary.elevatedTrackEdgeCount).toBe(expectedElevatedEdges);
    expect(summary.switchCount).toBe(SWITCHES.length);
    expect(summary.crossingCount).toBe(CROSSINGS.length);
    expect(summary.stationCount).toBe(STATIONS.length);
    expect(summary.groundSignalCount + summary.elevatedSignalCount).toBe(SIGNALS.length);
    expect(summary.pedestrianNodeCount).toBeGreaterThan(20);
    expect(summary.pedestrianGroundEdgeCount).toBeGreaterThan(20);
    expect(summary.trackSweptHalfWidth).toBe(TRACK_SWEPT_HALF_WIDTH);
    expect(summary.defaultWalkwayClearance).toBe(DEFAULT_WALKWAY_CLEARANCE);
  });

  it('strictly protects all ground/siding track swept corridors, switches, signals, and crossings', () => {
    // Ground & siding curve midpoints must be rejected within TRACK_SWEPT_HALF_WIDTH (0.52u)
    for (const edge of TRACK_EDGES) {
      if (edge.level === 'elevated') continue;
      const pts = edge.waypoints.map(([x, y, z]) => new THREE.Vector3(x, y, z));
      const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
      for (const frac of [0.25, 0.5, 0.75]) {
        const pt = curve.getPointAt(frac);
        expect(registry.getGroundTrackDistance(pt.x, pt.z)).toBeLessThan(0.05);
        expect(registry.isDeckPointClear(pt.x, pt.z, 0.05)).toBe(false);
        expect(registry.isFootprintClear(pt.x, pt.z, 0.12, 0.12)).toBe(false);
      }
    }

    // Switches (radius 0.85)
    for (const sw of SWITCHES) {
      expect(registry.isDeckPointClear(sw.position[0], sw.position[2], 0.05)).toBe(false);
      expect(registry.isDeckPointClear(sw.position[0] + 0.5, sw.position[2], 0.05)).toBe(false);
    }

    // Ground signals (radius 0.42)
    for (const sig of SIGNALS) {
      if (sig.position[1] >= 0.5) continue;
      expect(registry.isDeckPointClear(sig.position[0], sig.position[2], 0.05)).toBe(false);
      expect(registry.isDeckPointClear(sig.position[0] + 0.25, sig.position[2], 0.05)).toBe(false);
    }

    // Crossings (radius 1.20)
    for (const cr of CROSSINGS) {
      expect(registry.isDeckPointClear(cr.position[0], cr.position[2], 0.05)).toBe(false);
      expect(registry.isDeckPointClear(cr.position[0], cr.position[2] + 0.85, 0.05)).toBe(false);
    }
  });

  it('strictly protects all stations, landmarks, and PedestrianGraph walkways', () => {
    // Stations & key landmarks
    const protectedPoints: Array<[string, number, number]> = [
      ['Silicon Central', 0.0, -0.7],
      ['Copper Junction', LANDMARKS.copperJunctionPlatform.center[0], LANDMARKS.copperJunctionPlatform.center[2]],
      ['Memory Gardens', LANDMARKS.memoryGardensStation.center[0], LANDMARKS.memoryGardensStation.center[2]],
      ['Processor Square', LANDMARKS.processorSquareStation.center[0], LANDMARKS.processorSquareStation.center[2]],
      ['Foreground Left Chip', LANDMARKS.foregroundLeftChip.center[0], LANDMARKS.foregroundLeftChip.center[2]],
      ['Front Center Chip', -0.5, 4.72],
      ['Timing Buffer U34', 5.58, 3.96],
      ['Control Desk', LANDMARKS.controlDesk.position[0], LANDMARKS.controlDesk.position[2]],
      ['East Tunnel Portal', LANDMARKS.eastTunnelPortal.center[0], LANDMARKS.eastTunnelPortal.center[2]],
      ['Station Cafe', -3.55, -1.55],
      ['Grand Arch West Pier', -2.76, 1.35],
      ['Grand Arch East Pier', 2.76, 1.35],
      ['Maintenance Workshop Yard', -3.72, 4.88],
      ['Freight Delivery Zone', -2.36, 4.92],
      ['Maintenance Hand Trolley', -3.45, 4.48],
      ['Capacitor Bank 0', LANDMARKS.foregroundRightCapacitors[0].position[0], LANDMARKS.foregroundRightCapacitors[0].position[2]],
    ];

    for (const [label, x, z] of protectedPoints) {
      expect(registry.isDeckPointClear(x, z, 0.05), `${label} should be protected`).toBe(false);
      expect(registry.isFootprintClear(x, z, 0.1, 0.1), `${label} footprint should be protected`).toBe(false);
    }

    // Grand Central Arch pier circles (radius 0.52) protect edges around both piers
    expect(registry.isDeckPointClear(-2.76, 1.35 + 0.45, 0.02)).toBe(false);
    expect(registry.isDeckPointClear(2.76, 1.35 + 0.45, 0.02)).toBe(false);

    // Every ground PedestrianGraph node and edge midpoint must be rejected with >= 0.28u margin
    for (const node of graph.getAllNodes()) {
      if (node.level !== 'ground') continue;
      expect(registry.isDeckPointClear(node.position.x, node.position.z, 0.02)).toBe(false);
    }
    for (const edge of graph.getAllEdges()) {
      const a = graph.getNode(edge.from);
      const b = graph.getNode(edge.to);
      if (!a || !b || a.level !== 'ground' || b.level !== 'ground') continue;
      const mx = (a.position.x + b.position.x) * 0.5;
      const mz = (a.position.z + b.position.z) * 0.5;
      expect(registry.isDeckPointClear(mx, mz, 0.02)).toBe(false);
      expect(registry.getWalkwayDistance(mx, mz)).toBeLessThan(0.05);
    }
  });

  it('prevents large footprints from straddling thin tracks or walkways', () => {
    // E_A_NORTH_MAIN passes through z = -3.6 at x = 0; a box centered at z = -3.6 must be blocked
    expect(registry.isFootprintClear(0.0, -3.6, 0.4, 0.4)).toBe(false);
    // And a wide footprint spanning across WEST_PROM_C (z ~ 1.0) must be blocked
    expect(registry.isFootprintClear(-4.3, 1.0, 0.6, 0.5)).toBe(false);
    // Clear open deck pocket north of E_A_NORTH_MAIN (away from tracks/chips/walkways)
    expect(registry.isDeckPointClear(-0.5, -4.75, 0.15)).toBe(true);
    expect(registry.isFootprintClear(-0.5, -4.75, 0.15, 0.15)).toBe(true);
  });

  it('supports deterministic sampleClusterPositions with zero overlap against tracks, crossings, or walkways', () => {
    const rngA = new SeededRandom(4242);
    const rngB = new SeededRandom(4242);

    const clusterA = registry.sampleClusterPositions(rngA, -0.5, -4.75, 1.8, 0.35, 8, 0.3, 0.1);
    const clusterB = registry.sampleClusterPositions(rngB, -0.5, -4.75, 1.8, 0.35, 8, 0.3, 0.1);

    expect(clusterA.length).toBeGreaterThanOrEqual(4);
    expect(clusterA).toEqual(clusterB);

    for (let i = 0; i < clusterA.length; i++) {
      const p = clusterA[i];
      expect(registry.getGroundTrackDistance(p.x, p.z)).toBeGreaterThanOrEqual(
        TRACK_SWEPT_HALF_WIDTH + 0.1 - 1e-6
      );
      expect(registry.getWalkwayDistance(p.x, p.z)).toBeGreaterThanOrEqual(
        DEFAULT_WALKWAY_CLEARANCE + 0.1 - 1e-6
      );
      expect(registry.isDeckPointClear(p.x, p.z, 0.1)).toBe(true);

      for (const cr of CROSSINGS) {
        expect(Math.hypot(p.x - cr.position[0], p.z - cr.position[2])).toBeGreaterThanOrEqual(1.2);
      }

      for (let j = i + 1; j < clusterA.length; j++) {
        const q = clusterA[j];
        expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThanOrEqual(0.3 - 1e-6);
      }
    }

    // Sampling centered directly on Hero Crossing CR-1 returns only safe positions outside CR-1 & tracks
    const crCluster = registry.sampleClusterPositions(
      new SeededRandom(99),
      CROSSINGS[0].position[0],
      CROSSINGS[0].position[2],
      0.8,
      0.8,
      10,
      0.25,
      0.1
    );
    expect(crCluster).toEqual([]);
  });

  it('rejects obstacles inside ground or elevated train envelopes while allowing upper balconies and behind-backplane zones', () => {
    // Inside ground train envelope on E_A_SOUTH_HERO (z = 2.8, y in [0, 0.95])
    expect(registry.isElevatedPointClear(0.8, 0.45, 2.8, 0.1)).toBe(false);
    expect(registry.isElevatedPointClear(0.8, 0.9, 2.8, 0.08)).toBe(false);

    // Inside elevated viaduct train envelope on E_C_GRAND_ARCH (z = 1.35, y in [1.45, 2.65])
    expect(registry.isElevatedPointClear(0.0, 1.55, 1.35, 0.1)).toBe(false);
    expect(registry.isElevatedPointClear(0.0, 2.2, 1.35, 0.12)).toBe(false);
    expect(registry.isElevatedPointClear(0.0, 2.55, 1.35, 0.15)).toBe(false);

    // Inside elevated North Deck envelope (E_C_NORTH_DECK, z ~ -4.25, y = 1.9)
    expect(registry.isElevatedPointClear(0.0, 1.9, -4.25, 0.1)).toBe(false);

    // Clear mid-height gap between ground train top (0.95) and viaduct envelope (1.45)
    expect(registry.isElevatedPointClear(0.0, 1.2, 2.8, 0.1)).toBe(true);

    // Clear upper service balconies (y >= 2.7) even above the viaduct
    expect(registry.isElevatedPointClear(0.0, 2.75, 1.35, 0.05)).toBe(true);
    expect(registry.isElevatedPointClear(0.0, 4.2, -4.25, 0.2)).toBe(true);

    // Clear structures mounted behind the rear motherboard backplane (z <= -5.6)
    expect(registry.isElevatedPointClear(0.0, 1.9, CASE_BOUNDS.rearBackplaneZ - 0.15, 0.1)).toBe(true);
  });

  it('keeps PedestrianGraph station heights aligned and walkways clear of GrandCentralArch piers & CR-1 barriers', () => {
    for (const id of ['CENTRAL_N_W', 'CENTRAL_N_C', 'CENTRAL_N_E', 'CENTRAL_HALL_N', 'CENTRAL_HALL_NE']) {
      expect(graph.getNode(id)?.position.y).toBeCloseTo(0.22, 5);
    }

    for (const id of ['CENTRAL_S_W', 'CENTRAL_S_C', 'CENTRAL_S_E']) {
      expect(graph.getNode(id)?.position.y).toBeCloseTo(0.44, 5);
    }

    expect(graph.getNode('CENTRAL_HALL_NW')?.position.y).toBeCloseTo(0.04, 5);
    for (const [station, expectedHeight] of [
      ['STN_PROCESSOR_SQUARE', PROCESSOR_PLATFORM.height],
      ['STN_MEMORY_GARDENS', MEMORY_LOWER_PLATFORM.height],
      ['STN_MEMORY_GARDENS_UPPER', MEMORY_UPPER_PLATFORM.baseY + MEMORY_UPPER_PLATFORM.deckHeight],
    ] as const) {
      const platform = graph.getStationPlatformNodes(station);
      expect(platform).toHaveLength(3);
      expect(platform.every(node => Math.abs(node.position.y - expectedHeight) < 1e-6)).toBe(true);
    }

    expect(BARRIER_LINE_OFFSET).toBeGreaterThanOrEqual(0.74);

    // Verify zero ground PedestrianGraph nodes or edges intersect GrandCentralArch footings [+-2.76, 1.35]
    for (const edge of graph.getAllEdges()) {
      const a = graph.getNode(edge.from);
      const b = graph.getNode(edge.to);
      if (!a || !b || a.level !== 'ground' || b.level !== 'ground') continue;
      for (let s = 0; s <= 10; s++) {
        const t = s / 10;
        const x = a.position.x + (b.position.x - a.position.x) * t;
        const z = a.position.z + (b.position.z - a.position.z) * t;
        for (const px of [-2.76, 2.76]) {
          const insideFooting = Math.abs(x - px) < 0.22 && Math.abs(z - 1.35) < 0.43;
          expect(insideFooting, `Edge ${edge.id} clips pier [${px}, 1.35] at (${x}, ${z})`).toBe(false);
        }
      }
    }
  });
});

describe('EnvironmentalMaterials', () => {
  it('creates the environmental PBR materials safely in headless mode and disposes cleanly', () => {
    const envMats = createEnvironmentalMaterials();

    const materials = [
      envMats.structuralSteel,
      envMats.darkIronCast,
      envMats.satinBrassAccent,
      envMats.weatheredBronze,
      envMats.oxidizedCopperPipe,
      envMats.architecturalStone,
      envMats.facadeMasonry,
      envMats.windowGlass,
      envMats.unlitWindowGlass,
      envMats.ceramicTan,
      envMats.resistorBody,
      envMats.ferriteCore,
      envMats.epoxyPackage,
      envMats.tinnedSolder,
      envMats.safetyStripeYellow,
      envMats.gratedCatwalk,
      envMats.icBuildingFacade,
    ];

    for (const mat of materials) {
      expect(mat).toBeInstanceOf(THREE.MeshStandardMaterial);
    }

    expect(envMats.gratedCatwalk.alphaTest).toBeCloseTo(0.4, 5);
    expect(envMats.gratedCatwalk.side).toBe(THREE.DoubleSide);
    expect(envMats.darkIronCast.bumpMap?.colorSpace).toBe(THREE.NoColorSpace);
    expect(envMats.epoxyPackage.roughnessMap?.colorSpace).toBe(THREE.NoColorSpace);

    expect(() => envMats.dispose()).not.toThrow();
  });
});
