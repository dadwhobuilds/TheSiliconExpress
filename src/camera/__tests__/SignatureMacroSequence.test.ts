import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CAMERA_PRESETS, SIGNATURE_OVERLOOK } from '@/core/WorldLayout';
import { TrainSimulation } from '@/railway/TrainSimulation';
import { SIGNATURE_FILM_DURATION, SIGNATURE_FILM_PREROLL, SignatureMacroSequence } from '@/camera/SignatureMacroSequence';

const STEP = 1 / 60;

function createShot(holdRed = false) {
  const sim = new TrainSimulation();
  sim.init();
  if (holdRed) sim.setSignalMode(SIGNATURE_OVERLOOK.signalId, 'manual_red');
  for (let step = 0; step < SIGNATURE_FILM_PREROLL / STEP; step++) sim.update(STEP);
  const camera = new THREE.PerspectiveCamera(CAMERA_PRESETS.signature_macro.fov, 16 / 9, 0.08, 160);
  return { sim, camera, target: new THREE.Vector3(), film: new SignatureMacroSequence() };
}

describe('Signature Macro film', () => {
  it('dollies and shifts focus during the live train approach and reaches the end on simulation time', () => {
    const { sim, camera, target, film } = createShot(true);
    film.start(false);
    let focus = film.update(camera, target, sim.getSnapshot(), 2.6);
    const openingFocus = focus;
    const openingPosition = camera.position.clone();
    let largestFocusStep = 0;
    let largestFocusChange = 0;

    for (let step = 0; step < SIGNATURE_FILM_DURATION / STEP; step++) {
      sim.update(STEP);
      const nextFocus = film.update(camera, target, sim.getSnapshot(), focus);
      largestFocusStep = Math.max(largestFocusStep, Math.abs(nextFocus - focus));
      largestFocusChange = Math.max(largestFocusChange, Math.abs(nextFocus - openingFocus));
      focus = nextFocus;
    }

    const snapshot = sim.getSnapshot();
    const train = snapshot.trains.find(({ id }) => id === 'TRN-02')!;
    expect(train.edgeId).toBe(SIGNATURE_OVERLOOK.edgeId);
    expect(train.speed).toBe(0);
    expect(snapshot.signals[SIGNATURE_OVERLOOK.signalId].controlMode).toBe('manual_red');
    expect(camera.position.toArray()).toEqual([...CAMERA_PRESETS.signature_macro.position]);
    expect(camera.position.distanceTo(openingPosition)).toBeGreaterThan(0.2);
    expect(largestFocusChange).toBeGreaterThan(0.08);
    expect(largestFocusStep).toBeLessThan(0.04);
    expect(film.isPlaying()).toBe(false);
  });

  it('holds the comparison focal distance and keeps a paused composition fixed', () => {
    const { sim, camera, target, film } = createShot();
    film.start(true);
    const expectedFocus = CAMERA_PRESETS.signature_macro.dofFocusDistance;
    expect(film.update(camera, target, sim.getSnapshot(), 3)).toBe(expectedFocus);
    const opening = camera.position.clone();
    expect(film.update(camera, target, sim.getSnapshot(), expectedFocus)).toBe(expectedFocus);
    expect(camera.position.equals(opening)).toBe(true);

    for (let step = 0; step < 5 / STEP; step++) sim.update(STEP);
    expect(film.update(camera, target, sim.getSnapshot(), expectedFocus)).toBe(expectedFocus);
    expect(camera.position.equals(opening)).toBe(false);
    film.stop();
    expect(film.isPlaying()).toBe(false);
  });
});
