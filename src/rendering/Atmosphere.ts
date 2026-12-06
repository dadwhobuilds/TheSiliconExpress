import * as THREE from 'three';
import type { QualitySettings, ScenarioConfig, Vec3Tuple } from '@/types/contracts';
import { CASE_BOUNDS } from '@/core/WorldLayout';
import { SeededRandom } from '@/core/SeededRandom';

interface DustParticle {
  baseX: number;
  baseY: number;
  baseZ: number;
  driftSpeed: number;
  phase: number;
  ampX: number;
  ampY: number;
  ampZ: number;
}

interface SteamWisp {
  age: number;
  life: number;
  offsetX: number;
  offsetZ: number;
  swirlPhase: number;
  swirlRadius: number;
  riseSpeed: number;
  baseScale: number;
  rotationSpeed: number;
}

/**
 * Ambient atmospheric micro-effects:
 * 1. Rising translucent steam wisps above the desk coffee cup (front-right).
 * 2. Slow-drifting warm golden dust motes floating inside the PC case interior,
 *    scaled by `quality.particleDensity`.
 */
export class AtmosphereSystem {
  readonly group: THREE.Group;

  private scene: THREE.Scene | null = null;
  private initialized = false;

  // Interior golden dust motes
  private readonly maxDustCount = 180;
  private activeDustCount = 120;
  private dustGeometry: THREE.BufferGeometry | null = null;
  private dustMaterial: THREE.PointsMaterial | null = null;
  private dustPoints: THREE.Points | null = null;
  private dustPositions: Float32Array;
  private dustParticles: DustParticle[] = [];
  private dustTexture: THREE.CanvasTexture | null = null;

  // Desk coffee cup rising steam wisps
  private readonly maxSteamCount = 14;
  private activeSteamCount = 12;
  private steamAnchor = new THREE.Vector3(11.8, -0.45, 7.2);
  private steamGroup: THREE.Group;
  private steamSprites: THREE.Sprite[] = [];
  private steamState: SteamWisp[] = [];
  private steamTexture: THREE.CanvasTexture | null = null;

  private readonly rng = new SeededRandom('silicon-express-atmosphere');

  constructor(coffeeAnchor?: Vec3Tuple) {
    this.group = new THREE.Group();
    this.group.name = 'AtmosphereSystem';

    this.steamGroup = new THREE.Group();
    this.steamGroup.name = 'CoffeeSteamWisps';
    this.group.add(this.steamGroup);

    if (coffeeAnchor) {
      this.steamAnchor.set(coffeeAnchor[0], coffeeAnchor[1], coffeeAnchor[2]);
    }

    this.dustPositions = new Float32Array(this.maxDustCount * 3);
  }

  init(scene: THREE.Scene, quality: QualitySettings): void {
    this.scene = scene;
    if (!this.initialized) {
      this.buildDustMotes();
      this.buildCoffeeSteam();
      scene.add(this.group);
      this.initialized = true;
    }
    this.setQuality(quality);
  }

  /** Allows WorldScene to sync the exact coffee-cup rim world anchor if customized. */
  setCoffeeSteamAnchor(anchor: Vec3Tuple): void {
    this.steamAnchor.set(anchor[0], anchor[1], anchor[2]);
  }

  setQuality(quality: QualitySettings): void {
    const density = THREE.MathUtils.clamp(quality.particleDensity, 0, 1.25);

    this.activeDustCount = Math.max(
      12,
      Math.min(this.maxDustCount, Math.round(this.maxDustCount * Math.min(1, density)))
    );
    if (this.dustGeometry) {
      this.dustGeometry.setDrawRange(0, this.activeDustCount);
    }

    this.activeSteamCount = Math.max(
      4,
      Math.min(this.maxSteamCount, Math.round(this.maxSteamCount * Math.min(1, density + 0.15)))
    );
    for (let i = 0; i < this.steamSprites.length; i++) {
      this.steamSprites[i].visible = i < this.activeSteamCount;
    }
  }

  update(dt: number, elapsedTime: number, scenario?: ScenarioConfig): void {
    if (!this.initialized) return;

    this.updateDustMotes(elapsedTime, scenario);
    this.updateCoffeeSteam(dt, elapsedTime, scenario);
  }

