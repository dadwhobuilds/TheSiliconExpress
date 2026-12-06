import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { INITIAL_TRAINS, WORLD_SCALE } from '@/core/WorldLayout';
import { COPPER_FREIGHT_TRAIN_ID } from '../CopperFreightCar';
import { TrainFactory } from '../TrainFactory';
import { TrainSimulation } from '../TrainSimulation';

describe('Copper Freight 05', () => {
  it('keeps each level within the freight clearance and reserves the operator for Cinema detail', () => {
    const config = INITIAL_TRAINS.find(train => train.id === COPPER_FREIGHT_TRAIN_ID)!;
    const factory = new TrainFactory();
    try {
      const train = factory.createTrain(config);
      const passenger = factory.createTrain(INITIAL_TRAINS.find(train => train.id === 'TRN-02')!);
      expect(train.cars).toHaveLength(3);
      expect(passenger.cars.every(car => car.premiumLevels && !car.freightLevels)).toBe(true);
      for (const [index, car] of train.cars.entries()) {
        const levels = car.freightLevels!;
        for (const level of levels) {
          const bounds = new THREE.Box3().setFromObject(level);
          expect(bounds.min.x).toBeGreaterThanOrEqual(-config.carWidth / 2 - 0.012);
          expect(bounds.max.x).toBeLessThanOrEqual(config.carWidth / 2 + 0.012);
          expect(bounds.min.y).toBeGreaterThan(WORLD_SCALE.RAIL_TOP_HEIGHT);
          expect(bounds.max.y).toBeLessThan(index === 0 ? 0.752 : 0.62);
          expect(Math.max(-bounds.min.z, bounds.max.z)).toBeLessThan(config.carLength / 2 + config.couplingGap / 2);
        }
        expect(levels.map(group => Boolean(group.getObjectByName('CopperFreightCabOperator'))))
          .toEqual([index === 0, false, false]);
        expect(levels[2].children.length).toBeLessThan(levels[0].children.length);
      }
    } finally {
      factory.dispose();
    }
  });

  it('uses the routed freight poses for cars, articulated couplers and flanged wheels', () => {
    const simulator = new TrainSimulation();
    simulator.init();
    for (let frame = 0; frame < 240; frame++) simulator.update(1 / 60);
    const sample = simulator.getSnapshot().trains.find(train => train.id === COPPER_FREIGHT_TRAIN_ID)!;
    expect(sample.edgeId).toBe('E_SIDING_MAIN');
    const factory = new TrainFactory();
    try {
      const train = factory.createTrain(INITIAL_TRAINS.find(config => config.id === sample.id)!);
      train.update(sample, 4, 'cinematic');
      const lead = train.cars[0];
      expect(lead.group.position.toArray()).toEqual(sample.cars[0].position);
      expect(lead.freightLevels?.map(group => group.visible)).toEqual([true, false, false]);
      const bogies = factory.sharedInstancesGroup.getObjectByName('InstancedTrainBogies') as THREE.InstancedMesh;
      const wheels = factory.sharedInstancesGroup.getObjectByName('InstancedTrainWheelsets') as THREE.InstancedMesh;
      const trim = train.root.getObjectByName('CopperFreightArticulatedBogieDetail') as THREE.InstancedMesh;
      const couplers = train.root.getObjectByName('CopperFreightArticulatedCouplings') as THREE.InstancedMesh;
      const bogie = new THREE.Matrix4();
      const matrix = new THREE.Matrix4();
      bogies.getMatrixAt(lead.bogieSlots[0].frameIndex, bogie);
      trim.getMatrixAt(0, matrix);
      expect(matrix.elements).toEqual(bogie.elements);
      wheels.getMatrixAt(lead.bogieSlots[0].wheelSetFrontIndex, matrix);
      const axle = new THREE.Vector3().setFromMatrixPosition(matrix).applyMatrix4(bogie.invert());
      expect(axle.x).toBeCloseTo(0);
      expect(axle.y).toBeCloseTo(WORLD_SCALE.RAIL_TOP_HEIGHT + 0.052);
      expect(axle.z).toBeCloseTo(0.115);
      expect(couplers.count).toBe(2);
      for (let i = 0; i < couplers.count; i++) {
        couplers.getMatrixAt(i, matrix);
        const [a, b] = sample.cars.slice(i, i + 2);
        const halfSpan = train.config.carLength / 2 - 0.02;
        const rearAnchor = new THREE.Vector3(...a.position)
          .addScaledVector(new THREE.Vector3(...a.tangent).normalize(), -halfSpan);
        const frontAnchor = new THREE.Vector3(...b.position)
          .addScaledVector(new THREE.Vector3(...b.tangent).normalize(), halfSpan);
        const center = rearAnchor.lerp(frontAnchor, 0.5);
        center.y += 0.153;
        expect(center.distanceTo(new THREE.Vector3().setFromMatrixPosition(matrix))).toBeLessThan(0.0001);
      }
      train.update(sample, 4, 'medium', lead.group.position.clone().add(new THREE.Vector3(0, 3, 0)));
      expect(lead.freightLevels?.map(group => group.visible)).toEqual([false, true, false]);
      expect(trim.visible).toBe(false);
      train.update(sample, 4, 'medium', new THREE.Vector3(60, 20, 20));
      expect(lead.freightLevels?.map(group => group.visible)).toEqual([false, false, true]);
    } finally {
      factory.dispose();
    }
  });
});
