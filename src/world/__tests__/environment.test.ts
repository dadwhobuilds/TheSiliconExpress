import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { getQualitySettings, getScenarioConfig } from '@/core/Config';
import { CASE_BOUNDS, LANDMARKS } from '@/core/WorldLayout';
import { createEnvironmentalMaterials } from '@/materials/EnvironmentalMaterials';
import { MaterialLibrary } from '@/materials/MaterialLibrary';
import { RailwayVisuals } from '@/railway/RailwayVisuals';
import { TrackGeometryBuilder } from '@/railway/TrackGeometry';
import { TrainSimulation } from '@/railway/TrainSimulation';
import { CityBuilder } from '@/world/CityBuilder';
import { HardwareFactory } from '@/world/HardwareFactory';
import { Motherboard } from '@/world/Motherboard';
import { SpatialExclusionRegistry, TRACK_SWEPT_HALF_WIDTH } from '@/world/SpatialPlacement';
import { StationBuilder } from '@/world/StationBuilder';
import { buildArchedFacadeBay, GeometryCollector } from '@/world/StationModules';
import { WorldScene } from '@/world/WorldScene';

interface DrawStats {
  drawCalls: number;
  meshCount: number;
  instancedMeshCount: number;
  instanceTotal: number;
  triangles: number;
}

function measureDrawCalls(root: THREE.Object3D): DrawStats {
  let meshCount = 0;
  let instancedMeshCount = 0;
  let instanceTotal = 0;
  let triangles = 0;

  root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      instancedMeshCount++;
      instanceTotal += obj.count;
      const g = obj.geometry;
      const baseTris = g.index
        ? Math.floor(g.index.count / 3)
        : Math.floor((g.getAttribute('position')?.count ?? 0) / 3);
      triangles += baseTris * obj.count;
    } else if (obj instanceof THREE.Mesh) {
      meshCount++;
      const g = obj.geometry;
      const baseTris = g.index
        ? Math.floor(g.index.count / 3)
        : Math.floor((g.getAttribute('position')?.count ?? 0) / 3);
      triangles += baseTris;
    }
  });

  return {
    drawCalls: meshCount + instancedMeshCount,
    meshCount,
    instancedMeshCount,
    instanceTotal,
    triangles,
  };
}

