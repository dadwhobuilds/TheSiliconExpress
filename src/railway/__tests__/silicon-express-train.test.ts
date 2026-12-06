import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { INITIAL_TRAINS, WORLD_SCALE } from '@/core/WorldLayout';
import { SILICON_EXPRESS_TRAIN_ID } from '../PremiumPassengerCar';
import { TrainFactory } from '../TrainFactory';
import { TrainSimulation } from '../TrainSimulation';

describe('Silicon Express 01', () => {
  it('builds four express cars with local detail levels and opens the leaves at the real station dwell', () => {
    const simulation = new TrainSimulation();
    simulation.init();
    const getTrain = () => simulation.getSnapshot().trains.find(train => train.id === SILICON_EXPRESS_TRAIN_ID)!;
    expect(getTrain().edgeId).toBe('E_C_SE_SWEEP');
    const factory = new TrainFactory();
    try {
      const express = factory.createTrain(INITIAL_TRAINS.find(train => train.id === SILICON_EXPRESS_TRAIN_ID)!);
      const local = factory.createTrain(INITIAL_TRAINS.find(train => train.id === 'TRN-02')!);
      expect(express.cars).toHaveLength(4);
      const doors = express.root.getObjectByName('SiliconExpressAnimatedDoors') as THREE.InstancedMesh;
      const localDoors = local.root.getObjectByName('CopperLineAnimatedDoors') as THREE.InstancedMesh;
      expect(doors.material).not.toBe(localDoors.material);
      for (const [index, car] of express.cars.entries()) {
        expect(car.premiumLevels?.map(level => level.name)).toEqual([0, 1, 2].map(lod => `SiliconExpress_Car${index}_LOD${lod}`));
        const bounds = new THREE.Box3().setFromObject(car.group);
        expect(Math.max(-bounds.min.x, bounds.max.x)).toBeLessThan(WORLD_SCALE.TRAIN_CAR_WIDTH / 2 + 0.01);
        expect(Math.max(-bounds.min.z, bounds.max.z)).toBeLessThan((WORLD_SCALE.TRAIN_CAR_LENGTH + WORLD_SCALE.TRAIN_COUPLING_GAP) / 2);
      }

      let snapshot = getTrain();
      for (let frame = 0; frame < 60 * 65; frame++) {
        simulation.update(1 / 60);
        snapshot = getTrain();
        if (snapshot.currentStationId === 'STN_MEMORY_GARDENS_UPPER' && snapshot.cars[0].doorOpenAmount > 0.99) break;
      }
      expect(snapshot.currentStationId).toBe('STN_MEMORY_GARDENS_UPPER');
      expect(snapshot.state).toBe('boarding');
      expect(snapshot.cars[0].doorOpenAmount).toBeGreaterThan(0.99);
      express.update(snapshot, 0, 'cinematic');
      expect(express.cars.every(car => car.passengerLod === 0)).toBe(true);
      expect(express.cars[0].group.position.toArray()).toEqual(snapshot.cars[0].position);
      const matrix = new THREE.Matrix4();
      doors.getMatrixAt(0, matrix);
      const opened = new THREE.Vector3().setFromMatrixPosition(matrix);
      express.update({ ...snapshot, cars: snapshot.cars.map(car => ({ ...car, doorOpenAmount: 0 })) }, 0,
        'medium', new THREE.Vector3(50, 30, 50));
      expect(express.cars.every(car => car.passengerLod === 2)).toBe(true);
      doors.getMatrixAt(0, matrix);
      expect(opened.distanceTo(new THREE.Vector3().setFromMatrixPosition(matrix))).toBeCloseTo(0.088);
    } finally {
      factory.dispose();
    }
  });
});
