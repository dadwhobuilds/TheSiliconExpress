import type {
  AudioSettings,
  CameraPresetId,
  IUIManager,
  PerformanceMetrics,
  PickableTarget,
  QualityPreset,
  ScenarioId,
  SignalControlMode,
  SimulationSnapshot,
  SwitchBranch,
  UIViewState,
} from '@/types/contracts';
import { SCENARIO_CONFIGS } from '@/core/Config';
import { CROSSINGS, SIGNALS, STATIONS } from '@/core/WorldLayout';
import type { PointerScreenPos } from '@/interaction/InteractionManager';
import { PresentationMode } from '@/ui/PresentationMode';
import { RailwayMap } from '@/ui/RailwayMap';
import { SignalPanel } from '@/ui/SignalPanel';
import { TrainPanel } from '@/ui/TrainPanel';

export interface UIActionHandlers {
  onTogglePause?: () => void;
  onSetTimeScale?: (scale: number) => void;
  onSetCameraPreset?: (preset: CameraPresetId) => void;
  onFollowTrain?: (trainId: string, mode?: 'follow_train' | 'driver') => void;
  onSetScenario?: (scenario: ScenarioId) => void;
  onSetQuality?: (quality: QualityPreset) => void;
  onSetAudio?: (partial: Partial<AudioSettings>) => void;
  onToggleGlass?: () => void;
  onReplayIntro?: () => void;
  onPlaySignatureSequence?: (holdRed: boolean) => void;
  onSkipIntro?: () => void;
  onResetWorld?: () => void;
  onSetSignalMode?: (signalId: string, mode: SignalControlMode) => void;
  onToggleSignal?: (signalId: string) => void;
  onToggleSwitch?: (switchId: string, branch?: SwitchBranch) => void;
  onRequestCrossing?: (crossingId: string) => void;
  onToggleTrainHold?: (trainId: string) => void;
  onStartShowcase?: () => void;
  onCaptureScreenshot?: () => void;
  onSelectTarget?: (target: PickableTarget | null) => void;
  onPlayUiClick?: () => void;
  onPlayTrainHorn?: (trainId: string) => void;
}

const DOCK_CAMERA_PRESETS: readonly { id: CameraPresetId; label: string; key: string }[] = [
  { id: 'exterior', label: 'Exterior', key: '1' },
  { id: 'overview', label: 'Overview', key: '2' },
  { id: 'macro_junction', label: 'Junction', key: '3' },
  { id: 'signature_macro', label: 'Signature Macro Shot', key: '0' },
  { id: 'crossing', label: 'Crossing', key: '4' },
  { id: 'central_station', label: 'Central', key: '5' },
  { id: 'director', label: 'Director', key: '9' },
];

const SCENARIO_OPTIONS: readonly { id: ScenarioId; label: string }[] = [
  { id: 'normal', label: 'Normal' },
  { id: 'rush_hour', label: 'Rush Hour' },
  { id: 'night', label: 'Night' },
  { id: 'maintenance', label: 'Maintenance' },
  { id: 'workload', label: 'Workload' },
  { id: 'quiet', label: 'Quiet' },
];

const QUALITY_OPTIONS: readonly { id: QualityPreset; label: string }[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Med' },
  { id: 'high', label: 'High' },
  { id: 'cinematic', label: 'Cine' },
];

const SPEED_OPTIONS: readonly { value: number; label: string; testId: string }[] = [
  { value: 0.5, label: '0.5×', testId: 'speed-0.5' },
  { value: 1, label: '1×', testId: 'speed-1' },
  { value: 2, label: '2×', testId: 'speed-2' },
];

/**
 * Restrained luxury obsidian-and-brass HUD controller for PROJECT: SILICON EXPRESS.
 * Keeps ≥90% of the 3D miniature railway viewport unobstructed while providing rich
 * live signal/train dispatch controls, schematic map, performance stats, and cinema mode.
 */
export class ControlPanel implements IUIManager {
  private handlers: UIActionHandlers;
  private container: HTMLElement | null = null;
  private rootEl: HTMLElement | null = null;

  private hudVisible = true;
  private introActive = false;
  private statsExpanded = false;
  private mixerOpen = false;
  private selectedEntity: PickableTarget | null = null;
  private panelFocusReturnEl: SVGElement | HTMLElement | null = null;
  private hoveredEntity: PickableTarget | null = null;
  private hoverPos: PointerScreenPos | null = null;
  private lastSnapshot: SimulationSnapshot | null = null;
  private lastMetrics: PerformanceMetrics | null = null;
  private lastState: UIViewState | null = null;

  // Sub-components
  private signalPanel: SignalPanel | null = null;
  private trainPanel: TrainPanel | null = null;
  private railwayMap: RailwayMap | null = null;
  private presentationMode: PresentationMode | null = null;

