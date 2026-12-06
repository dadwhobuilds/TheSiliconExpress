import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js';
import { PhotographicDepthPass } from './PhotographicDepthPass';
import { RenderPassProfiler, type RenderPassProfile } from './RenderPassProfiler';
import type { CameraPresetId, IRenderPipeline, QualitySettings } from '@/types/contracts';

export interface SceneRenderStats {
  readonly drawCalls: number;
  readonly triangles: number;
}

export const RENDER_DIAGNOSTIC_MODES = [
  'final', 'direct', 'clean', 'depth', 'no-dof', 'no-bloom', 'no-aa',
  'dof-only', 'bloom-only', 'aa-only',
] as const;

export const DEPTH_OF_FIELD_MODES = ['auto', 'off', 'interactive', 'cinematic'] as const;

export type RenderDiagnosticMode = typeof RENDER_DIAGNOSTIC_MODES[number];
export type DepthOfFieldMode = typeof DEPTH_OF_FIELD_MODES[number];

const INTERACTIVE_RESOLUTION_STEPS = [1, 0.85, 0.72, 0.65] as const;

export function isRenderDiagnosticMode(value: unknown): value is RenderDiagnosticMode {
  return RENDER_DIAGNOSTIC_MODES.some(mode => mode === value);
}

export function isDepthOfFieldMode(value: unknown): value is DepthOfFieldMode {
  return DEPTH_OF_FIELD_MODES.some(mode => mode === value);
}

class StatsRenderPass extends RenderPass {
  lastStats: SceneRenderStats = { drawCalls: 0, triangles: 0 };

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean
  ): void {
    super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    this.record(renderer);
  }

  record(renderer: THREE.WebGLRenderer): void {
    this.lastStats = {
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
    };
  }
}

class FxaaPass extends ShaderPass {
  constructor() {
    super(FXAAShader);
    this.material.depthTest = false;
    this.material.depthWrite = false;
    this.material.toneMapped = false;
  }

  override setSize(width: number, height: number): void {
    this.material.uniforms['resolution'].value.set(1 / width, 1 / height);
  }
}

class HalationPass extends UnrealBloomPass {
  override setSize(width: number, height: number): void {
    // The glow is intentionally low-frequency. The stock pass downsamples this
    // once more before bright extraction and subsequent mip filtering.
    super.setSize(Math.max(2, Math.round(width * 0.65)), Math.max(2, Math.round(height * 0.65)));
  }
}

/**
 * Linear HDR beauty and native depth share one scene render. Depth of field
 * and halation operate on linear radiance, followed by one display transform.
 * FXAA/SMAA see the display-encoded image for perceptual edge detection.
 */
export class PostProcessingPipeline implements IRenderPipeline {
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private quality: QualitySettings | null = null;

  private composer: EffectComposer | null = null;
  private renderPass: StatsRenderPass | null = null;
  private depthPass: PhotographicDepthPass | null = null;
  private bloomPass: HalationPass | null = null;
  private outputPass: OutputPass | null = null;
  private fxaaPass: FxaaPass | null = null;
  private smaaPass: SMAAPass | null = null;
  private profiler: RenderPassProfiler | null = null;
  private lastPassProfile: RenderPassProfile | null = null;

  private diagnosticMode: RenderDiagnosticMode = 'final';
  private dofMode: DepthOfFieldMode = 'auto';
  private activeDof: Exclude<DepthOfFieldMode, 'auto'> = 'off';
  private targetFocus = 18.2;
  private focus = 18.2;
  private targetAperture = 0.00022;
  private aperture = 0.00022;
  private signatureMacro = false;
  private width = 1280;
  private height = 720;
  private pixelRatio = 1;
  private overrideScale: number | undefined;
  private scale = 1;
  private resolutionStep = 0;
  private resolutionPressure = 0;

