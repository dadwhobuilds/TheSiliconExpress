import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createPackageMarkingTexture } from '@/materials/ProceduralTextures';

export type ComponentLod = 0 | 1 | 2;

export interface DisposableGeometrySet {
  dispose(): void;
}

export interface SmdResistorGeometries extends DisposableGeometrySet {
  readonly body: THREE.BufferGeometry;
  readonly endCaps: THREE.BufferGeometry;
  readonly silkscreenBar: THREE.BufferGeometry;
}

export interface MlccCapacitorGeometries extends DisposableGeometrySet {
  readonly body: THREE.BufferGeometry;
  readonly endCaps: THREE.BufferGeometry;
}

export interface ToroidInductorGeometries extends DisposableGeometrySet {
  readonly core: THREE.BufferGeometry;
  readonly copperWinding: THREE.BufferGeometry;
  readonly pads: THREE.BufferGeometry;
}

export interface ShieldedInductorGeometries extends DisposableGeometrySet {
  readonly shieldCore: THREE.BufferGeometry;
  readonly copperBand: THREE.BufferGeometry;
  readonly terminals: THREE.BufferGeometry;
}

export interface Sot23Geometries extends DisposableGeometrySet {
  readonly body: THREE.BufferGeometry;
  readonly leads: THREE.BufferGeometry;
}

export interface DpakGeometries extends DisposableGeometrySet {
  readonly body: THREE.BufferGeometry;
  readonly leads: THREE.BufferGeometry;
  readonly heatsinkTab: THREE.BufferGeometry;
}

export interface CrystalOscillatorGeometries extends DisposableGeometrySet {
  readonly can: THREE.BufferGeometry;
  readonly collar: THREE.BufferGeometry;
  readonly pads: THREE.BufferGeometry;
}

export interface DiodeGeometries extends DisposableGeometrySet {
  readonly body: THREE.BufferGeometry;
  readonly cathodeBand: THREE.BufferGeometry;
  readonly leads: THREE.BufferGeometry;
}

export interface StandoffGeometries extends DisposableGeometrySet {
  readonly brassHex: THREE.BufferGeometry;
  readonly screwHead: THREE.BufferGeometry;
  readonly screwSlot: THREE.BufferGeometry;
}

export interface ElectrolyticCapacitorGeometries extends DisposableGeometrySet {
  readonly sleeve: THREE.BufferGeometry;
  readonly topDisc: THREE.BufferGeometry;
  readonly kVent: THREE.BufferGeometry;
  readonly polarityStripe: THREE.BufferGeometry;
  readonly baseRing: THREE.BufferGeometry;
}

export interface SubIcPackageOptions {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly pinsX: number;
  readonly pinsZ: number;
  readonly partNumber?: string;
  readonly legend?: readonly [string, string];
  readonly bodyMaterial: THREE.Material;
  readonly leadMaterial: THREE.Material;
  readonly padMaterial: THREE.Material;
  readonly dotMaterial: THREE.Material;
  readonly fallbackPlateMaterial?: THREE.Material;
  readonly lod?: ComponentLod;
}

export interface SubIcPackageResult {
  readonly group: THREE.Group;
  readonly geometries: THREE.BufferGeometry[];
  readonly materials: THREE.Material[];
  readonly textures: THREE.Texture[];
}

export interface PinHeaderOptions {
  readonly name: string;
  readonly cols: number;
  readonly rows: number;
  readonly pitch?: number;
  readonly housingHeight?: number;
  readonly housingMaterial: THREE.Material;
  readonly pinMaterial: THREE.Material;
  readonly lod?: ComponentLod;
}

export interface TerminalBlockOptions {
  readonly name: string;
  readonly poles: number;
  readonly pitch?: number;
  readonly height?: number;
  readonly depth?: number;
  readonly housingMaterial: THREE.Material;
  readonly screwMaterial: THREE.Material;
  readonly clampMaterial: THREE.Material;
  readonly lod?: ComponentLod;
}

/**
 * Normalizes a BufferGeometry (non-indexed, position + normal + uv only)
 * so Three.js mergeGeometries works uniformly across Extrude, Lathe, Tube, and primitives.
 */
export function normalizeComponentGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geom = source.index ? source.toNonIndexed() : source.clone();
  if (!geom.attributes.normal) {
    geom.computeVertexNormals();
  }
  const posCount = geom.attributes.position.count;
  if (!geom.attributes.uv) {
    geom.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posCount * 2), 2));
  }
  for (const attrName of Object.keys(geom.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      geom.deleteAttribute(attrName);
    }
  }
  return geom;
}

/**
 * Merges a list of BufferGeometries into one normalized geometry and disposes the inputs.
 */
export function mergeNormalizedGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const normalized = parts.map((p) => {
    const n = normalizeComponentGeometry(p);
    p.dispose();
    return n;
  });
  const merged = mergeGeometries(normalized, false);
  for (const n of normalized) n.dispose();
  if (!merged) {
    return new THREE.BoxGeometry(0.01, 0.01, 0.01);
  }
  return merged;
}

function createRoundedRectShape(hw: number, hd: number, r: number): THREE.Shape {
  const cr = Math.min(r, hw * 0.45, hd * 0.45);
  const shape = new THREE.Shape();
  shape.moveTo(-hw + cr, -hd);
  shape.lineTo(hw - cr, -hd);
  shape.quadraticCurveTo(hw, -hd, hw, -hd + cr);
  shape.lineTo(hw, hd - cr);
  shape.quadraticCurveTo(hw, hd, hw - cr, hd);
  shape.lineTo(-hw + cr, hd);
  shape.quadraticCurveTo(-hw, hd, -hw, hd - cr);
  shape.lineTo(-hw, -hd + cr);
  shape.quadraticCurveTo(-hw, -hd, -hw + cr, -hd);
  shape.closePath();
  return shape;
}

