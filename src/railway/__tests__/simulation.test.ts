import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { CrossingState, SimulationSnapshot } from '@/types/contracts';
import {
  INITIAL_TRAINS,
  STATIONS,
  SWITCHES,
  TRACK_EDGES,
} from '@/core/WorldLayout';
import { TrackGraph } from '@/railway/TrackGraph';
import { TrainSimulation } from '@/railway/TrainSimulation';

function stepSim(sim: TrainSimulation, totalSeconds: number, dt = 1 / 60): SimulationSnapshot {
  const steps = Math.round(totalSeconds / dt);
  for (let i = 0; i < steps; i++) {
    sim.update(dt);
  }
  return sim.getSnapshot();
}

function vecDist(
  a: readonly [number, number, number],
  b: readonly [number, number, number]
): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

describe('TrackGraph & Arc-Length Parameterization', () => {
  it('matches THREE.CatmullRomCurve3 centripetal(0.5) bit-for-bit for all edges', () => {
    const sim = new TrainSimulation();
    sim.init();

    for (const edge of TRACK_EDGES) {
      const refCurve = new THREE.CatmullRomCurve3(
        edge.waypoints.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
        false,
        'centripetal',
        0.5
      );
      const refLen = refCurve.getLength();
      const simLen = sim.getTrackEdgeLength(edge.id);

      expect(simLen).toBeCloseTo(refLen, 8);
      expect(simLen).toBeGreaterThan(1.0);

      for (const u of [0, 0.25, 0.5, 0.75, 1.0]) {
        const sample = sim.sampleTrackEdge(edge.id, u * simLen);
        expect(sample).not.toBeNull();
        const refPt = refCurve.getPointAt(u);
        const refTan = refCurve.getTangentAt(u).normalize();

        expect(sample!.position.distanceTo(refPt)).toBeLessThan(1e-6);
        expect(sample!.tangent.distanceTo(refTan)).toBeLessThan(1e-6);
        expect(sample!.up.length()).toBeCloseTo(1.0, 5);
        expect(Math.abs(sample!.up.dot(sample!.tangent))).toBeLessThan(1e-4);
      }
    }
  });

  it('verifies complete loop connectivity for Loop A, Loop B, Siding, and Elevated Loop C', () => {
    const graph = new TrackGraph();

    // Every edge connects valid start/end nodes
    for (const edge of TRACK_EDGES) {
      expect(graph.getNode(edge.fromNodeId)).toBeDefined();
      expect(graph.getNode(edge.toNodeId)).toBeDefined();
    }

    // Main loop A closes cleanly with SW-1=main, SW-3=main
    const mainSwitches = {
      'SW-1': { id: 'SW-1', branch: 'main' as const, targetBranch: 'main' as const, bladePosition: 0, locked: false, lockedByTrainId: null, manualOverride: false },
      'SW-2': { id: 'SW-2', branch: 'main' as const, targetBranch: 'main' as const, bladePosition: 0, locked: false, lockedByTrainId: null, manualOverride: false },
      'SW-3': { id: 'SW-3', branch: 'main' as const, targetBranch: 'main' as const, bladePosition: 0, locked: false, lockedByTrainId: null, manualOverride: false },
    };

    const visitedA: string[] = [];
    let cur: string | null = 'E_A_SW_LINK';
    for (let i = 0; i < 8; i++) {
      expect(cur).not.toBeNull();
      visitedA.push(cur!);
      cur = graph.getNextEdge(cur!, mainSwitches);
    }
    expect(visitedA.length).toBe(8);
    expect(cur).toBe('E_A_SW_LINK');

    // Diverging SW-1 enters Loop B and merges back at SW-2
    const divergeSwitches = {
      ...mainSwitches,
      'SW-1': { ...mainSwitches['SW-1'], branch: 'diverge' as const },
    };
    expect(graph.getNextEdge('E_A_SW_LINK', divergeSwitches)).toBe('E_B_DIV_APPROACH');
    expect(graph.getNextEdge('E_B_DIV_APPROACH', divergeSwitches)).toBe('E_B_CENTRAL_HALL');
    expect(graph.getNextEdge('E_B_CENTRAL_HALL', divergeSwitches)).toBe('E_B_EAST_MERGE');
    expect(graph.getNextEdge('E_B_EAST_MERGE', divergeSwitches)).toBe('E_A_EAST_TUNNEL');

    // Elevated Loop C closes cleanly in 5 edges
    let curC: string | null = 'E_C_NORTH_DECK';
    for (let i = 0; i < 5; i++) {
      curC = graph.getNextEdge(curC!, mainSwitches);
    }
    expect(curC).toBe('E_C_NORTH_DECK');
  });
});