  private buildDustMotes(): void {
    this.dustTexture = this.createSoftRadialTexture(64, [
      [0.0, 'rgba(255, 232, 184, 1.0)'],
      [0.35, 'rgba(255, 206, 132, 0.65)'],
      [0.75, 'rgba(240, 178, 92, 0.14)'],
      [1.0, 'rgba(240, 178, 92, 0.0)'],
    ]);

    const minX = CASE_BOUNDS.interiorMinX + 0.75;
    const maxX = CASE_BOUNDS.interiorMaxX - 0.75;
    const minY = CASE_BOUNDS.interiorMinY + 0.55;
    const maxY = CASE_BOUNDS.interiorMaxY - 1.2;
    const minZ = CASE_BOUNDS.interiorMinZ + 0.85;
    const maxZ = CASE_BOUNDS.interiorMaxZ - 0.75;

    const colors = new Float32Array(this.maxDustCount * 3);
    const warmColor = new THREE.Color();

    this.dustParticles = [];
    for (let i = 0; i < this.maxDustCount; i++) {
      const bx = this.rng.range(minX, maxX);
      const by = this.rng.range(minY, maxY);
      const bz = this.rng.range(minZ, maxZ);

      this.dustParticles.push({
        baseX: bx,
        baseY: by,
        baseZ: bz,
        driftSpeed: this.rng.range(0.18, 0.52),
        phase: this.rng.range(0, Math.PI * 2),
        ampX: this.rng.range(0.12, 0.42),
        ampY: this.rng.range(0.14, 0.48),
        ampZ: this.rng.range(0.08, 0.28),
      });

      this.dustPositions[i * 3] = bx;
      this.dustPositions[i * 3 + 1] = by;
      this.dustPositions[i * 3 + 2] = bz;

      // Subtle warm amber-to-champagne per-mote tint
      warmColor.setHSL(
        this.rng.range(0.085, 0.12),
        this.rng.range(0.55, 0.85),
        this.rng.range(0.68, 0.88)
      );
      colors[i * 3] = warmColor.r;
      colors[i * 3 + 1] = warmColor.g;
      colors[i * 3 + 2] = warmColor.b;
    }

    this.dustGeometry = new THREE.BufferGeometry();
    this.dustGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(this.dustPositions, 3)
    );
    this.dustGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.dustGeometry.setDrawRange(0, this.activeDustCount);

    this.dustMaterial = new THREE.PointsMaterial({
      size: 0.11,
      map: this.dustTexture,
      vertexColors: true,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });

    this.dustPoints = new THREE.Points(this.dustGeometry, this.dustMaterial);
    this.dustPoints.name = 'InteriorGoldenDustMotes';
    this.dustPoints.userData.excludeFromDepthPass = true;
    this.dustPoints.frustumCulled = false;
    this.group.add(this.dustPoints);
  }

  private buildCoffeeSteam(): void {
    this.steamTexture = this.createSteamWispTexture(128);
    this.steamSprites = [];
    this.steamState = [];

    for (let i = 0; i < this.maxSteamCount; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.steamTexture,
        color: new THREE.Color('#e8dcd0'),
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
      });

      const sprite = new THREE.Sprite(mat);
      sprite.name = `CoffeeSteamWisp_${i}`;
      sprite.userData.excludeFromDepthPass = true;
      this.steamGroup.add(sprite);
      this.steamSprites.push(sprite);

      const life = this.rng.range(3.2, 5.2);
      this.steamState.push({
        age: (i / this.maxSteamCount) * life,
        life,
        offsetX: this.rng.range(-0.18, 0.18),
        offsetZ: this.rng.range(-0.18, 0.18),
        swirlPhase: this.rng.range(0, Math.PI * 2),
        swirlRadius: this.rng.range(0.14, 0.36),
        riseSpeed: this.rng.range(0.45, 0.72),
        baseScale: this.rng.range(0.62, 1.05),
        rotationSpeed: this.rng.range(-0.25, 0.25),
      });
    }
  }

  private updateDustMotes(elapsedTime: number, scenario?: ScenarioConfig): void {
    if (!this.dustGeometry || !this.dustMaterial) return;

    const fanBoost = scenario ? 0.65 + 0.35 * scenario.fanRpmMultiplier : 1.0;
    const posAttr = this.dustGeometry.getAttribute('position') as THREE.BufferAttribute;

    for (let i = 0; i < this.activeDustCount; i++) {
      const p = this.dustParticles[i];
      const t = elapsedTime * p.driftSpeed * fanBoost + p.phase;
      const x = p.baseX + Math.sin(t * 0.9) * p.ampX;
      const y = p.baseY + Math.cos(t * 0.65 + 0.7) * p.ampY;
      const z = p.baseZ + Math.sin(t * 0.55 + 1.9) * p.ampZ;

      this.dustPositions[i * 3] = x;
      this.dustPositions[i * 3 + 1] = y;
      this.dustPositions[i * 3 + 2] = z;
    }

    posAttr.needsUpdate = true;

    const targetOpacity = scenario
      ? THREE.MathUtils.clamp(0.32 * scenario.interiorLightMultiplier, 0.22, 0.48)
      : 0.38;
    this.dustMaterial.opacity = targetOpacity;
  }

  private updateCoffeeSteam(
    dt: number,
    elapsedTime: number,
    scenario?: ScenarioConfig
  ): void {
    const dimFactor = scenario && scenario.id === 'night' ? 0.68 : 1.0;

    for (let i = 0; i < this.activeSteamCount; i++) {
      const sprite = this.steamSprites[i];
      const state = this.steamState[i];

      state.age += dt;
      if (state.age >= state.life) {
        state.age -= state.life;
        state.offsetX = this.rng.range(-0.18, 0.18);
        state.offsetZ = this.rng.range(-0.18, 0.18);
      }

      const norm = THREE.MathUtils.clamp(state.age / state.life, 0, 1);
      // Smooth fade-in then long gentle dissipate
      const fadeIn = THREE.MathUtils.smoothstep(norm, 0.0, 0.18);
      const fadeOut = 1.0 - THREE.MathUtils.smoothstep(norm, 0.42, 1.0);
      const alpha = fadeIn * fadeOut * 0.22 * dimFactor;

      const swirl = elapsedTime * 0.85 + state.swirlPhase + norm * 3.1;
      const driftSpread = state.swirlRadius * (0.25 + norm * 1.45);
      const rise = norm * state.riseSpeed * state.life;

      sprite.position.set(
        this.steamAnchor.x + state.offsetX + Math.sin(swirl) * driftSpread,
        this.steamAnchor.y + rise,
        this.steamAnchor.z + state.offsetZ + Math.cos(swirl * 0.85) * driftSpread * 0.7
      );

      const scale = state.baseScale * (0.55 + norm * 1.65);
      sprite.scale.set(scale, scale * 1.25, 1);
      sprite.material.opacity = alpha;
      sprite.material.rotation = state.swirlPhase + elapsedTime * state.rotationSpeed;
    }
  }

  private createSoftRadialTexture(
    size: number,
    stops: readonly [number, string][]
  ): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const half = size * 0.5;
      const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
      for (const [offset, color] of stops) {
        grad.addColorStop(offset, color);
      }
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  private createSteamWispTexture(size: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, size, size);
      // Layer three slightly offset translucent puffs for an organic curl
      const puffs: readonly [number, number, number, number][] = [
        [size * 0.5, size * 0.52, size * 0.44, 0.55],
        [size * 0.4, size * 0.4, size * 0.34, 0.42],
        [size * 0.6, size * 0.62, size * 0.32, 0.38],
      ];
      for (const [cx, cy, r, peak] of puffs) {
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        grad.addColorStop(0.0, `rgba(255, 248, 240, ${peak})`);
        grad.addColorStop(0.5, `rgba(235, 224, 212, ${peak * 0.42})`);
        grad.addColorStop(1.0, 'rgba(220, 210, 200, 0.0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  dispose(): void {
    if (this.scene) {
      this.scene.remove(this.group);
    }

    this.dustGeometry?.dispose();
    this.dustMaterial?.dispose();
    this.dustTexture?.dispose();
    this.dustGeometry = null;
    this.dustMaterial = null;
    this.dustTexture = null;
    this.dustPoints = null;

    for (const sprite of this.steamSprites) {
      sprite.material.dispose();
    }
    this.steamSprites = [];
    this.steamState = [];
    this.steamTexture?.dispose();
    this.steamTexture = null;

    this.scene = null;
    this.initialized = false;
  }
}