function createChamferedRectShape(hw: number, hd: number, ch: number): THREE.Shape {
  const c = Math.min(ch, hw * 0.45, hd * 0.45);
  const shape = new THREE.Shape();
  shape.moveTo(-hw + c, -hd);
  shape.lineTo(hw - c, -hd);
  shape.lineTo(hw, -hd + c);
  shape.lineTo(hw, hd - c);
  shape.lineTo(hw - c, hd);
  shape.lineTo(-hw + c, hd);
  shape.lineTo(-hw, hd - c);
  shape.lineTo(-hw, -hd + c);
  shape.closePath();
  return shape;
}

function createStadiumShape(halfSpanX: number, radiusZ: number): THREE.Shape {
  const straight = Math.max(0.01, halfSpanX - radiusZ);
  const shape = new THREE.Shape();
  shape.moveTo(-straight, -radiusZ);
  shape.lineTo(straight, -radiusZ);
  shape.absarc(straight, 0, radiusZ, -Math.PI / 2, Math.PI / 2, false);
  shape.lineTo(-straight, radiusZ);
  shape.absarc(-straight, 0, radiusZ, Math.PI / 2, (Math.PI * 3) / 2, false);
  shape.closePath();
  return shape;
}

/**
 * Generates normalized unit-box [1 x 1 x 1] SMD resistor templates seated on y = 0:
 * - Dark slate ceramic body (beveled ExtrudeGeometry at LOD 0/1)
 * - Reflowed tinned solder end-caps with solder fillet meniscus (both ends merged!)
 * - Top silkscreen marking bar
 */
export function createSmdResistorGeometries(lod: ComponentLod = 0): SmdResistorGeometries {
  let body: THREE.BufferGeometry;
  if (lod === 2) {
    body = new THREE.BoxGeometry(0.68, 0.92, 0.92);
    body.translate(0, 0.48, 0);
  } else {
    const shape = createChamferedRectShape(0.32, 0.43, 0.04);
    const bevel = lod === 0 ? 0.04 : 0.025;
    body = new THREE.ExtrudeGeometry(shape, {
      depth: 0.9 - bevel * 2,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: lod === 0 ? 2 : 1,
      curveSegments: 1,
    });
    body.rotateX(-Math.PI / 2);
    body.translate(0, bevel + 0.02, 0);
  }

  // Sculpted reflowed solder fillet end-caps (profile in XY extruded along Z)
  const capParts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    if (lod === 0) {
      const capShape = new THREE.Shape();
      capShape.moveTo(0.28, 0.0);
      capShape.lineTo(0.5, 0.0);
      capShape.quadraticCurveTo(0.49, 0.28, 0.46, 0.56);
      capShape.lineTo(0.45, 0.98);
      capShape.lineTo(0.27, 0.98);
      capShape.lineTo(0.27, 0.04);
      capShape.closePath();

      const g = new THREE.ExtrudeGeometry(capShape, {
        depth: 0.94,
        bevelEnabled: true,
        bevelThickness: 0.02,
        bevelSize: 0.02,
        bevelSegments: 1,
      });
      g.translate(0, 0, -0.47);
      if (side < 0) {
        g.rotateY(Math.PI);
      }
      capParts.push(g);
    } else {
      const g = new THREE.BoxGeometry(0.21, 0.98, 0.98);
      g.translate(side * 0.39, 0.49, 0);
      capParts.push(g);
    }
  }
  const endCaps = mergeNormalizedGeometries(capParts);

  const silkscreenBar = new THREE.BoxGeometry(0.42, 0.04, 0.34);
  silkscreenBar.translate(0, 0.96, 0);

  return {
    body: normalizeComponentGeometry(body),
    endCaps,
    silkscreenBar: normalizeComponentGeometry(silkscreenBar),
    dispose() {
      this.body.dispose();
      this.endCaps.dispose();
      this.silkscreenBar.dispose();
    },
  };
}

/**
 * Generates normalized unit-box [1 x 1 x 1] MLCC multilayer ceramic capacitor templates:
 * - Warm tan rounded-edge ceramic body
 * - Bright tinned wrap-around end terminations (merged left + right)
 */
export function createMlccCapacitorGeometries(lod: ComponentLod = 0): MlccCapacitorGeometries {
  let body: THREE.BufferGeometry;
  if (lod === 2) {
    body = new THREE.BoxGeometry(0.68, 0.94, 0.92);
    body.translate(0, 0.48, 0);
  } else {
    const shape = createRoundedRectShape(0.34, 0.44, 0.09);
    const bevel = lod === 0 ? 0.06 : 0.04;
    body = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(0.2, 0.92 - bevel * 2),
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: lod === 0 ? 3 : 1,
      curveSegments: lod === 0 ? 5 : 2,
    });
    body.rotateX(-Math.PI / 2);
    body.translate(0, bevel + 0.02, 0);
  }

  const capParts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    if (lod === 0) {
      const termShape = createRoundedRectShape(0.125, 0.47, 0.07);
      const term = new THREE.ExtrudeGeometry(termShape, {
        depth: 0.88,
        bevelEnabled: true,
        bevelThickness: 0.05,
        bevelSize: 0.035,
        bevelSegments: 2,
        curveSegments: 4,
      });
      term.rotateX(-Math.PI / 2);
      term.translate(side * 0.375, 0.05, 0);
      capParts.push(term);
    } else {
      const term = new THREE.BoxGeometry(0.24, 0.98, 0.98);
      term.translate(side * 0.38, 0.49, 0);
      capParts.push(term);
    }
  }

  return {
    body: normalizeComponentGeometry(body),
    endCaps: mergeNormalizedGeometries(capParts),
    dispose() {
      this.body.dispose();
      this.endCaps.dispose();
    },
  };
}