describe('Multi-Car Pose Articulation & Spacing', () => {
  it('maintains accurate bogie spacing, car pitch, and smooth motion across edge transitions', () => {
    const sim = new TrainSimulation();
    sim.init();

    const snap0 = sim.getSnapshot();
    expect(snap0.trains.length).toBe(INITIAL_TRAINS.length);

    for (const cfg of INITIAL_TRAINS) {
      const train = snap0.trains.find((t) => t.id === cfg.id)!;
      expect(train.cars.length).toBe(cfg.carCount);

      for (const car of train.cars) {
        const bogieDist = vecDist(car.bogieFrontPos, car.bogieRearPos);
        // Chord distance across a curve is <= arc-length bogieSpacing, very close
        expect(bogieDist).toBeGreaterThan(cfg.bogieSpacing * 0.92);
        expect(bogieDist).toBeLessThanOrEqual(cfg.bogieSpacing + 0.02);
        expect(Math.hypot(...car.bogieFrontTangent!)).toBeCloseTo(1, 4);
        expect(Math.hypot(...car.bogieRearTangent!)).toBeCloseTo(1, 4);

        // Quaternion must be unit length
        const qLen = Math.hypot(...car.quaternion);
        expect(qLen).toBeCloseTo(1.0, 4);
      }

      // Adjacent car center-to-center chord distance reflects exact arc-length pitch
      // (curved corners reduce Euclidean chord slightly below arc length, never exceeding it)
      const expectedPitch = cfg.carLength + cfg.couplingGap;
      for (let i = 0; i < train.cars.length - 1; i++) {
        const centerDist = vecDist(train.cars[i].position, train.cars[i + 1].position);
        expect(centerDist).toBeGreaterThan(expectedPitch * 0.72);
        expect(centerDist).toBeLessThanOrEqual(expectedPitch + 0.04);
      }
    }

    // Step across multiple edge transitions and verify zero sudden position jumps
    let prevPositions = new Map<string, readonly [number, number, number]>();
    for (const t of snap0.trains) {
      prevPositions.set(t.id, t.cars[0].position);
    }

    for (let step = 0; step < 360; step++) {
      sim.update(1 / 60);
      const snap = sim.getSnapshot();
      for (const t of snap.trains) {
        const prev = prevPositions.get(t.id)!;
        const delta = vecDist(prev, t.cars[0].position);
        // Max speed < 5.5 u/s -> max step at 1/60s is < 0.12 units
        expect(delta).toBeLessThan(0.15);
        prevPositions.set(t.id, t.cars[0].position);
      }
    }
  });
});

