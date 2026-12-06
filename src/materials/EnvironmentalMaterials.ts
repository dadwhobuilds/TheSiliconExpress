import * as THREE from 'three';
import { SeededRandom } from '@/core/SeededRandom';
import type { MaterialLibrary } from '@/materials/MaterialLibrary';
import {
  createBrushedMetalTextures,
  createCastConcreteTextures,
  createMicrofinishTexture,
  type TextureBundle,
} from '@/materials/ProceduralTextures';

/**
 * Reusable environmental PBR material & micro-texture extension library for
 * Phase 1D architectural stations, hardware sculptures, and trackside props.
 * Keeps MaterialLibrary.ts untouched while enforcing Codex's PBR conventions:
 * - SRGBColorSpace for albedo and emissive maps
 * - NoColorSpace (linear) for bump, roughness, and alpha maps
 * - Restrained metallic hierarchy (steel/iron primary, aged brass & copper accents)
 */
export interface EnvironmentalMaterialSet {
  readonly structuralSteel: THREE.MeshStandardMaterial;
  readonly darkIronCast: THREE.MeshStandardMaterial;
  readonly satinBrassAccent: THREE.MeshStandardMaterial;
  readonly weatheredBronze: THREE.MeshStandardMaterial;
  readonly oxidizedCopperPipe: THREE.MeshStandardMaterial;
  readonly architecturalStone: THREE.MeshStandardMaterial;
  readonly facadeMasonry: THREE.MeshStandardMaterial;
  readonly windowGlass: THREE.MeshStandardMaterial;
  readonly unlitWindowGlass: THREE.MeshStandardMaterial;
  readonly ceramicTan: THREE.MeshStandardMaterial;
  readonly resistorBody: THREE.MeshStandardMaterial;
  readonly ferriteCore: THREE.MeshStandardMaterial;
  readonly epoxyPackage: THREE.MeshStandardMaterial;
  readonly tinnedSolder: THREE.MeshStandardMaterial;
  readonly safetyStripeYellow: THREE.MeshStandardMaterial;
  readonly gratedCatwalk: THREE.MeshStandardMaterial;
  readonly icBuildingFacade: THREE.MeshStandardMaterial;
  dispose(): void;
}

function createCanvas2D(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

function configureCanvasTexture(
  canvas: HTMLCanvasElement,
  isSRGB: boolean,
  repeatX = 1,
  repeatY = 1,
  anisotropy = 8
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/** Staggered limestone courses. Use one tile per 1.2 × 0.9 units of façade. */
function createFacadeMasonryTextures(): TextureBundle | null {
  const size = 256;
  const albedo = createCanvas2D(size, size);
  const relief = createCanvas2D(size, size);
  if (!albedo || !relief) return null;
  const rng = new SeededRandom('façade masonry');
  albedo.ctx.fillStyle = '#514d44';
  albedo.ctx.fillRect(0, 0, size, size);
  relief.ctx.fillStyle = '#646464';
  relief.ctx.fillRect(0, 0, size, size);
  const blockWidth = size / 4;
  const courseHeight = size / 6;
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 4; col++) {
      const x = (col + 0.5 * (row % 2)) * blockWidth;
      const y = row * courseHeight;
      const tint = rng.int(123, 153);
      for (const offset of [0, -size]) {
        albedo.ctx.fillStyle = `rgb(${tint + 11},${tint + 4},${tint - 7})`;
        albedo.ctx.fillRect(x + offset + 1, y + 1, blockWidth - 2, courseHeight - 2);
        albedo.ctx.fillStyle = 'rgba(255,248,228,0.12)';
        albedo.ctx.fillRect(x + offset + 1, y + 1, blockWidth - 2, 1);
        relief.ctx.fillStyle = '#b7b7b7';
        relief.ctx.fillRect(x + offset + 1, y + 1, blockWidth - 2, courseHeight - 2);
      }
    }
  }
  for (let i = 0; i < 4800; i++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    albedo.ctx.fillStyle = i % 2 === 0 ? 'rgba(231,215,185,0.11)' : 'rgba(37,32,26,0.12)';
    albedo.ctx.fillRect(x, y, rng.range(0.6, 2.2), 1);
  }
  return { map: configureCanvasTexture(albedo.canvas, true), bumpMap: configureCanvasTexture(relief.canvas, false) };
}

