import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SeededRandom } from '@/core/SeededRandom';
import {
  ALL_CHARACTER_ARCHETYPES,
  ANATOMY_CANON,
  normalizeCharacterArchetype,
  type AnyCharacterArchetype,
  type CharacterAppearance,
  type CharacterArchetype,
  type HairStyle,
  type HeroCharacterRig,
  type PropType,
  type StandingPoseStyle,
} from './CharacterTypes';
import {
  CharacterFactory,
  InstancedCrowdRenderer,
  generateCharacterAppearance,
} from './CharacterFactory';
import {
  applyHeroAnimation,
  buildInstancedPose,
  type CharacterActivity,
  type HeroAnimationParams,
} from './CharacterAnimation';

export type StudioMode =
  | 'lineup'
  | 'anatomy'
  | 'turnaround'
  | 'head_detail'
  | 'clothing_accessories'
  | 'standing_poses'
  | 'lod_compare';

export type StudioAnimationMode = 'standing' | 'walk' | 'idle';

export const ALL_STUDIO_MODES: readonly StudioMode[] = [
  'lineup',
  'anatomy',
  'turnaround',
  'head_detail',
  'clothing_accessories',
  'standing_poses',
  'lod_compare',
] as const;

export interface StudioStats {
  readonly mode: StudioMode;
  readonly animation: StudioAnimationMode;
  readonly time: number;
  readonly playing: boolean;
  readonly archetype: CharacterArchetype;
  readonly figureCount: number;
  readonly meshes: number;
  readonly triangles: number;
  readonly modes: readonly StudioMode[];
  readonly archetypes: readonly CharacterArchetype[];
}

export interface CharacterDiagnosticStudioApi {
  setMode(mode: StudioMode): void;
  setAnimation(anim: StudioAnimationMode): void;
  setTime(seconds: number): void;
  setPlaying(playing: boolean): void;
  setArchetype(arch: AnyCharacterArchetype): void;
  setUiVisible(visible: boolean): void;
  resetCamera(): void;
  getStats(): StudioStats;
  renderNow(): void;
  dispose(): void;
}

interface StudioFigureEntry {
  readonly rig: HeroCharacterRig;
  readonly defaultActivity: CharacterActivity;
  readonly forcedActivity?: CharacterActivity;
  readonly standingPoseOverride?: StandingPoseStyle;
  readonly phaseOffset: number;
  readonly lookTargetYaw: number;
  readonly allowWalk: boolean;
  readonly lod: 0 | 1;
}

interface StudioCameraPreset {
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly fov: number;
  readonly shadowExtent: number;
}

const MODE_LABELS: Readonly<Record<StudioMode, string>> = {
  lineup: 'Lineup (12)',
  anatomy: 'Anatomy Trio',
  turnaround: 'Turnaround',
  head_detail: 'Head Detail',
  clothing_accessories: 'Clothing & Props',
  standing_poses: 'Poses & Bench',
  lod_compare: 'LOD Compare',
};

const ARCHETYPE_DISPLAY: Readonly<Record<CharacterArchetype, string>> = {
  business_commuter: 'Business Commuter',
  woman_long_coat: 'Woman Long Coat',
  casual_commuter: 'Casual Commuter',
  phone_commuter: 'Phone Commuter',
  rolling_luggage_traveler: 'Rolling Luggage',
  maintenance_engineer: 'Maint. Engineer',
  station_supervisor: 'Station Supervisor',
  elderly_commuter: 'Elderly Commuter',
  seated_passenger: 'Seated Passenger',
  shoulder_bag_commuter: 'Shoulder Bag',
  train_watcher: 'Train Watcher',
  console_technician: 'Console Tech',
};

const CAMERA_PRESETS: Readonly<Record<StudioMode, StudioCameraPreset>> = {
  lineup: {
    position: [0.0, 0.58, 2.42],
    target: [0.0, 0.19, -0.02],
    fov: 31,
    shadowExtent: 1.75,
  },
  anatomy: {
    position: [0.0, 0.27, 1.06],
    target: [0.0, 0.21, 0.0],
    fov: 31,
    shadowExtent: 0.85,
  },
  turnaround: {
    position: [0.0, 0.26, 1.32],
    target: [0.0, 0.20, 0.0],
    fov: 29,
    shadowExtent: 1.05,
  },
  head_detail: {
    position: [0.0, 0.41, 0.75],
    target: [0.0, 0.395, -0.02],
    fov: 31,
    shadowExtent: 0.82,
  },
  clothing_accessories: {
    position: [0.0, 0.44, 1.82],
    target: [0.0, 0.19, -0.02],
    fov: 30,
    shadowExtent: 1.45,
  },
  standing_poses: {
    position: [0.0, 0.36, 1.98],
    target: [0.0, 0.19, 0.0],
    fov: 31,
    shadowExtent: 1.45,
  },
  lod_compare: {
    position: [0.0, 0.26, 1.08],
    target: [0.0, 0.20, 0.0],
    fov: 30,
    shadowExtent: 0.85,
  },
};

function isStudioMode(value: string | null): value is StudioMode {
  return value !== null && (ALL_STUDIO_MODES as readonly string[]).includes(value);
}

function isStudioAnim(value: string | null): value is StudioAnimationMode {
  return value === 'standing' || value === 'walk' || value === 'idle';
}

function countObjectStats(root: THREE.Object3D): { meshes: number; triangles: number } {
  let meshes = 0;
  let triangles = 0;
  root.traverse((obj) => {
    if (!obj.visible) return;
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      // Verify ancestor chain is visible
      let p: THREE.Object3D | null = mesh.parent;
      while (p) {
        if (!p.visible) return;
        p = p.parent;
      }
      const geom = mesh.geometry;
      if (!geom) return;
      const pos = geom.getAttribute('position');
      if (!pos) return;
      const baseTris = geom.index ? geom.index.count / 3 : pos.count / 3;
      if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
        const inst = mesh as THREE.InstancedMesh;
        if (inst.count > 0) {
          meshes += 1;
          triangles += Math.round(baseTris * inst.count);
        }
      } else {
        meshes += 1;
        triangles += Math.round(baseTris);
      }
    }
  });
  return { meshes, triangles };
}

function enableRigShadows(rig: HeroCharacterRig): void {
  rig.root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
}

function createStudioGridTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Neutral matte studio light-grey floor
  ctx.fillStyle = '#d6dce4';
  ctx.fillRect(0, 0, size, size);

  // Subtle 0.1u minor grid lines (10 divisions per 1.0u tile)
  const step = size / 10;
  ctx.strokeStyle = 'rgba(126, 138, 154, 0.24)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i <= 10; i++) {
    const p = Math.round(i * step) + 0.5;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // Subtle 0.5u mid grid lines
  ctx.strokeStyle = 'rgba(98, 112, 130, 0.36)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  for (const idx of [0, 5, 10]) {
    const p = Math.round(idx * step) + 0.5;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // Crisp 1.0u primary tile boundary
  ctx.strokeStyle = 'rgba(72, 86, 104, 0.45)';
  ctx.lineWidth = 3.0;
  ctx.strokeRect(1.5, 1.5, size - 3, size - 3);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function createHeightGaugeTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 1024;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const maxU = 0.44;
  const yForU = (u: number): number => h - (u / maxU) * h;

  // Clean translucent matte cool-white calibration backing
  ctx.fillStyle = '#e5e9ef';
  ctx.fillRect(0, 0, w, h);

  // Subtle top/bottom border
  ctx.strokeStyle = '#aeb8c6';
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, w - 3, h - 3);

  // Minor 0.05u hairlines
  ctx.strokeStyle = 'rgba(130, 143, 160, 0.25)';
  ctx.lineWidth = 1.5;
  for (let u = 0.05; u <= 0.401; u += 0.05) {
    const y = Math.round(yForU(u)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Major metric ticks at 0.10u, 0.20u, 0.30u, 0.40u
  const majorTicks = [0.1, 0.2, 0.3, 0.4];
  ctx.font = '600 18px "JetBrains Mono", Consolas, monospace';
  ctx.textBaseline = 'bottom';
  for (const u of majorTicks) {
    const y = Math.round(yForU(u)) + 0.5;
    ctx.strokeStyle = 'rgba(84, 98, 118, 0.52)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();

    ctx.fillStyle = '#4e5c6e';
    const label = `${u.toFixed(2)}u`;
    ctx.textAlign = 'left';
    ctx.fillText(label, 14, y - 4);
    ctx.textAlign = 'right';
    ctx.fillText(label, w - 14, y - 4);
  }

  // Highlighted 0.38u adult average reference line
  const yAdult = Math.round(yForU(ANATOMY_CANON.heightAvg)) + 0.5;
  ctx.save();
  ctx.strokeStyle = '#2d6699';
  ctx.lineWidth = 3;
  ctx.setLineDash([12, 8]);
  ctx.beginPath();
  ctx.moveTo(0, yAdult);
  ctx.lineTo(w, yAdult);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = '#235582';
  ctx.font = '700 18px "JetBrains Mono", Consolas, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText('0.38u ADULT AVG', 14, yAdult - 5);
  ctx.textAlign = 'right';
  ctx.fillText('0.38u', w - 14, yAdult - 5);

  // Ground line label
  ctx.fillStyle = '#5c6a7d';
  ctx.font = '600 16px "JetBrains Mono", Consolas, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText('0.00u FLOOR', 14, h - 6);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function createFloorLabelTexture(title: string, subtitle?: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 512;
  const h = 148;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, w, h);

  // Frosted crisp pill card
  const r = 16;
  ctx.fillStyle = 'rgba(244, 247, 251, 0.94)';
  ctx.strokeStyle = 'rgba(128, 142, 162, 0.55)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(r, 4);
  ctx.lineTo(w - r, 4);
  ctx.quadraticCurveTo(w - 4, 4, w - 4, r);
  ctx.lineTo(w - 4, h - r);
  ctx.quadraticCurveTo(w - 4, h - 4, w - r, h - 4);
  ctx.lineTo(r, h - 4);
  ctx.quadraticCurveTo(4, h - 4, 4, h - r);
  ctx.lineTo(4, r);
  ctx.quadraticCurveTo(4, 4, r, 4);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (subtitle) {
    ctx.fillStyle = '#1f2833';
    ctx.font = '700 34px "Inter", "Segoe UI", system-ui, sans-serif';
    ctx.fillText(title, w / 2, h * 0.38);

    ctx.fillStyle = '#536275';
    ctx.font = '600 24px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(subtitle, w / 2, h * 0.72);
  } else {
    ctx.fillStyle = '#1f2833';
    ctx.font = '700 36px "Inter", "Segoe UI", system-ui, sans-serif';
    ctx.fillText(title, w / 2, h * 0.52);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Isolated neutral-lighting Diagnostic Character Studio activated ONLY via `?characterStudio=1`.
 * Never touches global Lighting, PostProcessing, WorldScene, TrainFactory, or Experience.
 */
export class CharacterDiagnosticStudio implements CharacterDiagnosticStudioApi {
  private readonly canvasHost: HTMLElement;
  private readonly uiRoot: HTMLElement;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly keyLight: THREE.DirectionalLight;

  private readonly factory: CharacterFactory;
  private readonly stageGroup = new THREE.Group();
  private readonly gaugeGroup = new THREE.Group();

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];

  // Per-mode dynamic stage resources (disposed cleanly when switching modes)
  private readonly stageGeometries: THREE.BufferGeometry[] = [];
  private readonly stageMaterials: THREE.Material[] = [];
  private readonly stageTextures: THREE.Texture[] = [];

  private figures: StudioFigureEntry[] = [];
  private lod2Renderer: InstancedCrowdRenderer | null = null;
  private lod2TargetHeight: number = ANATOMY_CANON.heightAvg;
  private lod2Pos = new THREE.Vector3(0.26, 0, 0);
  private lod2Yaw = -0.25;

  private mode: StudioMode = 'lineup';
  private animation: StudioAnimationMode = 'standing';
  private archetype: CharacterArchetype = 'business_commuter';
  private time = 0;
  private playing = true;
  private lastRafMs = 0;
  private rafId: number | null = null;
  private disposed = false;

  // Minimal toolbar UI references
  private toolbarEl: HTMLDivElement | null = null;
  private modeButtons = new Map<StudioMode, HTMLButtonElement>();
  private animButtons = new Map<StudioAnimationMode, HTMLButtonElement>();
  private playButton: HTMLButtonElement | null = null;
  private archSelect: HTMLSelectElement | null = null;
  private statsEl: HTMLSpanElement | null = null;

  private readonly handleResizeBound: () => void;

  constructor(canvasHost: HTMLElement, uiRoot: HTMLElement) {
    this.canvasHost = canvasHost;
    this.uiRoot = uiRoot;

    // Parse optional initial query parameters for direct deep-linking
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const qMode = params.get('mode');
      if (isStudioMode(qMode)) this.mode = qMode;
      const qAnim = params.get('anim');
      if (isStudioAnim(qAnim)) this.animation = qAnim;
      const qArch = params.get('archetype');
      if (qArch && (ALL_CHARACTER_ARCHETYPES as readonly string[]).includes(qArch)) {
        this.archetype = qArch as CharacterArchetype;
      }
      const qTime = params.get('time');
      if (qTime !== null && !Number.isNaN(Number(qTime))) {
        this.time = Math.max(0, Number(qTime));
        this.playing = false;
      }
    }

    // Neutral studio renderer — NO bloom, NO vignette, NO DoF, NO warm tint
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const width = Math.max(1, canvasHost.clientWidth || window.innerWidth);
    const height = Math.max(1, canvasHost.clientHeight || window.innerHeight);
    this.renderer.setSize(width, height, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';

    canvasHost.innerHTML = '';
    canvasHost.appendChild(this.renderer.domElement);

    // Override dark #app background while studio is active
    const appEl = document.getElementById('app');
    if (appEl) {
      appEl.style.background = '#d8dde4';
    }
    document.body.style.backgroundColor = '#d8dde4';
    document.title = 'SILICON EXPRESS — Diagnostic Character Studio';

    // Neutral light-grey / cool-white studio scene
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#d8dde4');

    this.camera = new THREE.PerspectiveCamera(30, width / height, 0.02, 40);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.18;
    this.controls.maxDistance = 5.0;
    this.controls.maxPolarAngle = Math.PI * 0.495;

    // Neutral 3-point photography daylight
    const hemi = new THREE.HemisphereLight('#ffffff', '#b4bcc8', 1.25);
    hemi.position.set(0, 6, 0);
    this.scene.add(hemi);

    this.keyLight = new THREE.DirectionalLight('#ffffff', 1.85);
    this.keyLight.position.set(1.9, 3.5, 2.5);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 0.5;
    this.keyLight.shadow.camera.far = 11.0;
    this.keyLight.shadow.bias = -0.00025;
    this.keyLight.shadow.normalBias = 0.003;
    this.keyLight.shadow.radius = 2.2;
    this.scene.add(this.keyLight);

    const fillLight = new THREE.DirectionalLight('#e4eefc', 0.72);
    fillLight.position.set(-2.5, 1.9, 2.1);
    this.scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight('#f2f6ff', 0.68);
    rimLight.position.set(-0.4, 2.4, -2.6);
    this.scene.add(rimLight);

    // Build neutral gridded studio floor, cyclorama sweep, and metric height gauge
    this.buildStudioEnvironment();
    this.buildMetricHeightGauge();

    this.stageGroup.name = 'DiagnosticCharacterStage';
    this.scene.add(this.stageGroup);

    this.factory = new CharacterFactory();

    this.buildToolbar();
    this.rebuildStage();
    this.applyCameraPreset(this.mode);
    this.updateAnimations();
    this.renderNow();

    this.handleResizeBound = () => this.onResize();
    window.addEventListener('resize', this.handleResizeBound);

    this.lastRafMs = performance.now();
    this.rafId = window.requestAnimationFrame((now) => this.tick(now));
  }

  private trackEnv<T extends THREE.BufferGeometry>(g: T): T {
    this.ownedGeometries.push(g);
    return g;
  }

  private trackEnvMat<T extends THREE.Material>(m: T): T {
    this.ownedMaterials.push(m);
    return m;
  }

  private trackStageGeom<T extends THREE.BufferGeometry>(g: T): T {
    this.stageGeometries.push(g);
    return g;
  }

  private trackStageMat<T extends THREE.Material>(m: T): T {
    this.stageMaterials.push(m);
    return m;
  }

  private buildStudioEnvironment(): void {
    const floorTex = createStudioGridTexture();
    if (floorTex) this.ownedTextures.push(floorTex);

    const floorGeom = this.trackEnv(new THREE.PlaneGeometry(8, 8));
    floorGeom.rotateX(-Math.PI / 2);

    const floorMat = this.trackEnvMat(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        map: floorTex ?? undefined,
        roughness: 0.92,
        metalness: 0.0,
      })
    );
    const floorMesh = new THREE.Mesh(floorGeom, floorMat);
    floorMesh.name = 'StudioReferenceFloor';
    floorMesh.position.y = 0;
    floorMesh.receiveShadow = true;
    this.scene.add(floorMesh);

    // Seamless matte studio cyclorama sweep behind the reference floor
    const cycPoints: THREE.Vector2[] = [];
    const sweepRadius = 0.72;
    const startZ = -1.75;
    for (let i = 0; i <= 14; i++) {
      const a = (i / 14) * (Math.PI / 2);
      const z = startZ - Math.sin(a) * sweepRadius;
      const y = (1 - Math.cos(a)) * sweepRadius;
      cycPoints.push(new THREE.Vector2(z, y));
    }
    cycPoints.push(new THREE.Vector2(startZ - sweepRadius, 3.2));

    const width = 10.0;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let i = 0; i < cycPoints.length; i++) {
      const pt = cycPoints[i];
      const v = i / (cycPoints.length - 1);
      positions.push(-width / 2, pt.y, pt.x);
      uvs.push(0, v);
      positions.push(width / 2, pt.y, pt.x);
      uvs.push(1, v);
      if (i < cycPoints.length - 1) {
        const row = i * 2;
        indices.push(row, row + 1, row + 2);
        indices.push(row + 1, row + 3, row + 2);
      }
    }
    const cycGeom = this.trackEnv(new THREE.BufferGeometry());
    cycGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    cycGeom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    cycGeom.setIndex(indices);
    cycGeom.computeVertexNormals();

    const cycMat = this.trackEnvMat(
      new THREE.MeshStandardMaterial({
        color: '#dce1e8',
        roughness: 0.96,
        metalness: 0.0,
        side: THREE.DoubleSide,
      })
    );
    const cycMesh = new THREE.Mesh(cycGeom, cycMat);
    cycMesh.name = 'StudioCycloramaBackdrop';
    cycMesh.position.y = -0.002;
    cycMesh.receiveShadow = true;
    this.scene.add(cycMesh);
  }

  private buildMetricHeightGauge(): void {
    this.gaugeGroup.name = 'StudioMetricHeightGauge';
    const gaugeTex = createHeightGaugeTexture();
    if (gaugeTex) this.ownedTextures.push(gaugeTex);

    const boardHeight = 0.44;
    const boardWidth = 1.0; // Scaled cleanly along X per mode
    const boardGeom = this.trackEnv(new THREE.PlaneGeometry(boardWidth, boardHeight));
    const boardMat = this.trackEnvMat(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        map: gaugeTex ?? undefined,
        roughness: 0.9,
        metalness: 0.0,
        transparent: true,
        opacity: 0.94,
      })
    );
    const board = new THREE.Mesh(boardGeom, boardMat);
    board.name = 'HeightGaugeBoard';
    board.position.set(0, boardHeight * 0.5, 0);
    board.receiveShadow = true;
    this.gaugeGroup.add(board);

    // Subtle anodized aluminum top rail and base sill
    const railMat = this.trackEnvMat(
      new THREE.MeshStandardMaterial({
        color: '#9aa5b4',
        roughness: 0.48,
        metalness: 0.45,
      })
    );
    const railGeom = this.trackEnv(new THREE.BoxGeometry(boardWidth, 0.007, 0.012));
    const topRail = new THREE.Mesh(railGeom, railMat);
    topRail.position.set(0, boardHeight + 0.0035, 0);
    this.gaugeGroup.add(topRail);

    const baseRail = new THREE.Mesh(railGeom, railMat);
    baseRail.position.set(0, 0.0035, 0);
    this.gaugeGroup.add(baseRail);

    this.scene.add(this.gaugeGroup);
  }

  private positionHeightGauge(visible: boolean, width = 1.6, z = -0.42): void {
    this.gaugeGroup.visible = visible;
    if (!visible) return;
    this.gaugeGroup.scale.set(width, 1, 1);
    this.gaugeGroup.position.set(0, 0, z);
  }

  private addFloorLabel(
    title: string,
    x: number,
    z: number,
    subtitle?: string,
    width = 0.23,
    depth = 0.066
  ): void {
    const tex = createFloorLabelTexture(title, subtitle);
    if (!tex) return;
    this.stageTextures.push(tex);
    const geom = this.trackStageGeom(new THREE.PlaneGeometry(width, depth));
    geom.rotateX(-Math.PI / 2);
    const mat = this.trackStageMat(
      new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      })
    );
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(x, 0.0018, z);
    this.stageGroup.add(mesh);
  }

  private addStudioBench(x: number, z: number, yaw = 0): void {
    const bench = new THREE.Group();
    bench.name = 'StudioNeutralBench';
    bench.position.set(x, 0, z);
    bench.rotation.y = yaw;

    const seatMat = this.trackStageMat(
      new THREE.MeshStandardMaterial({
        color: '#c7cfd9',
        roughness: 0.78,
        metalness: 0.05,
      })
    );
    const frameMat = this.trackStageMat(
      new THREE.MeshStandardMaterial({
        color: '#7c8796',
        roughness: 0.45,
        metalness: 0.42,
      })
    );

    // Seat top sits cleanly at y = 0.098u so seated_bench pelvis & thighs rest naturally with shoes on y = 0
    const seatTopY = 0.098;
    const seatThickness = 0.016;
    const seatW = 0.24;
    const seatD = 0.135;

    const seatGeom = this.trackStageGeom(new THREE.BoxGeometry(seatW, seatThickness, seatD));
    const seat = new THREE.Mesh(seatGeom, seatMat);
    seat.position.set(0, seatTopY - seatThickness * 0.5, -0.018);
    seat.castShadow = true;
    seat.receiveShadow = true;
    bench.add(seat);

    // Minimalist backrest slat
    const backGeom = this.trackStageGeom(new THREE.BoxGeometry(seatW, 0.072, 0.012));
    const back = new THREE.Mesh(backGeom, seatMat);
    back.position.set(0, seatTopY + 0.068, -0.088);
    back.rotation.x = -0.1;
    back.castShadow = true;
    back.receiveShadow = true;
    bench.add(back);

    // Clean square studio legs grounded flush at y = 0
    const legH = seatTopY - seatThickness;
    const legGeom = this.trackStageGeom(new THREE.BoxGeometry(0.014, legH, 0.014));
    const postGeom = this.trackStageGeom(new THREE.BoxGeometry(0.012, 0.092, 0.012));

    for (const sx of [-seatW * 0.42, seatW * 0.42]) {
      for (const sz of [-0.074, 0.036]) {
        const leg = new THREE.Mesh(legGeom, frameMat);
        leg.position.set(sx, legH * 0.5, sz);
        leg.castShadow = true;
        leg.receiveShadow = true;
        bench.add(leg);
      }
      const post = new THREE.Mesh(postGeom, frameMat);
      post.position.set(sx, seatTopY + 0.044, -0.082);
      post.rotation.x = -0.08;
      post.castShadow = true;
      bench.add(post);
    }

    this.stageGroup.add(bench);
  }

  private addPortraitRiser(width: number, height: number, depth: number, z: number): void {
    const geom = this.trackStageGeom(new THREE.BoxGeometry(width, height, depth));
    const mat = this.trackStageMat(
      new THREE.MeshStandardMaterial({
        color: '#cdd4de',
        roughness: 0.9,
        metalness: 0.0,
      })
    );
    const riser = new THREE.Mesh(geom, mat);
    riser.name = 'PortraitRiserPlinth';
    riser.position.set(0, height * 0.5, z);
    riser.receiveShadow = true;
    this.stageGroup.add(riser);
  }

  private makeCuratedAppearance(
    archetype: CharacterArchetype,
    seedTag: string,
    forcedProp?: PropType,
    overrides?: Partial<CharacterAppearance>
  ): CharacterAppearance {
    const rng = new SeededRandom(`studio_${archetype}_${seedTag}`);
    return generateCharacterAppearance(rng, archetype, forcedProp, overrides);
  }

  private spawnFigure(
    appearance: CharacterAppearance,
    x: number,
    y: number,
    z: number,
    yaw: number,
    options: {
      defaultActivity?: CharacterActivity;
      forcedActivity?: CharacterActivity;
      standingPoseOverride?: StandingPoseStyle;
      phaseOffset?: number;
      lookTargetYaw?: number;
      allowWalk?: boolean;
      lod?: 0 | 1;
    } = {}
  ): HeroCharacterRig {
    const finalAppearance: CharacterAppearance = options.standingPoseOverride
      ? { ...appearance, standingPose: options.standingPoseOverride }
      : appearance;

    const rig = this.factory.createHeroCharacter(finalAppearance);
    const lod = options.lod ?? 0;
    this.factory.setHeroLod(rig, lod);
    enableRigShadows(rig);

    rig.root.position.set(x, y, z);
    rig.root.rotation.y = yaw;
    this.stageGroup.add(rig.root);

    this.figures.push({
      rig,
      defaultActivity: options.defaultActivity ?? 'idle',
      forcedActivity: options.forcedActivity,
      standingPoseOverride: options.standingPoseOverride,
      phaseOffset: options.phaseOffset ?? 0,
      lookTargetYaw: options.lookTargetYaw ?? 0,
      allowWalk: options.allowWalk ?? true,
      lod,
    });

    return rig;
  }

  private clearStage(): void {
    for (const fig of this.figures) {
      fig.rig.root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry?.dispose();
        }
      });
    }
    this.figures = [];

    if (this.lod2Renderer) {
      this.stageGroup.remove(this.lod2Renderer.group);
      this.lod2Renderer.dispose();
      this.lod2Renderer = null;
    }

    while (this.stageGroup.children.length > 0) {
      this.stageGroup.remove(this.stageGroup.children[0]);
    }

    for (const g of this.stageGeometries) g.dispose();
    this.stageGeometries.length = 0;

    for (const m of this.stageMaterials) m.dispose();
    this.stageMaterials.length = 0;

    for (const t of this.stageTextures) t.dispose();
    this.stageTextures.length = 0;
  }

  private rebuildStage(): void {
    this.clearStage();

    switch (this.mode) {
      case 'lineup':
        this.buildLineupMode();
        break;
      case 'anatomy':
        this.buildAnatomyMode();
        break;
      case 'turnaround':
        this.buildTurnaroundMode();
        break;
      case 'head_detail':
        this.buildHeadDetailMode();
        break;
      case 'clothing_accessories':
        this.buildClothingAccessoriesMode();
        break;
      case 'standing_poses':
        this.buildStandingPosesMode();
        break;
      case 'lod_compare':
        this.buildLodCompareMode();
        break;
    }

    this.updateStatsReadout();
  }

  private buildLineupMode(): void {
    this.positionHeightGauge(true, 2.38, -0.50);

    // 12 archetypes in 2 perspective-interleaved rows of 6 so EVERY figure & nameplate is 100% unobstructed
    // Back row sits cleanly centered in the perspective gaps of the front row!
    const backX = [-1.006, -0.640, -0.274, 0.092, 0.458, 0.824] as const;
    const frontX = [-0.664, -0.369, -0.074, 0.221, 0.516, 0.811] as const;
    const rowZ = [-0.26, 0.26] as const;

    ALL_CHARACTER_ARCHETYPES.forEach((arch, idx) => {
      const row = idx < 6 ? 0 : 1;
      const col = idx % 6;
      const x = row === 0 ? backX[col] : frontX[col];
      const z = rowZ[row];
      const yaw = (col - 2.5) * -0.05 + (row === 0 ? 0.08 : -0.08);

      const isSeated = arch === 'seated_passenger';
      const app = this.makeCuratedAppearance(arch, `lineup_${idx}`);
      if (isSeated) {
        this.addStudioBench(x, z, yaw);
      }

      const defaultActivity: CharacterActivity = isSeated
        ? 'seated_bench'
        : arch === 'phone_commuter'
          ? 'check_phone'
          : arch === 'station_supervisor'
            ? 'work_clipboard'
            : arch === 'train_watcher'
              ? 'look_at_train'
              : 'idle';

      this.spawnFigure(app, x, 0, z, yaw, {
        defaultActivity,
        forcedActivity: isSeated ? 'seated_bench' : undefined,
        allowWalk: !isSeated,
        phaseOffset: idx * 0.75,
        lookTargetYaw: row === 0 ? 0.12 : -0.1,
      });

      this.addFloorLabel(
        ARCHETYPE_DISPLAY[arch],
        x,
        z + 0.135,
        `${app.height.toFixed(2)}u · ${app.prop}`,
        0.24,
        0.064
      );
    });
  }

  private buildAnatomyMode(): void {
    this.positionHeightGauge(true, 0.96, -0.24);

    const trio: ReadonlyArray<{
      arch: CharacterArchetype;
      x: number;
      z: number;
      yaw: number;
      prop?: PropType;
      hairStyle?: HairStyle;
      tag: string;
    }> = [
      {
        arch: 'business_commuter',
        x: -0.24,
        z: 0.0,
        yaw: 0.32,
        prop: 'briefcase',
        hairStyle: 'short_parted',
        tag: 'Suit · Briefcase',
      },
      {
        arch: 'woman_long_coat',
        x: 0.0,
        z: -0.02,
        yaw: -0.24,
        prop: 'handbag',
        hairStyle: 'bob',
        tag: 'Belted Coat · Handbag',
      },
      {
        arch: 'maintenance_engineer',
        x: 0.24,
        z: 0.0,
        yaw: -0.34,
        prop: 'toolbox',
        hairStyle: 'helmet_hair',
        tag: 'Workwear · Helmet',
      },
    ];

    trio.forEach((item, idx) => {
      const app = this.makeCuratedAppearance(item.arch, 'anatomy_hero', item.prop, {
        hairStyle: item.hairStyle,
      });
      this.spawnFigure(app, item.x, 0, item.z, item.yaw, {
        defaultActivity: 'idle',
        phaseOffset: idx * 1.2,
        lookTargetYaw: item.yaw > 0 ? -0.18 : 0.18,
      });
      this.addFloorLabel(ARCHETYPE_DISPLAY[item.arch], item.x, item.z + 0.12, item.tag, 0.21, 0.06);
    });
  }

  private buildTurnaroundMode(): void {
    this.positionHeightGauge(true, 1.12, -0.24);

    const arch = this.archetype;
    const isSeated = arch === 'seated_passenger';
    const app = this.makeCuratedAppearance(arch, 'turnaround_canonical');

    const views: ReadonlyArray<{ label: string; sub: string; x: number; yaw: number }> = [
      { label: 'FRONT', sub: '0°', x: -0.375, yaw: 0 },
      { label: 'LEFT SIDE', sub: '+90°', x: -0.125, yaw: Math.PI / 2 },
      { label: 'REAR', sub: '180°', x: 0.125, yaw: Math.PI },
      { label: '3/4 VIEW', sub: '-35°', x: 0.375, yaw: (-35 * Math.PI) / 180 },
    ];

    views.forEach((v) => {
      if (isSeated) {
        this.addStudioBench(v.x, 0, v.yaw);
      }
      this.spawnFigure(app, v.x, 0, 0, v.yaw, {
        defaultActivity: isSeated ? 'seated_bench' : 'idle',
        forcedActivity: isSeated ? 'seated_bench' : undefined,
        allowWalk: !isSeated,
        phaseOffset: 0, // Synchronized across all 4 turnaround angles!
        lookTargetYaw: 0,
      });
      this.addFloorLabel(v.label, v.x, 0.135, v.sub, 0.20, 0.058);
    });
  }

  private buildHeadDetailMode(): void {
    this.positionHeightGauge(false);

    // Raised matte portrait riser for back row so all 6 heads, necks, collars & ties sit completely unobstructed
    const riserHeight = 0.165;
    this.addPortraitRiser(0.76, riserHeight, 0.20, -0.14);

    const portraits: ReadonlyArray<{
      arch: CharacterArchetype;
      hair: HairStyle;
      row: 0 | 1;
      col: 0 | 1 | 2;
      yaw: number;
      skinColor?: string;
      hairColor?: string;
      label: string;
    }> = [
      {
        arch: 'business_commuter',
        hair: 'short_parted',
        row: 1,
        col: 0,
        yaw: 0.38,
        label: 'Short Parted',
      },
      {
        arch: 'woman_long_coat',
        hair: 'bob',
        row: 1,
        col: 1,
        yaw: -0.34,
        label: 'Sculpted Bob',
      },
      {
        arch: 'maintenance_engineer',
        hair: 'helmet_hair',
        row: 1,
        col: 2,
        yaw: -0.40,
        label: 'Safety Helmet',
      },
      {
        arch: 'station_supervisor',
        hair: 'supervisor_cap',
        row: 0,
        col: 0,
        yaw: 0.36,
        label: 'Supervisor Cap',
      },
      {
        arch: 'elderly_commuter',
        hair: 'receding',
        row: 0,
        col: 1,
        yaw: -0.38,
        hairColor: '#b7bcc4',
        label: 'Receding Silver',
      },
      {
        arch: 'casual_commuter',
        hair: 'tied_back',
        row: 0,
        col: 2,
        yaw: -0.36,
        label: 'Tied Back',
      },
    ];

    portraits.forEach((p, idx) => {
      const x = (p.col - 1) * (p.row === 1 ? 0.19 : 0.175);
      const z = p.row === 0 ? 0.10 : -0.14;
      const y = p.row === 0 ? 0 : riserHeight;

      const overrides: Partial<CharacterAppearance> = {
        height: ANATOMY_CANON.heightAvg, // Uniform head alignment in macro portrait grid
        hairStyle: p.hair,
        ...(p.hairColor ? { hairColor: p.hairColor } : {}),
        ...(p.skinColor ? { skinColor: p.skinColor } : {}),
      };

      const app = this.makeCuratedAppearance(p.arch, `head_${idx}`, 'none', overrides);
      this.spawnFigure(app, x, y, z, p.yaw, {
        defaultActivity: 'idle',
        allowWalk: false,
        phaseOffset: idx * 0.9,
        lookTargetYaw: 0,
      });

      // Place compact non-occluding label ABOVE top-row heads and BELOW bottom-row busts (never over chests/collars!)
      const tex = createFloorLabelTexture(p.label, ARCHETYPE_DISPLAY[p.arch]);
      if (tex) {
        this.stageTextures.push(tex);
        const plateW = p.row === 1 ? 0.155 : 0.132;
        const plateH = p.row === 1 ? 0.034 : 0.030;
        const plateGeom = this.trackStageGeom(new THREE.PlaneGeometry(plateW, plateH));
        const plateMat = this.trackStageMat(
          new THREE.MeshBasicMaterial({
            map: tex,
            transparent: true,
            depthWrite: false,
          })
        );
        const plate = new THREE.Mesh(plateGeom, plateMat);
        if (p.row === 1) {
          // Cleanly above crown/helmet in open studio backdrop
          plate.position.set(x, y + 0.431, z + 0.02);
        } else {
          // Cleanly tucked beneath front-row collar/chest line at bottom margin
          plate.position.set(x, 0.254, z + 0.045);
        }
        this.stageGroup.add(plate);
      }
    });
  }

  private buildClothingAccessoriesMode(): void {
    this.positionHeightGauge(true, 1.72, -0.46);

    // 9 figures with exact perspective-interleaved spacing so EVERY back-row figure is 100% unobstructed!
    // Front row (4) at z = +0.20 projects onto z = -0.22 at x = [-0.529, -0.176, +0.176, +0.529];
    // Back row (5) at z = -0.22 sits cleanly in the dead-center gaps: [-0.71, -0.355, 0.0, +0.355, +0.71]!
    const showcase: ReadonlyArray<{
      arch: CharacterArchetype;
      prop: PropType;
      x: number;
      z: number;
      yaw: number;
      activity?: CharacterActivity;
      title: string;
      sub: string;
    }> = [
      // Front row (4 figures)
      {
        arch: 'business_commuter',
        prop: 'briefcase',
        x: -0.42,
        z: 0.20,
        yaw: 0.26,
        title: 'Suit & Tie',
        sub: 'Briefcase',
      },
      {
        arch: 'woman_long_coat',
        prop: 'handbag',
        x: -0.14,
        z: 0.20,
        yaw: -0.22,
        title: 'Belted Coat',
        sub: 'Handbag',
      },
      {
        arch: 'rolling_luggage_traveler',
        prop: 'rolling_suitcase',
        x: 0.14,
        z: 0.20,
        yaw: 0.56, // Angled so trailing wheeled suitcase & handle are clearly silhouetted
        title: 'Travel Coat',
        sub: 'Rolling Suitcase',
      },
      {
        arch: 'elderly_commuter',
        prop: 'umbrella',
        x: 0.42,
        z: 0.20,
        yaw: -0.30,
        title: 'Tweed Overcoat',
        sub: 'Umbrella',
      },
      // Back row (5 figures centered in front-row gaps)
      {
        arch: 'maintenance_engineer',
        prop: 'toolbox',
        x: -0.71,
        z: -0.22,
        yaw: 0.24,
        title: 'Workwear Belt',
        sub: 'Toolbox',
      },
      {
        arch: 'station_supervisor',
        prop: 'clipboard',
        x: -0.355,
        z: -0.22,
        yaw: 0.16,
        activity: 'work_clipboard',
        title: 'Rail Uniform',
        sub: 'Clipboard',
      },
      {
        arch: 'casual_commuter',
        prop: 'backpack',
        x: 0.0,
        z: -0.22,
        yaw: 2.38, // 3/4 rear angle to prominently display sculpted backpack & straps
        title: 'Casual Jacket',
        sub: 'Backpack (Rear 3/4)',
      },
      {
        arch: 'phone_commuter',
        prop: 'phone',
        x: 0.355,
        z: -0.22,
        yaw: -0.24,
        activity: 'check_phone',
        title: 'Smart Casual',
        sub: 'Smartphone',
      },
      {
        arch: 'shoulder_bag_commuter',
        prop: 'shoulder_bag',
        x: 0.71,
        z: -0.22,
        yaw: -0.40,
        title: 'Cross-Strap',
        sub: 'Shoulder Bag',
      },
    ];

    showcase.forEach((item, idx) => {
      const app = this.makeCuratedAppearance(item.arch, `wardrobe_${idx}`, item.prop);
      this.spawnFigure(app, item.x, 0, item.z, item.yaw, {
        defaultActivity: item.activity ?? 'idle',
        phaseOffset: idx * 0.85,
        lookTargetYaw: 0,
      });
      this.addFloorLabel(item.title, item.x, item.z + 0.125, item.sub, 0.22, 0.06);
    });
  }

  private buildStandingPosesMode(): void {
    this.positionHeightGauge(true, 1.82, -0.32);

    // All 7 poses (6 contrapposto/observational + 1 seated passenger on bench) framed cleanly with generous margins
    const poses: ReadonlyArray<{
      arch: CharacterArchetype;
      prop?: PropType;
      pose: StandingPoseStyle;
      activity: CharacterActivity;
      x: number;
      z: number;
      yaw: number;
      lookYaw: number;
      label: string;
      sub: string;
      seated?: boolean;
    }> = [
      {
        arch: 'woman_long_coat',
        prop: 'handbag',
        pose: 'contrapposto_left',
        activity: 'idle',
        x: -0.71,
        z: 0.03,
        yaw: 0.22,
        lookYaw: -0.12,
        label: 'Contrapposto',
        sub: 'Weight on 1 Leg',
      },
      {
        arch: 'business_commuter',
        prop: 'briefcase',
        pose: 'hand_in_pocket',
        activity: 'idle',
        x: -0.475,
        z: 0.0,
        yaw: 0.15,
        lookYaw: 0.08,
        label: 'Hand in Pocket',
        sub: 'Relaxed Stance',
      },
      {
        arch: 'phone_commuter',
        prop: 'phone',
        pose: 'checking_phone',
        activity: 'check_phone',
        x: -0.24,
        z: -0.02,
        yaw: -0.18,
        lookYaw: 0.0,
        label: 'Checking Phone',
        sub: 'Head Down Focus',
      },
      {
        arch: 'rolling_luggage_traveler',
        prop: 'rolling_suitcase',
        pose: 'checking_watch',
        activity: 'check_watch',
        x: 0.0,
        z: -0.02,
        yaw: 0.24,
        lookYaw: 0.12,
        label: 'Checking Watch',
        sub: 'Left Wrist Raised',
      },
      {
        arch: 'casual_commuter',
        prop: 'backpack',
        pose: 'looking_over_shoulder',
        activity: 'idle',
        x: 0.24,
        z: -0.02,
        yaw: -0.58,
        lookYaw: 0.85,
        label: 'Over Shoulder',
        sub: 'Torso + Neck Twist',
      },
      {
        arch: 'train_watcher',
        prop: 'coffee_cup',
        pose: 'watching_train',
        activity: 'look_at_train',
        x: 0.475,
        z: 0.0,
        yaw: -0.22,
        lookYaw: -0.45,
        label: 'Watching Train',
        sub: 'Attentive Lean',
      },
      {
        arch: 'seated_passenger',
        prop: 'none',
        pose: 'relaxed',
        activity: 'seated_bench',
        x: 0.725,
        z: 0.03,
        yaw: -0.32,
        lookYaw: 0.18,
        label: 'Seated Bench',
        sub: 'Grounded Feet',
        seated: true,
      },
    ];

    poses.forEach((p, idx) => {
      if (p.seated) {
        this.addStudioBench(p.x, p.z, p.yaw);
      }
      const app = this.makeCuratedAppearance(p.arch, `pose_${idx}`, p.prop, {
        standingPose: p.pose,
        hasWatch: p.pose === 'checking_watch' ? true : undefined,
      });
      this.spawnFigure(app, p.x, 0, p.z, p.yaw, {
        defaultActivity: p.activity,
        forcedActivity: p.seated ? 'seated_bench' : undefined,
        standingPoseOverride: p.pose,
        allowWalk: !p.seated,
        phaseOffset: idx * 0.7,
        lookTargetYaw: p.lookYaw,
      });
      this.addFloorLabel(p.label, p.x, p.z + 0.135, p.sub, 0.21, 0.06);
    });
  }

  private buildLodCompareMode(): void {
    this.positionHeightGauge(true, 1.05, -0.22);

    const arch = this.archetype;
    const isSeated = arch === 'seated_passenger';
    const app = this.makeCuratedAppearance(arch, 'lod_canonical');
    const yaw = -0.26;

    // LOD 0 (10-bone detailed)
    if (isSeated) this.addStudioBench(-0.26, 0, yaw);
    const rig0 = this.spawnFigure(app, -0.26, 0, 0, yaw, {
      defaultActivity: isSeated ? 'seated_bench' : 'idle',
      forcedActivity: isSeated ? 'seated_bench' : undefined,
      allowWalk: !isSeated,
      phaseOffset: 0,
      lod: 0,
    });
    const stats0 = countObjectStats(rig0.lod0Group);
    this.addFloorLabel('LOD 0 · 10-BONE', -0.26, 0.135, `${stats0.meshes}m · ${stats0.triangles} tris`, 0.23, 0.064);

    // LOD 1 (6-bone compact)
    if (isSeated) this.addStudioBench(0.0, 0, yaw);
    const rig1 = this.spawnFigure(app, 0.0, 0, 0, yaw, {
      defaultActivity: isSeated ? 'seated_bench' : 'idle',
      forcedActivity: isSeated ? 'seated_bench' : undefined,
      allowWalk: !isSeated,
      phaseOffset: 0,
      lod: 1,
    });
    const stats1 = countObjectStats(rig1.lod1Group);
    this.addFloorLabel('LOD 1 · 6-BONE', 0.0, 0.135, `${stats1.meshes}m · ${stats1.triangles} tris`, 0.23, 0.064);

    // LOD 2 (Instanced sculpted crowd representation matched to exact height & palette!)
    if (isSeated) this.addStudioBench(0.26, 0, yaw);
    const lod2 = new InstancedCrowdRenderer(
      1,
      new SeededRandom(`lod2_${arch}`),
      this.factory.getMaterialSet()
    );
    lod2.setActiveCount(1);
    this.lod2TargetHeight = app.height;
    this.lod2Pos.set(0.26, 0, 0);
    this.lod2Yaw = yaw;

    // Sync LOD 2 per-instance colors & enable studio floor shadows
    const skinCol = new THREE.Color(app.skinColor);
    const hairCol = new THREE.Color(
      app.hairStyle === 'helmet_hair'
        ? '#d9a62e'
        : app.hairStyle === 'supervisor_cap'
          ? app.coatColor
          : app.hairColor
    );
    const coatCol = new THREE.Color(app.coatColor);
    const trouserCol = new THREE.Color(app.trouserColor);

    lod2.group.traverse((obj) => {
      if ((obj as THREE.InstancedMesh).isInstancedMesh) {
        const inst = obj as THREE.InstancedMesh;
        inst.castShadow = true;
        inst.receiveShadow = true;
        if (inst.name.includes('Head')) inst.setColorAt(0, skinCol);
        else if (inst.name.includes('Hair')) inst.setColorAt(0, hairCol);
        else if (inst.name.includes('Leg')) inst.setColorAt(0, trouserCol);
        else inst.setColorAt(0, coatCol);
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      }
    });

    this.stageGroup.add(lod2.group);
    this.lod2Renderer = lod2;

    const stats2 = countObjectStats(lod2.group);
    this.addFloorLabel('LOD 2 · INSTANCED', 0.26, 0.135, `${stats2.meshes}m · ${stats2.triangles} tris`, 0.23, 0.064);
  }

  private updateAnimations(): void {
    const t = this.time;
    const isWalk = this.animation === 'walk';
    const isStanding = this.animation === 'standing';

    for (const fig of this.figures) {
      let activity: CharacterActivity = fig.defaultActivity;
      if (fig.forcedActivity) {
        activity = fig.forcedActivity;
      } else if (isWalk && fig.allowWalk) {
        activity = 'walk';
      } else if (isStanding && activity === 'walk') {
        activity = 'idle';
      }

      // In 'standing' mode, freeze gentle breathing/sway at t = 0 for crisp calibration stills
      const effectiveTime = isStanding ? 0 : t;
      const walkPhase = activity === 'walk' ? t * 4.8 * fig.rig.appearance.walkSpeedScale : 0;
      const speedRatio = activity === 'walk' ? 0.92 : 0;

      const params: HeroAnimationParams = {
        elapsedTime: effectiveTime,
        activity,
        walkPhase,
        speedRatio,
        phaseOffset: isStanding ? 0 : fig.phaseOffset,
        lookTargetYaw: fig.lookTargetYaw,
        switchReaction: 0,
        blendAlpha: 1,
        standingPoseOverride: fig.standingPoseOverride,
      };

      applyHeroAnimation(fig.rig, params);
    }

    if (this.lod2Renderer) {
      const isSeated = this.archetype === 'seated_passenger';
      const lod2Activity: CharacterActivity = isSeated
        ? 'seated_bench'
        : isWalk
          ? 'walk'
          : 'idle';
      const baseH = this.lod2Renderer.getCitizenHeight(0);
      const scale = baseH > 1e-4 ? this.lod2TargetHeight / baseH : 1.0;
      const walkPhase = lod2Activity === 'walk' ? t * 4.8 : 0;
      const pose = buildInstancedPose(
        this.lod2Pos.x,
        this.lod2Pos.y,
        this.lod2Pos.z,
        this.lod2Yaw,
        lod2Activity,
        walkPhase,
        lod2Activity === 'walk' ? 0.92 : 0,
        0,
        isStanding ? 0 : t,
        0,
        scale
      );
      this.lod2Renderer.updateInstance(0, pose);
      this.lod2Renderer.commitMatrices();
    }
  }

  private applyCameraPreset(mode: StudioMode): void {
    const preset = CAMERA_PRESETS[mode];
    this.camera.fov = preset.fov;
    this.camera.position.set(preset.position[0], preset.position[1], preset.position[2]);
    this.controls.target.set(preset.target[0], preset.target[1], preset.target[2]);
    this.camera.updateProjectionMatrix();
    this.controls.update();

    // Tighten shadow frustum to current studio mode for razor-sharp contact & cast shadows
    const ext = preset.shadowExtent;
    this.keyLight.shadow.camera.left = -ext;
    this.keyLight.shadow.camera.right = ext;
    this.keyLight.shadow.camera.top = ext;
    this.keyLight.shadow.camera.bottom = -ext;
    this.keyLight.shadow.camera.updateProjectionMatrix();
  }

  private buildToolbar(): void {
    this.uiRoot.innerHTML = '';

    const bar = document.createElement('div');
    bar.setAttribute('data-interactive', 'true');
    bar.style.cssText = [
      'position: fixed',
      'top: 10px',
      'left: 50%',
      'transform: translateX(-50%)',
      'display: flex',
      'align-items: center',
      'gap: 6px',
      'padding: 5px 10px',
      'background: rgba(246, 248, 252, 0.90)',
      'backdrop-filter: blur(10px)',
      'border: 1px solid rgba(130, 145, 166, 0.42)',
      'border-radius: 9px',
      'box-shadow: 0 6px 20px rgba(32, 42, 56, 0.12)',
      'color: #1f2833',
      'font-family: Inter, "Segoe UI", system-ui, sans-serif',
      'font-size: 11px',
      'font-weight: 600',
      'pointer-events: auto',
      'max-width: calc(100vw - 20px)',
      'flex-wrap: wrap',
      'justify-content: center',
      'z-index: 50',
    ].join(';');

    const title = document.createElement('span');
    title.textContent = 'CHARACTER STUDIO';
    title.style.cssText =
      'letter-spacing: 0.08em; color: #2b5a84; padding: 2px 6px 2px 2px; border-right: 1px solid rgba(130,145,166,0.35); margin-right: 2px; white-space: nowrap;';
    bar.appendChild(title);

    const makeBtn = (label: string, onClick: () => void): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.style.cssText = [
        'border: 1px solid rgba(130, 145, 166, 0.42)',
        'background: #ffffff',
        'color: #25303d',
        'border-radius: 5px',
        'padding: 3px 8px',
        'font-size: 11px',
        'font-weight: 600',
        'cursor: pointer',
        'transition: background 120ms ease, color 120ms ease, border-color 120ms ease',
        'white-space: nowrap',
      ].join(';');
      btn.addEventListener('click', onClick);
      return btn;
    };

    for (const m of ALL_STUDIO_MODES) {
      const btn = makeBtn(MODE_LABELS[m], () => this.setMode(m));
      this.modeButtons.set(m, btn);
      bar.appendChild(btn);
    }

    const sep1 = document.createElement('span');
    sep1.style.cssText = 'width: 1px; height: 18px; background: rgba(130,145,166,0.35); margin: 0 2px;';
    bar.appendChild(sep1);

    const anims: ReadonlyArray<{ id: StudioAnimationMode; label: string }> = [
      { id: 'standing', label: 'Standing' },
      { id: 'idle', label: 'Idle' },
      { id: 'walk', label: 'Walk' },
    ];
    for (const a of anims) {
      const btn = makeBtn(a.label, () => this.setAnimation(a.id));
      this.animButtons.set(a.id, btn);
      bar.appendChild(btn);
    }

    const playBtn = makeBtn('Pause', () => this.setPlaying(!this.playing));
    this.playButton = playBtn;
    bar.appendChild(playBtn);

    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Archetype');
    select.style.cssText = [
      'border: 1px solid rgba(130, 145, 166, 0.45)',
      'background: #ffffff',
      'color: #25303d',
      'border-radius: 5px',
      'padding: 3px 6px',
      'font-size: 11px',
      'font-weight: 600',
      'cursor: pointer',
    ].join(';');
    for (const arch of ALL_CHARACTER_ARCHETYPES) {
      const opt = document.createElement('option');
      opt.value = arch;
      opt.textContent = ARCHETYPE_DISPLAY[arch];
      select.appendChild(opt);
    }
    select.value = this.archetype;
    select.addEventListener('change', () => {
      this.setArchetype(select.value as CharacterArchetype);
    });
    this.archSelect = select;
    bar.appendChild(select);

    const resetBtn = makeBtn('Reset Orbit', () => this.resetCamera());
    bar.appendChild(resetBtn);

    const stats = document.createElement('span');
    stats.style.cssText =
      'font-family: "JetBrains Mono", Consolas, monospace; font-size: 10px; color: #4c5a6c; padding-left: 4px; white-space: nowrap;';
    this.statsEl = stats;
    bar.appendChild(stats);

    this.toolbarEl = bar;
    this.uiRoot.appendChild(bar);
    this.syncToolbarState();
  }

  private syncToolbarState(): void {
    const activeStyle = (btn: HTMLButtonElement, active: boolean): void => {
      btn.style.background = active ? '#2b5a84' : '#ffffff';
      btn.style.color = active ? '#ffffff' : '#25303d';
      btn.style.borderColor = active ? '#2b5a84' : 'rgba(130, 145, 166, 0.42)';
    };

    for (const [m, btn] of this.modeButtons) {
      activeStyle(btn, m === this.mode);
    }
    for (const [a, btn] of this.animButtons) {
      activeStyle(btn, a === this.animation);
    }
    if (this.playButton) {
      this.playButton.textContent = this.playing ? 'Pause' : 'Play';
    }
    if (this.archSelect) {
      this.archSelect.value = this.archetype;
    }
  }

  private updateStatsReadout(): void {
    if (!this.statsEl) return;
    const { meshes, triangles } = countObjectStats(this.stageGroup);
    const figs = this.figures.length + (this.lod2Renderer ? 1 : 0);
    this.statsEl.textContent = `${figs} fig · ${meshes}m · ${triangles.toLocaleString()} tris`;
  }

  private onResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.canvasHost.clientWidth || window.innerWidth);
    const height = Math.max(1, this.canvasHost.clientHeight || window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.renderNow();
  }

  private tick(nowMs: number): void {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0, (nowMs - this.lastRafMs) / 1000));
    this.lastRafMs = nowMs;

    if (this.playing) {
      this.time += dt;
    }

    this.controls.update();
    this.updateAnimations();
    this.renderer.render(this.scene, this.camera);

    this.rafId = window.requestAnimationFrame((next) => this.tick(next));
  }

  // ---------------------------------------------------------------------------
  // Public window.__CHARACTER_STUDIO__ API
  // ---------------------------------------------------------------------------

  setMode(mode: StudioMode): void {
    if (!isStudioMode(mode)) return;
    this.mode = mode;
    this.rebuildStage();
    this.applyCameraPreset(mode);
    this.syncToolbarState();
    this.updateAnimations();
    this.renderNow();
  }

  setAnimation(anim: StudioAnimationMode): void {
    if (!isStudioAnim(anim)) return;
    this.animation = anim;
    this.syncToolbarState();
    this.updateAnimations();
    this.renderNow();
  }

  setTime(seconds: number): void {
    this.time = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    this.playing = false;
    this.syncToolbarState();
    this.updateAnimations();
    this.renderNow();
  }

  setPlaying(playing: boolean): void {
    this.playing = Boolean(playing);
    this.lastRafMs = performance.now();
    this.syncToolbarState();
  }

  setArchetype(arch: AnyCharacterArchetype): void {
    const normalized = normalizeCharacterArchetype(arch);
    if (!(ALL_CHARACTER_ARCHETYPES as readonly string[]).includes(normalized)) return;
    this.archetype = normalized;
    this.syncToolbarState();
    if (this.mode === 'turnaround' || this.mode === 'lod_compare') {
      this.rebuildStage();
      this.updateAnimations();
      this.renderNow();
    }
  }

  setUiVisible(visible: boolean): void {
    if (this.toolbarEl) {
      this.toolbarEl.style.display = visible ? 'flex' : 'none';
    }
  }

  resetCamera(): void {
    this.applyCameraPreset(this.mode);
    this.renderNow();
  }

  getStats(): StudioStats {
    const { meshes, triangles } = countObjectStats(this.stageGroup);
    return {
      mode: this.mode,
      animation: this.animation,
      time: this.time,
      playing: this.playing,
      archetype: this.archetype,
      figureCount: this.figures.length + (this.lod2Renderer ? 1 : 0),
      meshes,
      triangles,
      modes: ALL_STUDIO_MODES,
      archetypes: ALL_CHARACTER_ARCHETYPES,
    };
  }

  renderNow(): void {
    if (this.disposed) return;
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('resize', this.handleResizeBound);
    this.controls.dispose();
    this.clearStage();
    this.factory.dispose();

    for (const g of this.ownedGeometries) g.dispose();
    this.ownedGeometries.length = 0;
    for (const m of this.ownedMaterials) m.dispose();
    this.ownedMaterials.length = 0;
    for (const t of this.ownedTextures) t.dispose();
    this.ownedTextures.length = 0;

    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.canvasHost) {
      this.canvasHost.removeChild(this.renderer.domElement);
    }
    this.uiRoot.innerHTML = '';
  }
}
