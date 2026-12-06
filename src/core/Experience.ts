import * as THREE from 'three';
import type {
  AudioSettings,
  CameraPresetId,
  IAudioEngine,
  ICameraSystem,
  ICrowdSystem,
  IInteractionController,
  IRailwayVisuals,
  IRenderPipeline,
  ISimulationEngine,
  IUIManager,
  IWorldScene,
  PerformanceMetrics,
  PickableTarget,
  QualityPreset,
  ScenarioConfig,
  ScenarioId,
  SignalControlMode,
  SimulationSnapshot,
  SwitchBranch,
  UIViewState,
  Vec3Tuple,
} from '@/types/contracts';
import {
  DEFAULT_APP_CONFIG,
  getQualitySettings,
  getScenarioConfig,
  type AppConfig,
} from '@/core/Config';
import { EventBus } from '@/core/EventBus';
import { Renderer } from '@/core/Renderer';
import { Time } from '@/core/Time';
import { CAMERA_PRESETS, CASE_BOUNDS, SIGNATURE_OVERLOOK, TRACK_EDGES } from '@/core/WorldLayout';
import type { IntroEventType } from '@/camera/IntroSequence';
import { SIGNATURE_FILM_PREROLL } from '@/camera/SignatureMacroSequence';
import {
  isDepthOfFieldMode,
  isRenderDiagnosticMode,
  type DepthOfFieldMode,
  type PostProcessingPipeline,
} from '@/rendering/PostProcessing';
import type {
  InteractionCallbacks,
  PointerScreenPos,
  QuickActionType,
} from '@/interaction/InteractionManager';
import type { FramingAspect } from '@/ui/PresentationMode';

export interface LightingSubsystem {
  init(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    quality: ReturnType<typeof getQualitySettings>
  ): void;
  update(dt: number, elapsedTime: number, scenario: ScenarioConfig, preset: CameraPresetId): void;
  setQuality(quality: ReturnType<typeof getQualitySettings>): void;
  withCameraLights?<T>(preset: CameraPresetId, prepare: () => T): T;
  dispose(): void;
}

export interface AtmosphereSubsystem {
  init(scene: THREE.Scene, quality: ReturnType<typeof getQualitySettings>): void;
  setCoffeeSteamAnchor(anchor: Vec3Tuple): void;
  update(dt: number, elapsedTime: number, scenario?: ScenarioConfig): void;
  setQuality(quality: ReturnType<typeof getQualitySettings>): void;
  dispose(): void;
}

export interface WorldSceneExtended extends IWorldScene {
  setGlassOpacity?(alpha: number): void;
  getSteamAnchor?(): THREE.Vector3;
}

export interface RailwayVisualsExtended extends IRailwayVisuals {
  setHoveredTarget?(target: PickableTarget | null): void;
  setSelectedTarget?(target: PickableTarget | null): void;
}

export interface CameraSystemExtended extends ICameraSystem {
  playIntro?(options?: { force?: boolean; onComplete?: () => void }): void;
  skipIntro?(): void;
  replayIntro?(onComplete?: () => void): void;
  isIntroPlaying?(): boolean;
  setOnGlassOpacityChange?(cb: ((alpha: number) => void) | null): void;
  setOnIntroEvent?(cb: ((event: IntroEventType) => void) | null): void;
  getFocusDistance?(): number;
  getAperture?(): number;
  playSignatureSequence?(options?: { fixedFocus?: boolean }): void;
  stopSignatureSequence?(): void;
  isSignatureSequencePlaying?(): boolean;
  setSignatureFixedFocus?(fixed: boolean): void;
}

export interface InteractionExtended extends IInteractionController {
  setCallbacks?(callbacks: InteractionCallbacks): void;
  selectById?(id: string): PickableTarget | null;
  selectTarget?(target: PickableTarget | null): void;
}

export interface UIManagerExtended extends IUIManager {
  setIntroActive?(active: boolean): void;
  setHoveredEntity?(target: PickableTarget | null, screenPos?: PointerScreenPos | null): void;
  toggleMap?(force?: boolean): boolean;
  isMapOpen?(): boolean;
  dismissContextualPanel?(): boolean;
  togglePresentationMode?(force?: boolean): boolean;
  isPresentationMode?(): boolean;
  setPortraitMode?(enabled: boolean): void;
}

export interface ExperienceModules {
  simulation?: ISimulationEngine;
  world?: WorldSceneExtended;
  railway?: RailwayVisualsExtended;
  crowd?: ICrowdSystem;
  cameraSystem?: CameraSystemExtended;
  lighting?: LightingSubsystem;
  atmosphere?: AtmosphereSubsystem;
  renderPipeline?: IRenderPipeline & Partial<Pick<PostProcessingPipeline,
    'setDiagnosticMode' | 'setDofMode' | 'setResolutionScale' | 'getRenderSettings' | 'precompileSceneObject'>>;
  interaction?: InteractionExtended;
  audio?: IAudioEngine;
  ui?: UIManagerExtended;
}