function createWindowGlassTextures(): TextureBundle | null {
  const size = 128;
  const albedo = createCanvas2D(size, size);
  const light = createCanvas2D(size, size);
  if (!albedo || !light) return null;

  const glass = albedo.ctx.createLinearGradient(12, 0, 110, size);
  glass.addColorStop(0, '#36434a');
  glass.addColorStop(0.35, '#8b7c65');
  glass.addColorStop(0.65, '#737164');
  glass.addColorStop(1, '#303534');
  albedo.ctx.fillStyle = glass;
  albedo.ctx.fillRect(0, 0, size, size);

  const interior = light.ctx.createLinearGradient(0, 0, 24, size);
  interior.addColorStop(0, '#aa9a86');
  interior.addColorStop(0.18, '#dfd1be');
  interior.addColorStop(0.50, '#ab9880');
  interior.addColorStop(0.79, '#6c6158');
  interior.addColorStop(1, '#2a2525');
  light.ctx.fillStyle = interior;
  light.ctx.fillRect(0, 0, size, size);
  // Dim edges and the sill give the interior a sense of depth through each pane.
  for (const ctx of [albedo.ctx, light.ctx]) {
    const edge = ctx.createLinearGradient(0, 0, size, 0);
    edge.addColorStop(0, 'rgba(18,19,24,0.42)');
    edge.addColorStop(0.13, 'rgba(18,19,24,0.15)');
    edge.addColorStop(0.77, 'rgba(18,19,24,0)');
    edge.addColorStop(1, 'rgba(18,19,24,0.52)');
    ctx.fillStyle = edge;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(28,25,23,0.27)';
    ctx.fillRect(0, 111, size, 17);
  }
  const map = configureCanvasTexture(albedo.canvas, true);
  const emissiveMap = configureCanvasTexture(light.canvas, true);
  for (const tex of [map, emissiveMap]) tex.wrapT = tex.wrapS = THREE.ClampToEdgeWrapping;
  return { map, emissiveMap };
}

/**
 * Generates a tileable linear DataTexture encoding subtle sand-cast or epoxy
 * micro-grain (R = height/bump, G = roughness modulation) with zero DOM dependency.
 */