/**
 * Generates normalized diameter-1.0 toroidal power inductor seated on y = 0:
 * - Matte dark ferrite toroid ring
 * - Visible helical copper wire turns wrapped around the toroid (TubeGeometry)
 * - Dual tinned solder mounting pads under lead exits
 */
export function createToroidInductorGeometries(lod: ComponentLod = 0): ToroidInductorGeometries {
  const majorR = 0.31;
  const minorR = 0.125;
  const centerY = 0.16;

  // Sculpted Lathe ferrite donut with subtle flat bottom cradle lip
  const radialSegs = lod === 0 ? 22 : lod === 1 ? 14 : 10;
  const tubeSegs = lod === 0 ? 12 : lod === 1 ? 8 : 6;
  const core = new THREE.TorusGeometry(majorR, minorR, tubeSegs, radialSegs);
  core.rotateX(Math.PI / 2);
  core.translate(0, centerY, 0);

  let copperWinding: THREE.BufferGeometry;
  if (lod === 2) {
    // Low-LOD simplified copper band collar around the toroid
    const collar = new THREE.TorusGeometry(majorR, minorR + 0.022, 6, 10);
    collar.rotateX(Math.PI / 2);
    collar.translate(0, centerY, 0);
    copperWinding = normalizeComponentGeometry(collar);
    collar.dispose();
  } else {
    const turns = lod === 0 ? 11 : 7;
    const steps = turns * (lod === 0 ? 10 : 6);
    const pts: THREE.Vector3[] = [];
    const wireWrapR = minorR + 0.024;
    // Start lead tail from pad 1
    pts.push(new THREE.Vector3(majorR + wireWrapR, 0.02, -0.08));
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const theta = frac * Math.PI * 2 * 0.92 + 0.12;
      const phi = frac * Math.PI * 2 * turns;
      const r = majorR + wireWrapR * Math.cos(phi);
      const x = r * Math.cos(theta);
      const z = r * Math.sin(theta);
      const y = Math.max(0.035, centerY + wireWrapR * Math.sin(phi));
      pts.push(new THREE.Vector3(x, y, z));
    }
    // End lead tail to pad 2
    pts.push(new THREE.Vector3(majorR + wireWrapR, 0.02, 0.08));

    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.TubeGeometry(
      curve,
      lod === 0 ? turns * 9 : turns * 5,
      lod === 0 ? 0.024 : 0.028,
      lod === 0 ? 6 : 4,
      false
    );
    copperWinding = normalizeComponentGeometry(tube);
    tube.dispose();
  }

  const padParts: THREE.BufferGeometry[] = [];
  for (const sideZ of [-0.1, 0.1]) {
    const pad = new THREE.BoxGeometry(0.18, 0.03, 0.12);
    pad.translate(majorR + 0.14, 0.015, sideZ);
    padParts.push(pad);
  }
  const pads = mergeNormalizedGeometries(padParts);

  return {
    core: normalizeComponentGeometry(core),
    copperWinding,
    pads,
    dispose() {
      this.core.dispose();
      this.copperWinding.dispose();
      this.pads.dispose();
    },
  };
}

/**
 * Generates normalized [1 x 1 x 1] shielded ferrite drum power inductor:
 * - Chamfered dark ferrite outer housing + recessed inner drum core
 * - Exposed copper winding band inside the pocket
 * - Side tinned solder termination brackets
 */
export function createShieldedInductorGeometries(lod: ComponentLod = 0): ShieldedInductorGeometries {
  const shieldParts: THREE.BufferGeometry[] = [];
  if (lod === 2) {
    const box = new THREE.BoxGeometry(0.96, 0.96, 0.96);
    box.translate(0, 0.48, 0);
    shieldParts.push(box);
  } else {
    // Outer chamfered ferrite frame with circular recess pocket
    const outer = createChamferedRectShape(0.46, 0.46, 0.11);
    const hole = new THREE.Path();
    hole.absarc(0, 0, 0.34, 0, Math.PI * 2, true);
    outer.holes.push(hole);

    const frame = new THREE.ExtrudeGeometry(outer, {
      depth: 0.86,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.03,
      bevelSegments: lod === 0 ? 2 : 1,
      curveSegments: lod === 0 ? 10 : 5,
    });
    frame.rotateX(-Math.PI / 2);
    frame.translate(0, 0.07, 0);
    shieldParts.push(frame);

    // Inner ferrite drum core & bottom base plate
    const drumPts = [
      new THREE.Vector2(0.0, 0.02),
      new THREE.Vector2(0.44, 0.02),
      new THREE.Vector2(0.44, 0.24),
      new THREE.Vector2(0.24, 0.24),
      new THREE.Vector2(0.24, 0.78),
      new THREE.Vector2(0.30, 0.84),
      new THREE.Vector2(0.30, 0.96),
      new THREE.Vector2(0.0, 0.96),
    ];
    const drum = new THREE.LatheGeometry(drumPts, lod === 0 ? 18 : 10);
    shieldParts.push(drum);
  }
  const shieldCore = mergeNormalizedGeometries(shieldParts);

  const bandGeom = new THREE.CylinderGeometry(
    0.295,
    0.295,
    0.5,
    lod === 0 ? 18 : 10,
    1,
    false
  );
  bandGeom.translate(0, 0.52, 0);

  const termParts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const foot = new THREE.BoxGeometry(0.16, 0.06, 0.58);
    foot.translate(side * 0.43, 0.03, 0);
    termParts.push(foot);

    const riser = new THREE.BoxGeometry(0.07, 0.44, 0.52);
    riser.translate(side * 0.47, 0.24, 0);
    termParts.push(riser);
  }

  return {
    shieldCore,
    copperBand: normalizeComponentGeometry(bandGeom),
    terminals: mergeNormalizedGeometries(termParts),
    dispose() {
      this.shieldCore.dispose();
      this.copperBand.dispose();
      this.terminals.dispose();
    },
  };
}