  init(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    quality: QualitySettings
  ): void {
    this.dispose();

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.quality = quality;

    const size = renderer.getSize(new THREE.Vector2());
    this.width = Math.max(1, Math.floor(size.width));
    this.height = Math.max(1, Math.floor(size.height));
    this.pixelRatio = renderer.getPixelRatio();

    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      colorSpace: THREE.LinearSRGBColorSpace,
    });
    target.texture.name = 'SiliconExpress.HDR';
    this.composer = new EffectComposer(renderer, target);

    // Give each ping-pong target independent depth storage after the r170
    // clone, which otherwise shares the DepthTexture image descriptor.
    for (const buffer of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      buffer.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
      buffer.depthTexture.name = 'SiliconExpress.SceneDepth';
    }
    this.composer.setPixelRatio(1);

    this.renderPass = new StatsRenderPass(scene, camera);
    this.depthPass = new PhotographicDepthPass(camera);
    this.bloomPass = new HalationPass(new THREE.Vector2(1, 1), 0.11, 0.25, 1.15);
    this.outputPass = new OutputPass();
    this.fxaaPass = new FxaaPass();
    this.smaaPass = new SMAAPass(1, 1);

    for (const pass of [
      this.renderPass, this.depthPass, this.bloomPass, this.outputPass, this.fxaaPass, this.smaaPass,
    ]) {
      this.composer.addPass(pass);
    }
    this.setQuality(quality);
  }

  getLastSceneStats(): SceneRenderStats {
    return this.renderPass?.lastStats ?? { drawCalls: 0, triangles: 0 };
  }

  async precompileSceneObject(object: THREE.Object3D): Promise<void> {
    if (!this.renderer || !this.camera || !this.scene || !this.composer) return;
    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    let ready: Promise<THREE.Object3D>;
    try {
      // The HDR beauty pass and direct rendering use different material programs.
      renderer.setRenderTarget(this.diagnosticMode === 'direct' ? null : this.composer.readBuffer);
      ready = renderer.compileAsync(object, this.camera, this.scene);
    } finally {
      renderer.setRenderTarget(previousTarget);
    }
    await ready;
  }

  setPassProfiling(enabled: boolean): void {
    if (!enabled && this.profiler) {
      this.lastPassProfile = { ...this.profiler.snapshot(), pendingGpuQueries: 0 };
      this.profiler.dispose();
      this.profiler = null;
    } else if (enabled && !this.profiler && this.renderer && this.composer) {
      const gl = this.renderer.getContext();
      if (!('createQuery' in gl)) return;
      this.lastPassProfile = null;
      this.profiler = new RenderPassProfiler(gl);
      for (const [stage, pass] of Object.entries({
        scene: this.renderPass, 'depth-of-field': this.depthPass, bloom: this.bloomPass,
        display: this.outputPass, fxaa: this.fxaaPass, smaa: this.smaaPass,
      })) {
        if (pass) this.profiler.wrap(pass, stage);
      }
    }
  }

  getPassProfile(): RenderPassProfile | null {
    return this.profiler?.snapshot() ?? this.lastPassProfile;
  }

  getRenderSettings() {
    const direct = this.diagnosticMode === 'direct';
    const buffer = this.composer?.readBuffer;
    return {
      diagnosticMode: this.diagnosticMode,
      dofMode: this.dofMode,
      depthOfField: this.activeDof,
      focusDistance: this.focus,
      aperture: this.aperture,
      bloom: Boolean(this.bloomPass?.enabled),
      antiAliasing: this.smaaPass?.enabled ? 'smaa' : this.fxaaPass?.enabled ? 'fxaa' : 'off',
      width: direct ? this.renderer?.domElement.width ?? 0 : buffer?.width ?? 0,
      height: direct ? this.renderer?.domElement.height ?? 0 : buffer?.height ?? 0,
      scale: direct ? 1 : this.scale,
    };
  }

  setDiagnosticMode(mode: RenderDiagnosticMode): void {
    this.diagnosticMode = mode;
    this.updateEffects();
  }

  setDofMode(mode: DepthOfFieldMode): void {
    this.dofMode = mode;
    this.updateEffects();
  }

  setResolutionScale(scale?: number): void {
    this.overrideScale = scale !== undefined && Number.isFinite(scale)
      ? THREE.MathUtils.clamp(scale, 0.55, 1.5)
      : undefined;
    this.updateRenderSize();
  }

  setQuality(quality: QualitySettings): void {
    if (quality.preset !== this.quality?.preset) {
      this.resolutionStep = 0;
      this.resolutionPressure = 0;
    }
    this.quality = quality;
    this.pixelRatio = this.renderer?.getPixelRatio() ?? this.pixelRatio;
    this.updateRenderSize();
    this.updateEffects();
  }

  setDofFocus(focusDistance: number, aperture?: number, preset?: CameraPresetId, instant = false): void {
    if (Number.isFinite(focusDistance)) {
      this.targetFocus = THREE.MathUtils.clamp(focusDistance, 0.4, 120);
    }
    if (aperture !== undefined && Number.isFinite(aperture)) {
      this.targetAperture = THREE.MathUtils.clamp(aperture, 0, 0.0015);
    }
    if (instant) {
      this.focus = this.targetFocus;
      this.aperture = this.targetAperture;
    }
    this.signatureMacro = preset === 'signature_macro';
  }

  render(dt: number, frameTimeMs?: number): void {
    if (!this.renderer || !this.scene || !this.camera || !this.composer) return;

    const damping = 1 - Math.exp(-Math.max(0, dt) * 8);
    this.focus += (this.targetFocus - this.focus) * damping;
    this.aperture += (this.targetAperture - this.aperture) * damping;
    this.updateEffects();
    this.profiler?.poll();
    this.updateAdaptiveResolution(frameTimeMs);

    if (this.diagnosticMode === 'direct') {
      const target = this.renderer.getRenderTarget();
      this.renderer.setRenderTarget(null);
      try {
        if (this.profiler) {
          const { renderer, scene, camera } = this;
          this.profiler.measure('direct-scene', () => renderer.render(scene, camera));
        } else {
          this.renderer.render(this.scene, this.camera);
        }
        this.renderPass?.record(this.renderer);
      } finally {
        this.renderer.setRenderTarget(target);
      }
      return;
    }
    this.composer.render(dt);
  }

  resize(width: number, height: number, pixelRatio: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.pixelRatio = pixelRatio;
    this.updateRenderSize();
  }

  private updateRenderSize(): void {
    if (!this.composer || !this.quality) return;
    const preset = this.quality.preset;
    const presetScale = preset === 'low' ? 0.80 : preset === 'medium' ? 0.90 : 1;
    this.scale = this.overrideScale ?? Math.min(presetScale, INTERACTIVE_RESOLUTION_STEPS[this.resolutionStep]);
    const dpr = Math.min(this.pixelRatio, this.quality.maxPixelRatio);
    const width = Math.max(1, Math.round(this.width * dpr * this.scale));
    const height = Math.max(1, Math.round(this.height * dpr * this.scale));
    if (this.composer.readBuffer.width !== width || this.composer.readBuffer.height !== height) {
      this.composer.setSize(width, height);
    }
  }

  private updateAdaptiveResolution(frameTimeMs?: number): void {
    if (this.overrideScale !== undefined || this.quality?.preset === 'cinematic' ||
        this.diagnosticMode !== 'final' || frameTimeMs === undefined) {
      this.resolutionPressure = 0;
      if (this.resolutionStep !== 0) {
        this.resolutionStep = 0;
        this.updateRenderSize();
      }
      return;
    }

    // Frame time is already smoothed. Recover more slowly, with a margin
    // below the rendering budget to avoid chasing the browser's cadence.
    if (frameTimeMs > 39) this.resolutionPressure = Math.max(0, this.resolutionPressure) + 1;
    else if (frameTimeMs < 28) this.resolutionPressure = Math.min(0, this.resolutionPressure) - 1;
    else this.resolutionPressure = 0;

    const direction = this.resolutionPressure >= 12 ? 1 : this.resolutionPressure <= -90 ? -1 : 0;
    if (direction === 0) return;
    this.resolutionPressure = 0;
    const next = THREE.MathUtils.clamp(this.resolutionStep + direction, 0, INTERACTIVE_RESOLUTION_STEPS.length - 1);
    if (next !== this.resolutionStep) {
      this.resolutionStep = next;
      this.updateRenderSize();
    }
  }

  private updateEffects(): void {
    if (!this.quality || !this.depthPass || !this.bloomPass || !this.outputPass ||
        !this.fxaaPass || !this.smaaPass) return;

    const mode = this.diagnosticMode;
    const cinematic = this.quality.preset === 'cinematic';
    const depthDebug = mode === 'depth';
    const normalPipeline = mode === 'final' || mode === 'no-dof' || mode === 'no-bloom' || mode === 'no-aa';
    const optical = mode === 'dof-only' || (normalPipeline && mode !== 'no-dof');

    this.activeDof = 'off';
    if (optical && this.targetAperture > 0) {
      if (this.dofMode !== 'auto') {
        this.activeDof = this.dofMode;
      } else if (cinematic && this.targetAperture >= 0.00022) {
        this.activeDof = 'cinematic';
      } else if (this.quality.preset === 'high' && this.targetAperture >= 0.00052) {
        this.activeDof = 'interactive';
      } else if (mode === 'dof-only') {
        this.activeDof = 'interactive';
      }
    }
    this.depthPass.enabled = depthDebug || this.activeDof !== 'off';
    if (this.depthPass.enabled) {
      this.depthPass.setLens(this.focus, this.aperture, this.activeDof === 'cinematic', depthDebug);
    }

    this.bloomPass.enabled = mode === 'bloom-only' || (normalPipeline && mode !== 'no-bloom' && this.quality.bloomEnabled);
    this.bloomPass.strength = this.signatureMacro ? 0.11 : cinematic ? 0.22 : 0.16;
    this.bloomPass.threshold = this.signatureMacro ? 1.12 : 1.02;
    this.bloomPass.radius = 0.28;

    this.outputPass.enabled = !depthDebug && mode !== 'direct';
    const antiAlias = mode === 'clean' || mode === 'aa-only' || (normalPipeline && mode !== 'no-aa');
    this.smaaPass.enabled = antiAlias && cinematic && this.quality.smaaEnabled;
    this.fxaaPass.enabled = antiAlias && !this.smaaPass.enabled;
  }

  dispose(): void {
    this.resolutionStep = 0;
    this.resolutionPressure = 0;
    this.profiler?.dispose();
    this.profiler = null;
    this.lastPassProfile = null;
    this.depthPass?.dispose();
    this.bloomPass?.dispose();
    this.outputPass?.dispose();
    this.fxaaPass?.dispose();
    this.smaaPass?.dispose();
    this.renderPass?.dispose();
    this.composer?.dispose();

    this.depthPass = null;
    this.bloomPass = null;
    this.outputPass = null;
    this.fxaaPass = null;
    this.smaaPass = null;
    this.renderPass = null;
    this.composer = null;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.quality = null;
  }
}
