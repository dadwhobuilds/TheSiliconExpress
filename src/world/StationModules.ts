import * as THREE from 'three';
import { CENTRAL_FORECOURT } from '@/core/WorldLayout';
import type { EnvironmentalMaterialSet } from '@/materials/EnvironmentalMaterials';
import type { MaterialLibrary } from '@/materials/MaterialLibrary';

/**
 * Shared material bundle passed into every Phase 1D station architectural module.
 */
export interface StationModuleMaterials {
  readonly base: MaterialLibrary;
  readonly env: EnvironmentalMaterialSet;
}

/**
 * Tracks every created BufferGeometry so StationBuilder.dispose() releases all GPU buffers cleanly.
 */
export class GeometryCollector {
  constructor(private readonly ownedGeometries: THREE.BufferGeometry[]) {}

  track<T extends THREE.BufferGeometry>(geom: T): T {
    this.ownedGeometries.push(geom);
    return geom;
  }

  /**
   * Creates a mesh with deterministic shadow flags per material so
   * mergeStaticGroupMeshes collapses every material into a single draw call.
   */
  mesh(
    geom: THREE.BufferGeometry,
    mat: THREE.Material,
    shadowMode: 'structural' | 'trim' | 'emissiveOrGlass' = 'trim'
  ): THREE.Mesh {
    const m = new THREE.Mesh(geom, mat);
    if (shadowMode === 'structural') {
      m.castShadow = true;
      m.receiveShadow = true;
    } else if (shadowMode === 'trim') {
      m.castShadow = false;
      m.receiveShadow = true;
    } else {
      m.castShadow = false;
      m.receiveShadow = false;
    }
    return m;
  }
}