/**
 * Generates normalized SOT-23 3-pin surface-mount transistor/regulator:
 * - Matte beveled epoxy body
 * - 3 bent metallic gull-wing leads (2 on -Z, 1 on +Z) seated on y = 0
 */
export function createSot23Geometries(lod: ComponentLod = 0): Sot23Geometries {
  let body: THREE.BufferGeometry;
  if (lod === 2) {
    body = new THREE.BoxGeometry(0.92, 0.78, 0.56);
    body.translate(0, 0.55, 0);
  } else {
    const shape = createChamferedRectShape(0.45, 0.27, 0.04);
    body = new THREE.ExtrudeGeometry(shape, {
      depth: 0.72,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.04,
      bevelSegments: lod === 0 ? 2 : 1,
      curveSegments: 1,
    });
    body.rotateX(-Math.PI / 2);
    body.translate(0, 0.18, 0);
  }

  const leadParts: THREE.BufferGeometry[] = [];
  const createGullWingLead = (x: number, sideZ: number): THREE.BufferGeometry => {
    if (lod >= 1) {
      const box = new THREE.BoxGeometry(0.16, 0.34, 0.24);
      box.translate(x, 0.17, sideZ * 0.35);
      return box;
    }
    const leadShape = new THREE.Shape();
    leadShape.moveTo(0.24, 0.36);
    leadShape.lineTo(0.36, 0.36);
    leadShape.lineTo(0.42, 0.08);
    leadShape.lineTo(0.52, 0.08);
    leadShape.lineTo(0.52, 0.0);
    leadShape.lineTo(0.37, 0.0);
    leadShape.lineTo(0.31, 0.28);
    leadShape.lineTo(0.24, 0.28);
    leadShape.closePath();
    const g = new THREE.ExtrudeGeometry(leadShape, { depth: 0.16, bevelEnabled: false });
    g.translate(0, 0, -0.08);
    g.rotateY(sideZ > 0 ? -Math.PI / 2 : Math.PI / 2);
    g.translate(x, 0, 0);
    return g;
  };

  leadParts.push(createGullWingLead(-0.28, -1));
  leadParts.push(createGullWingLead(0.28, -1));
  leadParts.push(createGullWingLead(0.0, 1));

  return {
    body: normalizeComponentGeometry(body),
    leads: mergeNormalizedGeometries(leadParts),
    dispose() {
      this.body.dispose();
      this.leads.dispose();
    },
  };
}

/**
 * Generates normalized DPAK (TO-252) power MOSFET / voltage regulator:
 * - Beveled epoxy body
 * - Exposed copper/tinned rear heatsink mounting tab
 * - 2 front gull-wing leads + center drain stub
 */
export function createDpakGeometries(lod: ComponentLod = 0): DpakGeometries {
  let body: THREE.BufferGeometry;
  if (lod === 2) {
    body = new THREE.BoxGeometry(0.92, 0.88, 0.68);
    body.translate(0, 0.48, 0.04);
  } else {
    const shape = createChamferedRectShape(0.45, 0.34, 0.05);
    body = new THREE.ExtrudeGeometry(shape, {
      depth: 0.78,
      bevelEnabled: true,
      bevelThickness: 0.06,
      bevelSize: 0.04,
      bevelSegments: lod === 0 ? 2 : 1,
      curveSegments: 1,
    });
    body.rotateX(-Math.PI / 2);
    body.translate(0, 0.08, 0.05);
  }

  // Rear heatsink tab with side mounting notches
  const tabParts: THREE.BufferGeometry[] = [];
  const tabBase = new THREE.BoxGeometry(0.76, 0.12, 0.34);
  tabBase.translate(0, 0.06, -0.34);
  tabParts.push(tabBase);
  const tabLip = new THREE.BoxGeometry(0.64, 0.16, 0.14);
  tabLip.translate(0, 0.12, -0.39);
  tabParts.push(tabLip);

  const leadParts: THREE.BufferGeometry[] = [];
  for (const lx of [-0.28, 0.28]) {
    if (lod >= 1) {
      const box = new THREE.BoxGeometry(0.13, 0.28, 0.24);
      box.translate(lx, 0.14, 0.44);
      leadParts.push(box);
    } else {
      const s = new THREE.Shape();
      s.moveTo(0.32, 0.32);
      s.lineTo(0.42, 0.32);
      s.lineTo(0.48, 0.08);
      s.lineTo(0.58, 0.08);
      s.lineTo(0.58, 0.0);
      s.lineTo(0.43, 0.0);
      s.lineTo(0.37, 0.24);
      s.lineTo(0.32, 0.24);
      s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: false });
      g.translate(0, 0, -0.06);
      g.rotateY(-Math.PI / 2);
      g.translate(lx, 0, 0);
      leadParts.push(g);
    }
  }
  // Center cropped stub lead
  const centerStub = new THREE.BoxGeometry(0.13, 0.18, 0.12);
  centerStub.translate(0, 0.22, 0.41);
  leadParts.push(centerStub);

  return {
    body: normalizeComponentGeometry(body),
    leads: mergeNormalizedGeometries(leadParts),
    heatsinkTab: mergeNormalizedGeometries(tabParts),
    dispose() {
      this.body.dispose();
      this.leads.dispose();
      this.heatsinkTab.dispose();
    },
  };
}

