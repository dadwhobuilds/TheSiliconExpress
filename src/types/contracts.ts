import type * as THREE from 'three';

export type Vec3Tuple = readonly [number, number, number];
export type QuatTuple = readonly [number, number, number, number];

export type TrackLevel = 'ground' | 'elevated' | 'siding';
export type TrackLoopId = 'loop_a' | 'loop_b' | 'loop_c' | 'siding';
export type TrackNodeType =
  | 'junction'
  | 'station'
  | 'waypoint'
  | 'tunnel_portal'
  | 'buffer_stop';

export interface TrackNode {
  readonly id: string;
  readonly position: Vec3Tuple;
  readonly level: TrackLevel;
  readonly type: TrackNodeType;
  readonly connectedEdges: readonly string[];
  readonly switchId?: string;
  readonly label?: string;
}

export interface TrackEdge {
  readonly id: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly level: TrackLevel;
  readonly loopId: TrackLoopId;
  readonly waypoints: readonly Vec3Tuple[];
  readonly speedLimit: number;
  readonly blockId: string;
  readonly bidirectional?: boolean;
  readonly isBridge?: boolean;
  readonly isTunnel?: boolean;
  readonly isStationTrack?: boolean;
  readonly stationId?: string;
  /** Superelevation bank angle in radians on curves (positive = bank inward). */
  readonly cant?: number;
}

export type SwitchBranch = 'main' | 'diverge';

export interface SwitchDefinition {
  readonly id: string;
  readonly nodeId: string;
  readonly label: string;
  readonly position: Vec3Tuple;
  readonly entryEdgeId: string;
  readonly mainEdgeId: string;
  readonly divergeEdgeId: string;
  readonly defaultBranch: SwitchBranch;
  /** True when two incoming tracks merge into one outgoing track. */
  readonly isConverging?: boolean;
}

export interface SwitchState {
  readonly id: string;
  readonly branch: SwitchBranch;
  readonly targetBranch: SwitchBranch;
  /** 0 = main, 1 = diverge (smoothly animated for blade visual). */
  readonly bladePosition: number;
  readonly locked: boolean;
  readonly lockedByTrainId: string | null;
  readonly manualOverride: boolean;
}

export type SignalAspect = 'red' | 'amber' | 'green';
export type SignalControlMode =
  | 'auto'
  | 'manual_red'
  | 'manual_green'
  | 'route_locked';

export interface SignalDefinition {
  readonly id: string;
  readonly label: string;
  readonly edgeId: string;
  /** Normalized [0..1] distance along edge where train stops / reads aspect. */
  readonly distanceFraction: number;
  readonly position: Vec3Tuple;
  readonly facingDirection: Vec3Tuple;
  readonly protectedBlockId: string;
  readonly nextSignalId?: string;
  readonly isDwarf?: boolean;
  readonly crossingId?: string;
  readonly switchId?: string;
}

export interface SignalState {
  readonly id: string;
  readonly aspect: SignalAspect;
  readonly controlMode: SignalControlMode;
  readonly protectedBlockId: string;
  readonly reason: string;
}

export interface SignalBlock {
  readonly id: string;
  readonly edgeIds: readonly string[];
  readonly occupiedByTrainId: string | null;
  readonly reservedByTrainId: string | null;
  readonly signalId: string;
}

export type CrossingState =
  | 'rail_permitted'
  | 'pedestrian_requested'
  | 'train_clearing'
  | 'gates_opening'
  | 'pedestrians_crossing'
  | 'pedestrians_clearing'
  | 'gates_closing'
  | 'rail_restoring';

export interface CrossingDefinition {
  readonly id: string;
  readonly label: string;
  readonly position: Vec3Tuple;
  readonly edgeId: string;
  /** Normalized [0..1] position along edge where the crossing intersects the track. */
  readonly distanceFraction: number;
  readonly trackTangent: Vec3Tuple;
  /** Unit normal perpendicular to track along which pedestrians cross. */
  readonly walkwayNormal: Vec3Tuple;
  readonly width: number;
  readonly gateSpan: number;
  readonly signalIds: readonly string[];
  readonly isHero?: boolean;
}