describe('Signals, Safety Gating & Braking', () => {
  it('brakes smoothly and stops accurately before a manual_red signal without overshooting', () => {
    const sim = new TrainSimulation();
    sim.init();

    // Hold SIG_EL_VIADUCT_E at manual_red while TRN-01 approaches on E_C_SE_SWEEP
    const redState = sim.setSignalMode('SIG_EL_VIADUCT_E', 'manual_red');
    expect(redState?.aspect).toBe('red');
    expect(redState?.controlMode).toBe('manual_red');

    const edgeLen = sim.getTrackEdgeLength('E_C_SE_SWEEP');
    const signalPosOnEdge = 0.78 * edgeLen;

    // Step 8 seconds so TRN-01 approaches and comes to a complete stop
    const snap = stepSim(sim, 8.0);
    const trn01 = snap.trains.find((t) => t.id === 'TRN-01')!;

    expect(trn01.edgeId).toBe('E_C_SE_SWEEP');
    expect(trn01.distanceOnEdge).toBeLessThanOrEqual(signalPosOnEdge);
    expect(trn01.speed).toBeLessThan(0.05);
    expect(trn01.state).toBe('waiting_signal');

    // Release to auto -> TRN-01 resumes smoothly past the signal
    sim.setSignalMode('SIG_EL_VIADUCT_E', 'auto');
    const afterRelease = stepSim(sim, 4.0);
    const trn01After = afterRelease.trains.find((t) => t.id === 'TRN-01')!;
    expect(trn01After.speed).toBeGreaterThan(0.5);
  });

  it('refuses to force green on manual_green when protected block is occupied or crossing unsafe', () => {
    const sim = new TrainSimulation();
    sim.init();

    // At t=0, TRN-04 occupies BLK_EL_GRAND_ARCH (tail spans from E_C_WEST_ASCENT onto E_C_GRAND_ARCH)
    const snap0 = sim.getSnapshot();
    expect(snap0.blocks['BLK_EL_GRAND_ARCH'].occupiedByTrainId).toBe('TRN-04');

    // SIG_EL_VIADUCT_E protects BLK_EL_GRAND_ARCH — requesting manual_green MUST stay RED!
    const gated = sim.setSignalMode('SIG_EL_VIADUCT_E', 'manual_green');
    expect(gated).not.toBeNull();
    expect(gated!.controlMode).toBe('manual_green');
    expect(gated!.aspect).toBe('red');
    expect(gated!.reason.toLowerCase()).toContain('occupied');

    // Request pedestrian crossing on CR-1 -> SIG_CR1_WEST MUST stay RED even under manual_green!
    sim.requestPedestrianCrossing('CR-1', 4);
    const crGated = sim.setSignalMode('SIG_CR1_WEST', 'manual_green');
    expect(crGated!.aspect).toBe('red');
    expect(crGated!.reason.toLowerCase()).toContain('crossing');
  });

  it('supports route_locked mode locking switch branch safely until released', () => {
    const sim = new TrainSimulation();
    sim.init();

    // Lock SW-2 route for SIG_SW2_SOUTH (main branch E_A_SE_CURVE -> E_A_EAST_TUNNEL)
    const locked = sim.setSignalMode('SIG_SW2_SOUTH', 'route_locked');
    expect(locked?.controlMode).toBe('route_locked');
    expect(locked?.aspect).toBe('green');

    const sw2 = sim.getSnapshot().switches['SW-2'];
    expect(sw2.locked).toBe(true);
    expect(sw2.branch).toBe('main');

    // Trying to manually toggle SW-2 to diverge while route-locked MUST NOT throw immediately
    const attempted = sim.setSwitchBranch('SW-2', 'diverge');
    expect(attempted?.branch).toBe('main');
    expect(attempted?.targetBranch).toBe('diverge');

    // Releasing route lock allows pending switch request to complete cleanly
    sim.setSignalMode('SIG_SW2_SOUTH', 'auto');
    const afterUnlock = stepSim(sim, 0.5);
    expect(afterUnlock.switches['SW-2'].branch).toBe('diverge');
  });
});