/**
 * Generates normalized HC-49S / SMD Crystal Oscillator:
 * - Chamfered brushed-silver metallic stadium can
 * - Stepped insulator base collar
 * - Dual tinned solder mounting pads
 */
export function createCrystalOscillatorGeometries(
  lod: ComponentLod = 0
): CrystalOscillatorGeometries {
  const canShape = createStadiumShape(0.42, 0.22);
  const can =
    lod === 2
      ? new THREE.ExtrudeGeometry(canShape, { depth: 0.78, bevelEnabled: false, curveSegments: 4 })
      : new THREE.ExtrudeGeometry(canShape, {
          depth: 0.72,
          bevelEnabled: true,
          bevelThickness: 0.08,
          bevelSize: 0.035,
          bevelSegments: lod === 0 ? 3 : 1,
          curveSegments: lod === 0 ? 8 : 4,
        });
  can.rotateX(-Math.PI / 2);
  can.translate(0, 0.18, 0);

  const collarShape = createStadiumShape(0.48, 0.26);
  const collar = new THREE.ExtrudeGeometry(collarShape, {
    depth: 0.14,
    bevelEnabled: lod === 0,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 1,
    curveSegments: lod === 0 ? 8 : 4,
  });
  collar.rotateX(-Math.PI / 2);
  collar.translate(0, 0.04, 0);

  const padParts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const pad = new THREE.BoxGeometry(0.16, 0.05, 0.22);
    pad.translate(side * 0.49, 0.025, 0);
    padParts.push(pad);
  }

  return {
    can: normalizeComponentGeometry(can),
    collar: normalizeComponentGeometry(collar),
    pads: mergeNormalizedGeometries(padParts),
    dispose() {
      this.can.dispose();
      this.collar.dispose();
      this.pads.dispose();
    },
  };
}

/**
 * Generates normalized cylindrical/chamfered glass or epoxy diode (MELF / SMA):
 * - Cylindrical beveled diode body aligned along X
 * - Cathode polarity stripe ring near +X end
 * - Bent metallic J-lead / end terminations seated on y = 0
 */
export function createDiodeGeometries(lod: ComponentLod = 0): DiodeGeometries {
  const body =
    lod === 2
      ? new THREE.BoxGeometry(0.76, 0.76, 0.72)
      : new THREE.CylinderGeometry(0.36, 0.36, 0.76, lod === 0 ? 14 : 8);
  if (lod !== 2) {
    body.rotateZ(Math.PI / 2);
  }
  body.translate(0, 0.52, 0);

  const band =
    lod === 2
      ? new THREE.BoxGeometry(0.14, 0.80, 0.76)
      : new THREE.CylinderGeometry(0.375, 0.375, 0.14, lod === 0 ? 14 : 8);
  if (lod !== 2) {
    band.rotateZ(Math.PI / 2);
  }
  band.translate(0.22, 0.52, 0);

  const leadParts: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const cap = new THREE.BoxGeometry(0.16, 0.54, 0.56);
    cap.translate(side * 0.42, 0.27, 0);
    leadParts.push(cap);
  }

  return {
    body: normalizeComponentGeometry(body),
    cathodeBand: normalizeComponentGeometry(band),
    leads: mergeNormalizedGeometries(leadParts),
    dispose() {
      this.body.dispose();
      this.cathodeBand.dispose();
      this.leads.dispose();
    },
  };
}

/**
 * Generates normalized brass hex standoff & domed Phillips pan-head screw (radius ~1.0, height ~1.0):
 * - Hexagonal brass standoff collar with washer shoulder
 * - Domed brushed-silver Phillips screw head
 * - Recessed dark cross-drive slot
 */
export function createStandoffGeometries(lod: ComponentLod = 0): StandoffGeometries {
  const hex = new THREE.CylinderGeometry(0.92, 1.0, 0.62, 6);
  hex.translate(0, 0.31, 0);

  const domePts = [
    new THREE.Vector2(0.0, 0.62),
    new THREE.Vector2(0.68, 0.62),
    new THREE.Vector2(0.68, 0.72),
    new THREE.Vector2(0.56, 0.88),
    new THREE.Vector2(0.32, 0.98),
    new THREE.Vector2(0.0, 1.0),
  ];
  const screwHead = new THREE.LatheGeometry(domePts, lod === 0 ? 14 : 8);

  const slotParts: THREE.BufferGeometry[] = [];
  const barA = new THREE.BoxGeometry(0.62, 0.08, 0.14);
  barA.translate(0, 0.98, 0);
  const barB = new THREE.BoxGeometry(0.14, 0.08, 0.62);
  barB.translate(0, 0.98, 0);
  slotParts.push(barA, barB);

  return {
    brassHex: normalizeComponentGeometry(hex),
    screwHead: normalizeComponentGeometry(screwHead),
    screwSlot: mergeNormalizedGeometries(slotParts),
    dispose() {
      this.brassHex.dispose();
      this.screwHead.dispose();
      this.screwSlot.dispose();
    },
  };
}

