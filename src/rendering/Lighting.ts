import * as THREE from 'three';
import type { CameraPresetId, QualitySettings, ScenarioConfig } from '@/types/contracts';
import { LANDMARKS } from '@/core/WorldLayout';

export interface LightingOptions {
  /** Base environment reflection intensity applied to scene.environmentIntensity. */
  environmentIntensity?: number;
}

const DAY_KEY_COLOR = new THREE.Color('#ffd8a4');
const NIGHT_KEY_COLOR = new THREE.Color('#8eb0de');
const DAY_HEMI_SKY = new THREE.Color('#ffe4b5');
const NIGHT_HEMI_SKY = new THREE.Color('#1c2d4a');
const DAY_HEMI_GROUND = new THREE.Color('#181c24');
const NIGHT_HEMI_GROUND = new THREE.Color('#070a12');
const DAY_RIM_COLOR = new THREE.Color('#7ea2c9');
const NIGHT_RIM_COLOR = new THREE.Color('#4c7bc4');
const NIGHT_BG_COLOR = new THREE.Color('#050810');
const MACRO_FILL_SKY = new THREE.Color('#e7edf0');
const MACRO_FLOOR_BOUNCE = new THREE.Color('#615951');
const MACRO_KEY_COLOR = new THREE.Color('#fff2e0');
const MACRO_RIM_COLOR = new THREE.Color('#d1e2ef');

const DAY_CENTRAL_COLOR = new THREE.Color('#ffbe66');
const NIGHT_CENTRAL_COLOR = new THREE.Color('#ffaa3e');
const DAY_JUNCTION_COLOR = new THREE.Color('#ffb754');
const NIGHT_JUNCTION_COLOR = new THREE.Color('#ffa234');

/**
 * Studio PMREM environment generator & restrained cinematic lighting rig
 * tuned to match references/ref-b-exterior.jpg, ref-c-interior.jpg,
 * and ref-d-junction-crossing.jpg.
 *
 * Lighting budget:
 * - 1 PMREM studio lightroom cubemap assigned to `scene.environment`
 * - 1 warm DirectionalLight key light (PCFSoft shadow caster)
 * - 1 cool dusk DirectionalLight rim/fill light (no shadow map)
 * - 1 HemisphereLight (warm amber sky / deep charcoal ground; midnight blue in night)
 * - 4 carefully placed warm practical PointLights (no shadow maps)
 */
export class LightingRig {
  readonly group: THREE.Group;

  private scene: THREE.Scene | null = null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;

  private readonly centralHallLight: THREE.PointLight;
  private readonly junctionAccentLight: THREE.PointLight;
  private readonly deskLampLight: THREE.PointLight;
  private readonly memoryGardensLight: THREE.PointLight;
  private readonly macroKey: THREE.SpotLight;

  private readonly baseEnvIntensity: number;
  private readonly targetBgColor = new THREE.Color('#090a0e');
  private readonly currentBgColor = new THREE.Color('#090a0e');
  private readonly scratchTint = new THREE.Color();

  private currentQuality: QualitySettings | null = null;
  private lastScenarioId: string | null = null;
  private macroLighting = false;
  private initialized = false;

