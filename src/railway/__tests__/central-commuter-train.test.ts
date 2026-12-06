import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { INITIAL_TRAINS, WORLD_SCALE } from '@/core/WorldLayout';
import { CENTRAL_COMMUTER_TRAIN_ID } from '../PremiumPassengerCar';
import { TrainFactory } from '../TrainFactory';
import { TrainSimulation } from '../TrainSimulation';

describe('Central Hall Commuter 03', () => {
  it('retains the loading gauge, sliding doors and distance tiers on the Central Hall route', () => {
    const simulation = new TrainSimulation();
    simulation.init();
    const getTrain = () => simulation.getSnapshot().trains.find(train => train.id === CENTRAL_COMMUTER_TRAIN_ID)!;
    expect(getTrain().edgeId).toBe('E_B_CENTRAL_HALL');
    for (let frame = 0; frame < 120 && getTrain().cars[0].doorOpenAmount < 1; frame++) {
      simulation.update(1 / 60);
    }
    const snapshot = getTrain();
    expect(snapshot.currentStationId).toBe('STN_SILICON_CENTRAL');
    expect(snapshot.state).toBe('boarding');
    expect(snapshot.cars[0].doorOpenAmount).toBe(1);

    const factory = new TrainFactory();
    try {
      const train = factory.createTrain(INITIAL_TRAINS.find(config => config.id === snapshot.id)!);
      expect(train.cars).toHaveLength(3);
      for (const [index, car] of train.cars.entries()) {
        expect(car.premiumLevels?.map(level => level.name)).toEqual(
          [0, 1, 2].map(lod => `CentralHallCommuter_Car${index}_LOD${lod}`)
        );
        const bounds = new THREE.Box3().setFromObject(car.group);
        expect(Math.max(-bounds.min.x, bounds.max.x)).toBeLessThan(WORLD_SCALE.TRAIN_CAR_WIDTH / 2 + 0.01);
        expect(Math.max(-bounds.min.z, bounds.max.z)).toBeLessThan(
          (WORLD_SCALE.TRAIN_CAR_LENGTH + WORLD_SCALE.TRAIN_COUPLING_GAP) / 2
        );
      }

      const doors = train.root.getObjectByName('CentralHallCommuterAnimatedDoors') as THREE.InstancedMesh;
      const matrix = new THREE.Matrix4();
      train.update(snapshot, 0, 'cinematic');
      expect(train.cars.every(car => car.passengerLod === 0)).toBe(true);
      expect(train.cars[0].group.position.toArray()).toEqual(snapshot.cars[0].position);
      doors.getMatrixAt(0, matrix);
      const opened = new THREE.Vector3().setFromMatrixPosition(matrix);

      train.update({ ...snapshot, cars: snapshot.cars.map(car => ({ ...car, doorOpenAmount: 0 })) },
        0, 'medium', new THREE.Vector3(50, 30, 50));
      expect(train.cars.every(car => car.passengerLod === 2)).toBe(true);
      doors.getMatrixAt(0, matrix);
      expect(opened.distanceTo(new THREE.Vector3().setFromMatrixPosition(matrix))).toBeCloseTo(0.088);
    } finally {
      factory.dispose();
    }
  });
});