const WELCOME_TOAST =
  'Welcome to Silicon Express. Select a signal to control the railway.';

/**
 * Top-level runtime orchestrator for PROJECT: SILICON EXPRESS.
 * Wires shared core systems (Renderer, Scene, Camera, Time, EventBus) to all
 * specialist subsystems: simulation, world, railway visuals, crowd, lighting,
 * atmosphere, post-processing, camera director, interaction, audio, and UI.
 */
export class Experience {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: Renderer;
  readonly time: Time;
  readonly events: EventBus;

  private readonly canvasHost: HTMLElement;
  private readonly uiRoot: HTMLElement;
  private readonly config: AppConfig;
  private modules: ExperienceModules = {};

  private scenario: ScenarioId;
  private quality: QualityPreset;
  private cameraPreset: CameraPresetId;
  private glassVisible: boolean;
  private audioSettings: AudioSettings;

  private rafId: number | null = null;
  private disposed = false;
  private fallbackGroup: THREE.Group | null = null;
  private lastSnapshot: SimulationSnapshot | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private boundResize: () => void;

  private wasIntroPlaying = false;
  private welcomeToastShown = false;
  private showcaseTimers: number[] = [];
  private showcaseActive = false;
  private filmOwnsRedSignal = false;
  private fixedMacroFocus = false;