function createMicroGrainDataTexture(
  seed: number,
  size: number,
  baseRoughByte: number,
  grainSpread: number,
  repeat = 2
): THREE.DataTexture {
  const rng = new SeededRandom(seed);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const rowWave = Math.sin((y / size) * Math.PI * 2 * 3) * 4;
    for (let x = 0; x < size; x++) {
      const colWave = Math.cos((x / size) * Math.PI * 2 * 3) * 4;
      const noise = (rng.next() - 0.5) * grainSpread;
      const bump = Math.max(0, Math.min(255, Math.round(128 + rowWave + colWave + noise)));
      const rough = Math.max(
        0,
        Math.min(255, Math.round(baseRoughByte + (noise * 0.45) + (rowWave - colWave) * 0.5))
      );
      const i = (y * size + x) * 4;
      data[i] = bump;
      data[i + 1] = rough;
      data[i + 2] = 255;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a tileable diamond-mesh perforated steel catwalk texture bundle
 * (linear alphaMap + bumpMap + roughnessMap).
 */
function createDiamondGrateTextures(): {
  alphaMap: THREE.Texture;
  bumpMap: THREE.Texture;
  roughnessMap: THREE.Texture;
} | null {
  const size = 256;
  const alphaSurface = createCanvas2D(size, size);
  const finishSurface = createCanvas2D(size, size);
  if (!alphaSurface || !finishSurface) {
    return null;
  }

  const { ctx: aCtx } = alphaSurface;
  const { ctx: fCtx } = finishSurface;

  // Perforated void background (black in alphaMap = cut out)
  aCtx.fillStyle = '#000000';
  aCtx.fillRect(0, 0, size, size);

  fCtx.fillStyle = '#808080';
  fCtx.fillRect(0, 0, size, size);

  // Interlaced diagonal diamond-grate steel ribs
  const step = 32;
  aCtx.strokeStyle = '#ffffff';
  aCtx.lineWidth = 6.5;
  aCtx.lineCap = 'square';

  fCtx.strokeStyle = '#d8c8ff';
  fCtx.lineWidth = 6.5;
  fCtx.lineCap = 'square';

  for (let offset = -size; offset <= size * 2; offset += step) {
    aCtx.beginPath();
    aCtx.moveTo(offset, 0);
    aCtx.lineTo(offset + size, size);
    aCtx.stroke();

    aCtx.beginPath();
    aCtx.moveTo(offset, size);
    aCtx.lineTo(offset + size, 0);
    aCtx.stroke();

    fCtx.beginPath();
    fCtx.moveTo(offset, 0);
    fCtx.lineTo(offset + size, size);
    fCtx.stroke();

    fCtx.beginPath();
    fCtx.moveTo(offset, size);
    fCtx.lineTo(offset + size, 0);
    fCtx.stroke();
  }

  // Subtle perimeter frame tie-bars for structural crispness
  aCtx.strokeStyle = '#ffffff';
  aCtx.lineWidth = 8;
  aCtx.strokeRect(0, 0, size, size);

  const alphaMap = configureCanvasTexture(alphaSurface.canvas, false, 4, 4, 8);
  const finishMap = configureCanvasTexture(finishSurface.canvas, false, 4, 4, 8);

  return {
    alphaMap,
    bumpMap: finishMap,
    roughnessMap: finishMap,
  };
}

/**
 * Generates an architectural IC-inspired dark epoxy-and-recessed-glass building facade
 * at compact 256x256 resolution with shared linear roughness/bump finishMap:
 * - Vertical heat-fin pilasters between structural bays
 * - ~70% deep dark slate reflective glass, ~30% subtle warm interior bays
 * - Zero garish yellow-grid skyscraper patterns
 */
function createIcBuildingFacadeTextures(seed = 1409): TextureBundle | null {
  const w = 256;
  const h = 256;
  const albedoS = createCanvas2D(w, h);
  const emissiveS = createCanvas2D(w, h);
  const finishS = createCanvas2D(w, h);
  if (!albedoS || !emissiveS || !finishS) {
    return null;
  }

  const rng = new SeededRandom(seed);
  const { ctx } = albedoS;
  const { ctx: eCtx } = emissiveS;
  const { ctx: fCtx } = finishS;

  // Base dark matte epoxy / gunmetal structural cladding (raised & matte)
  ctx.fillStyle = '#191d23';
  ctx.fillRect(0, 0, w, h);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);
  fCtx.fillStyle = '#b4b4b4';
  fCtx.fillRect(0, 0, w, h);

  const cols = 6;
  const rows = 5;
  const cw = w / cols;
  const ch = h / rows;

  // Horizontal structural spandrel slabs
  for (let r = 0; r < rows; r++) {
    const sy = r * ch;
    ctx.fillStyle = '#242932';
    ctx.fillRect(0, sy, w, 6);
    ctx.fillStyle = '#333942';
    ctx.fillRect(0, sy + 1, w, 1);
    fCtx.fillStyle = '#c8c8c8';
    fCtx.fillRect(0, sy, w, 6);
  }

  // Vertical heat-fin ribs flanking each structural bay
  for (let c = 0; c < cols; c++) {
    const fx = c * cw;
    ctx.fillStyle = '#262c35';
    ctx.fillRect(fx, 0, 5, h);
    ctx.fillStyle = '#383f4a';
    ctx.fillRect(fx + 1, 0, 1.5, h);
    fCtx.fillStyle = '#dcdcdc';
    fCtx.fillRect(fx, 0, 5, h);
  }

  // Recessed glass bays (~30% warm interior bays, ~70% deep reflective dark glazing)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const bx = c * cw + 6;
      const by = r * ch + 7;
      const bw = cw - 8;
      const bh = ch - 10;

      // Recessed glossy bay (dark in finishMap = recessed bump & smooth specular glass)
      fCtx.fillStyle = '#3c3c3c';
      fCtx.fillRect(bx, by, bw, bh);

      const isLit = rng.chance(0.3);
      if (isLit) {
        const intensity = rng.range(0.45, 0.78);
        const warmGrad = ctx.createLinearGradient(bx, by, bx, by + bh);
        warmGrad.addColorStop(0, `rgba(232, 192, 126, ${intensity * 0.72})`);
        warmGrad.addColorStop(0.55, `rgba(202, 150, 82, ${intensity * 0.62})`);
        warmGrad.addColorStop(1, `rgba(128, 86, 44, ${intensity * 0.56})`);
        ctx.fillStyle = warmGrad;
        ctx.fillRect(bx, by, bw, bh);

        const emGrad = eCtx.createLinearGradient(bx, by, bx, by + bh);
        emGrad.addColorStop(0, `rgba(220, 172, 100, ${intensity * 0.68})`);
        emGrad.addColorStop(0.65, `rgba(180, 126, 62, ${intensity * 0.52})`);
        emGrad.addColorStop(1, `rgba(96, 60, 26, ${intensity * 0.35})`);
        eCtx.fillStyle = emGrad;
        eCtx.fillRect(bx, by, bw, bh);

        // Interior louver / structural sill silhouettes
        if (rng.chance(0.55)) {
          const blindH = bh * rng.range(0.18, 0.34);
          ctx.fillStyle = 'rgba(20, 18, 16, 0.45)';
          ctx.fillRect(bx, by, bw, blindH);
          eCtx.fillStyle = 'rgba(0, 0, 0, 0.55)';
          eCtx.fillRect(bx, by, bw, blindH);
        }
        ctx.fillStyle = 'rgba(22, 18, 14, 0.35)';
        ctx.fillRect(bx, by + bh * 0.76, bw, bh * 0.24);
        eCtx.fillStyle = 'rgba(0, 0, 0, 0.48)';
        eCtx.fillRect(bx, by + bh * 0.76, bw, bh * 0.24);
      } else {
        // Deep dark reflective architectural glazing
        const glassGrad = ctx.createLinearGradient(bx, by, bx + bw, by + bh);
        glassGrad.addColorStop(0, '#1f2630');
        glassGrad.addColorStop(0.55, '#151b23');
        glassGrad.addColorStop(1, '#0f141a');
        ctx.fillStyle = glassGrad;
        ctx.fillRect(bx, by, bw, bh);
      }

      // Fine vertical aluminum/bronze mullions dividing each bay into 3 slim lancets
      ctx.fillStyle = '#2b2823';
      fCtx.fillStyle = '#8c8c8c';
      for (const frac of [0.33, 0.67]) {
        const mx = bx + bw * frac - 0.75;
        ctx.fillRect(mx, by, 1.5, bh);
        fCtx.fillRect(mx, by, 1.5, bh);
        eCtx.fillStyle = '#000000';
        eCtx.fillRect(mx, by, 1.5, bh);
      }

      // Subtle dark bronze bay surround
      ctx.strokeStyle = '#4f4029';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, bw, bh);
    }
  }

  const finishMap = configureCanvasTexture(finishS.canvas, false, 1, 1, 8);
  return {
    map: configureCanvasTexture(albedoS.canvas, true, 1, 1, 8),
    emissiveMap: configureCanvasTexture(emissiveS.canvas, true, 1, 1, 8),
    roughnessMap: finishMap,
    bumpMap: finishMap,
  };
}

