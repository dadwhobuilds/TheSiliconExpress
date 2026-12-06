import type {
  AudioSettings,
  CameraPresetId,
  CrossingState,
  PickableTarget,
  QualityPreset,
  ScenarioId,
  SignalAspect,
  SwitchBranch,
} from '@/types/contracts';

export interface SiliconExpressEventMap {
  'sim:scenarioChanged': { scenario: ScenarioId };
  'sim:pauseChanged': { paused: boolean };
  'sim:timeScaleChanged': { timeScale: number };
  'sim:signalChanged': { signalId: string; aspect: SignalAspect };
  'sim:switchChanged': { switchId: string; branch: SwitchBranch };
  'sim:crossingStateChanged': { crossingId: string; state: CrossingState };
  'sim:trainArrived': { trainId: string; stationId: string };
  'sim:trainDeparted': { trainId: string; stationId: string };
  'sim:reset': Record<string, never>;
  'camera:presetChanged': { preset: CameraPresetId };
  'camera:followTrain': { trainId: string | null; mode: 'follow_train' | 'driver' };
  'camera:directorChanged': { enabled: boolean };
  'render:qualityChanged': { quality: QualityPreset };
  'world:glassToggled': { visible: boolean };
  'interaction:selected': { target: PickableTarget | null };
  'interaction:hovered': { target: PickableTarget | null };
  'audio:settingsChanged': { settings: AudioSettings };
  'ui:toast': { message: string; tone?: 'info' | 'warning' | 'success' };
  'ui:hudToggled': { visible: boolean };
}

type EventHandler<T> = (payload: T) => void;

/**
 * Strongly-typed pub/sub bus decoupling simulation, visuals, camera, audio, and UI.
 */
export class EventBus<Events extends object = SiliconExpressEventMap> {
  private listeners = new Map<keyof Events, Set<EventHandler<unknown>>>();

  on<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler as EventHandler<unknown>);
    return () => this.off(event, handler);
  }

  once<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): () => void {
    const wrapped: EventHandler<Events[K]> = (payload) => {
      this.off(event, wrapped);
      handler(payload);
    };
    return this.on(event, wrapped);
  }

  off<K extends keyof Events>(event: K, handler: EventHandler<Events[K]>): void {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(handler as EventHandler<unknown>);
    if (set.size === 0) {
      this.listeners.delete(event);
    }
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const handler of Array.from(set)) {
      (handler as EventHandler<Events[K]>)(payload);
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}