  constructor(options: LightingOptions = {}) {
    this.group = new THREE.Group();
    this.group.name = 'CinematicLightingRig';
    this.baseEnvIntensity = options.environmentIntensity ?? 0.95;

    // 1. Warm amber sky / deep charcoal ground hemisphere fill
    this.hemiLight = new THREE.HemisphereLight('#ffe4b5', '#181c24', 0.46);
    this.hemiLight.name = 'StudioHemisphereLight';
    this.group.add(this.hemiLight);

    // 2. Primary warm studio key light (casts crisp PCFSoft shadows)
    this.keyLight = new THREE.DirectionalLight('#ffd8a4', 1.95);
    this.keyLight.name = 'WarmKeyDirectionalLight';
    this.keyLight.position.set(-7.5, 16.5, 11.5);
    this.keyLight.target.position.set(0.2, 1.5, -0.8);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 2.0;
    this.keyLight.shadow.camera.far = 42.0;
    this.keyLight.shadow.camera.left = -13;
    this.keyLight.shadow.camera.right = 13;
    this.keyLight.shadow.camera.top = 14;
    this.keyLight.shadow.camera.bottom = -6;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;
    this.keyLight.shadow.radius = 2.4;
    this.group.add(this.keyLight, this.keyLight.target);

    // 3. Cool dusk blue-grey rim/fill light from back-left (echoes rainy window in ref-b)
    this.rimLight = new THREE.DirectionalLight('#7ea2c9', 0.85);
    this.rimLight.name = 'DuskWindowRimLight';
    this.rimLight.position.set(-15.5, 11.0, -9.5);
    this.rimLight.target.position.set(1.5, 4.0, 1.5);
    this.rimLight.castShadow = false;
    this.group.add(this.rimLight, this.rimLight.target);

    // 4. Practical PointLight A: Silicon Central Grand Hall golden vaulted glow
    const centralPos = LANDMARKS.siliconCentralStation.center;
    this.centralHallLight = new THREE.PointLight('#ffbe66', 4.4, 13.5, 1.72);
    this.centralHallLight.name = 'SiliconCentralPracticalLight';
    this.centralHallLight.position.set(centralPos[0], 2.55, centralPos[2] + 0.3);
    this.group.add(this.centralHallLight);

    // 5. Practical PointLight B: Copper Junction & Hero Crossing warm amber accent
    this.junctionAccentLight = new THREE.PointLight('#ffb754', 3.0, 9.8, 1.75);
    this.junctionAccentLight.name = 'CopperJunctionPracticalLight';
    this.junctionAccentLight.position.set(-0.35, 1.75, 2.75);
    this.group.add(this.junctionAccentLight);

    // 6. Practical PointLight C: Desk Lamp warm pool on the left of the chassis
    this.deskLampLight = new THREE.PointLight('#ffbf73', 9.2, 26.0, 1.55);
    this.deskLampLight.name = 'DeskLampPracticalLight';
    this.deskLampLight.position.set(-13.8, 7.2, 6.2);
    this.group.add(this.deskLampLight);

    // 7. Practical PointLight D: Memory Gardens / RAM & CPU monument golden warmth
    const cpuPos = LANDMARKS.cpuSocket.center;
    this.memoryGardensLight = new THREE.PointLight('#ffaa48', 3.2, 12.5, 1.65);
    this.memoryGardensLight.name = 'MemoryGardensPracticalLight';
    this.memoryGardensLight.position.set(3.9, 5.2, cpuPos[2] + 1.45);
    this.group.add(this.memoryGardensLight);

    // Local photographic key below the chassis roof, aimed across the train and overlook.
    this.macroKey = new THREE.SpotLight('#fff2e0', 0, 8.0, Math.PI / 4.6, 0.9, 2);
    this.macroKey.name = 'CapacitorCurveSoftKey';
    this.macroKey.position.set(7.30, 3.75, 4.10);
    this.macroKey.target.position.set(5.22, 0.34, 2.58);
    this.macroKey.shadow.mapSize.set(1024, 1024);
    this.macroKey.shadow.camera.near = 0.6;
    this.macroKey.shadow.bias = -0.00016;
    this.macroKey.shadow.normalBias = 0.0025;
    this.macroKey.visible = false;
    this.group.add(this.macroKey, this.macroKey.target);
  }

  init(scene: THREE.Scene, renderer: THREE.WebGLRenderer, quality: QualitySettings): void {
    this.scene = scene;
    this.currentQuality = quality;

    if (!this.initialized) {
      scene.add(this.group);
      this.initialized = true;
    }

    this.generateStudioEnvironment(scene, renderer);
    this.setQuality(quality);
  }