  // Key UI element references (mutated without DOM rebuilds)
  private hudLayerEl: HTMLElement | null = null;
  private scenarioSubEl: HTMLElement | null = null;
  private skipIntroBtn: HTMLButtonElement | null = null;
  private alertPillEl: HTMLElement | null = null;
  private alertTextEl: HTMLElement | null = null;
  private toastEl: HTMLElement | null = null;
  private toastTimerId: number | null = null;

  // Performance badge
  private perfSummaryBtn: HTMLButtonElement | null = null;
  private perfDetailsEl: HTMLElement | null = null;
  private perfFpsEl: HTMLElement | null = null;
  private perfFrameEl: HTMLElement | null = null;
  private perfDrawsEl: HTMLElement | null = null;
  private perfTrisEl: HTMLElement | null = null;
  private perfTrainsEl: HTMLElement | null = null;
  private perfCitizensEl: HTMLElement | null = null;

  // Bottom dock controls
  private pauseBtn: HTMLButtonElement | null = null;
  private speedBtns = new Map<number, HTMLButtonElement>();
  private presetBtns = new Map<CameraPresetId, HTMLButtonElement>();
  private scenarioSelect: HTMLSelectElement | null = null;
  private qualitySelect: HTMLSelectElement | null = null;
  private mapBtn: HTMLButtonElement | null = null;
  private audioBtn: HTMLButtonElement | null = null;
  private mixerPopoverEl: HTMLElement | null = null;
  private masterSlider: HTMLInputElement | null = null;
  private ambientSlider: HTMLInputElement | null = null;
  private trainSlider: HTMLInputElement | null = null;
  private glassBtn: HTMLButtonElement | null = null;
  private presentationBtn: HTMLButtonElement | null = null;

  // Hover tooltip
  private tooltipEl: HTMLElement | null = null;
  private tooltipEyebrowEl: HTMLElement | null = null;
  private tooltipTitleEl: HTMLElement | null = null;
  private tooltipMetaEl: HTMLElement | null = null;

  constructor(handlers: UIActionHandlers = {}) {
    this.handlers = { ...handlers };
  }

  setHandlers(handlers: UIActionHandlers): void {
    this.handlers = { ...this.handlers, ...handlers };
  }

  init(container: HTMLElement): void {
    if (this.rootEl) {
      this.dispose();
    }
    this.container = container;

    const root = document.createElement('div');
    root.className = 'se-ui-shell';
    this.rootEl = root;

    // HUD chrome container (hidden cleanly in Presentation Mode or with H key)
    const hudLayer = document.createElement('div');
    hudLayer.className = 'se-hud-layer';
    this.hudLayerEl = hudLayer;

    // 1. Top-Left: Brand watermark, Intro Skip pill, Active Alert pill, Toast banner
    const topLeft = this.buildTopLeft();

    // 2. Top-Right: Collapsible Performance Stats + Contextual Signal/Train panels
    const topRight = this.buildTopRight();

    // 3. Bottom-Left: Collapsible Schematic Railway Map
    const mapSlot = document.createElement('div');
    mapSlot.className = 'se-map-slot';
    this.railwayMap = new RailwayMap({
      onSelectEntity: (target) => {
        this.playClick();
        this.rememberMapFocusReturn(target);
        this.setSelectedEntity(target);
        this.handlers.onSelectTarget?.(target);
        if (target.type === 'signal' || target.type === 'switch' || target.type === 'crossing') {
          this.signalPanel?.focusPanel();
        }
      },
      onClose: () => {
        this.playClick();
        this.toggleMap(false);
      },
    });
    mapSlot.appendChild(this.railwayMap.element);

    // 4. Bottom-Center: Floating Luxury Control Dock
    const dockWrap = this.buildBottomDock();

    // 5. Floating 3D Hover Tooltip
    this.buildHoverTooltip();

    hudLayer.append(topLeft, topRight, mapSlot, dockWrap);
    if (this.tooltipEl) {
      hudLayer.appendChild(this.tooltipEl);
    }

    // 6. Presentation Mode bar (lives outside se-hud-layer so it stays accessible during Presentation Mode)
    this.presentationMode = new PresentationMode({
      onExit: () => {
        this.presentationBtn?.classList.remove('se-active');
        this.setHudVisible(true);
      },
      onStartShowcase: () => {
        this.playClick();
        this.handlers.onStartShowcase?.();
      },
      onCaptureScreenshot: () => {
        this.playClick();
        if (this.handlers.onCaptureScreenshot) {
          this.handlers.onCaptureScreenshot();
        } else {
          this.presentationMode?.downloadCanvasPng();
        }
      },
      onNotify: (msg, tone) => this.showToast(msg, tone),
    });

    root.append(hudLayer, this.presentationMode.element);
    this.container.appendChild(root);

    // Subtle welcome guidance hint
    this.showToast(
      'Welcome to Silicon Express. Select a signal to control the railway.',
      'info'
    );
  }