describe('Block Occupancy, Tail Clearance & Switch Locking', () => {
  it('keeps a block occupied until the entire rear tail of a multi-car train clears it', () => {
    const sim = new TrainSimulation();
    sim.init();

    // At t=0, TRN-04's head is on E_C_WEST_ASCENT (d=3.0) while its rear cars are still on E_C_GRAND_ARCH
    // Total length of TRN-04 = 3*1.95 + 2*0.12 = 6.09m, so it needs >3.09m forward to clear BLK_EL_GRAND_ARCH!
    const snap0 = sim.getSnapshot();
    expect(snap0.blocks['BLK_EL_WEST'].occupiedByTrainId).toBe('TRN-04');
    expect(snap0.blocks['BLK_EL_GRAND_ARCH'].occupiedByTrainId).toBe('TRN-04');

    // Move ~0.5s (TRN-04 advances ~1m, still < 3.09m -> BLK_EL_GRAND_ARCH MUST still be occupied!)
    const snapMid = stepSim(sim, 0.5);
    const trn04Mid = snapMid.trains.find((t) => t.id === 'TRN-04')!;
    expect(trn04Mid.distanceOnEdge).toBeLessThan(6.0);
    expect(snapMid.blocks['BLK_EL_GRAND_ARCH'].occupiedByTrainId).toBe('TRN-04');

    // Move further until TRN-04 distanceOnEdge > 6.2 -> rear tail has completely cleared BLK_EL_GRAND_ARCH
    let cleared = false;
    for (let i = 0; i < 240; i++) {
      sim.update(1 / 60);
      const s = sim.getSnapshot();
      const t4 = s.trains.find((t) => t.id === 'TRN-04')!;
      if (t4.edgeId === 'E_C_WEST_ASCENT' && t4.distanceOnEdge > 6.2) {
        expect(s.blocks['BLK_EL_GRAND_ARCH'].occupiedByTrainId).not.toBe('TRN-04');
        cleared = true;
        break;
      }
    }
    expect(cleared).toBe(true);
  });

  it('prevents a switch from throwing while occupied and queues pending switch change until clear', () => {
    const sim = new TrainSimulation();
    sim.init();

    // Advance until TRN-02 enters SW-3 conflict zone (approaching or traversing N_SW3)
    let lockedWhileOccupied = false;
    for (let i = 0; i < 600; i++) {
      sim.update(1 / 60);
      const snap = sim.getSnapshot();
      const sw3 = snap.switches['SW-3'];
      if (sw3.locked && sw3.lockedByTrainId === 'TRN-02') {
        const beforeBranch = sw3.branch;
        const nextBranch = beforeBranch === 'main' ? 'diverge' : 'main';
        const attempted = sim.setSwitchBranch('SW-3', nextBranch);

        // Must NOT change branch under occupied train!
        expect(attempted!.branch).toBe(beforeBranch);
        expect(attempted!.targetBranch).toBe(nextBranch);
        lockedWhileOccupied = true;

        // Advance until TRN-02 finishes Copper Junction dwell and rear tail clears SW-3
        // -> queued throw MUST execute automatically once completely clear!
        let executedAfterClear = false;
        for (let j = 0; j < 1200; j++) {
          sim.update(1 / 60);
          const s2 = sim.getSnapshot();
          if (!s2.switches['SW-3'].locked && s2.switches['SW-3'].branch === nextBranch) {
            executedAfterClear = true;
            break;
          }
        }
        expect(executedAfterClear).toBe(true);
        break;
      }
    }
    expect(lockedWhileOccupied).toBe(true);
  });
});

describe('Station Arrival, Doors & Departure', () => {
  it('opens doors smoothly during boarding dwell and closes them before departing', () => {
    const sim = new TrainSimulation();
    sim.init();

    // TRN-03 starts boarding at STN_SILICON_CENTRAL
    const snap0 = sim.getSnapshot();
    const trn03Start = snap0.trains.find((t) => t.id === 'TRN-03')!;
    expect(trn03Start.state).toBe('boarding');
    expect(trn03Start.currentStationId).toBe('STN_SILICON_CENTRAL');
    expect(trn03Start.doorOpenAmount).toBeGreaterThan(0.5);

    // Step until TRN-03 finishes dwell and departs
    let sawDeparting = false;
    for (let i = 0; i < 300; i++) {
      sim.update(1 / 60);
      const t3 = sim.getSnapshot().trains.find((t) => t.id === 'TRN-03')!;
      if (t3.state !== 'boarding' && t3.speed > 0.1) {
        expect(t3.doorOpenAmount).toBeLessThanOrEqual(0.05);
        expect(t3.currentStationId).toBeNull();
        sawDeparting = true;
        break;
      }
    }
    expect(sawDeparting).toBe(true);

    // Also verify a cruising train (TRN-01) arrives at STN_MEMORY_GARDENS_UPPER, boards, opens doors, and departs
    let trn01Boarded = false;
    let trn01DoorsOpened = false;
    let trn01Departed = false;
    for (let i = 0; i < 1800; i++) {
      sim.update(1 / 60);
      const t1 = sim.getSnapshot().trains.find((t) => t.id === 'TRN-01')!;
      if (t1.state === 'boarding' && t1.currentStationId === 'STN_MEMORY_GARDENS_UPPER') {
        trn01Boarded = true;
        if (t1.doorOpenAmount > 0.7) {
          trn01DoorsOpened = true;
        }
      } else if (trn01Boarded && t1.speed > 0.2) {
        expect(t1.doorOpenAmount).toBeLessThanOrEqual(0.05);
        trn01Departed = true;
        break;
      }
    }
    expect(trn01Boarded).toBe(true);
    expect(trn01DoorsOpened).toBe(true);
    expect(trn01Departed).toBe(true);
    expect(STATIONS.length).toBe(5);
  });
});

