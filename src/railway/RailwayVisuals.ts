import * as THREE from 'three';
import { INITIAL_TRAINS } from '@/core/WorldLayout';
import { CrossingVisuals } from '@/railway/CrossingVisuals';
import { SignalVisuals } from '@/railway/SignalVisuals';
import { SwitchVisuals } from '@/railway/SwitchVisuals';
import { TrackGeometryBuilder } from '@/railway/TrackGeometry';
import { TrainFactory, type TrainVisualInstance } from '@/railway/TrainFactory';
import type {
  IRailwayVisuals,
  ISimulationEngine,
  PickableTarget,
  QualityPreset,
  QualitySettings,
  SimulationSnapshot,
} from '@/types/contracts';

/**
 * Top-level railway visuals subsystem implementing IRailwayVisuals.
 * Owns brass track permanent way & Grand Viaduct, museum-grade procedural
 * passenger and freight trains, interactive 3D signals, animated turnout
 * switches, and hero pedestrian crossings.
 */
export class RailwayVisuals implements IRailwayVisuals {
  readonly group: THREE.Group;

  private trackBuilder: TrackGeometryBuilder | null = null;
  private trainFactory: TrainFactory | null = null;
  private signalVisuals: SignalVisuals | null = null;
  private switchVisuals: SwitchVisuals | null = null;
  private crossingVisuals: CrossingVisuals | null = null;

  private readonly trainsGroup: THREE.Group;
  private readonly trains = new Map<string, TrainVisualInstance>();
  private readonly pickables: PickableTarget[] = [];