export interface CrossingSnapshot {
  readonly id: string;
  readonly state: CrossingState;
  /** 0 = horizontal (closed to pedestrians, rail open), 1 = vertical (open to pedestrians). */
  readonly gateOpenRatio: number;
  readonly bellActive: boolean;
  readonly warningFlashOn: boolean;
  readonly waitingPedestrians: number;
  readonly crossingPedestrians: number;
  readonly approachingTrainId: string | null;
  readonly timeInState: number;
}

export interface StationDefinition {
  readonly id: string;
  readonly name: string;
  readonly shortCode: string;
  readonly position: Vec3Tuple;
  readonly level: TrackLevel;
  readonly edgeId: string;
  readonly stopFraction: number;
  readonly platformSide: 'left' | 'right' | 'both';
  readonly platformLength: number;
  readonly platformWidth: number;
  readonly defaultDwellSeconds: number;
  readonly capacity: number;
}

export type TrainBehavioralState =
  | 'cruising'
  | 'approaching_station'
  | 'docking'
  | 'boarding'
  | 'departing'
  | 'approaching_signal'
  | 'waiting_signal'
  | 'approaching_crossing'
  | 'waiting_crossing'
  | 'accelerating'
  | 'maintenance_idle'
  | 'emergency_stop';

export type TrainServiceType = 'express' | 'local' | 'freight_maintenance';

export interface TrainConfig {
  readonly id: string;
  readonly name: string;
  readonly serviceType: TrainServiceType;
  readonly routeLoop: TrackLoopId;
  readonly carCount: number;
  readonly carLength: number;
  readonly carWidth: number;
  readonly carHeight: number;
  readonly bogieSpacing: number;
  readonly couplingGap: number;
  readonly maxSpeed: number;
  readonly acceleration: number;
  readonly deceleration: number;
  readonly emergencyDeceleration: number;
  readonly initialEdgeId: string;
  readonly initialDistance: number;
  readonly liveryPrimary: string;
  readonly liveryAccent: string;
  readonly liveryRoof: string;
  readonly destinationStations: readonly string[];
}

export interface CarPose {
  readonly carIndex: number;
  readonly isLead: boolean;
  readonly isTail: boolean;
  readonly position: Vec3Tuple;
  readonly tangent: Vec3Tuple;
  readonly up: Vec3Tuple;
  readonly quaternion: QuatTuple;
  readonly bogieFrontPos: Vec3Tuple;
  readonly bogieRearPos: Vec3Tuple;
  readonly bogieFrontTangent?: Vec3Tuple;
  readonly bogieRearTangent?: Vec3Tuple;
  readonly doorOpenAmount: number;
  readonly interiorLightIntensity: number;
  readonly headlightIntensity: number;
  readonly taillightIntensity: number;
}

export interface TrainSnapshot {
  readonly id: string;
  readonly name: string;
  readonly serviceType: TrainServiceType;
  readonly state: TrainBehavioralState;
  readonly edgeId: string;
  readonly distanceOnEdge: number;
  readonly totalDistanceTraveled: number;
  readonly speed: number;
  readonly targetSpeed: number;
  readonly maxSpeed: number;
  readonly direction: 1 | -1;
  readonly doorOpenAmount: number;
  readonly passengerLoad: number;
  readonly passengerCapacity: number;
  readonly nextStationId: string | null;
  readonly currentStationId: string | null;
  readonly dwellRemaining: number;
  readonly blockingReason: string | null;
  readonly currentBlockId: string;
  readonly cars: readonly CarPose[];
}

export type ScenarioId =
  | 'normal'
  | 'rush_hour'
  | 'night'
  | 'maintenance'
  | 'workload'
  | 'quiet';

export type QualityPreset = 'low' | 'medium' | 'high' | 'cinematic';

export type CameraPresetId =
  | 'exterior'
  | 'overview'
  | 'macro_junction'
  | 'signature_macro'
  | 'crossing'
  | 'central_station'
  | 'follow_train'
  | 'driver'
  | 'free'
  | 'director';

