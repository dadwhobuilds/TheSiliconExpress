import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { INITIAL_TRAINS, WORLD_SCALE } from '@/core/WorldLayout';
import { TrainFactory } from '../TrainFactory';
import { TrainSimulation } from '../TrainSimulation';
import { PREMIUM_PASSENGER_TRAIN_ID, selectPassengerLod } from '../PremiumPassengerCar';

describe('Copper Line passenger train', () => {
  it('switches detail with distance and preserves Cinema detail', () => {
    expect(selectPassengerLod('cinematic', 1000, 2)).toBe(0);
    expect(selectPassengerLod('high', 3 ** 2, 1)).toBe(0);
    expect(selectPassengerLod('high', 4 ** 2, 0)).toBe(0);
    expect(selectPassengerLod('medium', 3 ** 2, 0)).toBe(1);
    expect(selectPassengerLod('low', 1, 0)).toBe(1);
    expect(selectPassengerLod('medium', 12 ** 2, 1)).toBe(2);
  });

  it('keeps posed carriages, coloured cabin figures and sliding doors in their respective batches', () => {
    const simulator = new TrainSimulation();
    simulator.init();
    for (let frame = 0; frame < 1107; frame++) simulator.update(1 / 60);
    const sample = simulator.getSnapshot().trains.find(train => train.id === PREMIUM_PASSENGER_TRAIN_ID)!;
    expect(sample.edgeId).toBe('E_A_SE_CURVE');
    const factory = new TrainFactory();
    try {
      const train = factory.createTrain(INITIAL_TRAINS.find(config => config.id === sample.id)!);
      const ordinary = factory.createTrain(INITIAL_TRAINS.find(config => config.id === 'TRN-04')!);
      expect(ordinary.cars.every(car => !car.premiumLevels)).toBe(true);
      const doorBatch = train.root.getObjectByName('CopperLineAnimatedDoors') as THREE.InstancedMesh;
      const closed = new THREE.Matrix4();
      const open = new THREE.Matrix4();
      train.update(sample, 0, 'cinematic');
      doorBatch.getMatrixAt(0, closed);
      train.update({ ...sample, cars: sample.cars.map(car => ({ ...car, doorOpenAmount: 1 })) }, 0, 'cinematic');
      doorBatch.getMatrixAt(0, open);
      expect(new THREE.Vector3().setFromMatrixPosition(open)
        .distanceTo(new THREE.Vector3().setFromMatrixPosition(closed))).toBeCloseTo(0.088);
      const lead = train.cars[0];
      expect(lead.group.position.toArray()).toEqual(sample.cars[0].position);
      const bogieBatch = factory.sharedInstancesGroup.getObjectByName('InstancedTrainBogies') as THREE.InstancedMesh;
      const wheelBatch = factory.sharedInstancesGroup.getObjectByName('InstancedTrainWheelsets') as THREE.InstancedMesh;
      const bogieTrimBatch = train.root.getObjectByName('CopperLineArticulatedBogieDetail') as THREE.InstancedMesh;
      const bogie = new THREE.Matrix4();
      const wheel = new THREE.Matrix4();
      const trim = new THREE.Matrix4();
      const firstBogie = lead.bogieSlots[0];
      bogieBatch.getMatrixAt(firstBogie.frameIndex, bogie);
      wheelBatch.getMatrixAt(firstBogie.wheelSetFrontIndex, wheel);
      bogieTrimBatch.getMatrixAt(0, trim);
      expect(trim.elements).toEqual(bogie.elements);
      const wheelLocal = new THREE.Vector3().setFromMatrixPosition(wheel).applyMatrix4(bogie.invert());
      expect(wheelLocal.x).toBeCloseTo(0);
      expect(wheelLocal.y).toBeCloseTo(WORLD_SCALE.RAIL_TOP_HEIGHT + 0.052);
      expect(wheelLocal.z).toBeCloseTo(0.115);
      expect(lead.premiumLevels?.map(group => group.visible)).toEqual([true, false, false]);
      expect(lead.premiumLevels?.[0].children.some(object =>
        object instanceof THREE.Mesh && object.geometry.hasAttribute('color')
      )).toBe(true);
      train.update(sample, 0, 'medium', new THREE.Vector3(60, 20, 20));
      expect(lead.premiumLevels?.map(group => group.visible)).toEqual([false, false, true]);
      expect(lead.premiumLevels?.[2].children.length).toBeLessThan(lead.premiumLevels![0].children.length);
    } finally {
      factory.dispose();
    }
  });
});