/**
 * Creates the Phase 1D shared environmental PBR material set without modifying
 * MaterialLibrary.ts. Reuses baseLib's shared micro-textures when provided and
 * disposes only its own newly allocated resources in dispose().
 */
export function createEnvironmentalMaterials(
  baseLib?: MaterialLibrary
): EnvironmentalMaterialSet {
  const ownedTextures: THREE.Texture[] = [];
  const ownedMaterials: THREE.Material[] = [];

  const trackTexture = <T extends THREE.Texture | null | undefined>(tex: T): T => {
    if (tex && !ownedTextures.includes(tex)) {
      ownedTextures.push(tex);
    }
    return tex;
  };

  const trackBundle = (bundle: TextureBundle | null): TextureBundle | null => {
    if (!bundle) return null;
    trackTexture(bundle.map);
    trackTexture(bundle.roughnessMap);
    trackTexture(bundle.bumpMap);
    trackTexture(bundle.metalnessMap);
    trackTexture(bundle.emissiveMap);
    trackTexture(bundle.alphaMap);
    return bundle;
  };

  const trackMat = <T extends THREE.Material>(mat: T): T => {
    ownedMaterials.push(mat);
    return mat;
  };

  // Reuse baseLib's existing PBR textures when provided so total GPU texture count stays minimal
  const brushedHRough =
    baseLib?.agedBrass.roughnessMap ??
    trackBundle(createBrushedMetalTextures(1401, false))?.roughnessMap ??
    null;
  const brushedHBump = baseLib?.agedBrass.bumpMap ?? brushedHRough;

  const brushedVRough =
    baseLib?.polishedCopper.roughnessMap ??
    trackBundle(createBrushedMetalTextures(1402, true))?.roughnessMap ??
    null;
  const brushedVBump = baseLib?.polishedCopper.bumpMap ?? brushedVRough;

  const stoneBase = baseLib
    ? {
        map: baseLib.platformStone.map,
        roughnessMap: baseLib.platformStone.roughnessMap,
        bumpMap: baseLib.platformStone.bumpMap,
      }
    : trackBundle(createCastConcreteTextures(1403));

  const copperMicro = baseLib?.oxidizedCopper.roughnessMap ?? trackTexture(createMicrofinishTexture('copper'));
  const paintMicro = baseLib?.darkChassisInner.roughnessMap ?? trackTexture(createMicrofinishTexture('paint'));
  const ceramicMicro = baseLib?.ceramicEspresso.roughnessMap ?? trackTexture(createMicrofinishTexture('ceramic'));

  // Single shared 64x64 linear micro-grain texture across cast iron, ferrite, resistor & epoxy
  const sharedMicroGrain = trackTexture(createMicroGrainDataTexture(1404, 64, 228, 32, 3));
  const grateTextures = createDiamondGrateTextures();
  if (grateTextures) {
    trackTexture(grateTextures.alphaMap);
    trackTexture(grateTextures.bumpMap);
    trackTexture(grateTextures.roughnessMap);
  }
  const facadeTextures = trackBundle(createIcBuildingFacadeTextures(1409));
  const masonry = trackBundle(createFacadeMasonryTextures());
  const glazing = trackBundle(createWindowGlassTextures());

  const structuralSteel = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#464e58',
      metalness: 0.82,
      roughness: 0.36,
      ...(brushedHRough ? { roughnessMap: brushedHRough } : {}),
      ...(brushedHBump ? { bumpMap: brushedHBump, bumpScale: 0.0022 } : {}),
    })
  );

  const darkIronCast = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#242830',
      metalness: 0.65,
      roughness: 0.54,
      roughnessMap: sharedMicroGrain,
      bumpMap: sharedMicroGrain,
      bumpScale: 0.0032,
    })
  );

  const satinBrassAccent = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#b89454',
      metalness: 0.86,
      roughness: 0.34,
      ...(brushedHRough ? { roughnessMap: brushedHRough } : {}),
      ...(brushedHBump ? { bumpMap: brushedHBump, bumpScale: 0.0014 } : {}),
    })
  );

  const weatheredBronze = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#745c3c',
      metalness: 0.78,
      roughness: 0.46,
      ...(brushedVRough ? { roughnessMap: brushedVRough } : {}),
      ...(brushedVBump ? { bumpMap: brushedVBump, bumpScale: 0.0016 } : {}),
    })
  );

  const oxidizedCopperPipe = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#b36c45',
      metalness: 0.84,
      roughness: 0.34,
      ...(copperMicro
        ? { roughnessMap: copperMicro, bumpMap: copperMicro, bumpScale: 0.0014 }
        : {}),
    })
  );

  const architecturalStone = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#847f76',
      metalness: 0.02,
      roughness: 0.86,
      ...(stoneBase?.map ? { map: stoneBase.map } : {}),
      ...(stoneBase?.roughnessMap ? { roughnessMap: stoneBase.roughnessMap } : {}),
      ...(stoneBase?.bumpMap ? { bumpMap: stoneBase.bumpMap, bumpScale: 0.0028 } : {}),
    })
  );

  const facadeMasonry = trackMat(new THREE.MeshStandardMaterial({
    name: 'Coursed limestone façade', color: masonry ? '#e0d6c8' : '#92897b',
    metalness: 0.02, roughness: 0.82,
    ...(masonry ? { map: masonry.map, bumpMap: masonry.bumpMap, bumpScale: 0.0031 } : {}),
  }));
  const windowGlass = trackMat(new THREE.MeshStandardMaterial({
    name: 'Recessed architectural glazing', color: glazing ? '#e8dfce' : '#7d6f59',
    metalness: 0.16, roughness: 0.28, side: THREE.DoubleSide, emissive: '#edb773', emissiveIntensity: glazing ? 0.81 : 0.26,
    ...(glazing ? { map: glazing.map, emissiveMap: glazing.emissiveMap } : {}),
  }));
  const unlitWindowGlass = trackMat(new THREE.MeshStandardMaterial({
    name: 'Unlit architectural glazing', color: '#323c45', metalness: 0.43, roughness: 0.31,
  }));

  const ceramicTan = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#b89566',
      metalness: 0.04,
      roughness: 0.45,
      ...(ceramicMicro
        ? { roughnessMap: ceramicMicro, bumpMap: ceramicMicro, bumpScale: 0.0008 }
        : {}),
    })
  );

  const resistorBody = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#222932',
      metalness: 0.06,
      roughness: 0.52,
      roughnessMap: ceramicMicro ?? sharedMicroGrain,
    })
  );

  const ferriteCore = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#202226',
      metalness: 0.14,
      roughness: 0.68,
      roughnessMap: sharedMicroGrain,
      bumpMap: sharedMicroGrain,
      bumpScale: 0.0024,
    })
  );

  const epoxyPackage = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#1d1f22',
      metalness: 0.04,
      roughness: 0.72,
      roughnessMap: sharedMicroGrain,
      bumpMap: sharedMicroGrain,
      bumpScale: 0.0018,
    })
  );

  const tinnedSolder = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#cfd5dc',
      metalness: 0.92,
      roughness: 0.22,
    })
  );

  const safetyStripeYellow = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#c99c38',
      metalness: 0.04,
      roughness: 0.66,
      ...(paintMicro ? { roughnessMap: paintMicro, bumpMap: paintMicro, bumpScale: 0.001 } : {}),
    })
  );

  const gratedCatwalk = trackMat(
    new THREE.MeshStandardMaterial({
      color: '#464e58',
      metalness: 0.75,
      roughness: 0.42,
      alphaTest: 0.4,
      side: THREE.DoubleSide,
      ...(grateTextures
        ? {
            alphaMap: grateTextures.alphaMap,
            bumpMap: grateTextures.bumpMap,
            bumpScale: 0.004,
            roughnessMap: grateTextures.roughnessMap,
          }
        : {}),
    })
  );

  const icBuildingFacade = trackMat(
    new THREE.MeshStandardMaterial({
      color: facadeTextures ? '#ffffff' : '#1b1f26',
      metalness: 0.38,
      roughness: 0.44,
      ...(facadeTextures?.map ? { map: facadeTextures.map } : {}),
      ...(facadeTextures?.emissiveMap
        ? {
            emissive: new THREE.Color('#e8b66c'),
            emissiveMap: facadeTextures.emissiveMap,
            emissiveIntensity: 0.45,
          }
        : {}),
      ...(facadeTextures?.roughnessMap ? { roughnessMap: facadeTextures.roughnessMap } : {}),
      ...(facadeTextures?.bumpMap ? { bumpMap: facadeTextures.bumpMap, bumpScale: 0.004 } : {}),
    })
  );

  return {
    structuralSteel,
    darkIronCast,
    satinBrassAccent,
    weatheredBronze,
    oxidizedCopperPipe,
    architecturalStone,
    facadeMasonry,
    windowGlass,
    unlitWindowGlass,
    ceramicTan,
    resistorBody,
    ferriteCore,
    epoxyPackage,
    tinnedSolder,
    safetyStripeYellow,
    gratedCatwalk,
    icBuildingFacade,
    dispose(): void {
      for (const mat of ownedMaterials) {
        mat.dispose();
      }
      for (const tex of ownedTextures) {
        tex.dispose();
      }
      ownedMaterials.length = 0;
      ownedTextures.length = 0;
    },
  };
}