export interface CameraPresetConfig {
  readonly id: CameraPresetId;
  readonly label: string;
  readonly shortcutKey: string;
  readonly position: Vec3Tuple;
  readonly target: Vec3Tuple;
  readonly fov: number;
  readonly dofFocusDistance: number;
  readonly dofAperture: number;
  readonly description: string;
}

export interface SimulationSnapshot {
  readonly simTime: number;
  readonly timeScale: number;
  readonly paused: boolean;
  readonly scenario: ScenarioId;
  readonly trains: readonly TrainSnapshot[];
  readonly signals: Readonly<Record<string, SignalState>>;
  readonly switches: Readonly<Record<string, SwitchState>>;
  readonly crossings: Readonly<Record<string, CrossingSnapshot>>;
  readonly blocks: Readonly<Record<string, SignalBlock>>;
  readonly activeAlerts: readonly string[];
}

export interface PerformanceMetrics {
  readonly fps: number;
  readonly frameTimeMs: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
  readonly activeTrains: number;
  readonly activePedestrians: number;
}

export interface AudioSettings {
  readonly muted: boolean;
  readonly masterVolume: number;
  readonly ambientVolume: number;
  readonly trainVolume: number;
  readonly uiVolume: number;
}

export interface QualitySettings {
  readonly preset: QualityPreset;
  readonly maxPixelRatio: number;
  readonly shadowMapSize: number;
  readonly shadowsEnabled: boolean;
  readonly bloomEnabled: boolean;
  readonly bloomStrength: number;
  readonly bloomRadius: number;
  readonly bloomThreshold: number;
  readonly dofEnabled: boolean;
  readonly smaaEnabled: boolean;
  readonly maxPedestrians: number;
  readonly particleDensity: number;
  readonly glassTransmission: boolean;
}

export interface ScenarioConfig {
  readonly id: ScenarioId;
  readonly label: string;
  readonly description: string;
  readonly trainSpeedMultiplier: number;
  readonly dwellMultiplier: number;
  readonly crowdDensity: number;
  readonly fanRpmMultiplier: number;
  readonly deskLampIntensity: number;
  readonly interiorLightMultiplier: number;
  readonly ramPulseSpeed: number;
  readonly cpuHeatIntensity: number;
  readonly ambientTint: string;
}

export type PickableEntityType =
  | 'train'
  | 'signal'
  | 'switch'
  | 'crossing'
  | 'station'
  | 'fan'
  | 'hardware';

export interface PickableTarget {
  readonly type: PickableEntityType;
  readonly id: string;
  readonly label: string;
  readonly object?: THREE.Object3D;
  readonly worldPosition?: Vec3Tuple;
}

export interface TrackSample {
  readonly position: THREE.Vector3;
  readonly tangent: THREE.Vector3;
  readonly up: THREE.Vector3;
  readonly distance: number;
  readonly edgeId: string;
}

// ---------------------------------------------------------------------------
// Module Integration Contracts
// ---------------------------------------------------------------------------

export interface ISimulationEngine {
  init(): void;
  update(dt: number): void;
  getSnapshot(): SimulationSnapshot;
  setScenario(scenario: ScenarioId): void;
  setTimeScale(scale: number): void;
  setPaused(paused: boolean): void;
  toggleSignalOverride(signalId: string): SignalState | null;
  setSignalMode(signalId: string, mode: SignalControlMode): SignalState | null;
  toggleSwitch(switchId: string): SwitchState | null;
  setSwitchBranch(switchId: string, branch: SwitchBranch): SwitchState | null;
  requestPedestrianCrossing(crossingId: string, pedestrianCount?: number): boolean;
  reportCrossingPedestrianCounts?(
    crossingId: string,
    waitingCount: number,
    crossingCount: number
  ): void;
  toggleTrainHold(trainId: string): boolean;
  getTrackEdgeLength?(edgeId: string): number;
  sampleTrackEdge?(edgeId: string, distance: number): TrackSample | null;
  reset(): void;
  dispose(): void;
}