  /**
   * Builds a procedural miniature-photography lightroom environment using
   * PMREMGenerator so brushed silver carriages, brass rails, copper heatpipes,
   * tempered glass, and gunmetal aluminum bezels catch crisp studio reflections.
   */
  private generateStudioEnvironment(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer
  ): void {
    this.envRenderTarget?.dispose();

    const pmrem = new THREE.PMREMGenerator(renderer);

    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color('#0c0e13');

    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];
    // Soft diffusion at the edge of each emitter shapes highlights on curved metal.
    const panelSize = 48;
    const pixels = new Uint8Array(panelSize * panelSize * 4);
    for (let y = 0; y < panelSize; y++) {
      for (let x = 0; x < panelSize; x++) {
        const u = x / (panelSize - 1);
        const v = y / (panelSize - 1);
        const edge = Math.min(u, v, 1 - u, 1 - v);
        const falloff = THREE.MathUtils.smoothstep(edge, 0, 0.24);
        const center = 1 - 0.24 * (Math.abs(2 * u - 1) ** 2 + Math.abs(2 * v - 1) ** 2);
        const i = (y * panelSize + x) * 4;
        pixels[i] = pixels[i + 1] = pixels[i + 2] = 255;
        pixels[i + 3] = Math.round(255 * falloff * center);
      }
    }
    const diffusion = new THREE.DataTexture(pixels, panelSize, panelSize);
    diffusion.magFilter = diffusion.minFilter = THREE.LinearFilter;
    diffusion.needsUpdate = true;

    const addLightPanel = (
      width: number,
      height: number,
      colorHex: string,
      intensity: number,
      pos: [number, number, number],
      lookAt: [number, number, number] = [0, 0, 0]
    ) => {
      const geo = new THREE.PlaneGeometry(width, height);
      const col = new THREE.Color(colorHex).multiplyScalar(intensity);
      const mat = new THREE.MeshBasicMaterial({
        color: col,
        map: diffusion,
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(...pos);
      mesh.lookAt(...lookAt);
      envScene.add(mesh);
      geometries.push(geo);
      materials.push(mat);
    };

    const roomGeo = new THREE.SphereGeometry(32, 28, 18);
    const roomHeight = roomGeo.getAttribute('position');
    const tones = new Float32Array(roomHeight.count * 3);
    const floor = new THREE.Color('#363332');
    const horizon = new THREE.Color('#242830');
    const ceiling = new THREE.Color('#62676a');
    const tone = new THREE.Color();
    for (let i = 0; i < roomHeight.count; i++) {
      const height = roomHeight.getY(i) / 32;
      tone.copy(horizon).lerp(height > 0 ? ceiling : floor, Math.abs(height) ** 0.85);
      tone.toArray(tones, i * 3);
    }
    roomGeo.setAttribute('color', new THREE.BufferAttribute(tones, 3));
    const roomMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.BackSide,
      toneMapped: false,
    });
    envScene.add(new THREE.Mesh(roomGeo, roomMat));
    geometries.push(roomGeo);
    materials.push(roomMat);

    addLightPanel(21, 10, '#f5f0e7', 3.25, [-1, 14, 2.5]);
    addLightPanel(15, 3.5, '#ffcd96', 2.05, [2.5, 12.5, -7.5], [0, 2, -2]);
    addLightPanel(6.5, 5.0, '#ffc997', 2.75, [-14, 6.5, 8.5], [0, 2, 0]);
    addLightPanel(12, 12, '#b8cee7', 2.25, [-16, 7, -9], [0, 2, 0]);
    addLightPanel(8, 7, '#e2e9ed', 1.65, [11, 3, 12], [0, 0.4, 0]);
    addLightPanel(20, 16, '#ad9781', 0.19, [0, -10, 0]);
    addLightPanel(19, 2.9, '#e5e8ef', 1.8, [-3, 9.5, 17], [0, 4, 0]);

    this.envRenderTarget = pmrem.fromScene(envScene, 0.021);
    scene.environment = this.envRenderTarget.texture;
    scene.environmentIntensity = this.baseEnvIntensity;