  update(
    snapshot: SimulationSnapshot | null,
    metrics: PerformanceMetrics,
    state: UIViewState
  ): void {
    this.lastSnapshot = snapshot;
    this.lastMetrics = metrics;
    this.lastState = state;

    if (!this.rootEl) return;

    // Scenario subtitle & select sync
    if (this.scenarioSubEl) {
      const cfg = SCENARIO_CONFIGS[state.scenario];
      this.scenarioSubEl.textContent = cfg ? cfg.label : state.scenario;
    }
    if (this.scenarioSelect && this.scenarioSelect.value !== state.scenario) {
      this.scenarioSelect.value = state.scenario;
    }

    // Quality select sync
    if (this.qualitySelect && this.qualitySelect.value !== state.quality) {
      this.qualitySelect.value = state.quality;
    }

    // Pause button
    if (this.pauseBtn) {
      this.pauseBtn.textContent = state.paused ? '▶ Play' : '❚❚ Pause';
      this.pauseBtn.classList.toggle('se-active', state.paused);
      this.pauseBtn.setAttribute('aria-pressed', String(state.paused));
    }

    // Speed pills
    for (const [val, btn] of this.speedBtns.entries()) {
      const active = Math.abs(state.timeScale - val) < 0.05;
      btn.classList.toggle('se-active', active);
    }

    // Camera preset pills
    for (const [id, btn] of this.presetBtns.entries()) {
      const active =
        id === 'director'
          ? state.directorMode || state.cameraPreset === 'director'
          : state.cameraPreset === id && !state.directorMode;
      btn.classList.toggle('se-active', active);
    }

    // Utility toggles
    if (this.audioBtn) {
      this.audioBtn.textContent = state.audio.muted ? '🔇' : '🔊';
      this.audioBtn.setAttribute(
        'aria-label',
        state.audio.muted ? 'Unmute procedural sound' : 'Mute procedural sound'
      );
      this.audioBtn.classList.toggle('se-active', !state.audio.muted);
    }
    if (this.masterSlider) {
      const v = String(Math.round(state.audio.masterVolume * 100));
      if (this.masterSlider.value !== v) this.masterSlider.value = v;
    }
    if (this.ambientSlider) {
      const v = String(Math.round(state.audio.ambientVolume * 100));
      if (this.ambientSlider.value !== v) this.ambientSlider.value = v;
    }
    if (this.trainSlider) {
      const v = String(Math.round(state.audio.trainVolume * 100));
      if (this.trainSlider.value !== v) this.trainSlider.value = v;
    }
    if (this.glassBtn) {
      this.glassBtn.classList.toggle('se-active', state.glassVisible);
      this.glassBtn.textContent = 'Glass';
      this.glassBtn.setAttribute('aria-pressed', String(state.glassVisible));
    }

    // Active alerts pill
    if (this.alertPillEl && this.alertTextEl) {
      const alerts = snapshot?.activeAlerts ?? [];
      if (alerts.length > 0) {
        this.alertPillEl.classList.remove('se-hidden');
        this.alertTextEl.textContent =
          alerts.length === 1 ? alerts[0] : `${alerts[0]} (+${alerts.length - 1})`;
      } else {
        this.alertPillEl.classList.add('se-hidden');
      }
    }

    // Performance stats badge
    if (this.perfSummaryBtn) {
      this.perfSummaryBtn.textContent = `${metrics.fps} FPS`;
      this.perfSummaryBtn.dataset.tier =
        metrics.fps >= 50 ? 'good' : metrics.fps >= 30 ? 'mid' : 'low';
    }
    if (this.statsExpanded) {
      this.renderPerfDetails(metrics);
    }

    // Contextual panels & schematic map
    this.signalPanel?.update(snapshot);
    this.trainPanel?.update(snapshot, state.followedTrainId, state.cameraPreset);
    this.railwayMap?.update(snapshot, this.selectedEntity?.id ?? null);

    // Live hover tooltip text update
    if (this.hoveredEntity && this.hoverPos) {
      this.refreshTooltipContent();
    }
  }

  setSelectedEntity(target: PickableTarget | null): void {
    const matching = target ? this.railwayMap?.getSignalButton(target.id) ?? null : null;
    if (this.panelFocusReturnEl && this.panelFocusReturnEl !== matching) {
      this.panelFocusReturnEl = null;
    }
    this.selectedEntity = target;
    this.signalPanel?.setTarget(target);
    this.trainPanel?.setTarget(target);

    if (target) {
      this.signalPanel?.update(this.lastSnapshot);
      this.trainPanel?.update(
        this.lastSnapshot,
        this.lastState?.followedTrainId ?? null,
        this.lastState?.cameraPreset ?? 'overview'
      );
    }
  }