/**
 * Generates normalized electrolytic capacitor geometries (radius = 1.0, height = 1.0):
 * - Sculpted LatheGeometry sleeve with lower crimp bead & upper neck groove
 * - Brushed aluminum top disc
 * - Stamped K-vent cross-grooves
 * - Metallic negative polarity stripe strip down the cylinder side
 * - Copper-gold base solder ring
 */
export function createElectrolyticCapacitorGeometries(
  lod: ComponentLod = 0
): ElectrolyticCapacitorGeometries {
  const segs = lod === 0 ? 28 : lod === 1 ? 18 : 12;
  const sleevePts = [
    new THREE.Vector2(0, 0),
    new THREE.Vector2(1.04, 0),
    new THREE.Vector2(1.04, 0.045),
    new THREE.Vector2(0.98, 0.065),
    new THREE.Vector2(1.03, 0.085),
    new THREE.Vector2(1.0, 0.115),
    new THREE.Vector2(1.0, 0.86),
    new THREE.Vector2(0.92, 0.90),
    new THREE.Vector2(0.98, 0.95),
    new THREE.Vector2(0.95, 1.0),
    new THREE.Vector2(0, 1.0),
  ];
  const sleeve = new THREE.LatheGeometry(sleevePts, segs);

  const topDisc = new THREE.CylinderGeometry(0.84, 0.84, 0.025, Math.max(12, segs - 4));
  topDisc.translate(0, 1.005, 0);

  // Stamped K-vent cross-grooves (one full diametric bar + two angled K-arms)
  const kParts: THREE.BufferGeometry[] = [];
  const spine = new THREE.BoxGeometry(1.36, 0.012, 0.045);
  spine.translate(-0.08, 1.018, 0);
  kParts.push(spine);

  const armUpper = new THREE.BoxGeometry(0.74, 0.012, 0.045);
  armUpper.translate(0.36, 0, 0);
  armUpper.rotateY(Math.PI / 3.4);
  armUpper.translate(0.0, 1.018, 0);
  kParts.push(armUpper);

  const armLower = new THREE.BoxGeometry(0.74, 0.012, 0.045);
  armLower.translate(0.36, 0, 0);
  armLower.rotateY(-Math.PI / 3.4);
  armLower.translate(0.0, 1.018, 0);
  kParts.push(armLower);

  // Metallic negative polarity stripe running vertically down the +Z/+X flank
  const stripe = new THREE.CylinderGeometry(
    1.008,
    1.008,
    0.73,
    4,
    1,
    true,
    -0.18,
    0.36
  );
  stripe.translate(0, 0.49, 0);

  const baseRing = new THREE.TorusGeometry(
    1.03,
    0.032,
    lod === 0 ? 8 : 6,
    Math.max(12, segs - 4)
  );
  baseRing.rotateX(Math.PI / 2);
  baseRing.translate(0, 0.025, 0);

  return {
    sleeve: normalizeComponentGeometry(sleeve),
    topDisc: normalizeComponentGeometry(topDisc),
    kVent: mergeNormalizedGeometries(kParts),
    polarityStripe: normalizeComponentGeometry(stripe),
    baseRing: normalizeComponentGeometry(baseRing),
    dispose() {
      this.sleeve.dispose();
      this.topDisc.dispose();
      this.kVent.dispose();
      this.polarityStripe.dispose();
      this.baseRing.dispose();
    },
  };
}

/**
 * Builds a fine-pitch QFP or SOIC IC package with beveled epoxy body, pin-1 dimple,
 * bent gull-wing lead frames, gold PCB solder pads, and optional laser-etched marking texture.
 * Note: Returns tracked geometries/materials/textures so the caller owns disposal.
 */