describe('Phase 1D Environmental Integration & Budgets', () => {
  it('leaves a real arched opening in the masonry with the glazing behind it', () => {
    const materials = new MaterialLibrary();
    const env = createEnvironmentalMaterials(materials);
    const geometries: THREE.BufferGeometry[] = [];
    try {
      const facade = buildArchedFacadeBay({ width: 1.44, height: 1.8, depth: 0.28,
        windowWidth: 0.62, windowHeight: 1.04, windowSillY: 0.46,
      }, { base: materials, env }, new GeometryCollector(geometries));
      facade.updateMatrixWorld(true);
      const ray = new THREE.Raycaster(new THREE.Vector3(0.052, 0.72, 1), new THREE.Vector3(0, 0, -1));
      const [throughOpening] = ray.intersectObject(facade, true);
      ray.ray.origin.x = 0.47;
      const [throughWall] = ray.intersectObject(facade, true);
      expect((throughOpening.object as THREE.Mesh).material).toBe(env.windowGlass);
      expect((throughWall.object as THREE.Mesh).material).toBe(env.facadeMasonry);
      expect(throughOpening.distance - throughWall.distance).toBeGreaterThan(0.02);
    } finally {
      for (const geometry of geometries) geometry.dispose();
      env.dispose();
      materials.dispose();
    }
  });

  it('initializes, updates, toggles quality/glass, and disposes WorldScene & RailwayVisuals cleanly', () => {
    const scene = new THREE.Scene();
    const sim = new TrainSimulation();
    sim.init();
    const world = new WorldScene();
    const railway = new RailwayVisuals();

    world.init(scene);
    railway.init(scene, sim);

    expect(scene.children).toContain(world.group);
    expect(scene.children).toContain(railway.group);
    expect(world.getPickables().length).toBeGreaterThanOrEqual(12);
    expect(railway.getPickables().length).toBeGreaterThanOrEqual(15);

    const highQuality = getQualitySettings('high');
    const lowQuality = getQualitySettings('low');
    const scenario = getScenarioConfig('normal');

    expect(() => {
      world.setQuality(highQuality);
      railway.setQuality(highQuality);
      world.setGlassVisible(false);
      world.setGlassOpacity(0);
      world.update(0.016, 1.0, scenario);
      sim.update(0.016);
      railway.update(0.016, 1.0, sim.getSnapshot());

      world.setQuality(lowQuality);
      railway.setQuality(lowQuality);
      world.setGlassVisible(true);
      world.setGlassOpacity(1);
      world.update(0.016, 2.0, scenario);
    }).not.toThrow();

    // Verify shadows actually toggle off on low quality and back on in high quality
    let anyMeshCastShadow = false;
    world.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.castShadow) {
        anyMeshCastShadow = true;
      }
    });
    expect(anyMeshCastShadow).toBe(false);

    world.setQuality(highQuality);
    let anyHighShadow = false;
    world.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.castShadow) {
        anyHighShadow = true;
      }
    });
    expect(anyHighShadow).toBe(true);

    expect(() => {
      railway.dispose();
      world.dispose();
      // Idempotent second dispose
      railway.dispose();
      world.dispose();
      sim.dispose();
    }).not.toThrow();

    expect(scene.children).not.toContain(world.group);
    expect(scene.children).not.toContain(railway.group);
  });

  it('enforces strict draw-call budgets across Motherboard, StationBuilder, CityBuilder, HardwareFactory, and VerticalInfrastructure', () => {
    const materials = new MaterialLibrary();
    const envMaterials = createEnvironmentalMaterials(materials);

    const motherboard = new Motherboard(materials, envMaterials);
    const hardware = new HardwareFactory(materials, envMaterials);
    const stations = new StationBuilder(materials, envMaterials);
    const city = new CityBuilder(materials, envMaterials);
    const vertical = city.getVerticalInfrastructure();
    const trackNetwork = new TrackGeometryBuilder();

    const mbStats = measureDrawCalls(motherboard.group);
    const hwStats = measureDrawCalls(hardware.group);
    const stnStats = measureDrawCalls(stations.group);
    const cityStats = measureDrawCalls(city.group);
    const vertStats = measureDrawCalls(vertical.group);
    const trackStats = measureDrawCalls(trackNetwork.group);

    console.info('[Phase 1D Draw-Call & Triangle Audit]', {
      motherboard: mbStats,
      hardware: hwStats,
      stations: stnStats,
      city: cityStats,
      vertical: vertStats,
      trackNetwork: trackStats,
    });

    expect(mbStats.drawCalls).toBeLessThanOrEqual(35);
    expect(mbStats.triangles).toBeLessThanOrEqual(115_000);
    expect(hwStats.drawCalls).toBeLessThanOrEqual(65);
    expect(stnStats.drawCalls).toBeLessThanOrEqual(50);
    expect(vertStats.drawCalls).toBeLessThanOrEqual(10);
    expect(cityStats.drawCalls).toBeLessThanOrEqual(125);
    expect(trackStats.triangles).toBeLessThanOrEqual(135_000);

    // Ensure every major station subgroup is actually populated
    expect(stations.group.getObjectByName('SiliconCentralGrandStation')).toBeDefined();
    expect(stations.group.getObjectByName('CopperJunctionPlatform')).toBeDefined();
    expect(stations.group.getObjectByName('MemoryGardensStation')).toBeDefined();
    expect(stations.group.getObjectByName('ProcessorSquareStation')).toBeDefined();

    // Ensure CityBuilder key storytelling assemblies exist
    expect(city.group.getObjectByName('SiliconCentralStationCafe')).toBeDefined();
    expect(city.group.getObjectByName('MaintenanceControlConsole')).toBeDefined();
    expect(city.group.getObjectByName('MaintenanceHandTrolley')).toBeDefined();
    expect(city.group.getObjectByName('MaintenanceWorkshopAndDeliveryZone')).toBeDefined();
    expect(city.group.getObjectByName('PeripheralMicrochipTowers')).toBeDefined();
    expect(city.group.getObjectByName('VerticalInfrastructure')).toBeDefined();

    trackNetwork.dispose();
    city.dispose();
    stations.dispose();
    hardware.dispose();
    motherboard.dispose();
    envMaterials.dispose();
    materials.dispose();
  });

  it('verifies zero protected-zone violations for VerticalInfrastructure and CityBuilder props against SpatialExclusionRegistry', () => {
    const materials = new MaterialLibrary();
    const envMaterials = createEnvironmentalMaterials(materials);
    const registry = new SpatialExclusionRegistry();
    const city = new CityBuilder(materials, envMaterials);
    const vertical = city.getVerticalInfrastructure();

    // 1. VerticalInfrastructure internal clearance report must have zero blocked points
    const report = vertical.getClearanceReport();
    expect(report.checkedPoints).toBeGreaterThan(15);
    expect(report.blockedPoints).toEqual([]);
    expect(report.allClear).toBe(true);

    // 2. Every instanced street lamp in CityBuilder must stay inside the case and clear of all tracks
    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    let checkedLampInstances = 0;

    city.group.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        for (let i = 0; i < obj.count; i++) {
          obj.getMatrixAt(i, mat4);
          mat4.decompose(pos, quat, scl);
          checkedLampInstances++;

          expect(pos.x).toBeGreaterThanOrEqual(CASE_BOUNDS.interiorMinX);
          expect(pos.x).toBeLessThanOrEqual(CASE_BOUNDS.interiorMaxX);
          expect(pos.z).toBeGreaterThanOrEqual(CASE_BOUNDS.interiorMinZ);
          expect(pos.z).toBeLessThanOrEqual(CASE_BOUNDS.interiorMaxZ);

          if (pos.y < 0.95) {
            expect(
              registry.getGroundTrackDistance(pos.x, pos.z),
              `Instanced prop ${i} at (${pos.x.toFixed(2)}, ${pos.z.toFixed(2)}) infringes ground track`
            ).toBeGreaterThanOrEqual(0.36);
          } else {
            expect(
              registry.isElevatedPointClear(pos.x, pos.y, pos.z, 0.05),
              `Elevated prop ${i} at (${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)}) infringes SpatialExclusionRegistry elevated envelope`
            ).toBe(true);
          }
        }
      }
    });
    expect(checkedLampInstances).toBeGreaterThan(10);

    // 3. Verify CityBuilder prop groups & workshop anchors clear ground tracks and walkways
    const workshop = city.group.getObjectByName('MaintenanceWorkshopAndDeliveryZone');
    expect(workshop).toBeDefined();
    const workshopIgnore = {
      ignoreZoneIds: [
        'LANDMARK_MAINTENANCE_WORKSHOP_YARD',
        'LANDMARK_FREIGHT_DELIVERY_ZONE',
        'LANDMARK_MAINTENANCE_TROLLEY',
      ],
    };
    expect(registry.isFootprintClear(-3.72, 4.94, 0.34, 0.24, workshopIgnore)).toBe(true);
    expect(registry.isFootprintClear(-4.65, 4.94, 0.22, 0.18, workshopIgnore)).toBe(true);
    expect(registry.isFootprintClear(-2.36, 4.92, 0.56, 0.28, workshopIgnore)).toBe(true);

    // Control console & hand trolley stay clear of Loop A & Siding track swept corridors
    const [deskX, , deskZ] = LANDMARKS.controlDesk.position;
    expect(registry.getGroundTrackDistance(deskX, deskZ)).toBeGreaterThanOrEqual(0.45);
    expect(registry.getGroundTrackDistance(-3.45, 4.48)).toBeGreaterThanOrEqual(0.45);

    // Peripheral microchip towers stay strictly clear of ground & elevated train swept corridors
    const peripheralTowerCenters: ReadonlyArray<[number, number, number, number]> = [
      [-8.9, -4.65, 1.45, 1.25],
      [-3.2, -5.0, 1.55, 0.72],
      [-0.6, -5.02, 1.85, 0.68],
      [1.45, -5.02, 1.45, 0.68],
      [-9.15, -1.45, 1.05, 1.8],
      [9.05, 1.35, 1.15, 1.35],
      [-4.2, -2.6, 1.1, 0.9],
    ];
    for (const [tx, tz, tw, td] of peripheralTowerCenters) {
      const groundDist = registry.getGroundTrackDistance(tx, tz);
      const elevDist = registry.getElevatedTrackDistance(tx, tz);
      // Center plus half-extent should not intrude into train car body width (0.29u half-width + rail margin)
      expect(groundDist, `Tower (${tx}, ${tz}) ground clearance`).toBeGreaterThan(
        Math.min(tw, td) * 0.25
      );
      expect(elevDist, `Tower (${tx}, ${tz}) elevated clearance`).toBeGreaterThan(0.45);
      // Confirm no tower sits directly on a track centerline
      expect(groundDist).toBeGreaterThan(TRACK_SWEPT_HALF_WIDTH);
    }

    // 4. Verify Copper Junction platform stays east of diverging Loop B turnout envelope
    const stations = new StationBuilder(materials, envMaterials);
    const copperPlat = stations.group.getObjectByName('CopperJunctionPlatform');
    expect(copperPlat).toBeDefined();
    copperPlat!.updateMatrixWorld(true);
    const cpBox = new THREE.Box3().setFromObject(copperPlat!);
    expect(cpBox.min.x).toBeGreaterThanOrEqual(-1.35);

    stations.dispose();
    city.dispose();
    envMaterials.dispose();
    materials.dispose();
  });
});