  constructor(
    canvasHost: HTMLElement,
    uiRoot: HTMLElement,
    modules: ExperienceModules = {},
    partialConfig: Partial<AppConfig> = {}
  ) {
    this.canvasHost = canvasHost;
    this.uiRoot = uiRoot;
    this.config = { ...DEFAULT_APP_CONFIG, ...partialConfig };
    this.modules = { ...modules };

    this.scenario = this.config.initialScenario;
    this.quality = this.config.initialQuality;
    this.cameraPreset = this.config.initialCameraPreset;
    this.glassVisible = this.config.initialGlassVisible;
    this.audioSettings = { ...this.config.initialAudio };

    this.events = new EventBus();
    this.time = new Time(0.05);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#090a0e');

    const width = Math.max(1, canvasHost.clientWidth || window.innerWidth);
    const height = Math.max(1, canvasHost.clientHeight || window.innerHeight);
    const initialCam = CAMERA_PRESETS[this.cameraPreset];
    this.camera = new THREE.PerspectiveCamera(initialCam.fov, width / height, 0.08, 160);
    this.camera.position.set(...initialCam.position);
    this.camera.lookAt(...initialCam.target);

    this.renderer = new Renderer(canvasHost, getQualitySettings(this.quality));

    this.boundResize = () => this.handleResize();
    window.addEventListener('resize', this.boundResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.boundResize);
      this.resizeObserver.observe(this.canvasHost);
    }
  }

  init(): void {
    const qualitySettings = getQualitySettings(this.quality);

    // 1. Studio PMREM lighting rig first so scene.environment is ready for PBR materials
    if (this.modules.lighting) {
      this.modules.lighting.init(this.scene, this.renderer.instance, qualitySettings);
    }

    // 2. Deterministic railway simulation
    if (this.modules.simulation) {
      this.modules.simulation.init();
      this.modules.simulation.setScenario(this.scenario);
      this.lastSnapshot = this.modules.simulation.getSnapshot();
    }

    // 3. Desk, PC chassis, motherboards, hardware monuments, stations, city props
    if (this.modules.world) {
      this.modules.world.init(this.scene);
      this.modules.world.setQuality(qualitySettings);
      this.modules.world.setGlassVisible?.(this.glassVisible);
      this.modules.world.setGlassOpacity?.(this.glassVisible ? 1 : 0);
    } else {
      this.buildBootstrapPreview();
    }

    // 4. Atmospheric dust motes & desk coffee cup steam anchored to WorldScene
    if (this.modules.atmosphere) {
      const steamAnchor = this.modules.world?.getSteamAnchor?.();
      if (steamAnchor) {
        this.modules.atmosphere.setCoffeeSteamAnchor([
          steamAnchor.x,
          steamAnchor.y,
          steamAnchor.z,
        ]);
      }
      this.modules.atmosphere.init(this.scene, qualitySettings);
    }

    // 5. Brass track, viaduct, signals, switches, crossings, procedural trains
    if (this.modules.railway) {
      this.modules.railway.init(this.scene, this.modules.simulation);
      this.modules.railway.setQuality(qualitySettings);
    }

    // 6. Dual-LOD miniature citizen crowd system
    if (this.modules.crowd) {
      this.modules.crowd.init(this.scene, this.modules.simulation);
      this.modules.crowd.setQuality(qualitySettings);
    }

    // 7. Camera director & intro hooks
    if (this.modules.cameraSystem) {
      this.modules.cameraSystem.init(this.camera, this.renderer.domElement);
      this.modules.cameraSystem.setPreset(this.cameraPreset, true);

      this.modules.cameraSystem.setOnGlassOpacityChange?.((alpha) => {
        if (!this.glassVisible) {
          this.modules.world?.setGlassOpacity?.(0);
          return;
        }
        this.modules.world?.setGlassOpacity?.(alpha);
      });

      this.modules.cameraSystem.setOnIntroEvent?.((evt) => {
        if (evt === 'crossing_showcase') {
          this.requestCrossing('CR-1', 6);
        }
      });
    }

    // 8. Depth-aware photographic post-processing and output conversion
    if (this.modules.renderPipeline) {
      this.modules.renderPipeline.init(
        this.renderer.instance,
        this.scene,
        this.camera,
        qualitySettings
      );
      this.configureRenderingFromUrl();
    }

    // 9. Procedural Web Audio engine
    if (this.modules.audio) {
      this.modules.audio.init();
      this.modules.audio.setSettings(this.audioSettings);
    }

    // 10. Luxury obsidian-and-brass HUD
    if (this.modules.ui) {
      this.modules.ui.init(this.uiRoot);
    }

    // 11. 3D raycast picking & keyboard shortcuts
    if (this.modules.interaction) {
      this.wireInteractionCallbacks();
      this.modules.interaction.init(this.camera, this.renderer.domElement, this.scene);
      this.refreshPickables();
    }

    this.handleResize();

    // 12. Automatic cinematic intro on boot unless ?skipIntro=1 is present
    const skipIntroParam = this.shouldSkipIntroFromUrl();
    if (!skipIntroParam && this.modules.cameraSystem?.playIntro) {
      this.wasIntroPlaying = true;
      this.modules.ui?.setIntroActive?.(true);
      this.modules.cameraSystem.playIntro({
        onComplete: () => this.handleIntroEnded(),
      });
    } else {
      this.modules.world?.setGlassOpacity?.(this.glassVisible ? 1 : 0);
      this.modules.ui?.setIntroActive?.(false);
    }
  }

  async precompileCrowdMaterials(): Promise<void> {
    const { crowd, lighting, renderPipeline } = this.modules;
    if (!crowd || !renderPipeline?.precompileSceneObject) return;

    // Three traverses both LOD groups for compilation, including hidden meshes.
    const compile = () => renderPipeline.precompileSceneObject!(crowd.group);
    if (lighting?.withCameraLights) {
      await lighting.withCameraLights('overview', compile);
      await lighting.withCameraLights('signature_macro', compile);
    } else {
      await compile();
    }
  }

  private shouldSkipIntroFromUrl(): boolean {
    if (typeof window === 'undefined') return true;
    const params = new URLSearchParams(window.location.search);
    const val = params.get('skipIntro');
    return val === '1' || val === 'true';
  }

  private configureRenderingFromUrl(): void {
    const params = new URLSearchParams(window.location.search);
    const pipeline = this.modules.renderPipeline;
    const diagnostic = params.get('renderDiag');
    const depthOfField = params.get('dof');
    const scale = params.get('renderScale');
    if (isRenderDiagnosticMode(diagnostic)) pipeline?.setDiagnosticMode?.(diagnostic);
    if (isDepthOfFieldMode(depthOfField)) this.setDepthOfFieldMode(depthOfField);
    if (scale !== null && Number.isFinite(Number(scale)) && Number(scale) > 0) {
      pipeline?.setResolutionScale?.(Number(scale));
    }
    this.setSignatureFixedFocus(params.get('macroFocus') === 'fixed');
  }

  private wireInteractionCallbacks(): void {
    this.modules.interaction?.setCallbacks?.({
      onHoverChange: (target, screenPos) => {
        this.modules.ui?.setHoveredEntity?.(target, screenPos);
        this.modules.railway?.setHoveredTarget?.(target);
        this.events.emit('interaction:hovered', { target });
      },
      onSelect: (target) => {
        void this.modules.audio?.unlock();
        if (target) {
          this.modules.audio?.playUiClick?.();
        }
        this.modules.ui?.setSelectedEntity(target);
        this.modules.railway?.setSelectedTarget?.(target);
        this.events.emit('interaction:selected', { target });
      },
      onQuickAction: (target, action: QuickActionType) => {
        void this.modules.audio?.unlock();
        this.handleQuickAction(target, action);
      },
      onTogglePause: () => {
        void this.modules.audio?.unlock();
        this.setPaused(!this.time.isPaused);
      },
      onSetCameraPreset: (preset) => {
        void this.modules.audio?.unlock();
        this.setCameraPreset(preset);
      },
      onReplayIntro: () => {
        void this.modules.audio?.unlock();
        this.replayIntro();
      },
      onPlaySignatureSequence: (holdRed) => {
        void this.modules.audio?.unlock();
        this.playSignatureSequence({ holdRed });
      },
      onToggleMap: () => {
        void this.modules.audio?.unlock();
        this.modules.audio?.playUiClick?.();
        this.modules.ui?.toggleMap?.();
      },
      onToggleHud: () => {
        void this.modules.audio?.unlock();
        if (this.modules.ui) {
          const next = !this.modules.ui.isHudVisible();
          this.modules.ui.setHudVisible(next);
          this.events.emit('ui:hudToggled', { visible: next });
        }
      },
      onTogglePresentation: () => {
        void this.modules.audio?.unlock();
        this.modules.audio?.playUiClick?.();
        this.modules.ui?.togglePresentationMode?.();
      },
      onEscape: () => {
        if (this.modules.cameraSystem?.isIntroPlaying?.()) {
          this.skipIntro();
          return;
        }
        if (this.isSignatureSequencePlaying()) {
          this.stopSignatureSequence();
          return;
        }
        if (this.modules.ui?.isPresentationMode?.()) {
          this.setPresentationMode(false);
          return;
        }
        if (this.modules.ui?.dismissContextualPanel?.()) {
          return;
        }
        if (this.modules.ui?.isMapOpen?.()) {
          this.modules.ui.toggleMap?.(false);
          return;
        }
        this.clearSelection();
      },
    });
  }

  private handleQuickAction(target: PickableTarget, action: QuickActionType): void {
    switch (action) {
      case 'toggle_signal':
        this.toggleSignal(target.id);
        break;
      case 'toggle_switch':
        this.toggleSwitch(target.id);
        break;
      case 'request_crossing':
        this.requestCrossing(target.id, 6);
        break;
      case 'focus_train':
        this.followTrain(target.id, 'follow_train');
        break;
    }
  }

  private handleIntroEnded(): void {
    this.wasIntroPlaying = false;
    this.modules.world?.setGlassOpacity?.(this.glassVisible ? 1 : 0);
    this.modules.ui?.setIntroActive?.(false);
    if (!this.welcomeToastShown) {
      this.welcomeToastShown = true;
      this.modules.ui?.showToast(WELCOME_TOAST, 'info');
    }
  }

  refreshPickables(): void {
    if (!this.modules.interaction) return;
    const targets: PickableTarget[] = [];
    if (this.modules.world?.getPickables) {
      targets.push(...this.modules.world.getPickables());
    }
    if (this.modules.railway?.getPickables) {
      targets.push(...this.modules.railway.getPickables());
    }
    this.modules.interaction.registerPickables(targets);
  }

  start(): void {
    if (this.rafId !== null || this.disposed) return;
    const loop = (timestampMs: number) => {
      if (this.disposed) return;
      this.rafId = window.requestAnimationFrame(loop);
      this.frame(timestampMs);
    };
    this.rafId = window.requestAnimationFrame(loop);
  }

  stop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private frame(timestampMs: number): void {
    const { rawDt, simDt } = this.time.tick(timestampMs, this.isSignatureSequencePlaying() ? 0.1 : undefined);
    const elapsedWall = this.time.elapsedWall;
    const scenarioCfg = getScenarioConfig(this.scenario);

    if (this.modules.simulation) {
      if (simDt > 0) {
        this.modules.simulation.update(simDt);
      }
      this.lastSnapshot = this.modules.simulation.getSnapshot();
    }

    if (this.modules.lighting) {
      this.modules.lighting.update(rawDt, elapsedWall, scenarioCfg, this.cameraPreset);
    }

    if (this.modules.world) {
      this.modules.world.update(rawDt, elapsedWall, scenarioCfg);
    }

    if (this.modules.atmosphere) {
      this.modules.atmosphere.update(rawDt, elapsedWall, scenarioCfg);
    }

    if (this.modules.railway && this.lastSnapshot) {
      this.modules.railway.update(rawDt, elapsedWall, this.lastSnapshot, this.camera.position);
    }

    if (this.modules.crowd && this.lastSnapshot) {
      this.modules.crowd.update(simDt, elapsedWall, this.lastSnapshot, scenarioCfg, this.camera);
    }

    if (this.modules.cameraSystem) {
      this.modules.cameraSystem.update(rawDt, elapsedWall, this.lastSnapshot);
      if (this.filmOwnsRedSignal && !this.isSignatureSequencePlaying()) {
        this.releaseFilmSignal();
      }

      const introPlaying = this.modules.cameraSystem.isIntroPlaying?.() ?? false;
      this.modules.ui?.setIntroActive?.(introPlaying);
      if (this.wasIntroPlaying && !introPlaying) {
        this.handleIntroEnded();
      } else {
        this.wasIntroPlaying = introPlaying;
      }

      if (
        this.modules.renderPipeline?.setDofFocus &&
        this.modules.cameraSystem.getFocusDistance &&
        this.modules.cameraSystem.getAperture
      ) {
        this.modules.renderPipeline.setDofFocus(
          this.modules.cameraSystem.getFocusDistance(),
          this.modules.cameraSystem.getAperture(),
          this.cameraPreset
        );
      }
    }

    if (this.modules.interaction) {
      this.modules.interaction.update(rawDt);
    }

    if (this.modules.audio) {
      const pos = this.camera.position;
      this.modules.audio.update(
        rawDt,
        this.lastSnapshot,
        [pos.x, pos.y, pos.z],
        scenarioCfg
      );
    }

    if (this.modules.renderPipeline) {
      const presentation = this.modules.ui?.isPresentationMode?.();
      this.modules.renderPipeline.render(rawDt, presentation ? undefined : this.time.frameTimeMs);
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    if (this.modules.ui) {
      this.modules.ui.update(
        this.lastSnapshot,
        this.getPerformanceMetrics(),
        this.getUIViewState()
      );
    }
  }

  handleResize(): void {
    const width = Math.max(1, this.canvasHost.clientWidth || window.innerWidth);
    const height = Math.max(1, this.canvasHost.clientHeight || window.innerHeight);
    const { pixelRatio } = this.renderer.resize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.modules.cameraSystem?.resize(width, height);
    this.modules.renderPipeline?.resize(width, height, pixelRatio);
  }

  // -------------------------------------------------------------------------
  // Public Control API (consumed by UI, keyboard shortcuts, and E2E tests)
  // -------------------------------------------------------------------------

  setScenario(scenario: ScenarioId): void {
    this.stopSignatureSequence();
    this.scenario = scenario;
    this.modules.simulation?.setScenario(scenario);
    this.events.emit('sim:scenarioChanged', { scenario });
  }

  setQualityPreset(quality: QualityPreset): void {
    this.quality = quality;
    const settings = getQualitySettings(quality);
    this.renderer.applyQuality(settings);
    this.modules.lighting?.setQuality(settings);
    this.modules.atmosphere?.setQuality(settings);
    this.modules.world?.setQuality(settings);
    this.modules.railway?.setQuality(settings);
    this.modules.crowd?.setQuality(settings);
    this.modules.renderPipeline?.setQuality(settings);
    this.events.emit('render:qualityChanged', { quality });
  }

  setDepthOfFieldMode(mode: DepthOfFieldMode): void {
    this.modules.renderPipeline?.setDofMode?.(mode);
  }

  getRenderSettings() {
    return this.modules.renderPipeline?.getRenderSettings?.() ?? null;
  }

  setSignatureFixedFocus(fixed: boolean): void {
    this.fixedMacroFocus = fixed;
    this.modules.cameraSystem?.setSignatureFixedFocus?.(fixed);
  }

  playSignatureSequence({ holdRed = false, fixedFocus = this.fixedMacroFocus } = {}): void {
    const simulation = this.modules.simulation;
    const camera = this.modules.cameraSystem;
    if (!simulation || !camera?.playSignatureSequence) return;

    this.cancelShowcase();
    this.stopSignatureSequence();
    if (camera.isIntroPlaying?.()) this.skipIntro();
    this.setScenario('normal');
    this.setTimeScale(1);
    this.setPaused(false);
    simulation.reset();
    this.clearSelection();
    if (holdRed) {
      this.setSignalMode(SIGNATURE_OVERLOOK.signalId, 'manual_red');
      this.filmOwnsRedSignal = true;
    }

    const step = 1 / 60;
    for (let frame = 0; frame < Math.round(SIGNATURE_FILM_PREROLL / step); frame++) {
      simulation.update(step);
    }
    this.lastSnapshot = simulation.getSnapshot();
    this.cameraPreset = 'signature_macro';
    camera.playSignatureSequence({ fixedFocus });
    this.events.emit('camera:presetChanged', { preset: 'signature_macro' });
  }

  isSignatureSequencePlaying(): boolean {
    return this.modules.cameraSystem?.isSignatureSequencePlaying?.() ?? false;
  }

  stopSignatureSequence(): void {
    this.modules.cameraSystem?.stopSignatureSequence?.();
    this.releaseFilmSignal();
  }

  private releaseFilmSignal(): void {
    if (!this.filmOwnsRedSignal) return;
    this.filmOwnsRedSignal = false;
    this.setSignalMode(SIGNATURE_OVERLOOK.signalId, 'auto');
  }

  setCameraPreset(preset: CameraPresetId, instant = false): void {
    this.stopSignatureSequence();
    if (!this.showcaseActive) {
      this.cancelShowcase();
    }
    this.cameraPreset = preset;
    if (this.modules.cameraSystem) {
      this.modules.cameraSystem.setPreset(preset, instant);
    } else {
      const cfg = CAMERA_PRESETS[preset];
      this.camera.fov = cfg.fov;
      this.camera.position.set(...cfg.position);
      this.camera.lookAt(...cfg.target);
      this.camera.updateProjectionMatrix();
    }
    this.events.emit('camera:presetChanged', { preset });
  }

  followTrain(trainId: string, mode: 'follow_train' | 'driver' = 'follow_train'): void {
    this.stopSignatureSequence();
    this.cameraPreset = mode;
    this.modules.cameraSystem?.followTrain(trainId, mode);
    this.events.emit('camera:followTrain', { trainId, mode });
  }

  setPaused(paused: boolean): void {
    this.time.setPaused(paused);
    this.modules.simulation?.setPaused(paused);
    this.events.emit('sim:pauseChanged', { paused });
  }

  setTimeScale(scale: number): void {
    this.time.setTimeScale(scale);
    this.modules.simulation?.setTimeScale(scale);
    this.events.emit('sim:timeScaleChanged', { timeScale: this.time.scale });
  }

  setGlassVisible(visible: boolean): void {
    this.glassVisible = visible;
    this.modules.world?.setGlassVisible?.(visible);
    this.modules.world?.setGlassOpacity?.(visible ? 1 : 0);
    this.events.emit('world:glassToggled', { visible });
  }

  toggleSignal(signalId: string): void {
    if (signalId === SIGNATURE_OVERLOOK.signalId) this.filmOwnsRedSignal = false;
    const next = this.modules.simulation?.toggleSignalOverride(signalId);
    if (next) {
      this.lastSnapshot = this.modules.simulation?.getSnapshot() ?? this.lastSnapshot;
      this.modules.audio?.playUiClick?.();
      this.events.emit('sim:signalChanged', { signalId, aspect: next.aspect });
    }
  }

  setSignalMode(signalId: string, mode: SignalControlMode): void {
    if (signalId === SIGNATURE_OVERLOOK.signalId) this.filmOwnsRedSignal = false;
    const next = this.modules.simulation?.setSignalMode(signalId, mode);
    if (next) {
      this.lastSnapshot = this.modules.simulation?.getSnapshot() ?? this.lastSnapshot;
      this.modules.audio?.playUiClick?.();
      this.events.emit('sim:signalChanged', { signalId, aspect: next.aspect });
    }
  }

  toggleSwitch(switchId: string, explicitBranch?: SwitchBranch): void {
    const next = explicitBranch
      ? this.modules.simulation?.setSwitchBranch(switchId, explicitBranch)
      : this.modules.simulation?.toggleSwitch(switchId);
    if (next) {
      this.lastSnapshot = this.modules.simulation?.getSnapshot() ?? this.lastSnapshot;
      this.modules.audio?.playSwitchThrow?.();
      this.events.emit('sim:switchChanged', { switchId, branch: next.branch });
    }
  }

  requestCrossing(crossingId: string, pedestrianCount = 6): boolean {
    const accepted =
      this.modules.simulation?.requestPedestrianCrossing(crossingId, pedestrianCount) ?? false;
    if (accepted) {
      this.lastSnapshot = this.modules.simulation?.getSnapshot() ?? this.lastSnapshot;
      this.modules.audio?.playCrossingBell?.(crossingId);
    }
    return accepted;
  }

  toggleTrainHold(trainId: string): boolean {
    const held = this.modules.simulation?.toggleTrainHold(trainId) ?? false;
    this.lastSnapshot = this.modules.simulation?.getSnapshot() ?? this.lastSnapshot;
    this.modules.audio?.playUiClick?.();
    return held;
  }

  playTrainHorn(trainId: string): void {
    void this.modules.audio?.unlock();
    this.modules.audio?.playTrainHorn?.(trainId);
  }

  playUiClick(): void {
    void this.modules.audio?.unlock();
    this.modules.audio?.playUiClick?.();
  }

  selectEntityById(id: string | null): PickableTarget | null {
    if (!id) {
      this.clearSelection();
      return null;
    }
    const found = this.modules.interaction?.selectById?.(id) ?? null;
    if (!found) {
      this.modules.ui?.setSelectedEntity(null);
      this.modules.railway?.setSelectedTarget?.(null);
    }
    return found;
  }

  selectTarget(target: PickableTarget | null): void {
    if (this.modules.interaction?.selectTarget) {
      this.modules.interaction.selectTarget(target);
    } else {
      this.modules.ui?.setSelectedEntity(target);
      this.modules.railway?.setSelectedTarget?.(target);
      this.events.emit('interaction:selected', { target });
    }
  }

  clearSelection(): void {
    this.modules.interaction?.clearSelection();
    this.modules.ui?.setSelectedEntity(null);
    this.modules.railway?.setSelectedTarget?.(null);
  }

  replayIntro(): void {
    this.stopSignatureSequence();
    this.cancelShowcase();
    this.clearSelection();
    if (!this.modules.cameraSystem?.replayIntro) return;
    this.wasIntroPlaying = true;
    this.modules.ui?.setIntroActive?.(true);
    this.modules.cameraSystem.replayIntro(() => this.handleIntroEnded());
  }

  skipIntro(): void {
    if (this.modules.cameraSystem?.skipIntro) {
      this.modules.cameraSystem.skipIntro();
    }
    this.handleIntroEnded();
  }

  resetWorld(): void {
    this.stopSignatureSequence();
    this.cancelShowcase();
    this.setPaused(false);
    this.setTimeScale(1.0);
    this.setScenario('normal');
    this.modules.simulation?.reset();
    this.lastSnapshot = this.modules.simulation?.getSnapshot() ?? null;
    this.clearSelection();
    this.setGlassVisible(true);
    this.setCameraPreset('overview');
    this.events.emit('sim:reset', {});
    this.modules.ui?.showToast('Silicon Express simulation reset to default schedule.', 'info');
  }

  setPresentationMode(enabled: boolean): void {
    this.modules.ui?.togglePresentationMode?.(enabled);
  }

  setFraming(aspect: FramingAspect): void {
    if (aspect !== 'full' && !this.modules.ui?.isPresentationMode?.()) {
      this.modules.ui?.togglePresentationMode?.(true);
    }

    const testId =
      aspect === '16x9'
        ? 'btn-landscape-mode'
        : aspect === '9x16'
          ? 'btn-portrait-mode'
          : 'btn-full-frame';

    const btn = this.uiRoot.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
    if (btn) {
      btn.click();
    } else {
      const host = this.canvasHost;
      host.classList.toggle('se-frame-16x9', aspect === '16x9');
      host.classList.toggle('se-frame-9x16', aspect === '9x16');
      this.handleResize();
    }
  }

  /**
   * Deterministic 8-step showcase choreography:
   * 1. Exterior desk vista -> 2. Macro Copper Junction -> 3. Hold Red SIG_CR1_WEST
   * -> 4. Frame Hero Crossing as train halts -> 5. Request CR-1 pedestrian crossing
   * -> 6. Watch citizens cross safely -> 7. Release signal & chase moving train
   * -> 8. Grand interior overview reveal.
   */
  startDeterministicShowcase(): void {
    this.cancelShowcase();
    this.showcaseActive = true;

    if (this.modules.cameraSystem?.isIntroPlaying?.()) {
      this.skipIntro();
    }

    this.setPaused(false);
    this.setTimeScale(1.0);

    const schedule = (delayMs: number, fn: () => void) => {
      const id = window.setTimeout(() => {
        if (!this.disposed && this.showcaseActive) {
          fn();
        }
      }, delayMs);
      this.showcaseTimers.push(id);
    };

    // Step 1: Exterior desktop reveal
    this.modules.ui?.showToast('Showcase 1/8 — Desktop Chassis Exterior', 'info');
    this.setCameraPreset('exterior');

    // Step 2: Glide to Copper Junction macro
    schedule(3000, () => {
      this.modules.ui?.showToast('Showcase 2/8 — Copper Junction Turnout', 'info');
      this.setCameraPreset('macro_junction');
    });

    // Step 3: Hold Red on Hero Crossing signal SIG_CR1_WEST
    schedule(5800, () => {
      this.modules.ui?.showToast('Showcase 3/8 — Holding Signal SIG_CR1_WEST Red', 'warning');
      this.setSignalMode('SIG_CR1_WEST', 'manual_red');
      this.selectEntityById('SIG_CR1_WEST');
    });

    // Step 4: Frame Hero Crossing as train decelerates to a stop
    schedule(8600, () => {
      this.modules.ui?.showToast('Showcase 4/8 — Train Halting Before Hero Crossing', 'info');
      this.setCameraPreset('crossing');
    });

    // Step 5: Trigger Hero Pedestrian Crossing CR-1
    schedule(12000, () => {
      this.modules.ui?.showToast('Showcase 5/8 — Opening Pedestrian Crossing CR-1', 'success');
      this.requestCrossing('CR-1', 8);
    });

    // Step 6: Hold on commuters crossing safely behind raised barrier gates
    schedule(15200, () => {
      this.modules.ui?.showToast('Showcase 6/8 — Miniature Citizens Crossing Safely', 'info');
      this.clearSelection();
    });

    // Step 7: Restore automatic signaling and chase an express train
    schedule(20200, () => {
      this.modules.ui?.showToast('Showcase 7/8 — Restoring Auto Signals & Train Chase', 'info');
      this.setSignalMode('SIG_CR1_WEST', 'auto');
      this.followTrain('TRN-01', 'follow_train');
    });

    // Step 8: Grand interior overview reveal
    schedule(24600, () => {
      this.setCameraPreset('overview');
      this.showcaseActive = false;
      this.showcaseTimers = [];
      this.modules.ui?.showToast('Showcase 8/8 — Silicon Express Grand Overview', 'success');
    });
  }

  cancelShowcase(): void {
    this.showcaseActive = false;
    for (const id of this.showcaseTimers) {
      window.clearTimeout(id);
    }
    this.showcaseTimers = [];
  }

  captureScreenshot(): string | null {
    try {
      // Force an immediate render so the WebGL backbuffer is fresh before readback
      if (this.modules.renderPipeline) {
        this.modules.renderPipeline.render(0);
      } else {
        this.renderer.render(this.scene, this.camera);
      }

      const dataUrl = this.renderer.domElement.toDataURL('image/png');
      const link = document.createElement('a');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      link.download = `silicon-express-${stamp}.png`;
      link.href = dataUrl;
      link.click();
      this.modules.ui?.showToast('Screenshot saved as PNG.', 'success');
      return dataUrl;
    } catch {
      this.modules.ui?.showToast('Unable to export PNG from WebGL canvas.', 'warning');
      return null;
    }
  }

  setAudioSettings(partial: Partial<AudioSettings>): void {
    this.audioSettings = { ...this.audioSettings, ...partial };
    if (!this.audioSettings.muted) {
      void this.modules.audio?.unlock();
    }
    this.modules.audio?.setSettings(this.audioSettings);
    this.events.emit('audio:settingsChanged', { settings: this.audioSettings });
  }

  getSnapshot(): SimulationSnapshot | null {
    return this.lastSnapshot;
  }

  getPerformanceMetrics(): PerformanceMetrics {
    const rendererStats = this.renderer.getRenderStats();
    const pipelineStats = this.modules.renderPipeline?.getLastSceneStats?.();
    const hasPipelineStats =
      pipelineStats !== undefined &&
      (pipelineStats.drawCalls > 0 || pipelineStats.triangles > 0);

    return {
      fps: Math.round(this.time.fps),
      frameTimeMs: Number(this.time.frameTimeMs.toFixed(2)),
      drawCalls: hasPipelineStats ? pipelineStats.drawCalls : rendererStats.drawCalls,
      triangles: hasPipelineStats ? pipelineStats.triangles : rendererStats.triangles,
      geometries: rendererStats.geometries,
      textures: rendererStats.textures,
      activeTrains: this.lastSnapshot?.trains.length ?? 0,
      activePedestrians: this.modules.crowd?.getActiveCount() ?? 0,
    };
  }

  getMetrics(): PerformanceMetrics {
    return this.getPerformanceMetrics();
  }

  getUIViewState(): UIViewState {
    return {
      scenario: this.scenario,
      quality: this.quality,
      cameraPreset: this.modules.cameraSystem?.getPreset() ?? this.cameraPreset,
      followedTrainId: this.modules.cameraSystem?.getFollowedTrainId() ?? null,
      directorMode: this.modules.cameraSystem?.isDirectorMode() ?? false,
      paused: this.time.isPaused,
      timeScale: this.time.scale,
      audio: this.audioSettings,
      glassVisible: this.glassVisible,
    };
  }

  /**
   * Minimal golden-lit spatial wireframe shown only when no IWorldScene module
   * has been wired yet (Milestone 1 bootstrap / headless unit harness).
   */
  private buildBootstrapPreview(): void {
    const group = new THREE.Group();
    group.name = 'BootstrapSpatialPreview';

    const ambient = new THREE.AmbientLight('#ffe8c4', 0.55);
    const key = new THREE.DirectionalLight('#ffd296', 1.2);
    key.position.set(-8, 14, 12);
    group.add(ambient, key);

    const deckGeom = new THREE.PlaneGeometry(20, 12);
    const deckMat = new THREE.MeshStandardMaterial({
      color: '#11161c',
      roughness: 0.72,
      metalness: 0.28,
    });
    const deck = new THREE.Mesh(deckGeom, deckMat);
    deck.rotation.x = -Math.PI / 2;
    group.add(deck);

    const caseBox = new THREE.BoxGeometry(
      CASE_BOUNDS.interiorMaxX - CASE_BOUNDS.interiorMinX,
      CASE_BOUNDS.interiorMaxY - CASE_BOUNDS.interiorMinY,
      CASE_BOUNDS.interiorMaxZ - CASE_BOUNDS.interiorMinZ
    );
    const caseEdges = new THREE.EdgesGeometry(caseBox);
    const caseWire = new THREE.LineSegments(
      caseEdges,
      new THREE.LineBasicMaterial({ color: '#d4a359', transparent: true, opacity: 0.35 })
    );
    caseWire.position.set(0, 7, 0);
    group.add(caseWire);

    for (const edge of TRACK_EDGES) {
      const pts = edge.waypoints.map(([x, y, z]) => new THREE.Vector3(x, y + 0.06, z));
      const curve = new THREE.CatmullRomCurve3(pts);
      const sampled = curve.getPoints(32);
      const lineGeom = new THREE.BufferGeometry().setFromPoints(sampled);
      const color =
        edge.level === 'elevated'
          ? '#f0c472'
          : edge.level === 'siding'
            ? '#88a4c0'
            : '#d48a46';
      const line = new THREE.Line(lineGeom, new THREE.LineBasicMaterial({ color }));
      group.add(line);
    }

    this.fallbackGroup = group;
    this.scene.add(group);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.cancelShowcase();

    window.removeEventListener('resize', this.boundResize);
    this.resizeObserver?.disconnect();

    this.modules.ui?.dispose();
    this.modules.audio?.dispose();
    this.modules.interaction?.dispose();
    this.modules.renderPipeline?.dispose();
    this.modules.cameraSystem?.dispose();
    this.modules.crowd?.dispose();
    this.modules.railway?.dispose();
    this.modules.atmosphere?.dispose();
    this.modules.world?.dispose();
    this.modules.lighting?.dispose();
    this.modules.simulation?.dispose();

    if (this.fallbackGroup) {
      this.scene.remove(this.fallbackGroup);
      this.fallbackGroup = null;
    }

    this.events.clear();
    this.renderer.dispose();
  }
}