export interface IWorldScene {
  readonly group: THREE.Group;
  init(scene: THREE.Scene): void;
  update(dt: number, elapsedTime: number, scenario: ScenarioConfig): void;
  setQuality(quality: QualitySettings): void;
  setGlassVisible?(visible: boolean): void;
  getPickables?(): readonly PickableTarget[];
  dispose(): void;
}

export interface IRailwayVisuals {
  readonly group: THREE.Group;
  init(scene: THREE.Scene, simulation?: ISimulationEngine): void;
  update(dt: number, elapsedTime: number, snapshot: SimulationSnapshot, cameraPosition?: THREE.Vector3): void;
  setQuality(quality: QualitySettings): void;
  getTrainObject?(trainId: string): THREE.Object3D | null;
  getPickables?(): readonly PickableTarget[];
  dispose(): void;
}

export interface ICrowdSystem {
  readonly group: THREE.Group;
  init(scene: THREE.Scene, simulation?: ISimulationEngine): void;
  update(
    dt: number,
    elapsedTime: number,
    snapshot: SimulationSnapshot,
    scenario: ScenarioConfig,
    camera?: THREE.PerspectiveCamera
  ): void;
  setQuality(quality: QualitySettings): void;
  getActiveCount(): number;
  dispose(): void;
}

export interface ICameraSystem {
  readonly camera: THREE.PerspectiveCamera;
  init(camera: THREE.PerspectiveCamera, domElement: HTMLElement): void;
  update(dt: number, elapsedTime: number, snapshot: SimulationSnapshot | null): void;
  setPreset(preset: CameraPresetId, instant?: boolean): void;
  getPreset(): CameraPresetId;
  followTrain(trainId: string, mode?: 'follow_train' | 'driver'): void;
  getFollowedTrainId(): string | null;
  focusPoint(target: Vec3Tuple, distance?: number): void;
  setDirectorMode(enabled: boolean): void;
  isDirectorMode(): boolean;
  resize(width: number, height: number): void;
  dispose(): void;
}

export interface IRenderPipeline {
  init(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    quality: QualitySettings
  ): void;
  render(dt: number, frameTimeMs?: number): void;
  setQuality(quality: QualitySettings): void;
  setDofFocus?(focusDistance: number, aperture?: number, preset?: CameraPresetId): void;
  getLastSceneStats?(): { drawCalls: number; triangles: number };
  resize(width: number, height: number, pixelRatio: number): void;
  dispose(): void;
}

export interface IInteractionController {
  init(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
    scene: THREE.Scene
  ): void;
  registerPickables(targets: readonly PickableTarget[]): void;
  getSelectedTarget(): PickableTarget | null;
  getHoveredTarget(): PickableTarget | null;
  clearSelection(): void;
  update(dt: number): void;
  dispose(): void;
}

export interface IAudioEngine {
  init(): void;
  unlock(): Promise<void>;
  update(
    dt: number,
    snapshot: SimulationSnapshot | null,
    cameraPosition: Vec3Tuple,
    scenario: ScenarioConfig
  ): void;
  setSettings(partial: Partial<AudioSettings>): void;
  getSettings(): AudioSettings;
  playUiClick?(): void;
  playSwitchThrow?(): void;
  playCrossingBell?(crossingId: string): void;
  playTrainHorn?(trainId: string): void;
  dispose(): void;
}

export interface IUIManager {
  init(container: HTMLElement): void;
  update(
    snapshot: SimulationSnapshot | null,
    metrics: PerformanceMetrics,
    state: UIViewState
  ): void;
  setSelectedEntity(target: PickableTarget | null): void;
  setHudVisible(visible: boolean): void;
  isHudVisible(): boolean;
  showToast(message: string, tone?: 'info' | 'warning' | 'success'): void;
  dispose(): void;
}

export interface UIViewState {
  readonly scenario: ScenarioId;
  readonly quality: QualityPreset;
  readonly cameraPreset: CameraPresetId;
  readonly followedTrainId: string | null;
  readonly directorMode: boolean;
  readonly paused: boolean;
  readonly timeScale: number;
  readonly audio: AudioSettings;
  readonly glassVisible: boolean;
}
