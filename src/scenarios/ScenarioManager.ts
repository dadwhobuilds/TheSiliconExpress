import type { ScenarioConfig, ScenarioId } from '@/types/contracts';
import { getScenarioConfig, SCENARIO_CONFIGS } from '@/core/Config';

export interface ScenarioOperationalDirectives {
  readonly scenario: ScenarioId;
  readonly config: ScenarioConfig;
  /** Whether TRN-05 should actively haul copper freight onto Loop A. */
  readonly freightActive: boolean;
  /** Periodic copper freight dispatch interval in seconds (null = never or continuous). */
  readonly freightDispatchIntervalSec: number | null;
  /** Blocks closed for scheduled maintenance work (trains reroute cleanly). */
  readonly maintenanceClosedBlocks: readonly string[];
  /** Base headlight intensity for active trains. */
  readonly headlightBase: number;
  /** Minimum pedestrian crossing walk phase duration (seconds). */
  readonly crossingMinWalkSec: number;
  /** Optional scenario status banner alert (empty if normal operation). */
  readonly operationalNotice: string | null;
}

/**
 * Manages active scenario state and maps each ScenarioId into deterministic
 * operational parameters for railway scheduling, maintenance rerouting,
 * freight dispatch, and lighting multipliers.
 */
export class ScenarioManager {
  private currentScenario: ScenarioId = 'normal';

  constructor(initialScenario: ScenarioId = 'normal') {
    this.currentScenario = initialScenario;
  }

  getScenario(): ScenarioId {
    return this.currentScenario;
  }

  getConfig(): ScenarioConfig {
    return getScenarioConfig(this.currentScenario);
  }

  setScenario(scenario: ScenarioId): ScenarioOperationalDirectives {
    if (scenario in SCENARIO_CONFIGS) {
      this.currentScenario = scenario;
    }
    return this.getDirectives();
  }

  getDirectives(): ScenarioOperationalDirectives {
    const config = this.getConfig();

    switch (this.currentScenario) {
      case 'normal':
        return {
          scenario: 'normal',
          config,
          freightActive: false,
          freightDispatchIntervalSec: 45,
          maintenanceClosedBlocks: [],
          headlightBase: 0.9,
          crossingMinWalkSec: 3.0,
          operationalNotice: null,
        };

      case 'rush_hour':
        return {
          scenario: 'rush_hour',
          config,
          freightActive: false,
          freightDispatchIntervalSec: null,
          maintenanceClosedBlocks: [],
          headlightBase: 0.95,
          crossingMinWalkSec: 3.2,
          operationalNotice: null,
        };

      case 'night':
        return {
          scenario: 'night',
          config,
          freightActive: false,
          freightDispatchIntervalSec: null,
          maintenanceClosedBlocks: [],
          headlightBase: 1.35,
          crossingMinWalkSec: 2.8,
          operationalNotice: null,
        };

      case 'maintenance':
        return {
          scenario: 'maintenance',
          config,
          freightActive: false,
          freightDispatchIntervalSec: null,
          maintenanceClosedBlocks: ['BLK_CENTRAL_HALL'],
          headlightBase: 1.0,
          crossingMinWalkSec: 3.0,
          operationalNotice:
            'Maintenance window active on Silicon Central (BLK_CENTRAL_HALL) — trains rerouting via Loop A',
        };

      case 'workload':
        return {
          scenario: 'workload',
          config,
          freightActive: true,
          freightDispatchIntervalSec: 6,
          maintenanceClosedBlocks: [],
          headlightBase: 1.1,
          crossingMinWalkSec: 2.6,
          operationalNotice: null,
        };

      case 'quiet':
        return {
          scenario: 'quiet',
          config,
          freightActive: false,
          freightDispatchIntervalSec: null,
          maintenanceClosedBlocks: [],
          headlightBase: 0.85,
          crossingMinWalkSec: 3.2,
          operationalNotice: null,
        };
    }
  }
}