describe('Pedestrian Crossing 8-State Safety Machine', () => {
  it('completes the exact 8-state cycle on requestPedestrianCrossing', () => {
    const sim = new TrainSimulation();
    sim.init();

    const visited: CrossingState[] = [sim.getSnapshot().crossings['CR-1'].state];
    expect(visited[0]).toBe('rail_permitted');

    const accepted = sim.requestPedestrianCrossing('CR-1', 5);
    expect(accepted).toBe(true);
    visited.push(sim.getSnapshot().crossings['CR-1'].state);

    for (let i = 0; i < 900; i++) {
      sim.update(1 / 60);
      const st = sim.getSnapshot().crossings['CR-1'].state;
      if (visited[visited.length - 1] !== st) {
        visited.push(st);
      }
      if (visited.length >= 9) break;
    }

    expect(visited).toEqual([
      'rail_permitted',
      'pedestrian_requested',
      'train_clearing',
      'gates_opening',
      'pedestrians_crossing',
      'pedestrians_clearing',
      'gates_closing',
      'rail_restoring',
      'rail_permitted',
    ]);
  });

  it('strictly holds approaching trains while pedestrians are crossing or clearing', () => {
    const sim = new TrainSimulation();
    sim.init();

    // Trigger crossing request on CR-3 ahead of TRN-02 on E_A_WEST_SOUTH
    sim.reportCrossingPedestrianCounts('CR-3', 4, 0);
    sim.requestPedestrianCrossing('CR-3', 4);

    // Advance until gates open and pedestrians start crossing
    let enteredCrossing = false;
    for (let i = 0; i < 240; i++) {
      sim.update(1 / 60);
      const cr3 = sim.getSnapshot().crossings['CR-3'];
      if (cr3.state === 'pedestrians_crossing') {
        enteredCrossing = true;
        break;
      }
    }
    expect(enteredCrossing).toBe(true);

    // Report 3 pedestrians actively crossing on track -> crossing MUST stay open & TRN-02 MUST stay held!
    sim.reportCrossingPedestrianCounts('CR-3', 0, 3);
    const cr3EdgeLen = sim.getTrackEdgeLength('E_A_WEST_SOUTH');
    const cr3Center = 0.4 * cr3EdgeLen;

    const heldSnap = stepSim(sim, 4.0);
    const cr3Held = heldSnap.crossings['CR-3'];
    expect(cr3Held.state).not.toBe('rail_permitted');
    expect(cr3Held.gateOpenRatio).toBeGreaterThan(0.9);
    expect(heldSnap.signals['SIG_WEST_PROC'].aspect).toBe('red');

    const trn02 = heldSnap.trains.find((t) => t.id === 'TRN-02')!;
    // TRN-02 must NOT enter the crossing zone while pedestrians are on track!
    if (trn02.edgeId === 'E_A_WEST_SOUTH') {
      expect(trn02.distanceOnEdge).toBeLessThan(cr3Center);
      expect(trn02.speed).toBeLessThan(0.05);
    }

    // Clear pedestrians -> gates close and rail restores cleanly
    sim.reportCrossingPedestrianCounts('CR-3', 0, 0);
    const restoredSnap = stepSim(sim, 4.0);
    expect(restoredSnap.crossings['CR-3'].state).toBe('rail_permitted');
    expect(restoredSnap.crossings['CR-3'].gateOpenRatio).toBe(0);
  });
});