export function buildSubIcPackage(options: SubIcPackageOptions): SubIcPackageResult {
  const {
    name,
    width,
    height,
    depth,
    pinsX,
    pinsZ,
    partNumber,
    legend,
    bodyMaterial,
    leadMaterial,
    padMaterial,
    dotMaterial,
    fallbackPlateMaterial,
    lod = 0,
  } = options;

  const group = new THREE.Group();
  group.name = name;
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  const hw = width * 0.5;
  const hd = depth * 0.5;
  const bevel = Math.min(0.04, height * 0.18, width * 0.06, depth * 0.06);
  const chamfer = Math.min(0.08, width * 0.09, depth * 0.09);

  const bodyShape = createChamferedRectShape(hw, hd, chamfer);
  const bodyDepth = Math.max(0.03, height - bevel * 2);
  const bodyGeom =
    lod === 2
      ? new THREE.BoxGeometry(width, height, depth)
      : new THREE.ExtrudeGeometry(bodyShape, {
          depth: bodyDepth,
          bevelEnabled: true,
          bevelThickness: bevel,
          bevelSize: bevel,
          bevelSegments: lod === 0 ? 2 : 1,
          curveSegments: 1,
        });
  if (lod === 2) {
    bodyGeom.translate(0, height * 0.5 + 0.02, 0);
  } else {
    bodyGeom.rotateX(-Math.PI / 2);
    bodyGeom.translate(0, bevel + 0.02, 0);
  }
  geometries.push(bodyGeom);

  const body = new THREE.Mesh(bodyGeom, bodyMaterial);
  body.castShadow = width >= 0.9;
  body.receiveShadow = true;
  group.add(body);

  const topY = lod === 2 ? height + 0.022 : bodyDepth + bevel * 2 + 0.021;

  const markings =
    partNumber && legend ? createPackageMarkingTexture(partNumber, legend) : null;
  if (markings) {
    textures.push(markings);
    const finish = new THREE.MeshStandardMaterial({
      map: markings,
      roughness: 0.76,
      metalness: 0.05,
    });
    materials.push(finish);
    const labelGeom = new THREE.PlaneGeometry(width * 0.92, depth * 0.92);
    geometries.push(labelGeom);
    const label = new THREE.Mesh(labelGeom, finish);
    label.rotation.x = -Math.PI / 2;
    label.position.y = topY;
    label.receiveShadow = true;
    group.add(label);
  } else if (fallbackPlateMaterial) {
    const plateGeom = new THREE.BoxGeometry(width * 0.56, 0.012, depth * 0.52);
    geometries.push(plateGeom);
    const plate = new THREE.Mesh(plateGeom, fallbackPlateMaterial);
    plate.position.y = topY + 0.004;
    group.add(plate);
  }

  // Pin-1 orientation alignment dot
  const dotRadius = Math.max(0.022, Math.min(0.055, Math.min(width, depth) * 0.065));
  const dotGeom = new THREE.CylinderGeometry(dotRadius, dotRadius, 0.016, lod === 0 ? 10 : 6);
  geometries.push(dotGeom);
  const dot = new THREE.Mesh(dotGeom, dotMaterial);
  dot.position.set(
    -hw + Math.min(0.22, width * 0.2),
    topY + 0.003,
    hd - Math.min(0.22, depth * 0.2)
  );
  group.add(dot);

  // Gull-wing lead frames + gold solder pads (merged into 2 static meshes so batching is clean!)
  const legH = Math.min(0.22, height * 0.58);
  const footScale = Math.max(0.42, Math.min(1.0, Math.min(width, depth) * 0.95));
  const leadW = Math.max(0.02, 0.042 * footScale);
  const reach = 0.21 * footScale;

  const buildSingleLead = (): THREE.BufferGeometry => {
    if (lod >= 1) {
      // Lean 2-box stepped gull-wing lead (24 tris instead of 48 tris per lead)
      const riser = new THREE.BoxGeometry(0.08 * footScale, legH, leadW);
      riser.translate(0.06 * footScale, legH * 0.5, 0);
      const foot = new THREE.BoxGeometry(reach * 0.65, 0.024, leadW);
      foot.translate(reach * 0.65, 0.012, 0);
      return mergeNormalizedGeometries([riser, foot]);
    }
    const s = new THREE.Shape();
    s.moveTo(0, legH);
    s.lineTo(0.085 * footScale, legH);
    s.lineTo(0.125 * footScale, 0.024);
    s.lineTo(reach, 0.024);
    s.lineTo(reach, 0.0);
    s.lineTo(0.095 * footScale, 0.0);
    s.lineTo(0.058 * footScale, Math.max(0.025, legH - 0.025));
    s.lineTo(0, Math.max(0.025, legH - 0.025));
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: leadW, bevelEnabled: false });
    g.translate(0, 0, -leadW * 0.5);
    return g;
  };

  const leadParts: THREE.BufferGeometry[] = [];
  const padParts: THREE.BufferGeometry[] = [];
  const baseLead = buildSingleLead();
  const basePad = new THREE.BoxGeometry(0.15 * footScale, 0.01, leadW * 1.35);

  const pushLead = (x: number, z: number, rotY: number, padX: number, padZ: number): void => {
    const l = baseLead.clone();
    l.rotateY(rotY);
    l.translate(x, 0.006, z);
    leadParts.push(l);

    const p = basePad.clone();
    p.rotateY(rotY);
    p.translate(padX, 0.005, padZ);
    padParts.push(p);
  };

  if (pinsX > 0) {
    for (const side of [-1, 1]) {
      for (let i = 0; i < pinsX; i++) {
        const frac = pinsX === 1 ? 0 : -0.4 + (i / (pinsX - 1)) * 0.8;
        const px = frac * width;
        const pz = side * (hd + 0.012);
        const rotY = side > 0 ? -Math.PI / 2 : Math.PI / 2;
        pushLead(px, pz, rotY, px, pz + side * 0.13 * footScale);
      }
    }
  }

  if (pinsZ > 0) {
    for (const side of [-1, 1]) {
      for (let i = 0; i < pinsZ; i++) {
        const frac = pinsZ === 1 ? 0 : -0.4 + (i / (pinsZ - 1)) * 0.8;
        const pz = frac * depth;
        const px = side * (hw + 0.012);
        const rotY = side > 0 ? 0 : Math.PI;
        pushLead(px, pz, rotY, px + side * 0.13 * footScale, pz);
      }
    }
  }

  baseLead.dispose();
  basePad.dispose();

  if (leadParts.length > 0) {
    const leadsGeom = mergeNormalizedGeometries(leadParts);
    geometries.push(leadsGeom);
    const leadsMesh = new THREE.Mesh(leadsGeom, leadMaterial);
    leadsMesh.castShadow = false;
    group.add(leadsMesh);
  }
  if (padParts.length > 0) {
    const padsGeom = mergeNormalizedGeometries(padParts);
    geometries.push(padsGeom);
    const padsMesh = new THREE.Mesh(padsGeom, padMaterial);
    padsMesh.castShadow = false;
    group.add(padsMesh);
  }

  return { group, geometries, materials, textures };
}

/**
 * Builds a multi-pin shrouded PCB header connector with keyed polarization cutout
 * and rows of gold-plated square contact pins.
 */