  setHoveredEntity(
    target: PickableTarget | null,
    screenPos: PointerScreenPos | null = null
  ): void {
    this.hoveredEntity = target;
    this.hoverPos = screenPos;
    if (!this.tooltipEl) return;

    if (!target || !screenPos || !this.hudVisible || this.isPresentationMode()) {
      this.tooltipEl.classList.add('se-hidden');
      return;
    }

    this.refreshTooltipContent();
    this.tooltipEl.classList.remove('se-hidden');

    // Clamp tooltip position comfortably within viewport
    const margin = 16;
    const tipWidth = 230;
    const tipHeight = 76;
    const left = Math.min(window.innerWidth - tipWidth - margin, Math.max(margin, screenPos.x + 16));
    const top = Math.min(window.innerHeight - tipHeight - margin, Math.max(margin, screenPos.y - 14));
    this.tooltipEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  setIntroActive(active: boolean): void {
    this.introActive = active;
    this.skipIntroBtn?.classList.toggle('se-hidden', !active);
  }

  isIntroActive(): boolean {
    return this.introActive;
  }

  setHudVisible(visible: boolean): void {
    this.hudVisible = visible;
    this.hudLayerEl?.classList.toggle('se-hud-hidden', !visible);
    if (!visible) {
      this.tooltipEl?.classList.add('se-hidden');
    }
  }

  isHudVisible(): boolean {
    return this.hudVisible;
  }

  toggleMap(force?: boolean): boolean {
    if (!this.railwayMap) return false;
    const next = force !== undefined ? force : !this.railwayMap.isVisible();
    this.railwayMap.setVisible(next);
    this.mapBtn?.classList.toggle('se-active', next);
    if (next) {
      this.railwayMap.update(this.lastSnapshot, this.selectedEntity?.id ?? null);
    }
    return next;
  }

  isMapOpen(): boolean {
    return this.railwayMap?.isVisible() ?? false;
  }

  dismissContextualPanel(): boolean {
    const signalOpen = this.signalPanel?.isOpen() ?? false;
    const trainOpen = Boolean(
      this.trainPanel && !this.trainPanel.element.classList.contains('se-hidden')
    );
    if (!signalOpen && !trainOpen) return false;
    const returnEl = this.panelFocusReturnEl;
    this.panelFocusReturnEl = null;
    this.setSelectedEntity(null);
    this.handlers.onSelectTarget?.(null);
    returnEl?.focus();
    return true;
  }

  private rememberMapFocusReturn(target: PickableTarget): void {
    this.panelFocusReturnEl =
      target.type === 'signal'
        ? this.railwayMap?.getSignalButton(target.id) ?? null
        : null;
  }

  togglePresentationMode(force?: boolean): boolean {
    if (!this.presentationMode) return false;
    const next = force !== undefined ? force : !this.presentationMode.isActive();
    this.presentationMode.setActive(next);
    this.presentationBtn?.classList.toggle('se-active', next);
    this.setHudVisible(!next);
    return next;
  }

  isPresentationMode(): boolean {
    return this.presentationMode?.isActive() ?? false;
  }

  setPortraitMode(enabled: boolean): void {
    if (!this.presentationMode) return;
    if (enabled && !this.presentationMode.isActive()) {
      this.togglePresentationMode(true);
    }
    this.presentationMode.setAspect(enabled ? '9x16' : 'full');
  }

  showToast(message: string, tone: 'info' | 'warning' | 'success' = 'info'): void {
    if (!this.toastEl) return;
    this.toastEl.textContent = message;
    this.toastEl.dataset.tone = tone;
    this.toastEl.classList.remove('se-hidden');

    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
    }
    this.toastTimerId = window.setTimeout(() => {
      this.toastEl?.classList.add('se-hidden');
      this.toastTimerId = null;
    }, 5200);
  }

  dispose(): void {
    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
      this.toastTimerId = null;
    }
    this.signalPanel?.dispose();
    this.trainPanel?.dispose();
    this.railwayMap?.dispose();
    this.presentationMode?.dispose();
    this.rootEl?.remove();