function createCanvas2D(
  width: number,
  height: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

function fallbackDataTexture(hex: string): THREE.DataTexture {
  const c = new THREE.Color(hex);
  const data = new Uint8Array([
    Math.round(c.r * 255),
    Math.round(c.g * 255),
    Math.round(c.b * 255),
    255,
  ]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a crisp illuminated miniature analog station clock texture for double-faced
 * portal and concourse clocks (headless-safe fallback for Vitest).
 */
export function createStationClockTexture(): THREE.Texture {
  const size = 256;
  const surface = createCanvas2D(size, size);
  if (!surface) {
    return fallbackDataTexture('#f4dfb2');
  }
  const { canvas, ctx } = surface;
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.46;

  // Warm ivory backlit dial
  const grad = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
  grad.addColorStop(0, '#fff7df');
  grad.addColorStop(0.75, '#f6e1b2');
  grad.addColorStop(1, '#cfa96c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Outer & inner chapter rings
  ctx.strokeStyle = '#241e18';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.92, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.72, 0, Math.PI * 2);
  ctx.stroke();

  // 12 hour markers + 60 minute ticks
  for (let i = 0; i < 60; i++) {
    const ang = (i / 60) * Math.PI * 2 - Math.PI / 2;
    const isHour = i % 5 === 0;
    const rIn = isHour ? r * 0.74 : r * 0.85;
    const rOut = r * 0.9;
    ctx.strokeStyle = '#1e1914';
    ctx.lineWidth = isHour ? 4.2 : 1.4;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
    ctx.lineTo(cx + Math.cos(ang) * rOut, cy + Math.sin(ang) * rOut);
    ctx.stroke();
  }

  // Ornate dark clock hands (10:10 classic museum pose)
  const drawHand = (angleRad: number, length: number, width: number) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angleRad);
    ctx.fillStyle = '#1a1511';
    ctx.beginPath();
    ctx.moveTo(-width * 0.5, 14);
    ctx.lineTo(-width * 0.3, -length);
    ctx.lineTo(0, -length - 10);
    ctx.lineTo(width * 0.3, -length);
    ctx.lineTo(width * 0.5, 14);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  drawHand(-Math.PI * 0.32, r * 0.48, 8);
  drawHand(Math.PI * 0.35, r * 0.68, 5.5);

  ctx.fillStyle = '#8b6a34';
  ctx.beginPath();
  ctx.arc(cx, cy, 8, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export type StationSignBand = 0 | 1 | 2 | 3;

/**
 * Generates a single 512x256 4-band heritage railway signage atlas so all signs
 * within a station share one material (1 draw call).
 * Band 0: SILICON CENTRAL | Band 1: PLATFORM 1 | Band 2: COPPER JUNCTION | Band 3: MEMORY GARDENS
 */
export function createStationSignageAtlasTexture(): THREE.Texture {
  const w = 512;
  const h = 256;
  const surface = createCanvas2D(w, h);
  if (!surface) {
    return fallbackDataTexture('#1c222a');
  }
  const { canvas, ctx } = surface;
  const labels = ['SILICON CENTRAL', 'PLATFORM 1', 'COPPER JUNCTION', 'MEMORY GARDENS'];
  const bandH = h / 4;

  labels.forEach((label, idx) => {
    const y0 = idx * bandH;
    ctx.fillStyle = '#181c22';
    ctx.fillRect(0, y0, w, bandH);

    ctx.strokeStyle = '#c89e52';
    ctx.lineWidth = 4;
    ctx.strokeRect(6, y0 + 6, w - 12, bandH - 12);

    ctx.strokeStyle = '#6f5932';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(12, y0 + 11, w - 24, bandH - 22);

    ctx.fillStyle = '#f8e2b2';
    ctx.font = 'bold 28px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, w / 2, y0 + bandH / 2 + 1);
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// 1. Segmented Vaulted Glass-and-Steel/Brass Train Shed
// ---------------------------------------------------------------------------
export interface VaultedTrainShedOptions {
  width: number;
  length: number;
  springY: number;
  ribCount?: number;
  clockMaterial?: THREE.Material;
  includeRoseTympanums?: boolean;
  includeClockFinial?: boolean;
}

/**
 * Builds a heritage segmented vaulted glass-and-steel train shed with:
 * - Box-truss primary arch ribs (outer/inner chords, radial & diagonal lacing, brass rivets)
 * - Longitudinal purlins, secondary glazing crossbars, and cantilevered cornice eaves
 * - Segmented curved glass vault panes seated inside the purlin grid
 * - Properly anchored semicircular rose tympanum tracery (hub ring + exact radial mullions)
 * - Double-faced illuminated miniature station clock & finial
 */
export function buildVaultedTrainShed(
  opts: VaultedTrainShedOptions,
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const group = new THREE.Group();
  const halfW = opts.width * 0.5;
  const len = opts.length;
  const springY = opts.springY;
  const ribCount = opts.ribCount ?? 7;
  const outerR = halfW;
  const innerR = halfW - 0.16;
  const midR = (outerR + innerR) * 0.5;

  // A. Segmented Glass Vault Panes (10 angular strips along top semicircle theta in [pi/2 .. 3pi/2])
  const angularStrips = 10;
  const stripArc = Math.PI / angularStrips;
  for (let s = 0; s < angularStrips; s++) {
    const thetaStart = Math.PI * 0.5 + s * stripArc + stripArc * 0.03;
    const thetaLen = stripArc * 0.94;
    const paneGeom = col.track(
      new THREE.CylinderGeometry(
        outerR - 0.042,
        outerR - 0.042,
        len - 0.08,
        3,
        1,
        true,
        thetaStart,
        thetaLen
      )
    );
    paneGeom.rotateX(Math.PI / 2);
    const pane = col.mesh(paneGeom, mats.base.stationVaultGlass, 'emissiveOrGlass');
    pane.position.y = springY;
    group.add(pane);
  }

  // B. Arched Box-Truss Primary Ribs (steel outer/inner chords + iron lacing + brass rivets)
  const outerChordGeom = col.track(new THREE.TorusGeometry(outerR, 0.042, 6, 22, Math.PI));
  const innerChordGeom = col.track(new THREE.TorusGeometry(innerR, 0.026, 5, 22, Math.PI));
  const portalBrassRingGeom = col.track(
    new THREE.TorusGeometry(outerR + 0.034, 0.022, 6, 22, Math.PI)
  );
  const portalInnerBrassGeom = col.track(
    new THREE.TorusGeometry(innerR - 0.02, 0.014, 5, 22, Math.PI)
  );

  const webStations = 14;
  const radialStrutGeom = col.track(
    new THREE.BoxGeometry(0.02, outerR - innerR - 0.02, 0.028)
  );
  const diagLen = Math.hypot(
    midR * (Math.PI / webStations),
    outerR - innerR
  );
  const diagStrutGeom = col.track(new THREE.BoxGeometry(0.016, diagLen * 0.92, 0.02));
  const rivetGeom = col.track(new THREE.CylinderGeometry(0.022, 0.022, 0.046, 6));
  rivetGeom.rotateX(Math.PI / 2);

  for (let i = 0; i < ribCount; i++) {
    const rz = -len * 0.5 + (i / (ribCount - 1)) * len;
    const isEndPortal = i === 0 || i === ribCount - 1;

    const outerChord = col.mesh(outerChordGeom, mats.env.structuralSteel, 'structural');
    outerChord.position.set(0, springY, rz);
    if (isEndPortal) outerChord.scale.set(1, 1, 1.35);
    group.add(outerChord);

    const innerChord = col.mesh(innerChordGeom, mats.env.structuralSteel, 'structural');
    innerChord.position.set(0, springY, rz);
    if (isEndPortal) innerChord.scale.set(1, 1, 1.35);
    group.add(innerChord);

    if (isEndPortal) {
      const pBrass = col.mesh(portalBrassRingGeom, mats.env.satinBrassAccent, 'trim');
      pBrass.position.set(0, springY, rz);
      const pInnerBrass = col.mesh(portalInnerBrassGeom, mats.env.satinBrassAccent, 'trim');
      pInnerBrass.position.set(0, springY, rz);
      group.add(pBrass, pInnerBrass);
    }

    // Radial web struts & diagonal truss lacing between inner & outer chords
    for (let k = 1; k < webStations; k++) {
      const ang = (k / webStations) * Math.PI;
      const strut = col.mesh(radialStrutGeom, mats.env.darkIronCast, 'structural');
      strut.position.set(
        Math.cos(ang) * midR,
        springY + Math.sin(ang) * midR,
        rz
      );
      strut.rotation.z = ang - Math.PI / 2;
      group.add(strut);

      if (isEndPortal || k % 2 === 1) {
        const rivet = col.mesh(rivetGeom, mats.env.satinBrassAccent, 'trim');
        rivet.position.set(
          Math.cos(ang) * outerR,
          springY + Math.sin(ang) * outerR,
          rz
        );
        group.add(rivet);
      }

      if (k < webStations - 1) {
        const nextAng = ((k + 1) / webStations) * Math.PI;
        const p1x = Math.cos(ang) * (k % 2 === 0 ? innerR : outerR);
        const p1y = Math.sin(ang) * (k % 2 === 0 ? innerR : outerR);
        const p2x = Math.cos(nextAng) * (k % 2 === 0 ? outerR : innerR);
        const p2y = Math.sin(nextAng) * (k % 2 === 0 ? outerR : innerR);
        const diag = col.mesh(diagStrutGeom, mats.env.darkIronCast, 'structural');
        diag.position.set((p1x + p2x) * 0.5, springY + (p1y + p2y) * 0.5, rz);
        diag.rotation.z = Math.atan2(p2y - p1y, p2x - p1x) - Math.PI / 2;
        group.add(diag);
      }
    }
  }

  // C. Secondary Glazing Arch Bars (2 intermediate slim arches per bay)
  const secRibGeom = col.track(new THREE.TorusGeometry(outerR - 0.022, 0.014, 5, 20, Math.PI));
  for (let b = 0; b < ribCount - 1; b++) {
    const zA = -len * 0.5 + (b / (ribCount - 1)) * len;
    const zB = -len * 0.5 + ((b + 1) / (ribCount - 1)) * len;
    for (const frac of [0.33, 0.67]) {
      const sz = THREE.MathUtils.lerp(zA, zB, frac);
      const secRib = col.mesh(secRibGeom, mats.env.darkIronCast, 'structural');
      secRib.position.set(0, springY, sz);
      group.add(secRib);
    }
  }

  // D. Longitudinal Purlins, Ridge Crest Spine & Cantilevered Cornice Eaves
  const purlinGeom = col.track(new THREE.BoxGeometry(0.036, 0.036, len + 0.06));
  for (let s = 1; s < angularStrips; s++) {
    const ang = (s / angularStrips) * Math.PI;
    const purlin = col.mesh(purlinGeom, mats.env.structuralSteel, 'structural');
    purlin.position.set(
      Math.cos(ang) * (outerR - 0.01),
      springY + Math.sin(ang) * (outerR - 0.01),
      0
    );
    purlin.rotation.z = ang - Math.PI / 2;
    group.add(purlin);
  }

  const ridgeBeam = col.mesh(
    col.track(new THREE.BoxGeometry(0.11, 0.075, len + 0.16)),
    mats.env.structuralSteel,
    'structural'
  );
  ridgeBeam.position.set(0, springY + outerR + 0.035, 0);
  const ridgeBrassCap = col.mesh(
    col.track(new THREE.BoxGeometry(0.048, 0.04, len + 0.18)),
    mats.env.satinBrassAccent,
    'trim'
  );
  ridgeBrassCap.position.set(0, springY + outerR + 0.085, 0);
  group.add(ridgeBeam, ridgeBrassCap);

  // Cantilevered cornice eaves & corbel brackets along both spring lines
  const eaveBeamGeom = col.track(new THREE.BoxGeometry(0.14, 0.085, len + 0.16));
  const eaveGutterGeom = col.track(new THREE.BoxGeometry(0.04, 0.045, len + 0.18));
  const corbelGeom = col.track(new THREE.BoxGeometry(0.1, 0.09, 0.045));
  for (const side of [-1, 1]) {
    const eave = col.mesh(eaveBeamGeom, mats.env.structuralSteel, 'structural');
    eave.position.set(side * (outerR + 0.055), springY, 0);
    const gutter = col.mesh(eaveGutterGeom, mats.env.satinBrassAccent, 'trim');
    gutter.position.set(side * (outerR + 0.125), springY + 0.02, 0);
    group.add(eave, gutter);

    for (let i = 0; i < ribCount; i++) {
      const rz = -len * 0.5 + (i / (ribCount - 1)) * len;
      const corbel = col.mesh(corbelGeom, mats.env.darkIronCast, 'structural');
      corbel.position.set(side * (outerR + 0.05), springY - 0.07, rz);
      group.add(corbel);
    }
  }

  // E. Fixed Front & Rear Tympanum Rose Tracery (hub ring + exact radial mullions)
  if (opts.includeRoseTympanums !== false) {
    const hubY = springY + 0.06;
    const hubOuterR = 0.42;
    const hubInnerR = 0.22;
    const midArcR = 1.24;
    const outerLimitR = innerR; // terminates cleanly onto the inner arch chord

    const transomSteelGeom = col.track(
      new THREE.BoxGeometry(innerR * 2, 0.068, 0.065)
    );
    const transomBrassGeom = col.track(
      new THREE.BoxGeometry(innerR * 2, 0.024, 0.078)
    );
    const hubRingBrassGeom = col.track(
      new THREE.TorusGeometry(hubOuterR, 0.028, 6, 18, Math.PI)
    );
    const hubInnerSteelGeom = col.track(
      new THREE.TorusGeometry(hubInnerR, 0.02, 5, 16, Math.PI)
    );
    const hubDiscGeom = col.track(
      new THREE.CylinderGeometry(0.1, 0.1, 0.055, 10, 1, false, Math.PI * 0.5, Math.PI)
    );
    hubDiscGeom.rotateX(Math.PI / 2);

    const midRingGeom = col.track(
      new THREE.TorusGeometry(midArcR, 0.022, 5, 20, Math.PI)
    );

    const mullionLen = outerLimitR - hubOuterR;
    const mullionMidR = (hubOuterR + outerLimitR) * 0.5;
    const radialMullionGeom = col.track(
      new THREE.BoxGeometry(0.026, mullionLen, 0.032)
    );
    const hubSpokeLen = hubOuterR - 0.1;
    const hubSpokeMidR = (0.1 + hubOuterR) * 0.5;
    const hubSpokeGeom = col.track(
      new THREE.BoxGeometry(0.02, hubSpokeLen, 0.03)
    );
    const fanGlassGeom = col.track(
      new THREE.RingGeometry(hubOuterR, outerLimitR, 24, 1, 0, Math.PI)
    );

    for (const zEnd of [-len * 0.5 + 0.02, len * 0.5 - 0.02]) {
      const transom = col.mesh(transomSteelGeom, mats.env.structuralSteel, 'structural');
      transom.position.set(0, hubY, zEnd);
      const transomTrim = col.mesh(transomBrassGeom, mats.env.satinBrassAccent, 'trim');
      transomTrim.position.set(0, hubY - 0.03, zEnd);

      const hubOuter = col.mesh(hubRingBrassGeom, mats.env.satinBrassAccent, 'trim');
      hubOuter.position.set(0, hubY, zEnd);
      const hubInner = col.mesh(hubInnerSteelGeom, mats.env.structuralSteel, 'structural');
      hubInner.position.set(0, hubY, zEnd);
      const hubDisc = col.mesh(hubDiscGeom, mats.env.satinBrassAccent, 'trim');
      hubDisc.position.set(0, hubY, zEnd);

      const midRing = col.mesh(midRingGeom, mats.env.structuralSteel, 'structural');
      midRing.position.set(0, hubY, zEnd);

      const fanGlass = col.mesh(fanGlassGeom, mats.base.stationVaultGlass, 'emissiveOrGlass');
      fanGlass.position.set(0, hubY, zEnd);

      group.add(transom, transomTrim, hubOuter, hubInner, hubDisc, midRing, fanGlass);

      // 9 outer radial mullions spanning cleanly from hubOuterR to outerLimitR
      for (let k = 1; k <= 9; k++) {
        const ang = (k / 10) * Math.PI;
        const m = col.mesh(radialMullionGeom, mats.env.structuralSteel, 'structural');
        m.position.set(
          Math.cos(ang) * mullionMidR,
          hubY + Math.sin(ang) * mullionMidR,
          zEnd
        );
        m.rotation.z = ang - Math.PI / 2;
        group.add(m);
      }

      // 5 inner brass hub spokes spanning cleanly from central boss to hubOuterR
      for (let k = 1; k <= 5; k++) {
        const ang = (k / 6) * Math.PI;
        const hs = col.mesh(hubSpokeGeom, mats.env.satinBrassAccent, 'trim');
        hs.position.set(
          Math.cos(ang) * hubSpokeMidR,
          hubY + Math.sin(ang) * hubSpokeMidR,
          zEnd
        );
        hs.rotation.z = ang - Math.PI / 2;
        group.add(hs);
      }
    }
  }

  // F. Ornate Crest Finials & Double-Faced Illuminated Station Clock
  if (opts.includeClockFinial !== false) {
    const crestY = springY + outerR + 0.08;
    const frontZ = len * 0.5 + 0.04;
    const rearZ = -len * 0.5 - 0.04;

    // Front pedestal, clock housing, bezels, illuminated faces, and top spire finial
    const ped = col.mesh(
      col.track(new THREE.BoxGeometry(0.32, 0.14, 0.14)),
      mats.env.darkIronCast,
      'structural'
    );
    ped.position.set(0, crestY + 0.04, frontZ);
    group.add(ped);

    const clockDrumGeom = col.track(new THREE.CylinderGeometry(0.21, 0.21, 0.12, 16));
    clockDrumGeom.rotateX(Math.PI / 2);
    const clockDrum = col.mesh(clockDrumGeom, mats.env.darkIronCast, 'structural');
    clockDrum.position.set(0, crestY + 0.26, frontZ);
    group.add(clockDrum);

    const bezelGeom = col.track(new THREE.TorusGeometry(0.21, 0.025, 6, 18));
    for (const zOff of [-0.06, 0.06]) {
      const bezel = col.mesh(bezelGeom, mats.env.satinBrassAccent, 'trim');
      bezel.position.set(0, crestY + 0.26, frontZ + zOff);
      group.add(bezel);
    }

    const faceGeom = col.track(new THREE.CircleGeometry(0.188, 16));
    const faceMat = opts.clockMaterial ?? mats.base.creamGlowEmissive;
    const frontFace = col.mesh(faceGeom, faceMat, 'emissiveOrGlass');
    frontFace.position.set(0, crestY + 0.26, frontZ + 0.064);
    const rearFace = col.mesh(faceGeom, faceMat, 'emissiveOrGlass');
    rearFace.rotation.y = Math.PI;
    rearFace.position.set(0, crestY + 0.26, frontZ - 0.064);
    group.add(frontFace, rearFace);

    // Ornate spire finial crowning the clock & matching rear crest finial
    const finialShaft = col.mesh(
      col.track(new THREE.ConeGeometry(0.045, 0.22, 6)),
      mats.env.satinBrassAccent,
      'trim'
    );
    finialShaft.position.set(0, crestY + 0.56, frontZ);
    const finialOrb = col.mesh(
      col.track(new THREE.SphereGeometry(0.048, 8, 6)),
      mats.env.satinBrassAccent,
      'trim'
    );
    finialOrb.position.set(0, crestY + 0.48, frontZ);
    group.add(finialShaft, finialOrb);

    const rearFinial = col.mesh(
      col.track(new THREE.ConeGeometry(0.055, 0.24, 6)),
      mats.env.satinBrassAccent,
      'trim'
    );
    rearFinial.position.set(0, crestY + 0.16, rearZ);
    group.add(rearFinial);
  }

  return group;
}

// ---------------------------------------------------------------------------
// 2. Classical-Industrial Supporting Column
// ---------------------------------------------------------------------------
export interface StationColumnOptions {
  height: number;
  radius?: number;
  hasKneeBraces?: boolean;
  braceAxis?: 'x' | 'z' | 'both';
}

/**
 * Builds a classical-industrial supporting column with:
 * - Stepped stone plinth base
 * - Cast-iron collar
 * - Fluted tapered steel shaft with satin-brass astragal ring
 * - Molded capital & curved iron knee-brace brackets
 */
export function buildStationColumn(
  opts: StationColumnOptions,
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const g = new THREE.Group();
  const r = opts.radius ?? 0.055;
  const h = opts.height;

  // Stepped square stone plinth base
  const plinthH = Math.min(0.16, h * 0.14);
  const baseLower = col.mesh(
    col.track(new THREE.BoxGeometry(r * 3.4, plinthH * 0.55, r * 3.4)),
    mats.env.architecturalStone,
    'structural'
  );
  baseLower.position.y = plinthH * 0.275;
  const baseUpper = col.mesh(
    col.track(new THREE.BoxGeometry(r * 2.6, plinthH * 0.45, r * 2.6)),
    mats.env.architecturalStone,
    'structural'
  );
  baseUpper.position.y = plinthH * 0.775;
  g.add(baseLower, baseUpper);

  // Cast-iron collar
  const collarH = 0.04;
  const collar = col.mesh(
    col.track(new THREE.CylinderGeometry(r * 1.25, r * 1.4, collarH, 8)),
    mats.env.darkIronCast,
    'structural'
  );
  collar.position.y = plinthH + collarH * 0.5;
  g.add(collar);

  // Fluted tapered steel shaft
  const capH = Math.min(0.11, h * 0.1);
  const shaftH = Math.max(0.12, h - plinthH - collarH - capH);
  const shaftY = plinthH + collarH + shaftH * 0.5;
  const shaft = col.mesh(
    col.track(new THREE.CylinderGeometry(r * 0.82, r * 1.02, shaftH, 8)),
    mats.env.structuralSteel,
    'structural'
  );
  shaft.position.y = shaftY;
  g.add(shaft);

  // 6 Vertical shaft flutes
  const fluteGeom = col.track(new THREE.BoxGeometry(r * 0.2, shaftH * 0.92, r * 0.2));
  for (let f = 0; f < 6; f++) {
    const ang = (f / 6) * Math.PI * 2;
    const flute = col.mesh(fluteGeom, mats.env.darkIronCast, 'structural');
    flute.position.set(Math.cos(ang) * r * 0.88, shaftY, Math.sin(ang) * r * 0.88);
    flute.rotation.y = -ang;
    g.add(flute);
  }

  // Satin-brass astragal ring below capital + necking ring
  const ringGeom = col.track(new THREE.CylinderGeometry(r * 1.1, r * 1.1, r * 0.28, 8));
  const lowerRing = col.mesh(ringGeom, mats.env.satinBrassAccent, 'trim');
  lowerRing.position.y = plinthH + collarH + shaftH * 0.14;
  const neckRing = col.mesh(ringGeom, mats.env.satinBrassAccent, 'trim');
  neckRing.position.y = h - capH;
  g.add(lowerRing, neckRing);

  // Molded capital & abacus plate
  const capBell = col.mesh(
    col.track(new THREE.CylinderGeometry(r * 1.38, r * 0.88, capH * 0.65, 8)),
    mats.env.darkIronCast,
    'structural'
  );
  capBell.position.y = h - capH * 0.675;
  const abacus = col.mesh(
    col.track(new THREE.BoxGeometry(r * 3.0, capH * 0.35, r * 3.0)),
    mats.env.structuralSteel,
    'structural'
  );
  abacus.position.y = h - capH * 0.175;
  g.add(capBell, abacus);

  // Curved knee-brace brackets curving outward & upward from shaft to beam underside
  if (opts.hasKneeBraces) {
    const braceR = Math.min(0.22, h * 0.2);
    const braceGeom = col.track(new THREE.TorusGeometry(braceR, r * 0.24, 5, 6, Math.PI * 0.5));
    braceGeom.rotateZ(Math.PI / 2);
    braceGeom.translate(braceR, 0, 0);
    const axis = opts.braceAxis ?? 'x';
    const addBrace = (rotY: number) => {
      const b = col.mesh(braceGeom, mats.env.darkIronCast, 'structural');
      b.position.y = h - capH - braceR;
      b.rotation.y = rotY;
      g.add(b);
    };
    if (axis === 'x' || axis === 'both') {
      addBrace(0);
      addBrace(Math.PI);
    }
    if (axis === 'z' || axis === 'both') {
      addBrace(Math.PI * 0.5);
      addBrace(-Math.PI * 0.5);
    }
  }

  return g;
}

// ---------------------------------------------------------------------------
// 3. Pilastered Arched Facade Bay
// ---------------------------------------------------------------------------
export interface ArchedFacadeBayOptions {
  width: number;
  height: number;
  depth: number;
  includeWindow?: boolean;
  windowWidth?: number;
  windowHeight?: number;
  windowSillY?: number;
  steppedParapet?: boolean;
  /** Face along +Z by default; caller can rotate Y. */
}

export function traceRectangle(path: THREE.Path, left: number, bottom: number, width: number, height: number): void {
  path.moveTo(left, bottom);
  path.lineTo(left + width, bottom);
  path.lineTo(left + width, bottom + height);
  path.lineTo(left, bottom + height);
  path.closePath();
}

function traceArch(path: THREE.Path, halfWidth: number, bottom: number, spring: number): void {
  path.moveTo(-halfWidth, bottom);
  path.lineTo(halfWidth, bottom);
  path.lineTo(halfWidth, spring);
  path.absarc(0, spring, halfWidth, 0, Math.PI, false);
  path.closePath();
}

export function buildMasonryGeometry(outline: THREE.Shape, depth: number): THREE.ExtrudeGeometry {
  const geometry = new THREE.ExtrudeGeometry(outline, { depth, bevelEnabled: false, curveSegments: 12 });
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < position.count; i++) {
    const u = Math.abs(normal.getX(i)) > 0.65 ? position.getZ(i) : position.getX(i);
    const v = Math.abs(normal.getY(i)) > 0.65 ? position.getZ(i) : position.getY(i);
    uv.setXY(i, u / 1.2, v / 0.9);
  }
  return geometry;
}

/**
 * Builds a recessed masonry/stone facade bay with projecting vertical pilasters,
 * molded horizontal belt courses, recessed arched window with deep sill & bronze/iron
 * mullions, keystone arch surround, and stepped roof parapet.
 */
export function buildArchedFacadeBay(
  opts: ArchedFacadeBayOptions,
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const g = new THREE.Group();
  const w = opts.width;
  const h = opts.height;
  const d = opts.depth;

  const winW = opts.windowWidth ?? Math.min(0.66, w * 0.54);
  const winH = opts.windowHeight ?? Math.min(1.18, h * 0.56);
  const winY = opts.windowSillY ?? Math.max(0.42, h * 0.28);
  const outline = new THREE.Shape();
  traceRectangle(outline, -(w - 0.06) / 2, 0, w - 0.06, h);
  if (opts.includeWindow !== false) {
    const opening = new THREE.Path();
    traceArch(opening, winW / 2, winY, winY + Math.max(0.1, winH - winW / 2));
    outline.holes.push(opening);
  }

  // A cutout exposes the masonry reveal around the window.
  const wall = col.mesh(
    col.track(buildMasonryGeometry(outline, d - 0.08)),
    mats.env.facadeMasonry,
    'structural'
  );
  wall.position.z = -(d - 0.08) / 2;
  g.add(wall);

  // Projecting vertical corner pilasters with base plinths & brass capital bands
  const pilasterW = Math.min(0.18, w * 0.16);
  const pilasterGeom = col.track(new THREE.BoxGeometry(pilasterW, h, d));
  const pilasterBaseGeom = col.track(
    new THREE.BoxGeometry(pilasterW + 0.04, 0.16, d + 0.05)
  );
  const pilasterCapGeom = col.track(
    new THREE.BoxGeometry(pilasterW + 0.04, 0.06, d + 0.04)
  );

  for (const side of [-1, 1]) {
    const px = side * (w * 0.5 - pilasterW * 0.5);
    const pil = col.mesh(pilasterGeom, mats.env.architecturalStone, 'structural');
    pil.position.set(px, h * 0.5, 0);
    const pBase = col.mesh(pilasterBaseGeom, mats.env.darkIronCast, 'structural');
    pBase.position.set(px, 0.08, 0);
    const pCap = col.mesh(pilasterCapGeom, mats.env.satinBrassAccent, 'trim');
    pCap.position.set(px, h - 0.12, 0);
    g.add(pil, pBase, pCap);
  }

  // Molded horizontal belt courses (base water-table, mid-sill, upper cornice)
  const lowerCourse = col.mesh(
    col.track(new THREE.BoxGeometry(w + 0.04, 0.1, d + 0.04)),
    mats.env.architecturalStone,
    'structural'
  );
  lowerCourse.position.y = 0.22;
  const corniceCourse = col.mesh(
    col.track(new THREE.BoxGeometry(w + 0.08, 0.09, d + 0.08)),
    mats.env.architecturalStone,
    'structural'
  );
  corniceCourse.position.y = h - 0.045;
  const corniceBrass = col.mesh(
    col.track(new THREE.BoxGeometry(w + 0.1, 0.032, d + 0.1)),
    mats.env.satinBrassAccent,
    'trim'
  );
  corniceBrass.position.y = h + 0.015;
  g.add(lowerCourse, corniceCourse, corniceBrass);

  // Stepped roof parapet
  if (opts.steppedParapet !== false) {
    const parapetBase = col.mesh(
      col.track(new THREE.BoxGeometry(w * 0.86, 0.12, d * 0.72)),
      mats.env.architecturalStone,
      'structural'
    );
    parapetBase.position.y = h + 0.09;
    const parapetCrown = col.mesh(
      col.track(new THREE.BoxGeometry(w * 0.48, 0.1, d * 0.74)),
      mats.env.architecturalStone,
      'structural'
    );
    parapetCrown.position.y = h + 0.2;
    const crownCap = col.mesh(
      col.track(new THREE.BoxGeometry(w * 0.52, 0.03, d * 0.78)),
      mats.env.satinBrassAccent,
      'trim'
    );
    crownCap.position.y = h + 0.265;
    g.add(parapetBase, parapetCrown, crownCap);
  }

  // Recessed arched window with deep sill & delicate dark-iron mullions
  if (opts.includeWindow !== false) {
    const win = buildArchedBacklitWindow(winW, winH, mats, col);
    win.position.set(0, winY, d * 0.5 - 0.02);
    g.add(win);
  }

  return g;
}

/**
 * Builds a recessed arched backlit station window with deep stone sill, stone voussoir
 * keystone surround, and delicate dark-iron vertical/horizontal/radial fanlight mullions.
 */
export function buildArchedBacklitWindow(
  width: number,
  height: number,
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const g = new THREE.Group();
  const hw = width * 0.5;
  const rectH = Math.max(0.1, height - hw);

  const paneShape = new THREE.Shape();
  traceArch(paneShape, hw, 0, rectH);
  const paneGeometry = col.track(new THREE.ShapeGeometry(paneShape, 12));
  const uv = paneGeometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) / width + 0.5, uv.getY(i) / (rectH + hw));
  }
  const pane = col.mesh(paneGeometry, mats.env.windowGlass, 'emissiveOrGlass');
  pane.position.z = -0.049;
  g.add(pane);

  const stone = mats.env.architecturalStone;
  const iron = mats.env.darkIronCast;
  const sill = col.mesh(col.track(new THREE.BoxGeometry(width + 0.12, 0.047, 0.13)), stone, 'structural');
  sill.position.set(0, -0.028, 0.003);
  g.add(sill);

  // Dressed stone surrounds the front of the reveal. The pane sits behind the metal rebate.
  const surround = new THREE.Shape();
  const pad = 0.055;
  traceArch(surround, hw + pad, -0.025, rectH);
  const opening = new THREE.Path();
  traceArch(opening, hw, 0, rectH);
  surround.holes.push(opening);
  const frame = col.mesh(col.track(new THREE.ExtrudeGeometry(surround, {
    depth: 0.044, bevelEnabled: false, curveSegments: 12,
  })), stone, 'structural');
  frame.position.z = -0.023;
  g.add(frame);

  const rebate = new THREE.Shape();
  traceArch(rebate, hw + 0.004, -0.005, rectH);
  const sightline = new THREE.Path();
  traceArch(sightline, hw - 0.014, 0.013, rectH);
  rebate.holes.push(sightline);
  const seal = col.mesh(col.track(new THREE.ShapeGeometry(rebate, 12)), iron, 'trim');
  seal.position.z = -0.035;
  g.add(seal);

  const keystone = col.mesh(col.track(new THREE.BoxGeometry(0.075, 0.077, 0.060)), stone, 'structural');
  keystone.position.set(0, rectH + hw + 0.035, 0.009);
  g.add(keystone);

  const vBarGeom = col.track(new THREE.BoxGeometry(0.018, rectH, 0.024));
  for (const x of [-hw / 3, hw / 3]) {
    const bar = col.mesh(vBarGeom, iron, 'structural');
    bar.position.set(x, rectH / 2, -0.035);
    g.add(bar);
  }

  const hBarGeom = col.track(new THREE.BoxGeometry(width, 0.022, 0.026));
  for (const y of [rectH / 2, rectH]) {
    const bar = col.mesh(hBarGeom, iron, 'structural');
    bar.position.set(0, y, -0.035);
    g.add(bar);
  }

  const spokeGeom = col.track(new THREE.BoxGeometry(0.015, hw - 0.01, 0.022));
  for (const ang of [Math.PI * 0.25, Math.PI * 0.5, Math.PI * 0.75]) {
    const spoke = col.mesh(spokeGeom, iron, 'structural');
    spoke.position.set(Math.cos(ang) * hw / 2, rectH + Math.sin(ang) * hw / 2, -0.035);
    spoke.rotation.z = ang - Math.PI / 2;
    g.add(spoke);
  }

  return g;
}

// ---------------------------------------------------------------------------
// 4. Beveled Paving Platform Deck
// ---------------------------------------------------------------------------
export type PlatformEdgeSide = 'north' | 'south' | 'east' | 'west';

export interface DetailedPlatformOptions {
  width: number;
  height: number;
  length: number;
  trackEdges: readonly PlatformEdgeSide[];
  tactileMaterial?: THREE.Material;
  copingMaterial?: THREE.Material;
  accentMaterial?: THREE.Material;
  hatchHandleMaterial?: THREE.Material;
  underGlowMaterial?: THREE.Material;
  jointCount?: number;
  grateCount?: number;
  hatchCount?: number;
}

/**
 * Builds a beveled paving platform deck with:
 * - Main stone slab
 * - Segmented coping edge tiles along track/perimeter edges
 * - Tactile safety strip + subtle under-lip glow along track edges
 * - Subtle transverse expansion-joint grooves, cast-iron drainage grates, and utility hatches
 */
export function buildDetailedPlatform(
  opts: DetailedPlatformOptions,
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const g = new THREE.Group();
  const w = opts.width;
  const h = opts.height;
  const l = opts.length;
  const copingMat = opts.copingMaterial ?? mats.env.architecturalStone;
  const tactileMat = opts.tactileMaterial ?? mats.env.satinBrassAccent;
  const accentMat = opts.accentMaterial ?? mats.env.darkIronCast;
  const hatchHandleMat = opts.hatchHandleMaterial ?? mats.env.satinBrassAccent;
  const copingH = Math.min(0.032, h * 0.24);
  const copingW = Math.min(0.075, Math.min(w, l) * 0.16);

  // Main stone deck body (top at y = h)
  const mainDeck = col.mesh(
    col.track(new THREE.BoxGeometry(w, h, l)),
    mats.base.platformStone,
    'structural'
  );
  mainDeck.position.y = h * 0.5;
  g.add(mainDeck);

  // Beveled/segmented coping tiles & tactile safety strips along each specified track edge
  for (const edge of opts.trackEdges) {
    const isNS = edge === 'north' || edge === 'south';
    const span = isNS ? w : l;
    const tileCount = Math.max(3, Math.round(span / 0.38));
    const tileSpan = span / tileCount;
    const sign = edge === 'south' || edge === 'east' ? 1 : -1;

    const copingTileGeom = col.track(
      isNS
        ? new THREE.BoxGeometry(tileSpan - 0.014, copingH, copingW)
        : new THREE.BoxGeometry(copingW, copingH, tileSpan - 0.014)
    );
    for (let t = 0; t < tileCount; t++) {
      const offset = -span * 0.5 + (t + 0.5) * tileSpan;
      const tile = col.mesh(copingTileGeom, copingMat, 'structural');
      if (isNS) {
        tile.position.set(offset, h - copingH * 0.35, sign * (l * 0.5 - copingW * 0.5 + 0.012));
      } else {
        tile.position.set(sign * (w * 0.5 - copingW * 0.5 + 0.012), h - copingH * 0.35, offset);
      }
      g.add(tile);
    }

    // Tactile safety strip inset behind coping tiles
    const stripW = Math.min(0.036, copingW * 0.55);
    const stripGeom = col.track(
      isNS
        ? new THREE.BoxGeometry(span - 0.04, 0.012, stripW)
        : new THREE.BoxGeometry(stripW, 0.012, span - 0.04)
    );
    const strip = col.mesh(stripGeom, tactileMat, 'trim');
    if (isNS) {
      strip.position.set(0, h + 0.004, sign * (l * 0.5 - copingW - stripW * 0.5 - 0.01));
    } else {
      strip.position.set(sign * (w * 0.5 - copingW - stripW * 0.5 - 0.01), h + 0.004, 0);
    }
    g.add(strip);

    // Subtle recessed under-lip glow strip
    if (opts.underGlowMaterial) {
      const glowGeom = col.track(
        isNS
          ? new THREE.BoxGeometry(span - 0.08, 0.022, 0.018)
          : new THREE.BoxGeometry(0.018, 0.022, span - 0.08)
      );
      const glow = col.mesh(glowGeom, opts.underGlowMaterial, 'emissiveOrGlass');
      if (isNS) {
        glow.position.set(0, h * 0.45, sign * (l * 0.5 + 0.004));
      } else {
        glow.position.set(sign * (w * 0.5 + 0.004), h * 0.45, 0);
      }
      g.add(glow);
    }
  }

  // Subtle transverse expansion-joint grooves across paving slab
  const primaryAlongX = w >= l;
  const joints = opts.jointCount ?? Math.max(2, Math.floor((primaryAlongX ? w : l) / 0.65));
  const jointGeom = col.track(
    primaryAlongX
      ? new THREE.BoxGeometry(0.008, 0.004, Math.max(0.1, l - copingW * 2.2))
      : new THREE.BoxGeometry(Math.max(0.1, w - copingW * 2.2), 0.004, 0.008)
  );
  for (let j = 1; j <= joints; j++) {
    const frac = j / (joints + 1) - 0.5;
    const joint = col.mesh(jointGeom, accentMat, 'structural');
    joint.position.set(primaryAlongX ? frac * w : 0, h + 0.001, primaryAlongX ? 0 : frac * l);
    g.add(joint);
  }

  // Cast-iron drainage grates
  const grates = opts.grateCount ?? 2;
  if (grates > 0) {
    const grateFrameGeom = col.track(new THREE.BoxGeometry(0.11, 0.008, 0.06));
    const grateBarGeom = col.track(new THREE.BoxGeometry(0.012, 0.01, 0.048));
    for (let i = 0; i < grates; i++) {
      const frac = grates === 1 ? 0 : (i / (grates - 1) - 0.5) * 0.62;
      const gx = primaryAlongX ? frac * w : 0;
      const gz = primaryAlongX ? (l * 0.5 - copingW - 0.07) * (opts.trackEdges.includes('south') ? 1 : -1) : frac * l;
      const frame = col.mesh(grateFrameGeom, accentMat, 'structural');
      frame.position.set(gx, h + 0.002, gz);
      g.add(frame);
      for (const bx of [-0.032, 0, 0.032]) {
        const bar = col.mesh(grateBarGeom, mats.env.structuralSteel, 'structural');
        bar.position.set(gx + bx, h + 0.003, gz);
        g.add(bar);
      }
    }
  }

  // Utility access hatches
  const hatches = opts.hatchCount ?? 1;
  if (hatches > 0) {
    const hatchPlateGeom = col.track(new THREE.BoxGeometry(0.12, 0.008, 0.12));
    const hatchHandleGeom = col.track(new THREE.BoxGeometry(0.04, 0.012, 0.012));
    for (let i = 0; i < hatches; i++) {
      const frac = hatches === 1 ? 0.28 : (i / (hatches - 1) - 0.5) * 0.56;
      const hx = primaryAlongX ? frac * w : 0;
      const hz = primaryAlongX ? -l * 0.22 : frac * l;
      const plate = col.mesh(hatchPlateGeom, accentMat, 'structural');
      plate.position.set(hx, h + 0.003, hz);
      const handle = col.mesh(hatchHandleGeom, hatchHandleMat, 'trim');
      handle.position.set(hx, h + 0.007, hz);
      g.add(plate, handle);
    }
  }

  return g;
}

// ---------------------------------------------------------------------------
// 5. Detailed Grand Staircase
// ---------------------------------------------------------------------------
export interface GrandStaircaseOptions {
  width: number;
  totalHeight: number;
  totalRun: number;
  steps?: number;
}

/**
 * Builds a museum-grade grand staircase with:
 * - Solid stepped core + individual protruding stone treads with nosing overhangs
 * - Subtle warm riser lighting tucked under each tread nosing
 * - Sloped stone/iron side stringers
 * - Turned cast-iron balusters supporting aged-brass handrails + newel lanterns
 */
export function buildGrandStaircase(
  opts: GrandStaircaseOptions,
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const g = new THREE.Group();
  const width = opts.width;
  const totalHeight = opts.totalHeight;
  const totalRun = opts.totalRun;
  const steps = opts.steps ?? 9;
  const stepH = totalHeight / steps;
  const stepD = totalRun / steps;

  const nosingProfile = CENTRAL_FORECOURT.treadNosing;
  const nosingGeom = col.track(new THREE.BoxGeometry(width + 0.02, nosingProfile.height, stepD + nosingProfile.depth));
  const riserGlowGeom = col.track(new THREE.BoxGeometry(width - 0.1, 0.012, 0.014));

  for (let i = 0; i < steps; i++) {
    const h = totalHeight - i * stepH;
    const z = i * stepD + stepD * 0.5;

    const core = col.mesh(
      col.track(new THREE.BoxGeometry(width, Math.max(0.02, h - 0.014), stepD + 0.008)),
      mats.base.platformStone,
      'structural'
    );
    core.position.set(0, (h - 0.014) * 0.5, z);
    g.add(core);

    const nosing = col.mesh(nosingGeom, mats.env.architecturalStone, 'structural');
    nosing.position.set(0, h - nosingProfile.inset, z + nosingProfile.forward);
    g.add(nosing);

    const glow = col.mesh(riserGlowGeom, mats.base.stairRiserGlow, 'emissiveOrGlass');
    glow.position.set(0, h - 0.018, z + stepD * 0.5 + 0.004);
    g.add(glow);
  }

  // Sloped stringers, turned balusters, brass handrails & newel lanterns
  const slopeLen = Math.hypot(totalHeight, totalRun);
  const slopeAng = Math.atan2(totalHeight, totalRun);
  const stringerGeom = col.track(new THREE.BoxGeometry(0.068, 0.095, slopeLen));
  const stringerTrimGeom = col.track(new THREE.BoxGeometry(0.076, 0.02, slopeLen));
  const railGeom = col.track(new THREE.CylinderGeometry(0.02, 0.02, slopeLen + 0.04, 8));
  railGeom.rotateX(Math.PI / 2);

  const balusterH = 0.19;
  const balusterStemGeom = col.track(new THREE.CylinderGeometry(0.009, 0.013, balusterH, 6));
  const balusterCollarGeom = col.track(new THREE.SphereGeometry(0.016, 6, 4));

  const newelBaseGeom = col.track(new THREE.BoxGeometry(0.088, 0.22, 0.088));
  const newelShaftGeom = col.track(new THREE.CylinderGeometry(0.032, 0.04, 0.14, 8));
  const lanternCapGeom = col.track(new THREE.ConeGeometry(0.056, 0.05, 6));
  const globeGeom = col.track(new THREE.SphereGeometry(0.042, 8, 6));

  for (const side of [-1, 1]) {
    const sx = side * (width * 0.5 + 0.036);

    const stringer = col.mesh(stringerGeom, mats.env.architecturalStone, 'structural');
    stringer.position.set(sx, totalHeight * 0.5 + 0.048, totalRun * 0.5);
    stringer.rotation.x = slopeAng;
    const stringerCap = col.mesh(stringerTrimGeom, mats.env.darkIronCast, 'structural');
    stringerCap.position.set(sx, totalHeight * 0.5 + 0.1, totalRun * 0.5);
    stringerCap.rotation.x = slopeAng;
    g.add(stringer, stringerCap);

    const rail = col.mesh(railGeom, mats.env.satinBrassAccent, 'trim');
    rail.position.set(sx, totalHeight * 0.5 + 0.26, totalRun * 0.5);
    rail.rotation.x = slopeAng;
    g.add(rail);

    // 6 Turned balusters per balustrade
    for (let b = 1; b <= 6; b++) {
      const frac = b / 7;
      const bz = frac * totalRun;
      const by = (1 - frac) * totalHeight + 0.08 + balusterH * 0.5;
      const stem = col.mesh(balusterStemGeom, mats.env.darkIronCast, 'structural');
      stem.position.set(sx, by, bz);
      const collar = col.mesh(balusterCollarGeom, mats.env.satinBrassAccent, 'trim');
      collar.position.set(sx, by, bz);
      g.add(stem, collar);
    }

    // Bottom newel post + glowing miniature lantern
    const nz = totalRun + 0.04;
    const newelBase = col.mesh(newelBaseGeom, mats.env.architecturalStone, 'structural');
    newelBase.position.set(sx, 0.11, nz);
    const newelShaft = col.mesh(newelShaftGeom, mats.env.darkIronCast, 'structural');
    newelShaft.position.set(sx, 0.29, nz);
    const globe = col.mesh(globeGeom, mats.base.chandelierBulb, 'emissiveOrGlass');
    globe.position.set(sx, 0.39, nz);
    const lanternCap = col.mesh(lanternCapGeom, mats.env.satinBrassAccent, 'trim');
    lanternCap.position.set(sx, 0.445, nz);
    g.add(newelBase, newelShaft, globe, lanternCap);
  }

  return g;
}

// ---------------------------------------------------------------------------
// 6. Station Interior Fixtures & Props
// ---------------------------------------------------------------------------

/**
 * Wooden-slat station bench with curved cast-iron scroll frames & center/end armrests.
 * Seat height ~0.095 matches CharacterAnimation seated_bench grounding.
 */
export function buildStationBench(
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const bench = new THREE.Group();

  // 4 individual wooden seat slats
  const slatGeom = col.track(new THREE.BoxGeometry(0.36, 0.012, 0.022));
  for (let i = 0; i < 4; i++) {
    const slat = col.mesh(slatGeom, mats.base.benchWood, 'trim');
    slat.position.set(0, 0.09, -0.028 + i * 0.025);
    bench.add(slat);
  }

  // 3 angled wooden backrest slats
  for (let i = 0; i < 3; i++) {
    const bSlat = col.mesh(slatGeom, mats.base.benchWood, 'trim');
    bSlat.position.set(0, 0.125 + i * 0.026, -0.042 - i * 0.004);
    bSlat.rotation.x = -0.18;
    bench.add(bSlat);
  }

  // Cast-iron scroll side frames, back uprights, and curved armrests
  const legGeom = col.track(new THREE.BoxGeometry(0.018, 0.092, 0.105));
  const uprightGeom = col.track(new THREE.BoxGeometry(0.016, 0.1, 0.018));
  const armGeom = col.track(new THREE.TorusGeometry(0.038, 0.008, 6, 10, Math.PI * 0.75));
  armGeom.rotateY(Math.PI / 2);

  for (const lx of [-0.155, 0.155]) {
    const leg = col.mesh(legGeom, mats.env.darkIronCast, 'structural');
    leg.position.set(lx, 0.046, 0.004);
    const upright = col.mesh(uprightGeom, mats.env.darkIronCast, 'structural');
    upright.position.set(lx, 0.14, -0.046);
    upright.rotation.x = -0.18;
    const arm = col.mesh(armGeom, mats.env.darkIronCast, 'structural');
    arm.position.set(lx, 0.112, 0.012);
    bench.add(leg, upright, arm);
  }

  return bench;
}

/**
 * Multi-cluster organic potted greenery planter with molded stone/copper pot & brass rim.
 */
export function buildGreeneryPlanter(
  scale: number,
  mats: StationModuleMaterials,
  col: GeometryCollector,
  options?: { potMaterial?: THREE.Material; dualToneFoliage?: boolean }
): THREE.Group {
  const p = new THREE.Group();
  const potMat = options?.potMaterial ?? mats.env.architecturalStone;

  const pot = col.mesh(
    col.track(new THREE.BoxGeometry(scale * 1.45, scale * 1.05, scale * 1.45)),
    potMat,
    'structural'
  );
  pot.position.y = scale * 0.525;
  const plinth = col.mesh(
    col.track(new THREE.BoxGeometry(scale * 1.62, scale * 0.22, scale * 1.62)),
    potMat,
    'structural'
  );
  plinth.position.y = scale * 0.11;
  const rim = col.mesh(
    col.track(new THREE.BoxGeometry(scale * 1.64, scale * 0.2, scale * 1.64)),
    mats.env.satinBrassAccent,
    'trim'
  );
  rim.position.y = scale * 1.08;
  p.add(pot, plinth, rim);

  const bushGeom = col.track(new THREE.DodecahedronGeometry(scale * 0.76, 0));
  const offsets: [number, number, number, number, boolean][] = [
    [0, scale * 1.62, 0, 1.0, false],
    [-scale * 0.44, scale * 1.42, scale * 0.24, 0.68, true],
    [scale * 0.42, scale * 1.46, -scale * 0.22, 0.72, true],
    [scale * 0.12, scale * 1.98, scale * 0.08, 0.58, false],
    [-scale * 0.18, scale * 1.84, -scale * 0.28, 0.54, true],
  ];

  for (const [ox, oy, oz, sc, midTone] of offsets) {
    const mat =
      options?.dualToneFoliage && midTone
        ? mats.base.foliageMidGreen
        : mats.base.foliageDarkGreen;
    const bush = col.mesh(bushGeom, mat, 'trim');
    bush.position.set(ox, oy, oz);
    bush.scale.set(sc * 1.08, sc * 0.9, sc);
    p.add(bush);
  }

  return p;
}

/**
 * Ticket vending machine with illuminated mini touch-screen, card bezel & visor canopy.
 */
export function buildTicketVendingMachine(
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const g = new THREE.Group();

  const body = col.mesh(
    col.track(new THREE.BoxGeometry(0.14, 0.24, 0.095)),
    mats.env.structuralSteel,
    'structural'
  );
  body.position.y = 0.12;
  const plinth = col.mesh(
    col.track(new THREE.BoxGeometry(0.155, 0.03, 0.11)),
    mats.env.darkIronCast,
    'structural'
  );
  plinth.position.y = 0.015;
  const visor = col.mesh(
    col.track(new THREE.BoxGeometry(0.155, 0.024, 0.12)),
    mats.env.satinBrassAccent,
    'trim'
  );
  visor.position.set(0, 0.248, 0.012);
  const screen = col.mesh(
    col.track(new THREE.PlaneGeometry(0.088, 0.072)),
    mats.base.creamGlowEmissive,
    'emissiveOrGlass'
  );
  screen.position.set(0, 0.165, 0.049);
  const tray = col.mesh(
    col.track(new THREE.BoxGeometry(0.08, 0.025, 0.016)),
    mats.env.darkIronCast,
    'structural'
  );
  tray.position.set(0, 0.08, 0.052);

  g.add(body, plinth, visor, screen, tray);
  return g;
}

/**
 * Miniature 4-wheeled brass station baggage trolley with stacked suitcases.
 */
export function buildLuggageCart(
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const g = new THREE.Group();

  const deck = col.mesh(
    col.track(new THREE.BoxGeometry(0.18, 0.016, 0.1)),
    mats.base.benchWood,
    'trim'
  );
  deck.position.y = 0.032;
  g.add(deck);

  const wheelGeom = col.track(new THREE.CylinderGeometry(0.016, 0.016, 0.012, 10));
  wheelGeom.rotateX(Math.PI / 2);
  for (const [wx, wz] of [
    [-0.068, -0.045],
    [0.068, -0.045],
    [-0.068, 0.045],
    [0.068, 0.045],
  ]) {
    const w = col.mesh(wheelGeom, mats.env.darkIronCast, 'structural');
    w.position.set(wx, 0.016, wz);
    g.add(w);
  }

  // Brass end frames & top cross-rail
  const postGeom = col.track(new THREE.CylinderGeometry(0.006, 0.006, 0.14, 6));
  const barGeom = col.track(new THREE.CylinderGeometry(0.006, 0.006, 0.1, 6));
  barGeom.rotateX(Math.PI / 2);
  for (const ex of [-0.082, 0.082]) {
    for (const ez of [-0.042, 0.042]) {
      const post = col.mesh(postGeom, mats.env.satinBrassAccent, 'trim');
      post.position.set(ex, 0.105, ez);
      g.add(post);
    }
    const bar = col.mesh(barGeom, mats.env.satinBrassAccent, 'trim');
    bar.position.set(ex, 0.172, 0);
    g.add(bar);
  }

  // Stacked vintage suitcases
  const case1 = col.mesh(
    col.track(new THREE.BoxGeometry(0.09, 0.052, 0.068)),
    mats.env.architecturalStone,
    'structural'
  );
  case1.position.set(-0.02, 0.066, 0);
  const case2 = col.mesh(
    col.track(new THREE.BoxGeometry(0.072, 0.042, 0.056)),
    mats.env.darkIronCast,
    'structural'
  );
  case2.position.set(0.015, 0.112, 0.005);
  case2.rotation.y = 0.14;
  const strap = col.mesh(
    col.track(new THREE.BoxGeometry(0.012, 0.056, 0.072)),
    mats.env.satinBrassAccent,
    'trim'
  );
  strap.position.set(-0.02, 0.066, 0);

  g.add(case1, case2, strap);
  return g;
}

/**
 * Classic cast-iron slatted waste bin with hooded satin-brass cap.
 */
export function buildWasteBin(
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const g = new THREE.Group();
  const body = col.mesh(
    col.track(new THREE.CylinderGeometry(0.032, 0.028, 0.095, 10)),
    mats.env.darkIronCast,
    'structural'
  );
  body.position.y = 0.048;
  const cap = col.mesh(
    col.track(new THREE.SphereGeometry(0.034, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.5)),
    mats.env.satinBrassAccent,
    'trim'
  );
  cap.position.y = 0.105;
  const neck = col.mesh(
    col.track(new THREE.CylinderGeometry(0.024, 0.024, 0.018, 10)),
    mats.env.structuralSteel,
    'structural'
  );
  neck.position.y = 0.098;
  g.add(body, cap, neck);
  return g;
}

/**
 * Overhead or post-mounted station signage plaque reading from the 4-band signage atlas.
 */
export function buildStationSignage(
  band: StationSignBand,
  variant: 'overhead' | 'post' | 'plaque',
  signageMaterial: THREE.Material,
  mats: StationModuleMaterials,
  col: GeometryCollector
): THREE.Group {
  const g = new THREE.Group();
  const signW = variant === 'post' ? 0.44 : 0.72;
  const signH = variant === 'post' ? 0.1 : 0.14;

  const frame = col.mesh(
    col.track(new THREE.BoxGeometry(signW + 0.03, signH + 0.03, 0.026)),
    mats.env.darkIronCast,
    'structural'
  );
  g.add(frame);

  // Remap PlaneGeometry V coordinates to select the requested band (0 is top of canvas = v in [0.75, 1])
  const vMax = 1.0 - band * 0.25;
  const vMin = vMax - 0.25;
  const createFace = (zPos: number, rotY: number) => {
    const geom = col.track(new THREE.PlaneGeometry(signW, signH));
    const uv = geom.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      uv.setY(i, vMin + uv.getY(i) * (vMax - vMin));
    }
    uv.needsUpdate = true;
    const face = col.mesh(geom, signageMaterial, 'emissiveOrGlass');
    face.position.z = zPos;
    face.rotation.y = rotY;
    g.add(face);
  };
  createFace(0.015, 0);
  createFace(-0.015, Math.PI);

  if (variant === 'overhead') {
    const hangerGeom = col.track(new THREE.CylinderGeometry(0.008, 0.008, 0.34, 6));
    for (const hx of [-signW * 0.36, signW * 0.36]) {
      const hanger = col.mesh(hangerGeom, mats.env.satinBrassAccent, 'trim');
      hanger.position.set(hx, signH * 0.5 + 0.17, 0);
      g.add(hanger);
    }
  } else if (variant === 'post') {
    const postGeom = col.track(new THREE.CylinderGeometry(0.014, 0.016, 0.32, 8));
    const post = col.mesh(postGeom, mats.env.darkIronCast, 'structural');
    post.position.y = -signH * 0.5 - 0.16;
    const finial = col.mesh(
      col.track(new THREE.SphereGeometry(0.02, 8, 6)),
      mats.env.satinBrassAccent,
      'trim'
    );
    finial.position.y = signH * 0.5 + 0.025;
    g.add(post, finial);
  } else {
    // Plaque mounting rivets at corners
    const boltGeom = col.track(new THREE.CylinderGeometry(0.01, 0.01, 0.032, 6));
    boltGeom.rotateX(Math.PI / 2);
    for (const bx of [-signW * 0.44, signW * 0.44]) {
      for (const by of [-signH * 0.34, signH * 0.34]) {
        const bolt = col.mesh(boltGeom, mats.env.satinBrassAccent, 'trim');
        bolt.position.set(bx, by, 0);
        g.add(bolt);
      }
    }
  }

  return g;
}