describe('Junction Competition, Deadlock Detection, Scenarios & Determinism', () => {
  it('runs 60 simulated seconds with zero collisions across converging and diverging junctions', () => {
    const sim = new TrainSimulation();
    sim.init();
    sim.setScenario('rush_hour');

    let trn02Moved = 0;
    let trn03Moved = 0;
    let sw2UsedMain = false;
    let sw2UsedDiverge = false;

    for (let i = 0; i < 3600; i++) {
      sim.update(1 / 60);
      const snap = sim.getSnapshot();

      // Verify zero ground/elevated same-edge head-to-tail overlaps
      for (let a = 0; a < snap.trains.length; a++) {
        for (let b = a + 1; b < snap.trains.length; b++) {
          const ta = snap.trains[a];
          const tb = snap.trains[b];
          if (ta.state === 'maintenance_idle' || tb.state === 'maintenance_idle') {
            continue;
          }
          // Check lead-car to every other car physical separation on same level
          const leadA = ta.cars[0].position;
          for (const carB of tb.cars) {
            if (Math.abs(leadA[1] - carB.position[1]) < 0.5) {
              const d = vecDist(leadA, carB.position);
              expect(d).toBeGreaterThan(0.5);
            }
          }
        }
      }

      if (snap.switches['SW-2'].branch === 'main') sw2UsedMain = true;
      if (snap.switches['SW-2'].branch === 'diverge') sw2UsedDiverge = true;

      trn02Moved = snap.trains.find((t) => t.id === 'TRN-02')!.totalDistanceTraveled;
      trn03Moved = snap.trains.find((t) => t.id === 'TRN-03')!.totalDistanceTraveled;
    }

    expect(trn02Moved).toBeGreaterThan(25);
    expect(trn03Moved).toBeGreaterThan(25);
    expect(sw2UsedMain).toBe(true);
    expect(sw2UsedDiverge).toBe(true);
    expect(SWITCHES.length).toBe(3);
  });

  it('detects prolonged hold / deadlock alerts after 12s of manual red blocking', () => {
    const sim = new TrainSimulation();
    sim.init();

    // Hold SIG_EL_VIADUCT_E at manual_red for 18 seconds
    sim.setSignalMode('SIG_EL_VIADUCT_E', 'manual_red');
    const snap = stepSim(sim, 18.0);

    expect(snap.activeAlerts.length).toBeGreaterThan(0);
    const hasHoldAlert = snap.activeAlerts.some(
      (msg) =>
        msg.toLowerCase().includes('hold') ||
        msg.toLowerCase().includes('deadlock') ||
        msg.includes('TRN-01')
    );
    expect(hasHoldAlert).toBe(true);

    // Clearing manual red clears the hold alert cleanly
    sim.setSignalMode('SIG_EL_VIADUCT_E', 'auto');
    const clearedSnap = stepSim(sim, 3.0);
    const stillHeld = clearedSnap.activeAlerts.some((msg) =>
      msg.includes('TRN-01')
    );
    expect(stillHeld).toBe(false);
  });

  it('reroutes Loop B traffic cleanly around Loop A in maintenance scenario and dispatches TRN-05 in workload', () => {
    // 1. Maintenance scenario
    const simMaint = new TrainSimulation();
    simMaint.init();
    simMaint.setScenario('maintenance');

    const maintSnap = stepSim(simMaint, 35.0);
    expect(maintSnap.scenario).toBe('maintenance');
    const trn05Maint = maintSnap.trains.find((t) => t.id === 'TRN-05')!;
    expect(trn05Maint.state).toBe('maintenance_idle');
    expect(trn05Maint.edgeId).toBe('E_SIDING_MAIN');
    expect(
      maintSnap.activeAlerts.some((a) => a.includes('BLK_CENTRAL_HALL'))
    ).toBe(true);
    // TRN-03 continues moving cleanly on Loop A (never stuck permanently)
    const trn03Maint = maintSnap.trains.find((t) => t.id === 'TRN-03')!;
    expect(trn03Maint.totalDistanceTraveled).toBeGreaterThan(15);

    // 2. Workload scenario: TRN-05 shunts out of siding onto main loop
    const simWork = new TrainSimulation();
    simWork.init();
    simWork.setScenario('workload');

    let trn05EnteredMainLoop = false;
    for (let i = 0; i < 1800; i++) {
      simWork.update(1 / 60);
      const t5 = simWork.getSnapshot().trains.find((t) => t.id === 'TRN-05')!;
      if (t5.edgeId === 'E_A_SOUTH_HERO' || t5.edgeId === 'E_A_SW_LINK') {
        trn05EnteredMainLoop = true;
        break;
      }
    }
    expect(trn05EnteredMainLoop).toBe(true);

    // 3. Night scenario elevates warm interior lights
    const simNight = new TrainSimulation();
    simNight.init();
    const normalLight = simNight.getSnapshot().trains[0].cars[0].interiorLightIntensity;
    simNight.setScenario('night');
    const nightLight = simNight.getSnapshot().trains[0].cars[0].interiorLightIntensity;
    expect(nightLight).toBeGreaterThan(normalLight);

    // 4. Workload 3-train ground loop (TRN-02, TRN-03, TRN-05) stays collision-free
    for (let i = 0; i < 1800; i++) {
      simWork.update(1 / 60);
      const snap = simWork.getSnapshot();
      for (let a = 0; a < snap.trains.length; a++) {
        for (let b = a + 1; b < snap.trains.length; b++) {
          const ta = snap.trains[a];
          const tb = snap.trains[b];
          if (ta.state === 'maintenance_idle' || tb.state === 'maintenance_idle') continue;
          const leadA = ta.cars[0].position;
          for (const carB of tb.cars) {
            if (Math.abs(leadA[1] - carB.position[1]) < 0.5) {
              expect(vecDist(leadA, carB.position)).toBeGreaterThan(0.5);
            }
          }
        }
      }
    }
  });

  it('supports pause, manual train hold, and signal override cycling', () => {
    const sim = new TrainSimulation();
    sim.init();

    // Pause freezes simulation completely
    sim.setPaused(true);
    const beforePause = sim.getSnapshot();
    stepSim(sim, 2.0);
    expect(sim.getSnapshot().simTime).toBe(beforePause.simTime);
    expect(sim.getSnapshot().paused).toBe(true);
    sim.setPaused(false);

    // Toggle train hold stops TRN-01 and releases cleanly
    expect(sim.toggleTrainHold('TRN-01')).toBe(true);
    const heldSnap = stepSim(sim, 4.0);
    expect(heldSnap.trains.find((t) => t.id === 'TRN-01')!.speed).toBeLessThan(0.05);
    expect(sim.toggleTrainHold('TRN-01')).toBe(false);
    const resumedSnap = stepSim(sim, 3.0);
    expect(resumedSnap.trains.find((t) => t.id === 'TRN-01')!.speed).toBeGreaterThan(0.5);

    // Signal override cycles auto -> manual_red -> manual_green -> auto
    expect(sim.toggleSignalOverride('SIG_NE_MEM')?.controlMode).toBe('manual_red');
    expect(sim.toggleSignalOverride('SIG_NE_MEM')?.controlMode).toBe('manual_green');
    expect(sim.toggleSignalOverride('SIG_NE_MEM')?.controlMode).toBe('auto');
  });

  it('produces bit-for-bit identical deterministic snapshots after reset()', () => {
    const sim = new TrainSimulation();
    sim.init();
    const run1 = stepSim(sim, 10.0);

    sim.reset();
    const run2 = stepSim(sim, 10.0);

    expect(run2).toEqual(run1);
  });
});