    this.signalPanel = null;
    this.trainPanel = null;
    this.railwayMap = null;
    this.presentationMode = null;
    this.rootEl = null;
    this.container = null;
    this.speedBtns.clear();
    this.presetBtns.clear();
  }

  // -------------------------------------------------------------------------
  // Section Builders
  // -------------------------------------------------------------------------

  private buildTopLeft(): HTMLElement {
    const col = document.createElement('div');
    col.className = 'se-topbar-left';

    const brandRow = document.createElement('div');
    brandRow.className = 'se-brand-row';

    const brand = document.createElement('div');
    brand.className = 'se-brand-mark';
    brand.innerHTML =
      '<span class="se-brand-emblem" aria-hidden="true"></span>' +
      '<span class="se-brand-title">SILICON EXPRESS</span>';

    this.scenarioSubEl = document.createElement('span');
    this.scenarioSubEl.className = 'se-brand-scenario';
    this.scenarioSubEl.textContent = 'Normal Service';

    this.skipIntroBtn = document.createElement('button');
    this.skipIntroBtn.type = 'button';
    this.skipIntroBtn.className = 'se-pill-btn se-btn-brass se-hidden';
    this.skipIntroBtn.setAttribute('data-testid', 'btn-skip-intro');
    this.skipIntroBtn.textContent = 'Skip Intro ↦';
    this.skipIntroBtn.addEventListener('click', () => {
      this.playClick();
      this.setIntroActive(false);
      this.handlers.onSkipIntro?.();
    });

    brandRow.append(brand, this.scenarioSubEl, this.skipIntroBtn);

    // Live active alert pill
    this.alertPillEl = document.createElement('div');
    this.alertPillEl.className = 'se-alert-pill se-hidden';
    this.alertPillEl.setAttribute('data-testid', 'active-alerts');
    this.alertPillEl.setAttribute('role', 'status');
    const alertDot = document.createElement('span');
    alertDot.className = 'se-alert-dot';
    this.alertTextEl = document.createElement('span');
    this.alertPillEl.append(alertDot, this.alertTextEl);

    // Subtle toast / hint banner
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'se-toast se-hidden';
    this.toastEl.setAttribute('data-testid', 'toast-banner');
    this.toastEl.setAttribute('role', 'status');

    col.append(brandRow, this.alertPillEl, this.toastEl);
    return col;
  }

  private buildTopRight(): HTMLElement {
    const col = document.createElement('div');
    col.className = 'se-topbar-right';

    // Collapsible Performance Stats Badge
    const perfWrap = document.createElement('div');
    perfWrap.className = 'se-perf-wrap';
    perfWrap.setAttribute('data-testid', 'perf-badge');
    perfWrap.setAttribute('data-interactive', 'true');

    this.perfSummaryBtn = document.createElement('button');
    this.perfSummaryBtn.type = 'button';
    this.perfSummaryBtn.className = 'se-perf-toggle';
    this.perfSummaryBtn.setAttribute('data-testid', 'btn-perf-toggle');
    this.perfSummaryBtn.title = 'Toggle detailed performance metrics';
    this.perfSummaryBtn.textContent = '60 FPS';
    this.perfSummaryBtn.addEventListener('click', () => {
      this.playClick();
      this.statsExpanded = !this.statsExpanded;
      this.perfDetailsEl?.classList.toggle('se-hidden', !this.statsExpanded);
      if (this.statsExpanded && this.lastMetrics) {
        this.renderPerfDetails(this.lastMetrics);
      }
    });

    this.perfDetailsEl = document.createElement('div');
    this.perfDetailsEl.className = 'se-perf-details se-hidden';

    const rFps = this.createStatItem('FPS', 'perf-fps');
    this.perfFpsEl = rFps.val;
    const rFrame = this.createStatItem('Frame', 'perf-frame-ms');
    this.perfFrameEl = rFrame.val;
    const rDraws = this.createStatItem('Draw Calls', 'perf-draw-calls');
    this.perfDrawsEl = rDraws.val;
    const rTris = this.createStatItem('Triangles', 'perf-triangles');
    this.perfTrisEl = rTris.val;
    const rTrains = this.createStatItem('Trains', 'perf-trains');
    this.perfTrainsEl = rTrains.val;
    const rCitizens = this.createStatItem('Citizens', 'perf-citizens');
    this.perfCitizensEl = rCitizens.val;

    this.perfDetailsEl.append(
      rFps.el,
      rFrame.el,
      rDraws.el,
      rTris.el,
      rTrains.el,
      rCitizens.el
    );
    perfWrap.append(this.perfSummaryBtn, this.perfDetailsEl);

    // Contextual Signal / Switch / Crossing Panel
    this.signalPanel = new SignalPanel({
      onSetSignalMode: (signalId, mode) => {
        this.playClick();
        this.handlers.onSetSignalMode?.(signalId, mode);
      },
      onToggleSwitch: (switchId, branch) => {
        this.playClick();
        this.handlers.onToggleSwitch?.(switchId, branch);
      },
      onRequestCrossing: (crossingId) => {
        this.playClick();
        this.handlers.onRequestCrossing?.(crossingId);
      },
      onClose: () => {
        this.playClick();
        this.dismissContextualPanel();
      },
    });

    // Contextual Train Panel
    this.trainPanel = new TrainPanel({
      onFollowTrain: (trainId, mode) => {
        this.playClick();
        this.handlers.onFollowTrain?.(trainId, mode);
      },
      onToggleTrainHold: (trainId) => {
        this.playClick();
        this.handlers.onToggleTrainHold?.(trainId);
      },
      onPlayHorn: (trainId) => {
        this.handlers.onPlayTrainHorn?.(trainId);
      },
      onClose: () => {
        this.playClick();
        this.dismissContextualPanel();
      },
    });

    col.append(perfWrap, this.signalPanel.element, this.trainPanel.element);
    return col;
  }

  private buildBottomDock(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'se-dock-wrap';

    const dock = document.createElement('nav');
    dock.className = 'se-dock';
    dock.setAttribute('data-testid', 'control-dock');
    dock.setAttribute('data-interactive', 'true');
    dock.setAttribute('aria-label', 'Silicon Express Controls');

    // Group 1: Transport (Play/Pause + Speed)
    const transportGroup = document.createElement('div');
    transportGroup.className = 'se-dock-group';

    this.pauseBtn = document.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = 'se-dock-btn se-dock-primary';
    this.pauseBtn.setAttribute('data-testid', 'btn-pause');
    this.pauseBtn.title = 'Play / Pause simulation (Space)';
    this.pauseBtn.textContent = '❚❚ Pause';
    this.pauseBtn.addEventListener('click', () => {
      this.playClick();
      this.handlers.onTogglePause?.();
    });
    transportGroup.appendChild(this.pauseBtn);

    const speedWrap = document.createElement('div');
    speedWrap.className = 'se-seg-group';
    for (const opt of SPEED_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'se-seg-btn';
      btn.setAttribute('data-testid', opt.testId);
      btn.textContent = opt.label;
      btn.title = `Simulation speed ${opt.label}`;
      btn.addEventListener('click', () => {
        this.playClick();
        this.handlers.onSetTimeScale?.(opt.value);
      });
      speedWrap.appendChild(btn);
      this.speedBtns.set(opt.value, btn);
    }
    transportGroup.appendChild(speedWrap);

    // Group 2: Camera Presets
    const cameraGroup = document.createElement('div');
    cameraGroup.className = 'se-dock-group se-camera-group';
    for (const preset of DOCK_CAMERA_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'se-dock-btn';
      btn.setAttribute('data-testid', `preset-${preset.id}`);
      btn.title = `${preset.label} camera (${preset.key})`;
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        this.playClick();
        this.handlers.onSetCameraPreset?.(preset.id);
      });
      cameraGroup.appendChild(btn);
      this.presetBtns.set(preset.id, btn);
    }

    // Group 3: Scenario & Quality selects
    const envGroup = document.createElement('div');
    envGroup.className = 'se-dock-group';

    this.scenarioSelect = document.createElement('select');
    this.scenarioSelect.className = 'se-dock-select';
    this.scenarioSelect.setAttribute('data-testid', 'select-scenario');
    this.scenarioSelect.setAttribute('aria-label', 'Operating Scenario');
    for (const sc of SCENARIO_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = sc.id;
      opt.textContent = sc.label;
      this.scenarioSelect.appendChild(opt);
    }
    this.scenarioSelect.addEventListener('change', () => {
      this.playClick();
      this.handlers.onSetScenario?.(this.scenarioSelect!.value as ScenarioId);
    });

    this.qualitySelect = document.createElement('select');
    this.qualitySelect.className = 'se-dock-select se-dock-select-compact';
    this.qualitySelect.setAttribute('data-testid', 'select-quality');
    this.qualitySelect.setAttribute('aria-label', 'Graphics Quality');
    for (const q of QUALITY_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = q.id;
      opt.textContent = q.label;
      this.qualitySelect.appendChild(opt);
    }
    this.qualitySelect.addEventListener('change', () => {
      this.playClick();
      this.handlers.onSetQuality?.(this.qualitySelect!.value as QualityPreset);
    });

    envGroup.append(this.scenarioSelect, this.qualitySelect);

    // Group 4: Utility toggles (Map, Sound + Mixer, Glass, Presentation, Intro, Reset)
    const utilGroup = document.createElement('div');
    utilGroup.className = 'se-dock-group';

    this.mapBtn = this.createDockBtn('Map', 'btn-map', 'Toggle schematic railway map (M)');
    this.mapBtn.addEventListener('click', () => {
      this.playClick();
      this.toggleMap();
    });

    // Audio toggle + subtle volume mixer popover
    const audioWrap = document.createElement('div');
    audioWrap.className = 'se-audio-wrap';

    this.audioBtn = this.createDockBtn('🔇', 'btn-audio', 'Toggle procedural audio');
    this.audioBtn.setAttribute('aria-label', 'Unmute procedural sound');
    this.audioBtn.classList.add('se-dock-icon-btn');
    this.audioBtn.addEventListener('click', () => {
      const currentMuted = this.lastState?.audio.muted ?? true;
      this.handlers.onSetAudio?.({ muted: !currentMuted });
      if (currentMuted) {
        this.showToast('Procedural soundscape enabled.', 'info');
      }
    });

    const mixerToggle = document.createElement('button');
    mixerToggle.type = 'button';
    mixerToggle.className = 'se-dock-btn se-dock-icon-only';
    mixerToggle.setAttribute('data-testid', 'btn-audio-mixer');
    mixerToggle.title = 'Audio volume mixer';
    mixerToggle.textContent = '▾';
    mixerToggle.addEventListener('click', () => {
      this.mixerOpen = !this.mixerOpen;
      this.mixerPopoverEl?.classList.toggle('se-hidden', !this.mixerOpen);
    });

    this.mixerPopoverEl = this.buildAudioMixerPopover();
    audioWrap.append(this.audioBtn, mixerToggle, this.mixerPopoverEl);

    this.glassBtn = this.createDockBtn('Glass', 'btn-glass', 'Toggle tempered glass side panel');
    this.glassBtn.addEventListener('click', () => {
      this.playClick();
      this.handlers.onToggleGlass?.();
    });

    this.presentationBtn = this.createDockBtn(
      'Cinema',
      'btn-presentation',
      'Presentation & capture mode (P)'
    );
    this.presentationBtn.addEventListener('click', () => {
      this.playClick();
      this.togglePresentationMode(true);
    });

    const replayBtn = this.createDockBtn('Intro', 'btn-replay-intro', 'Replay opening intro (R)');
    replayBtn.addEventListener('click', () => {
      this.playClick();
      this.handlers.onReplayIntro?.();
    });

    const filmBtn = this.createDockBtn(
      'Macro Film', 'btn-macro-film', 'Play the live macro film (F). Hold Shift for the red signal variant.'
    );
    filmBtn.addEventListener('click', (event) => {
      this.playClick();
      this.handlers.onPlaySignatureSequence?.(event.shiftKey);
    });

    const resetBtn = this.createDockBtn('Reset', 'btn-reset', 'Reset railway simulation');
    resetBtn.addEventListener('click', () => {
      this.playClick();
      this.handlers.onResetWorld?.();
      this.showToast('Simulation reset to nominal timetable.', 'info');
    });

    utilGroup.append(
      this.mapBtn,
      audioWrap,
      this.glassBtn,
      this.presentationBtn,
      replayBtn,
      filmBtn,
      resetBtn
    );

    dock.append(
      transportGroup,
      this.createDivider(),
      cameraGroup,
      this.createDivider(),
      envGroup,
      this.createDivider(),
      utilGroup
    );
    wrap.appendChild(dock);
    return wrap;
  }

  private buildAudioMixerPopover(): HTMLElement {
    const pop = document.createElement('div');
    pop.className = 'se-mixer-popover se-hidden';
    pop.setAttribute('data-interactive', 'true');

    const addSlider = (
      label: string,
      key: 'masterVolume' | 'ambientVolume' | 'trainVolume',
      initialPct: number
    ): HTMLInputElement => {
      const row = document.createElement('label');
      row.className = 'se-slider-row';
      const span = document.createElement('span');
      span.textContent = label;
      const input = document.createElement('input');
      input.type = 'range';
      input.min = '0';
      input.max = '100';
      input.value = String(initialPct);
      input.addEventListener('input', () => {
        const val = Number(input.value) / 100;
        this.handlers.onSetAudio?.({ [key]: val });
      });
      row.append(span, input);
      pop.appendChild(row);
      return input;
    };

    this.masterSlider = addSlider('Master', 'masterVolume', 65);
    this.ambientSlider = addSlider('Ambience', 'ambientVolume', 55);
    this.trainSlider = addSlider('Trains', 'trainVolume', 75);
    return pop;
  }

  private buildHoverTooltip(): void {
    const tip = document.createElement('div');
    tip.className = 'se-hover-tooltip se-hidden';
    tip.setAttribute('data-testid', 'hover-tooltip');

    this.tooltipEyebrowEl = document.createElement('div');
    this.tooltipEyebrowEl.className = 'se-tooltip-eyebrow';

    this.tooltipTitleEl = document.createElement('div');
    this.tooltipTitleEl.className = 'se-tooltip-title';

    this.tooltipMetaEl = document.createElement('div');
    this.tooltipMetaEl.className = 'se-tooltip-meta';

    tip.append(this.tooltipEyebrowEl, this.tooltipTitleEl, this.tooltipMetaEl);
    this.tooltipEl = tip;
  }

  private refreshTooltipContent(): void {
    const target = this.hoveredEntity;
    if (!target || !this.tooltipEyebrowEl || !this.tooltipTitleEl || !this.tooltipMetaEl) {
      return;
    }

    const snap = this.lastSnapshot;
    this.tooltipEyebrowEl.textContent = `${target.type.toUpperCase()} · ${target.id}`;
    this.tooltipTitleEl.textContent = target.label;

    if (!snap) {
      this.tooltipMetaEl.textContent = 'Click to inspect';
      return;
    }

    if (target.type === 'signal') {
      const sig = snap.signals[target.id];
      const def = SIGNALS.find((s) => s.id === target.id);
      if (sig) {
        const blk = snap.blocks[sig.protectedBlockId];
        const occ = blk?.occupiedByTrainId
          ? `Block ${sig.protectedBlockId}: ${blk.occupiedByTrainId}`
          : blk?.reservedByTrainId
            ? `Block ${sig.protectedBlockId}: reserved (${blk.reservedByTrainId})`
            : `Block ${sig.protectedBlockId}: clear`;
        const approaching = def
          ? snap.trains.find((t) => t.edgeId === def.edgeId && t.speed > 0.05)
          : undefined;
        const approachText = approaching ? ` · ${approaching.id} approaching` : '';
        this.tooltipMetaEl.textContent = `${sig.aspect.toUpperCase()} · ${occ}${approachText}`;
      } else {
        this.tooltipMetaEl.textContent = 'Click to open signal control';
      }
      return;
    }

    if (target.type === 'switch') {
      const sw = snap.switches[target.id];
      this.tooltipMetaEl.textContent = sw
        ? `Route: ${sw.branch.toUpperCase()}${sw.locked ? ' (Locked)' : ' · Click to control'}`
        : 'Click to throw turnout';
      return;
    }

    if (target.type === 'crossing') {
      const cr = snap.crossings[target.id];
      const def = CROSSINGS.find((c) => c.id === target.id);
      if (cr) {
        const approach = cr.approachingTrainId ? ` · ${cr.approachingTrainId} approaching` : '';
        this.tooltipMetaEl.textContent = `${cr.waitingPedestrians} waiting${approach}${def?.isHero ? ' · Hero Crossing' : ''}`;
      } else {
        this.tooltipMetaEl.textContent = 'Click to request crossing';
      }
      return;
    }

    if (target.type === 'train') {
      const tr = snap.trains.find((t) => t.id === target.id);
      if (tr) {
        const stn = tr.nextStationId
          ? STATIONS.find((s) => s.id === tr.nextStationId)?.shortCode ?? ''
          : '';
        const kmh = Math.round(tr.speed * 22);
        this.tooltipMetaEl.textContent = `${kmh} km/h · ${tr.passengerLoad}/${tr.passengerCapacity} pax${stn ? ` · Next ${stn}` : ''}`;
      } else {
        this.tooltipMetaEl.textContent = 'Click to inspect & follow';
      }
      return;
    }

    this.tooltipMetaEl.textContent = 'Click to focus';
  }

  private createDockBtn(label: string, testId: string, title: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'se-dock-btn';
    btn.setAttribute('data-testid', testId);
    btn.title = title;
    btn.textContent = label;
    return btn;
  }

  private createDivider(): HTMLElement {
    const div = document.createElement('span');
    div.className = 'se-dock-divider';
    div.setAttribute('aria-hidden', 'true');
    return div;
  }

  private renderPerfDetails(metrics: PerformanceMetrics): void {
    if (this.perfFpsEl) this.perfFpsEl.textContent = `${metrics.fps}`;
    if (this.perfFrameEl) this.perfFrameEl.textContent = `${metrics.frameTimeMs.toFixed(1)} ms`;
    if (this.perfDrawsEl) this.perfDrawsEl.textContent = metrics.drawCalls.toLocaleString();
    if (this.perfTrisEl) this.perfTrisEl.textContent = metrics.triangles.toLocaleString();
    if (this.perfTrainsEl) this.perfTrainsEl.textContent = `${metrics.activeTrains}`;
    if (this.perfCitizensEl) this.perfCitizensEl.textContent = `${metrics.activePedestrians}`;
  }

  private createStatItem(label: string, testId: string): { el: HTMLElement; val: HTMLElement } {
    const el = document.createElement('div');
    el.className = 'se-perf-row';
    const k = document.createElement('span');
    k.textContent = label;
    const val = document.createElement('strong');
    val.className = 'se-tabular-val';
    val.setAttribute('data-testid', testId);
    val.textContent = '—';
    el.append(k, val);
    return { el, val };
  }

  private playClick(): void {
    this.handlers.onPlayUiClick?.();
  }
}