  private hoveredTarget: PickableTarget | null = null;
  private selectedTarget: PickableTarget | null = null;
  private initialized = false;
  private disposed = false;
  private quality: QualityPreset = 'medium';

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'RailwayVisualsRoot';
    this.trainsGroup = new THREE.Group();
    this.trainsGroup.name = 'Trains';
  }

  init(scene: THREE.Scene, simulation?: ISimulationEngine): void {
    if (this.initialized || this.disposed) return;
    this.initialized = true;

    // 1. Brass track network, sleepers, clips, ballast, Grand Brass Viaduct, route ribbons
    this.trackBuilder = new TrackGeometryBuilder(simulation);
    this.group.add(this.trackBuilder.group);

    // 2. Animated turnout switches (SW-1, SW-2, SW-3)
    this.switchVisuals = new SwitchVisuals();
    this.group.add(this.switchVisuals.group);

    // 3. Interactive 3D railway signals (10 signals incl. dwarf & elevated)
    this.signalVisuals = new SignalVisuals();
    this.group.add(this.signalVisuals.group);

    // 4. Hero & secondary pedestrian crossings (CR-1, CR-2, CR-3)
    this.crossingVisuals = new CrossingVisuals();
    this.group.add(this.crossingVisuals.group);

    // 5. Museum-grade procedural passenger & freight trains
    this.trainFactory = new TrainFactory();
    this.trainsGroup.add(this.trainFactory.sharedInstancesGroup);
    this.group.add(this.trainsGroup);
    for (const cfg of INITIAL_TRAINS) {
      const trainInst = this.trainFactory.createTrain(cfg);
      this.trains.set(cfg.id, trainInst);
      this.trainsGroup.add(trainInst.root);
    }

    // Build unified pickables registry (signals, switches, crossings, trains)
    this.rebuildPickables();

    scene.add(this.group);

    // Perform initial frame-0 sync if simulation already has a snapshot ready
    const initialSnapshot = simulation?.getSnapshot?.();
    if (initialSnapshot) {
      this.update(0.016, 0, initialSnapshot);
    }
  }

  update(dt: number, elapsedTime: number, snapshot: SimulationSnapshot, cameraPosition?: THREE.Vector3): void {
    if (!this.initialized || this.disposed) return;

    this.trackBuilder?.update(elapsedTime, snapshot);
    this.signalVisuals?.update(elapsedTime, snapshot);
    this.switchVisuals?.update(dt, elapsedTime, snapshot);
    this.crossingVisuals?.update(dt, elapsedTime, snapshot);

    const activeIds = new Set<string>();
    for (const trainSnap of snapshot.trains) {
      activeIds.add(trainSnap.id);
      const inst = this.trains.get(trainSnap.id);
      if (inst) {
        inst.root.visible = true;
        inst.update(trainSnap, elapsedTime, this.quality, cameraPosition);
      }
    }

    for (const [id, inst] of this.trains) {
      if (!activeIds.has(id)) {
        inst.root.visible = false;
      }
    }

    this.trainFactory?.flushDynamicInstances();
  }

  setQuality(quality: QualitySettings): void {
    this.quality = quality.preset;
    const shadows = quality.shadowsEnabled;
    this.trackBuilder?.setShadowsEnabled(shadows);
    this.signalVisuals?.setShadowsEnabled(shadows);
    this.switchVisuals?.setShadowsEnabled(shadows);
    this.crossingVisuals?.setShadowsEnabled(shadows);

    this.trainsGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = shadows && Boolean(obj.userData['castsTrainShadow']);
        obj.receiveShadow = shadows;
      }
    });
  }

  getTrainObject(trainId: string): THREE.Object3D | null {
    const train = this.trains.get(trainId);
    if (!train) return null;
    return train.cars[0]?.group ?? train.root;
  }

  getPickables(): readonly PickableTarget[] {
    return this.pickables;
  }

  setHoveredTarget(target: PickableTarget | null): void {
    this.hoveredTarget = target;
    this.applyInteractionHighlights();
  }

  setSelectedTarget(target: PickableTarget | null): void {
    this.selectedTarget = target;
    this.applyInteractionHighlights();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.group.parent?.remove(this.group);

    this.trackBuilder?.dispose();
    this.signalVisuals?.dispose();
    this.switchVisuals?.dispose();
    this.crossingVisuals?.dispose();
    this.trainFactory?.dispose();

    this.trackBuilder = null;
    this.signalVisuals = null;
    this.switchVisuals = null;
    this.crossingVisuals = null;
    this.trainFactory = null;
    this.trains.clear();
    this.pickables.length = 0;
  }

  private rebuildPickables(): void {
    this.pickables.length = 0;

    if (this.signalVisuals) {
      this.pickables.push(...this.signalVisuals.getPickables());
    }
    if (this.switchVisuals) {
      this.pickables.push(...this.switchVisuals.getPickables());
    }
    if (this.crossingVisuals) {
      this.pickables.push(...this.crossingVisuals.getPickables());
    }
    for (const [id, inst] of this.trains) {
      this.pickables.push({
        type: 'train',
        id,
        label: inst.config.name,
        object: inst.root,
      });
    }
  }

  private applyInteractionHighlights(): void {
    const hoverSignalId = this.hoveredTarget?.type === 'signal' ? this.hoveredTarget.id : null;
    const selectSignalId = this.selectedTarget?.type === 'signal' ? this.selectedTarget.id : null;
    this.signalVisuals?.setHoveredId(hoverSignalId);
    this.signalVisuals?.setSelectedId(selectSignalId);

    const hoverSwitchId = this.hoveredTarget?.type === 'switch' ? this.hoveredTarget.id : null;
    const selectSwitchId = this.selectedTarget?.type === 'switch' ? this.selectedTarget.id : null;
    this.switchVisuals?.setHoveredId(hoverSwitchId);
    this.switchVisuals?.setSelectedId(selectSwitchId);

    const hoverCrossingId =
      this.hoveredTarget?.type === 'crossing' ? this.hoveredTarget.id : null;
    const selectCrossingId =
      this.selectedTarget?.type === 'crossing' ? this.selectedTarget.id : null;
    this.crossingVisuals?.setHoveredId(hoverCrossingId);
    this.crossingVisuals?.setSelectedId(selectCrossingId);

    const hoverTrainId = this.hoveredTarget?.type === 'train' ? this.hoveredTarget.id : null;
    const selectTrainId = this.selectedTarget?.type === 'train' ? this.selectedTarget.id : null;
    for (const [id, inst] of this.trains) {
      inst.setHighlight(id === hoverTrainId, id === selectTrainId);
    }
  }
}