    // Clean up temporary studio scene resources immediately
    for (const geo of geometries) geo.dispose();
    for (const mat of materials) mat.dispose();
    diffusion.dispose();
    pmrem.dispose();
  }

  setQuality(quality: QualitySettings): void {
    this.currentQuality = quality;
    const shadowsEnabled = quality.shadowsEnabled;

    this.applyCameraLightVisibility(this.macroLighting);
    if (shadowsEnabled) {
      const size = Math.max(512, quality.shadowMapSize);
      if (this.keyLight.shadow.mapSize.x !== size || this.keyLight.shadow.mapSize.y !== size) {
        this.keyLight.shadow.mapSize.set(size, size);
        if (this.keyLight.shadow.map) {
          this.keyLight.shadow.map.dispose();
          this.keyLight.shadow.map = null;
        }
      }
      const macroSize = quality.preset === 'cinematic' ? 1536 : 1024;
      if (this.macroKey.shadow.mapSize.x !== macroSize) {
        this.macroKey.shadow.mapSize.set(macroSize, macroSize);
        this.macroKey.shadow.map?.dispose();
        this.macroKey.shadow.map = null;
      }
    }
  }

  private applyCameraLightVisibility(macro: boolean): void {
    const shadows = this.currentQuality?.shadowsEnabled ?? false;
    this.keyLight.castShadow = shadows && !macro;
    this.macroKey.castShadow = shadows && macro;
    this.macroKey.visible = macro;
  }

  withCameraLights<T>(preset: CameraPresetId, prepare: () => T): T {
    this.applyCameraLightVisibility(preset === 'signature_macro');
    try {
      return prepare();
    } finally {
      this.applyCameraLightVisibility(this.macroLighting);
    }
  }

  /**
   * Smoothly modulates light intensities, color temperature, practical warmth,
   * and background tint according to `ScenarioConfig` (`normal`, `rush_hour`,
   * `night`, `maintenance`, `workload`, `quiet`).
   */
  update(dt: number, elapsedTime: number, scenario: ScenarioConfig, preset: CameraPresetId): void {
    if (!this.scene) return;

    // Snap rapidly on scenario switch so mood shifts feel crisp & responsive
    const scenarioChanged = this.lastScenarioId !== scenario.id;
    this.lastScenarioId = scenario.id;
    const blend = scenarioChanged ? 0.55 : Math.min(1, Math.max(0.016, dt) * 6.5);

    const isNight = scenario.id === 'night';
    const isQuiet = scenario.id === 'quiet';
    const isWorkload = scenario.id === 'workload';
    const macroLighting = preset === 'signature_macro';
    if (macroLighting !== this.macroLighting) {
      this.macroLighting = macroLighting;
      this.applyCameraLightVisibility(macroLighting);
    }
    this.macroKey.color.lerp(isNight ? NIGHT_KEY_COLOR : MACRO_KEY_COLOR, blend);
    const macroIntensity = macroLighting ? (isNight ? 9.0 : 30.0) : 0;
    this.macroKey.intensity += (macroIntensity - this.macroKey.intensity) * blend;

    // Deep nocturnal contrast for Night Service:
    // - Exterior key light drops to 0.45 with cool moonlight hue
    // - Hemisphere shifts to deep midnight-blue (#1c2d4a) at 0.22
    // - Environment reflection intensity lowers so shadows stay velvety dark
    // - Warm practical station, crossing & RAM point lights glow rich golden-amber
    const targetKeyIntensity = macroLighting ? (isNight ? 0.17 : 0.38) : isNight
      ? 0.45
      : isQuiet
        ? 1.38
        : isWorkload
          ? 2.05
          : 1.95 * (0.86 + 0.14 * scenario.deskLampIntensity);

    const targetRimIntensity = isNight ? 1.18 : macroLighting ? 0.72 : isQuiet ? 0.92 : 0.85;
    const targetHemiIntensity = macroLighting ? (isNight ? 0.34 : 0.78) : isNight ? 0.26 : isQuiet ? 0.40 : 0.54;
    const targetEnvIntensity =
      this.baseEnvIntensity * (isNight ? (macroLighting ? 0.54 : 0.39) : isQuiet ? 0.78 : 1.0);

    this.keyLight.intensity += (targetKeyIntensity - this.keyLight.intensity) * blend;
    this.rimLight.intensity += (targetRimIntensity - this.rimLight.intensity) * blend;
    this.hemiLight.intensity += (targetHemiIntensity - this.hemiLight.intensity) * blend;
    this.scene.environmentIntensity +=
      (targetEnvIntensity - this.scene.environmentIntensity) * blend;

    // Color temperature transitions between warm studio day and midnight blue night
    this.keyLight.color.lerp(isNight ? NIGHT_KEY_COLOR : DAY_KEY_COLOR, blend);
    this.hemiLight.color.lerp(isNight ? NIGHT_HEMI_SKY : macroLighting ? MACRO_FILL_SKY : DAY_HEMI_SKY, blend);
    this.hemiLight.groundColor.lerp(
      isNight ? NIGHT_HEMI_GROUND : macroLighting ? MACRO_FLOOR_BOUNCE : DAY_HEMI_GROUND,
      blend
    );
    this.rimLight.color.lerp(isNight ? NIGHT_RIM_COLOR : macroLighting ? MACRO_RIM_COLOR : DAY_RIM_COLOR, blend);
    this.centralHallLight.color.lerp(
      isNight ? NIGHT_CENTRAL_COLOR : DAY_CENTRAL_COLOR,
      blend
    );
    this.junctionAccentLight.color.lerp(
      isNight ? NIGHT_JUNCTION_COLOR : DAY_JUNCTION_COLOR,
      blend
    );

    // Gentle organic lamp micro-breathing + workload RAM/CPU pulse
    const stationPulse = 1.0 + Math.sin(elapsedTime * 1.4) * 0.025;
    const junctionPulse = 1.0 + Math.sin(elapsedTime * 2.1 + 1.3) * 0.03;
    const ramWave =
      Math.sin(elapsedTime * (1.8 * scenario.ramPulseSpeed)) * 0.5 + 0.5;
    const heatBoost = 1.0 + scenario.cpuHeatIntensity * (0.28 + 0.38 * ramWave);

    const interiorMult = scenario.interiorLightMultiplier;
    const targetCentral = (isNight ? 5.2 : 4.4) * interiorMult * stationPulse * (macroLighting ? 0.74 : 1);
    const targetJunction = (isNight ? 3.7 : 3.0) * interiorMult * junctionPulse * (macroLighting ? 0.63 : 1);
    const targetDeskLamp = 9.2 * scenario.deskLampIntensity * (isNight ? 0.52 : 1.0);
    const targetMemory = (isNight ? 3.8 : 3.2) * interiorMult * heatBoost;

    this.centralHallLight.intensity +=
      (targetCentral - this.centralHallLight.intensity) * blend;
    this.junctionAccentLight.intensity +=
      (targetJunction - this.junctionAccentLight.intensity) * blend;
    this.deskLampLight.intensity +=
      (targetDeskLamp - this.deskLampLight.intensity) * blend;
    this.memoryGardensLight.intensity +=
      (targetMemory - this.memoryGardensLight.intensity) * blend;

    // Subtle color temperature shift on Memory Gardens / CPU light under heavy compute load
    const heatTintR = 1.0;
    const heatTintG = isNight
      ? 0.62
      : THREE.MathUtils.lerp(0.69, 0.54, scenario.cpuHeatIntensity * ramWave);
    const heatTintB = isNight
      ? 0.22
      : THREE.MathUtils.lerp(0.32, 0.2, scenario.cpuHeatIntensity);
    this.memoryGardensLight.color.setRGB(heatTintR, heatTintG, heatTintB);

    // Smooth dark room backdrop blend from scenario ambientTint
    if (isNight) {
      this.targetBgColor.copy(NIGHT_BG_COLOR);
    } else {
      this.scratchTint.set(scenario.ambientTint);
      this.targetBgColor.copy(this.scratchTint).multiplyScalar(0.45);
    }
    this.currentBgColor.lerp(this.targetBgColor, blend);
    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(this.currentBgColor);
    }
  }

  getQuality(): QualitySettings | null {
    return this.currentQuality;
  }

  dispose(): void {
    if (this.scene) {
      if (this.envRenderTarget && this.scene.environment === this.envRenderTarget.texture) {
        this.scene.environment = null;
      }
      this.scene.remove(this.group);
    }

    if (this.keyLight.shadow.map) {
      this.keyLight.shadow.map.dispose();
      this.keyLight.shadow.map = null;
    }
    this.macroKey.shadow.dispose();

    this.envRenderTarget?.dispose();
    this.envRenderTarget = null;
    this.scene = null;
    this.initialized = false;
  }
}