export function buildPinHeaderConnector(options: PinHeaderOptions): {
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
} {
  const {
    name,
    cols,
    rows,
    pitch = 0.095,
    housingHeight = 0.22,
    housingMaterial,
    pinMaterial,
    lod = 0,
  } = options;

  const group = new THREE.Group();
  group.name = name;
  const geometries: THREE.BufferGeometry[] = [];

  const innerW = Math.max(0.14, (cols - 1) * pitch + 0.12);
  const innerD = Math.max(0.12, (rows - 1) * pitch + 0.1);
  const wallT = 0.055;
  const outerW = innerW + wallT * 2;
  const outerD = innerD + wallT * 2;

  const housingParts: THREE.BufferGeometry[] = [];
  // Bottom header base floor
  const base = new THREE.BoxGeometry(outerW, 0.06, outerD);
  base.translate(0, 0.03, 0);
  housingParts.push(base);

  // Shroud perimeter walls with front polarization notch
  const wallH = housingHeight - 0.04;
  const wallY = 0.04 + wallH * 0.5;
  const backWall = new THREE.BoxGeometry(outerW, wallH, wallT);
  backWall.translate(0, wallY, -innerD * 0.5 - wallT * 0.5);
  housingParts.push(backWall);

  const sideWallL = new THREE.BoxGeometry(wallT, wallH, outerD);
  sideWallL.translate(-innerW * 0.5 - wallT * 0.5, wallY, 0);
  const sideWallR = new THREE.BoxGeometry(wallT, wallH, outerD);
  sideWallR.translate(innerW * 0.5 + wallT * 0.5, wallY, 0);
  housingParts.push(sideWallL, sideWallR);

  // Front split walls leaving central keyway slot
  const notchHalf = Math.min(0.08, outerW * 0.16);
  const segW = outerW * 0.5 - notchHalf;
  if (segW > 0.04) {
    const fL = new THREE.BoxGeometry(segW, wallH, wallT);
    fL.translate(-(notchHalf + segW * 0.5), wallY, innerD * 0.5 + wallT * 0.5);
    const fR = new THREE.BoxGeometry(segW, wallH, wallT);
    fR.translate(notchHalf + segW * 0.5, wallY, innerD * 0.5 + wallT * 0.5);
    housingParts.push(fL, fR);
  }

  const housingGeom = mergeNormalizedGeometries(housingParts);
  geometries.push(housingGeom);
  const housingMesh = new THREE.Mesh(housingGeom, housingMaterial);
  housingMesh.castShadow = false;
  housingMesh.receiveShadow = true;
  group.add(housingMesh);

  // Rows of gold contact pins
  const pinParts: THREE.BufferGeometry[] = [];
  const pinH = housingHeight - 0.035;
  const pinSize = lod === 2 ? 0.028 : 0.024;
  for (let r = 0; r < rows; r++) {
    const pz = (r - (rows - 1) * 0.5) * pitch;
    for (let c = 0; c < cols; c++) {
      const px = (c - (cols - 1) * 0.5) * pitch;
      const pin = new THREE.BoxGeometry(pinSize, pinH, pinSize);
      pin.translate(px, 0.04 + pinH * 0.5, pz);
      pinParts.push(pin);
    }
  }
  const pinsGeom = mergeNormalizedGeometries(pinParts);
  geometries.push(pinsGeom);
  const pinsMesh = new THREE.Mesh(pinsGeom, pinMaterial);
  pinsMesh.castShadow = false;
  group.add(pinsMesh);

  return { group, geometries };
}

/**
 * Builds a multi-pole industrial screw terminal block with wire-entry pockets,
 * brass terminal clamps, and top slotted screws.
 */
export function buildTerminalBlock(options: TerminalBlockOptions): {
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
} {
  const {
    name,
    poles,
    pitch = 0.16,
    height = 0.24,
    depth = 0.24,
    housingMaterial,
    screwMaterial,
    clampMaterial,
  } = options;

  const group = new THREE.Group();
  group.name = name;
  const geometries: THREE.BufferGeometry[] = [];

  const totalW = poles * pitch + 0.06;
  const housingParts: THREE.BufferGeometry[] = [];
  const body = new THREE.BoxGeometry(totalW, height * 0.85, depth);
  body.translate(0, height * 0.425, 0);
  housingParts.push(body);

  // Raised divider fins between screw bays
  for (let p = 0; p <= poles; p++) {
    const fx = -totalW * 0.5 + 0.03 + p * pitch;
    const fin = new THREE.BoxGeometry(0.025, height * 0.18, depth * 0.92);
    fin.translate(fx, height * 0.93, 0);
    housingParts.push(fin);
  }

  const housingGeom = mergeNormalizedGeometries(housingParts);
  geometries.push(housingGeom);
  const housing = new THREE.Mesh(housingGeom, housingMaterial);
  housing.receiveShadow = true;
  group.add(housing);

  const screwParts: THREE.BufferGeometry[] = [];
  const clampParts: THREE.BufferGeometry[] = [];
  for (let p = 0; p < poles; p++) {
    const px = (p - (poles - 1) * 0.5) * pitch;
    const screw = new THREE.CylinderGeometry(pitch * 0.28, pitch * 0.28, 0.035, 10);
    screw.translate(px, height * 0.86, 0);
    screwParts.push(screw);

    // Front wire-entry brass cage clamp
    const clamp = new THREE.BoxGeometry(pitch * 0.62, height * 0.34, 0.03);
    clamp.translate(px, height * 0.36, depth * 0.48);
    clampParts.push(clamp);
  }

  const screwsGeom = mergeNormalizedGeometries(screwParts);
  const clampsGeom = mergeNormalizedGeometries(clampParts);
  geometries.push(screwsGeom, clampsGeom);

  group.add(new THREE.Mesh(screwsGeom, screwMaterial), new THREE.Mesh(clampsGeom, clampMaterial));

  return { group, geometries };
}
