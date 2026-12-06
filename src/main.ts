import './styles.css';
import type { QualityPreset, ScenarioId } from '@/types/contracts';
import {
  QUALITY_PRESETS,
  SCENARIO_CONFIGS,
  detectInitialQuality,
  type AppConfig,
} from '@/core/Config';
import { Experience } from '@/core/Experience';
import { AudioManager } from '@/audio/AudioManager';
import { CameraDirector } from '@/camera/CameraDirector';
import { InteractionManager } from '@/interaction/InteractionManager';
import { CrowdSystem } from '@/pedestrians/CrowdSystem';
import { RailwayVisuals } from '@/railway/RailwayVisuals';
import { TrainSimulation } from '@/railway/TrainSimulation';
import { AtmosphereSystem } from '@/rendering/Atmosphere';
import { LightingRig } from '@/rendering/Lighting';
import { PostProcessingPipeline } from '@/rendering/PostProcessing';
import { ControlPanel } from '@/ui/ControlPanel';
import { WorldScene } from '@/world/WorldScene';
import type { CharacterDiagnosticStudioApi } from '@/pedestrians/CharacterDiagnosticStudio';

declare global {
  interface Window {
    __SILICON_EXPRESS__?: Experience;
    __CHARACTER_STUDIO__?: CharacterDiagnosticStudioApi;
  }
}

function diagnosticsEnabled(): boolean {
  return import.meta.env.DEV || import.meta.env.MODE === 'e2e';
}

function readUrlOverrides(): Partial<AppConfig> {
  const overrides: Partial<AppConfig> = {};
  if (typeof window === 'undefined') return overrides;

  const params = new URLSearchParams(window.location.search);
  const qualityParam = params.get('quality') as QualityPreset | null;
  if (qualityParam && qualityParam in QUALITY_PRESETS) {
    (overrides as { initialQuality?: QualityPreset }).initialQuality = qualityParam;
  } else {
    (overrides as { initialQuality?: QualityPreset }).initialQuality =
      detectInitialQuality();
  }

  const scenarioParam = params.get('scenario') as ScenarioId | null;
  if (scenarioParam && scenarioParam in SCENARIO_CONFIGS) {
    (overrides as { initialScenario?: ScenarioId }).initialScenario = scenarioParam;
  }

  return overrides;
}

function bindBootOverlay(): { markReady: () => void } {
  const overlay = document.getElementById('boot-overlay');
  const dismissBtn = document.getElementById('boot-dismiss');
  const statusEl = document.getElementById('boot-status');

  const dismiss = (): void => {
    if (!overlay || overlay.classList.contains('is-hidden')) return;
    overlay.classList.add('is-hidden');
    overlay.setAttribute('aria-hidden', 'true');
    window.setTimeout(() => overlay.remove(), 400);
  };

  dismissBtn?.addEventListener('click', dismiss);
  overlay?.addEventListener('click', (event) => {
    if (event.target === overlay) dismiss();
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') dismiss();
  });

  return {
    markReady: () => {
      if (statusEl) statusEl.textContent = 'Ready';
      dismiss();
    },
  };
}

async function bootstrap(): Promise<void> {
  const canvasHost = document.getElementById('canvas-host');
  const uiRoot = document.getElementById('ui-root');
  const bootOverlay = bindBootOverlay();

  if (!canvasHost || !uiRoot) {
    throw new Error('Missing #canvas-host or #ui-root mount container in index.html');
  }

  if (
    diagnosticsEnabled() &&
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('characterStudio') === '1'
  ) {
    void import('@/pedestrians/CharacterDiagnosticStudio').then(({ CharacterDiagnosticStudio }) => {
      const studio = new CharacterDiagnosticStudio(canvasHost, uiRoot);
      window.__CHARACTER_STUDIO__ = studio;
      window.addEventListener('beforeunload', () => {
        studio.dispose();
      });
    });
    return;
  }

  const simulation = new TrainSimulation();
  const world = new WorldScene();
  const railway = new RailwayVisuals();
  const crowd = new CrowdSystem();
  const cameraSystem = new CameraDirector();
  const lighting = new LightingRig();
  const atmosphere = new AtmosphereSystem();
  const renderPipeline = new PostProcessingPipeline();
  const interaction = new InteractionManager();
  const audio = new AudioManager();
  const ui = new ControlPanel();

  const experience = new Experience(
    canvasHost,
    uiRoot,
    {
      simulation,
      world,
      railway,
      crowd,
      cameraSystem,
      lighting,
      atmosphere,
      renderPipeline,
      interaction,
      audio,
      ui,
    },
    readUrlOverrides()
  );

  ui.setHandlers({
    onTogglePause: () => {
      void audio.unlock();
      experience.setPaused(!experience.time.isPaused);
    },
    onSetTimeScale: (scale) => {
      void audio.unlock();
      experience.setTimeScale(scale);
    },
    onSetCameraPreset: (preset) => {
      void audio.unlock();
      experience.setCameraPreset(preset);
    },
    onFollowTrain: (trainId, mode) => {
      void audio.unlock();
      experience.followTrain(trainId, mode ?? 'follow_train');
    },
    onSetScenario: (scenario) => {
      void audio.unlock();
      experience.setScenario(scenario);
    },
    onSetQuality: (quality) => {
      void audio.unlock();
      experience.setQualityPreset(quality);
    },
    onSetAudio: (partial) => {
      void audio.unlock();
      experience.setAudioSettings(partial);
    },
    onToggleGlass: () => {
      void audio.unlock();
      experience.setGlassVisible(!experience.getUIViewState().glassVisible);
    },
    onReplayIntro: () => {
      void audio.unlock();
      experience.replayIntro();
    },
    onPlaySignatureSequence: (holdRed) => {
      void audio.unlock();
      experience.playSignatureSequence({ holdRed });
    },
    onSkipIntro: () => {
      void audio.unlock();
      experience.skipIntro();
    },
    onResetWorld: () => {
      void audio.unlock();
      experience.resetWorld();
    },
    onSetSignalMode: (signalId, mode) => {
      void audio.unlock();
      experience.setSignalMode(signalId, mode);
    },
    onToggleSignal: (signalId) => {
      void audio.unlock();
      experience.toggleSignal(signalId);
    },
    onToggleSwitch: (switchId, branch) => {
      void audio.unlock();
      experience.toggleSwitch(switchId, branch);
    },
    onRequestCrossing: (crossingId) => {
      void audio.unlock();
      experience.requestCrossing(crossingId, 6);
    },
    onToggleTrainHold: (trainId) => {
      void audio.unlock();
      experience.toggleTrainHold(trainId);
    },
    onStartShowcase: () => {
      void audio.unlock();
      experience.startDeterministicShowcase();
    },
    onCaptureScreenshot: () => {
      void audio.unlock();
      experience.captureScreenshot();
    },
    onSelectTarget: (target) => {
      void audio.unlock();
      experience.selectTarget(target);
    },
    onPlayUiClick: () => {
      experience.playUiClick();
    },
    onPlayTrainHorn: (trainId) => {
      experience.playTrainHorn(trainId);
    },
  });

  experience.init();
  await experience.precompileCrowdMaterials();
  experience.start();
  bootOverlay.markReady();

  if (diagnosticsEnabled()) {
    window.__SILICON_EXPRESS__ = experience;
  }

  window.addEventListener('beforeunload', () => {
    experience.dispose();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  void bootstrap();
}
