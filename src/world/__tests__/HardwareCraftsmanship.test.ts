import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createEnvironmentalMaterials } from '@/materials/EnvironmentalMaterials';
import { MaterialLibrary } from '@/materials/MaterialLibrary';
import type { ScenarioConfig } from '@/types/contracts';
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
  type ComponentLod,
} from '../ElectronicComponents';
import { HardwareFactory } from '../HardwareFactory';
import { Motherboard } from '../Motherboard';
import { SpatialExclusionRegistry } from '../SpatialPlacement';

const SAMPLE_SCENARIO: ScenarioConfig = {
  id: 'rush_hour',
  label: 'Rush Hour',
  description: 'Test scenario',
  trainSpeedMultiplier: 1.0,
  dwellMultiplier: 1.0,
  crowdDensity: 1.0,
  fanRpmMultiplier: 1.0,
  deskLampIntensity: 1.0,
  interiorLightMultiplier: 1.0,
  ramPulseSpeed: 1.0,
  cpuHeatIntensity: 0.65,
  ambientTint: '#1f242c',
};

function countMeshesAndInstances(root: THREE.Object3D): {
  drawCalls: number;
  meshCount: number;
  instancedMeshCount: number;
  instanceTotal: number;
  triangles: number;
} {
  let meshCount = 0;
  let instancedMeshCount = 0;
  let instanceTotal = 0;
  let triangles = 0;

  const geomTris = (geom: THREE.BufferGeometry): number => {
    if (geom.index) {
      return geom.index.count / 3;
    }
    const pos = geom.attributes.position;
    return pos ? pos.count / 3 : 0;
  };

  root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      instancedMeshCount++;
      instanceTotal += obj.count;
      triangles += geomTris(obj.geometry) * obj.count;
    } else if (obj instanceof THREE.Mesh) {
      meshCount++;
      triangles += geomTris(obj.geometry);
    }
  });

  return {
    drawCalls: meshCount + instancedMeshCount,
    meshCount,
    instancedMeshCount,
    instanceTotal,
    triangles: Math.round(triangles),
  };
}

describe('ElectronicComponents procedural geometry builders', () => {
  it('builds valid LOD 0 / 1 / 2 normalized BufferGeometries for all component types', () => {
    const lods: readonly ComponentLod[] = [0, 1, 2];

    for (const lod of lods) {
      const sets = [
        createSmdResistorGeometries(lod),
        createMlccCapacitorGeometries(lod),
        createToroidInductorGeometries(lod),
        createShieldedInductorGeometries(lod),
        createSot23Geometries(lod),
        createDpakGeometries(lod),
        createCrystalOscillatorGeometries(lod),
        createDiodeGeometries(lod),
        createStandoffGeometries(lod),
        createElectrolyticCapacitorGeometries(lod),
      ];

      for (const set of sets) {
        for (const [key, val] of Object.entries(set)) {
          if (key === 'dispose') continue;
          const geom = val as THREE.BufferGeometry;
          expect(geom).toBeInstanceOf(THREE.BufferGeometry);
          expect(geom.attributes.position.count).toBeGreaterThan(0);
          expect(geom.attributes.normal).toBeDefined();
          expect(geom.attributes.uv).toBeDefined();
          geom.computeBoundingBox();
          expect(geom.boundingBox!.min.y).toBeGreaterThanOrEqual(-0.02);
        }
        expect(() => set.dispose()).not.toThrow();
      }
    }

    // Verify LOD triangle reduction from LOD 0 -> LOD 2 on toroids & electrolytic caps
    const toroid0 = createToroidInductorGeometries(0);
    const toroid2 = createToroidInductorGeometries(2);
    expect(toroid0.copperWinding.attributes.position.count).toBeGreaterThan(
      toroid2.copperWinding.attributes.position.count
    );
    toroid0.dispose();
    toroid2.dispose();

    const cap0 = createElectrolyticCapacitorGeometries(0);
    const cap2 = createElectrolyticCapacitorGeometries(2);
    expect(cap0.sleeve.attributes.position.count).toBeGreaterThan(
      cap2.sleeve.attributes.position.count
    );
    cap0.dispose();
    cap2.dispose();
  });

  it('builds fine-pitch Sub-IC, Shrouded Pin Header, and Terminal Block assemblies', () => {
    const envMats = createEnvironmentalMaterials();
    const baseMats = new MaterialLibrary();

    const subIc = buildSubIcPackage({
      name: 'TestQFP',
      width: 0.8,
      height: 0.16,
      depth: 0.6,
      pinsX: 8,
      pinsZ: 6,
      partNumber: 'SX74LV245',
      legend: ['TEST IC', '2641'],
      bodyMaterial: envMats.epoxyPackage,
      leadMaterial: envMats.tinnedSolder,
      padMaterial: baseMats.goldContacts,
      dotMaterial: envMats.satinBrassAccent,
      fallbackPlateMaterial: envMats.resistorBody,
    });
    expect(subIc.group.children.length).toBeGreaterThanOrEqual(4);
    subIc.geometries.forEach((g) => g.dispose());
    subIc.materials.forEach((m) => m.dispose());
    subIc.textures.forEach((t) => t.dispose());

    const header = buildPinHeaderConnector({
      name: 'TestHeader',
      cols: 6,
      rows: 2,
      housingMaterial: envMats.epoxyPackage,
      pinMaterial: baseMats.goldContacts,
    });
    expect(header.group.children).toHaveLength(2);
    header.geometries.forEach((g) => g.dispose());

    const term = buildTerminalBlock({
      name: 'TestTerminal',
      poles: 4,
      housingMaterial: envMats.epoxyPackage,
      screwMaterial: envMats.tinnedSolder,
      clampMaterial: envMats.satinBrassAccent,
    });
    expect(term.group.children).toHaveLength(3);
    term.geometries.forEach((g) => g.dispose());

    envMats.dispose();
    baseMats.dispose();
  });
});

