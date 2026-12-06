import { describe, expect, it } from 'vitest';
import { TrackGraph } from '@/railway/TrackGraph';
import { BlockManager } from '@/railway/BlockManager';
import { SwitchController } from '@/railway/SwitchController';
import { RouteReservation } from '@/railway/RouteReservation';
import { TrainSimulation } from '@/railway/TrainSimulation';

describe('Switch self-lock and wait-for self-cycles', () => {
  it('lets lockForTrain align SW-2 when the requesting train is the only occupant', () => {
    const switches = new SwitchController();
    expect(switches.lockForTrain('SW-2', 'TRN-03', 'diverge')).toBe(true);
    switches.releaseTrainLock('SW-2', 'TRN-03');
    expect(switches.getState('SW-2')?.branch).toBe('diverge');

    switches.updatePhysicalOccupancy(new Map([['SW-2', 'TRN-02']]));

    // A different train must still be refused
    expect(switches.lockForTrain('SW-2', 'TRN-04', 'main')).toBe(false);
    expect(switches.getState('SW-2')?.branch).toBe('diverge');

    // The occupant may align the conservative conflict-zone approach
    expect(switches.lockForTrain('SW-2', 'TRN-02', 'main')).toBe(true);
    expect(switches.getState('SW-2')?.branch).toBe('main');
    expect(switches.getLockOwnerTrain('SW-2')).toBe('TRN-02');
  });

  it('does not flag a train waiting on itself as a circular-wait deadlock', () => {
    const routes = new RouteReservation(
      new TrackGraph(),
      new BlockManager(),
      new SwitchController()
    );

    const selfWait = routes.detectDeadlocksAndAlerts(
      [
        {
          trainId: 'TRN-02',
          blockedDuration: 5,
          blockingReason: 'Switch SW-2 locked by TRN-02',
          waitingOnTrainId: 'TRN-02',
          waitingAtLocation: 'SW-2',
        },
      ],
      null
    );
    expect(selfWait.some((a) => a.includes('circular wait'))).toBe(false);

    const twoTrainCycle = routes.detectDeadlocksAndAlerts(
      [
        {
          trainId: 'TRN-01',
          blockedDuration: 5,
          blockingReason: 'Yielding at SW-2 to TRN-02',
          waitingOnTrainId: 'TRN-02',
          waitingAtLocation: 'SW-2',
        },
        {
          trainId: 'TRN-02',
          blockedDuration: 5,
          blockingReason: 'Yielding at SW-2 to TRN-01',
          waitingOnTrainId: 'TRN-01',
          waitingAtLocation: 'SW-2',
        },
      ],
      null
    );
    expect(
      twoTrainCycle.some(
        (a) =>
          a.includes('circular wait') &&
          a.includes('TRN-01') &&
          a.includes('TRN-02')
      )
    ).toBe(true);
  });

  it('does not self-deadlock TRN-02 at SW-2 under normal service', () => {
    const sim = new TrainSimulation();
    sim.init();

    const seCurveLen = sim.getTrackEdgeLength('E_A_SE_CURVE');
    let enteredEastTunnel = false;
    let minDistToSw2WhileBlocked = Infinity;

    for (let i = 0; i < 60 * 40; i++) {
      sim.update(1 / 60);
      const snap = sim.getSnapshot();

      expect(
        snap.activeAlerts.some((a) =>
          /circular wait between (TRN-\d+) -> \1/.test(a)
        )
      ).toBe(false);

      const t2 = snap.trains.find((t) => t.id === 'TRN-02')!;
      if (t2.edgeId === 'E_A_EAST_TUNNEL') {
        enteredEastTunnel = true;
      }
      if (t2.edgeId === 'E_A_SE_CURVE' && t2.blockingReason) {
        const distToEnd = seCurveLen - t2.distanceOnEdge;
        if (distToEnd < minDistToSw2WhileBlocked) {
          minDistToSw2WhileBlocked = distToEnd;
        }
      }
    }

    expect(enteredEastTunnel).toBe(true);
    expect(minDistToSw2WhileBlocked).toBeGreaterThan(1.35);
  });
});