describe('Motherboard Phase 1D craftsmanship overhaul', () => {
  it('constructs with <= 35 draw calls, supports optional envMaterials, and keeps all instanced SMDs track/walkway clear', () => {
    const materials = new MaterialLibrary();
    const envMaterials = createEnvironmentalMaterials(materials);
    const spatial = new SpatialExclusionRegistry();

    const mb = new Motherboard(materials, envMaterials);
    const stats = countMeshesAndInstances(mb.group);
    console.info('[Motherboard stats]', stats);

    expect(stats.drawCalls).toBeLessThanOrEqual(35);
    expect(stats.triangles).toBeLessThanOrEqual(115_000);
    expect(stats.instancedMeshCount).toBeGreaterThanOrEqual(4);
    expect(stats.instanceTotal).toBeGreaterThan(200);
    expect(mb.getPickables().map((p) => p.id)).toEqual([
      'hw_chip_left',
      'hw_chip_center',
      'hw_capacitors',
    ]);

    // Verify all instanced SMDs, MLCCs, vias, and LEDs have castShadow disabled, never touch tracks,
    // and never clip into CityBuilder's maintenance workshop or freight delivery aprons
    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    const protectedAprons = [
      { minX: -4.77, maxX: -2.67, minZ: 4.26, maxZ: 5.50 }, // MaintenanceWorkshopYard
      { minX: -3.31, maxX: -1.41, minZ: 4.34, maxZ: 5.50 }, // FreightDeliveryZone
      { minX: -2.97, maxX: -1.87, minZ: 2.98, maxZ: 3.78 }, // Updated controlDesk
      { minX: 0.15, maxX: 2.25, minZ: 3.26, maxZ: 4.22 },   // HeroCrossingWaitingPlaza
    ];

    mb.group.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) {
        expect(obj.castShadow).toBe(false);
        for (let i = 0; i < obj.count; i++) {
          obj.getMatrixAt(i, mat4);
          mat4.decompose(pos, quat, scl);
          // Every instanced SMD/via/trace must clear the 0.36u ballast swept core & walkways
          expect(
            spatial.getGroundTrackDistance(pos.x, pos.z),
            `Instance ${i} at (${pos.x.toFixed(2)}, ${pos.z.toFixed(2)}) too close to track`
          ).toBeGreaterThanOrEqual(0.35);
          for (const apron of protectedAprons) {
            const insideApron =
              pos.x >= apron.minX &&
              pos.x <= apron.maxX &&
              pos.z >= apron.minZ &&
              pos.z <= apron.maxZ;
            expect(
              insideApron,
              `Instance ${i} at (${pos.x.toFixed(2)}, ${pos.z.toFixed(2)}) clipped apron`
            ).toBe(false);
          }
        }
      }
    });

    expect(() => mb.update(0.016, 1.0, SAMPLE_SCENARIO)).not.toThrow();
    expect(() => mb.dispose()).not.toThrow();

    // Also verify default constructor (omitted envMaterials) creates and disposes cleanly
    const mbDefault = new Motherboard(materials);
    expect(countMeshesAndInstances(mbDefault.group).drawCalls).toBeLessThanOrEqual(35);
    expect(() => mbDefault.dispose()).not.toThrow();

    envMaterials.dispose();
    materials.dispose();
  });
});

describe('HardwareFactory Phase 1D monumental fidelity overhaul', () => {
  it('constructs upgraded monuments, supports optional envMaterials, animates fans, and disposes cleanly', () => {
    const materials = new MaterialLibrary();
    const envMaterials = createEnvironmentalMaterials(materials);

    const hf = new HardwareFactory(materials, envMaterials);
    const stats = countMeshesAndInstances(hf.group);
    console.info('[HardwareFactory stats]', stats);

    expect(stats.drawCalls).toBeLessThanOrEqual(65);
    expect(hf.getPickables().map((p) => p.id)).toEqual([
      'hw_cpu_socket',
      'hw_ram_towers',
      'fan_rear_exhaust',
      'fan_top_left',
      'fan_top_right',
      'hw_copper_heatpipes',
      'hw_vrm_heatsink',
      'hw_atx_cables',
      'hw_east_tunnel',
    ]);

    const rearRotor = hf.group.getObjectByName('RearExhaustFan_Rotor');
    expect(rearRotor).toBeDefined();
    const rotBefore = rearRotor!.rotation.z;
    hf.update(0.1, 0.5, SAMPLE_SCENARIO);
    expect(rearRotor!.rotation.z).not.toBe(rotBefore);

    expect(() => hf.dispose()).not.toThrow();

    const hfDefault = new HardwareFactory(materials);
    expect(countMeshesAndInstances(hfDefault.group).drawCalls).toBeLessThanOrEqual(65);
    expect(() => hfDefault.dispose()).not.toThrow();

    envMaterials.dispose();
    materials.dispose();
  });
});
