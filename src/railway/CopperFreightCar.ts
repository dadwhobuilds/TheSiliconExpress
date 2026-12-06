import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SeededRandom } from '@/core/SeededRandom';
import { WORLD_SCALE } from '@/core/WorldLayout';
import { createMicrofinishTexture } from '@/materials/ProceduralTextures';
import { CharacterFactory } from '@/pedestrians/CharacterFactory';
import { applyHeroAnimation } from '@/pedestrians/CharacterAnimation';
import { mergePaintedGeometries } from '@/pedestrians/CharacterMaterials';
import type { TrainConfig } from '@/types/contracts';
import { buildMergedGroupByMaterial, normalizeGeometryForMerge } from './TrackGeometry';

export const COPPER_FREIGHT_TRAIN_ID = 'TRN-05';
type Detail = 0 | 1 | 2;

const SIDES = [-1, 1] as const;
const DECK = 0.234;
const AXLE_Y = WORLD_SCALE.RAIL_TOP_HEIGHT + 0.052;
const CAB_CENTER = 0.140;
const CAB_HALF_LENGTH = 0.147;

/** A single-start winding over the hollow copper pack. Local Z is the coil axis. */
function coilWinding(radius: number, width: number, turns: number, detail: Detail): THREE.BufferGeometry {
  const steps = turns * (detail === 0 ? 32 : 20);
  const sides = detail === 0 ? 5 : 3;
  const wire = width / turns * 0.36;
  const positions: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (let step = 0; step <= steps; step++) {
    const fraction = step / steps;
    const angle = fraction * Math.PI * 2 * turns;
    for (let side = 0; side <= sides; side++) {
      const t = side / sides;
      const section = t * Math.PI * 2;
      const r = radius + Math.cos(section) * wire;
      positions.push(r * Math.cos(angle), r * Math.sin(angle), (fraction - 0.5) * width + Math.sin(section) * wire);
      uv.push(fraction, t);
      if (step === steps || side === sides) continue;
      const a = step * (sides + 1) + side;
      const b = a + sides + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

class FreightAssembly {
  readonly raw = new THREE.Group();
  readonly sources: THREE.BufferGeometry[] = [];

  mesh(g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
    const part = new THREE.Mesh(g, m);
    part.position.set(x, y, z);
    this.raw.add(part);
    this.sources.push(g);
    return part;
  }

  box(m: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number, bevel = 0): THREE.Mesh {
    return this.mesh(bevel ? new RoundedBoxGeometry(w, h, d, 1, bevel) : new THREE.BoxGeometry(w, h, d), m, x, y, z);
  }

  rod(m: THREE.Material, a: readonly [number, number, number], b: readonly [number, number, number], r: number): void {
    const from = new THREE.Vector3(...a);
    const to = new THREE.Vector3(...b);
    const axis = to.clone().sub(from);
    const part = this.mesh(new THREE.CylinderGeometry(r, r, axis.length(), 5), m);
    part.position.copy(from).lerp(to, 0.5);
    part.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, axis.normalize());
  }
}

export class CopperFreightCar {
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly paint = this.material('#ac582e', 0.44, 0.49);
  private readonly frame = this.material('#303237', 0.51, 0.60);
  private readonly grille = this.material('#181b20', 0.31, 0.70);
  private readonly steel = this.material('#818687', 0.72, 0.44);
  private readonly safety = this.material('#e2a331', 0.44, 0.46);
  private readonly copper = this.material('#cc713e', 0.88, 0.32);
  private readonly wood = this.material('#68544a', 0.02, 0.82);
  private readonly lining = this.material('#78685a', 0.09, 0.64, '#be8c55', 0.25);
  private readonly led = this.material('#315c49', 0.08, 0.53, '#60af83', 0.42);
  private readonly distantWindow = this.material('#3b3834', 0.20, 0.45, '#a47749', 0.14);
  private readonly driverMat = this.material('#fff0da', 0, 0.77, '#be7c46', 0.14);
  private readonly glass: THREE.MeshPhysicalMaterial;
  private readonly fleetLabel = this.label(['SILICON EXPRESS', 'COPPER FREIGHT']);
  private readonly cabLabel = this.label(['CF-01']);
  private readonly wagonLabels = [this.label(['CF-02']), this.label(['CF-03'])];
  readonly headlights = this.material('#d5c29b', 0.09, 0.23, '#ffe2af', 0.16);
  readonly rearCabMarkers = this.material('#591d15', 0.10, 0.26, '#ec411d', 0.2);
  readonly tailMarkers = this.material('#591d15', 0.10, 0.26, '#ec411d', 0.2);
  readonly cabLight = this.material('#f7d4a0', 0.02, 0.53, '#ffd399', 0.59);
  readonly beaconMaterial = this.material('#e8a72d', 0.06, 0.28, '#ff9b24', 0.6);
  private operator: THREE.BufferGeometry | null = null;

  constructor(baseGlass: THREE.MeshPhysicalMaterial) {
    this.glass = baseGlass.clone();
    this.glass.color.set('#94918a');
    this.glass.opacity = 0.19;
    this.glass.roughness = 0.18;
    this.glass.side = THREE.FrontSide;
    this.glass.onBeforeCompile = baseGlass.onBeforeCompile;
    this.materials.push(this.glass);
    const paintFinish = createMicrofinishTexture('paint');
    if (paintFinish) {
      this.paint.roughnessMap = paintFinish;
      this.paint.bumpMap = paintFinish;
      this.paint.bumpScale = 0.0007;
      this.textures.push(paintFinish);
    }
    this.driverMat.vertexColors = true;
    this.driverMat.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * vec3(0.38, 0.23, 0.13);');
    };
  }

  private material(color: string, metalness: number, roughness: number, emissive = '#000000', emissiveIntensity = 0) {
    const material = new THREE.MeshStandardMaterial({ color, metalness, roughness, emissive, emissiveIntensity });
    this.materials.push(material);
    return material;
  }

  private label(lines: string[]): THREE.MeshStandardMaterial {
    const material = this.material('#fff0d6', 0.17, 0.55);
    if (typeof document === 'undefined') return material;
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = lines.length === 1 ? 60 : 90;
    const p = canvas.getContext('2d');
    if (!p) return material;
    p.fillStyle = '#22272a';
    p.fillRect(0, 0, canvas.width, canvas.height);
    p.textAlign = 'center';
    p.textBaseline = 'middle';
    p.font = `bold ${lines.length === 1 ? 34 : 24}px sans-serif`;
    p.fillStyle = '#f7ebd1';
    p.fillText(lines[0], 160, lines.length === 1 ? 31 : 29);
    if (lines.length > 1) {
      p.fillStyle = '#e8a955';
      p.font = 'bold 19px sans-serif';
      p.fillText(lines[1], 160, 64);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    material.map = texture;
    this.textures.push(texture);
    return material;
  }

  build(config: TrainConfig, carIndex: number, tail: boolean): readonly [THREE.Group, THREE.Group, THREE.Group] {
    const buildDetail = (detail: Detail) => {
      const a = new FreightAssembly();
      const lead = carIndex === 0;
      this.buildDeck(a, config.carWidth / 2, config.carLength / 2, detail, lead);
      if (lead) this.buildLocomotive(a, config.carWidth / 2, detail);
      else this.buildWagon(a, carIndex, tail, detail);
      const name = `CopperFreight_Car${carIndex}_LOD${detail}`;
      const group = this.finish(a, name);
      if (lead && detail === 0) {
        const person = new THREE.Mesh(this.seatedOperator(), this.driverMat);
        person.name = 'CopperFreightCabOperator';
        person.position.set(-0.075, 0.348, CAB_CENTER - 0.014);
        group.add(person);
      }
      group.visible = detail === 1;
      return group;
    };
    return [buildDetail(0), buildDetail(1), buildDetail(2)];
  }

  private finish(a: FreightAssembly, name: string): THREE.Group {
    const group = buildMergedGroupByMaterial(a.raw, {
      name,
      castShadowMaterials: new Set([this.paint, this.frame, this.copper]),
      receiveShadow: true,
      trackGeometry: g => this.track(g),
    });
    for (const obj of group.children) {
      if (obj instanceof THREE.Mesh) obj.userData['castsTrainShadow'] = obj.castShadow;
    }
    for (const source of a.sources) source.dispose();
    return group;
  }

  private track(g: THREE.BufferGeometry): THREE.BufferGeometry {
    this.geometries.push(g);
    return g;
  }

  private buildDeck(a: FreightAssembly, halfW: number, halfL: number, detail: Detail, lead: boolean): void {
    a.box(this.frame, 0, 0.185, 0, halfW * 1.97, 0.064, 2 * halfL - 0.032, detail === 0 ? 0.008 : 0.004);
    a.box(lead ? this.steel : this.wood, 0, 0.226, 0, halfW * 1.89, 0.016, 2 * halfL - 0.041);
    for (const s of SIDES) {
      a.box(this.frame, s * 0.192, 0.154, 0, 0.029, 0.055, 2 * halfL - 0.17);
      a.box(this.safety, s * (halfW - 0.003), 0.210, 0, 0.010, 0.018, 2 * halfL - 0.059);
      if (detail === 2) continue;
      for (const z of [-0.48, -0.25, 0.25, 0.48]) {
        a.box(this.steel, s * (halfW - 0.003), 0.183, z, 0.014, 0.021, 0.047, 0.003);
      }
      if (lead) {
        a.box(this.frame, s * 0.145, 0.122, -0.02, 0.126, 0.083, 0.311, 0.015);
        if (detail === 0) a.rod(this.steel, [s * 0.223, 0.141, -0.49], [s * 0.223, 0.141, 0.47], 0.006);
      }
    }
    for (const end of SIDES) {
      a.box(this.frame, 0, 0.167, end * (halfL - 0.017), 0.47, 0.065, 0.029, 0.005);
      a.box(this.grille, 0, 0.153, end * (halfL + 0.007), 0.073, 0.047, 0.066, 0.006);
    }
  }

  private hood(a: FreightAssembly, from: number, to: number, top: number, width: number, detail: Detail): void {
    const profile = new THREE.Shape();
    const base = DECK - 0.006;
    profile.moveTo(-width, base);
    profile.lineTo(width, base);
    profile.lineTo(width, top - 0.052);
    profile.lineTo(width - 0.035, top);
    profile.lineTo(-width + 0.035, top);
    profile.lineTo(-width, top - 0.052);
    profile.closePath();
    a.mesh(new THREE.ExtrudeGeometry(profile, {
      depth: to - from, bevelEnabled: detail !== 2, bevelSize: 0.005,
      bevelThickness: 0.006, bevelSegments: 1, curveSegments: 2,
    }), this.paint, 0, 0, from);
  }

  private buildLocomotive(a: FreightAssembly, halfW: number, detail: Detail): void {
    this.hood(a, -0.548, -0.003, 0.489, 0.174, detail);
    this.hood(a, 0.271, 0.564, 0.431, 0.179, detail);
    this.buildCab(a, detail);
    this.buildPilot(a, 1, detail);
    this.buildPilot(a, -1, detail);
    a.box(this.frame, 0, 0.521, -0.352, 0.275, 0.059, 0.282, 0.010);
    a.mesh(new THREE.CylinderGeometry(0.020, 0.024, 0.108, 9), this.grille, 0, 0.541, -0.101);
    a.mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.007, 9), this.steel, 0, 0.597, -0.101);
    for (const side of SIDES) {
      this.louvres(a, side * 0.181, 0.365, -0.438, 0.16, 0.152, detail);
      this.louvres(a, side * 0.186, 0.336, 0.451, 0.147, 0.135, detail);
      if (detail !== 2) {
        this.louvres(a, side * 0.139, 0.522, -0.352, 0.246, 0.043, detail);
        this.sidePlate(a, this.fleetLabel, side, 0.183, 0.414, -0.239, 0.213, 0.061);
        this.sidePlate(a, this.cabLabel, side, 0.212, 0.375, CAB_CENTER, 0.125, 0.028);
        for (const z of [-0.344, -0.132, 0.349, 0.548]) {
          a.box(this.grille, side * (z < 0 ? 0.179 : 0.184), 0.318, z, 0.003, 0.158, 0.003);
        }
        a.box(this.frame, side * 0.177, 0.258, -0.270, 0.005, 0.011, 0.532);
        a.box(this.frame, side * 0.183, 0.258, 0.424, 0.005, 0.011, 0.271);
      }
      const x = side * (halfW - 0.013);
      const rail = detail === 0 ? 0.005 : 0.006;
      for (const [from, to] of [[-0.583, -0.048], [0.297, 0.586]]) {
        a.rod(this.safety, [x, 0.363, from], [x, 0.363, to], rail);
        if (detail === 0) a.rod(this.safety, [x, 0.304, from], [x, 0.304, to], 0.004);
        for (const z of [from, (from + to) * 0.5, to]) {
          a.rod(this.safety, [x, DECK, z], [x, 0.363, z], rail);
          if (detail === 0) a.box(this.steel, x, 0.241, z, 0.021, 0.012, 0.022, 0.002);
        }
      }
      if (detail === 0) {
        for (const z of [-0.477, -0.236]) {
          a.box(this.steel, side * 0.180, 0.283, z, 0.008, 0.009, 0.029, 0.002);
        }
        for (const [z, x] of [[-0.145, 0.180], [0.347, 0.185]]) {
          a.box(this.steel, side * x, 0.397 - (z > 0 ? 0.048 : 0), z, 0.006, 0.008, 0.021, 0.0015);
        }
        a.rod(this.safety, [side * 0.212, 0.286, 0.252], [side * 0.212, 0.454, 0.252], 0.0045);
      }
    }
    if (detail !== 2) for (const z of [-0.421, -0.290]) {
      const fan = a.mesh(new THREE.TorusGeometry(0.048, 0.005, 5, 15), this.steel, 0, 0.553, z);
      fan.rotation.x = Math.PI / 2;
      a.mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.006, 16), this.grille, 0, 0.551, z);
      if (detail === 0) for (const s of [-0.029, -0.014, 0, 0.014, 0.029]) {
        a.box(this.steel, s, 0.558, z, 0.003, 0.005, 2 * Math.sqrt(0.044 ** 2 - s ** 2));
      }
    }
  }

  private louvres(a: FreightAssembly, x: number, y: number, z: number, length: number, height: number, detail: Detail): void {
    a.box(this.steel, x, y, z, 0.013, height + 0.008, length + 0.008, 0.004);
    a.box(this.grille, x + Math.sign(x) * 0.008, y, z, 0.008, height, length, 0.003);
    const count = detail === 0 ? 8 : detail === 1 ? 4 : 0;
    for (let i = 1; i <= count; i++) {
      a.box(this.steel, x + Math.sign(x) * 0.013, y - height / 2 + i * height / (count + 1), z, 0.005, 0.003, length - 0.010);
    }
  }

  private sidePlate(a: FreightAssembly, m: THREE.Material, side: number, x: number, y: number, z: number, w: number, h: number): void {
    const plate = a.mesh(new THREE.PlaneGeometry(w, h), m, side * x, y, z);
    plate.rotation.y = side * Math.PI / 2;
  }

  private buildCab(a: FreightAssembly, detail: Detail): void {
    const halfW = 0.205;
    const skirtTop = 0.443;
    for (const side of SIDES) {
      a.box(this.paint, side * (halfW - 0.007), (DECK + skirtTop) / 2, CAB_CENTER,
        0.014, skirtTop - DECK, CAB_HALF_LENGTH * 2, 0.004);
      a.box(this.paint, 0, (DECK + skirtTop) / 2, CAB_CENTER + side * (CAB_HALF_LENGTH - 0.007),
        halfW * 2 - 0.018, skirtTop - DECK, 0.014, 0.004);
    }
    const roof = new THREE.Shape();
    roof.moveTo(-0.226, 0.624);
    roof.lineTo(0.226, 0.624);
    roof.lineTo(0.208, 0.660);
    roof.lineTo(0.141, 0.684);
    roof.lineTo(-0.141, 0.684);
    roof.lineTo(-0.208, 0.660);
    roof.closePath();
    a.mesh(new THREE.ExtrudeGeometry(roof, {depth: 0.342, bevelEnabled: false}), this.frame, 0, 0, CAB_CENTER - 0.171);
    for (const side of SIDES) {
      this.cabWindows(a, halfW, 0.294, false, side, detail);
      this.cabWindows(a, CAB_HALF_LENGTH, 0.410, true, side, detail);
    }
    if (detail !== 2) {
      a.box(this.lining, 0, 0.345, CAB_CENTER, 0.348, 0.014, 0.266);
      a.box(this.cabLight, 0, 0.622, CAB_CENTER, 0.259, 0.010, 0.071, 0.003);
      a.box(this.grille, -0.066, 0.459, CAB_CENTER + 0.092, 0.188, 0.049, 0.061, 0.007);
      a.box(this.led, -0.091, 0.486, CAB_CENTER + 0.078, 0.070, 0.006, 0.028);
      a.box(this.lining, -0.074, 0.416, CAB_CENTER - 0.036, 0.099, 0.022, 0.092, 0.007);
      a.box(this.lining, -0.074, 0.449, CAB_CENTER - 0.078, 0.096, 0.085, 0.015, 0.006);
    }
    if (detail === 0) {
      a.rod(this.steel, [-0.022, 0.475, CAB_CENTER + 0.072], [-0.012, 0.512, CAB_CENTER + 0.063], 0.004);
      a.mesh(new THREE.CylinderGeometry(0.014, 0.008, 0.042, 8).rotateX(Math.PI / 2),
        this.grille, 0.139, 0.686, CAB_CENTER - 0.056);
      a.box(this.grille, -0.069, 0.686, CAB_CENTER - 0.061, 0.105, 0.009, 0.097, 0.003);
      for (const x of [-0.104, -0.034]) {
        a.box(this.steel, x, 0.692, CAB_CENTER - 0.062, 0.012, 0.005, 0.068, 0.002);
      }
      for (const side of SIDES) {
        const nose = CAB_CENTER + CAB_HALF_LENGTH + 0.005;
        a.rod(this.grille, [side * 0.063, 0.479, nose], [side * 0.123, 0.539, nose], 0.0026);
        a.rod(this.grille, [side * 0.113, 0.506, nose], [side * 0.133, 0.563, nose], 0.0023);
      }
    }
  }

  private cabWindows(a: FreightAssembly, offset: number, width: number, front: boolean, side: number, detail: Detail): void {
    const y = 0.534;
    const height = 0.184;
    const apertureWidth = front ? 0.164 : 0.113;
    const paneOffset = front ? 0.092 : 0.064;
    const wall = new THREE.Shape();
    this.rect(wall, 0, 0, width, height);
    for (const n of SIDES) {
      const window = new THREE.Path();
      this.rect(window, n * paneOffset, 0.001, apertureWidth, 0.131);
      wall.holes.push(window);
    }
    const place = (g: THREE.BufferGeometry, m: THREE.Material, inset: number) => {
      const part = front
        ? a.mesh(g, m, 0, y, CAB_CENTER + side * (offset + inset))
        : a.mesh(g, m, side * (offset + inset), y, CAB_CENTER);
      part.rotation.y = front ? (side === 1 ? 0 : Math.PI) : side * Math.PI / 2;
    };
    place(new THREE.ShapeGeometry(wall, 1), this.frame, 0);
    for (const n of SIDES) {
      const seal = new THREE.Shape();
      this.rect(seal, n * paneOffset, 0.001, apertureWidth + 0.003, 0.134);
      const opening = new THREE.Path();
      this.rect(opening, n * paneOffset, 0.001, apertureWidth - 0.010, 0.121);
      seal.holes.push(opening);
      place(new THREE.ShapeGeometry(seal, 1), this.grille, 0.002);
      place(new THREE.PlaneGeometry(apertureWidth - 0.005, 0.126).translate(n * paneOffset, 0.001, 0),
        detail === 2 ? this.distantWindow : this.glass, -0.003);
    }
  }

  private rect(path: THREE.Path, x: number, y: number, width: number, height: number): void {
    const w = width / 2, h = height / 2;
    const clip = Math.min(0.007, h * 0.25);
    path.moveTo(x - w + clip, y - h);
    path.lineTo(x + w - clip, y - h);
    path.lineTo(x + w, y - h + clip);
    path.lineTo(x + w, y + h - clip);
    path.lineTo(x + w - clip, y + h);
    path.lineTo(x - w + clip, y + h);
    path.lineTo(x - w, y + h - clip);
    path.lineTo(x - w, y - h + clip);
    path.closePath();
  }

  private buildPilot(a: FreightAssembly, sign: number, detail: Detail): void {
    const front = sign > 0;
    const panelZ = sign * 0.652;
    a.box(this.grille, 0, 0.125, panelZ, 0.435, 0.123, 0.017, 0.004);
    if (detail !== 2) for (const x of [-0.159, -0.081, 0, 0.081, 0.159]) {
      const stripe = a.box(this.safety, x, 0.123, panelZ + sign * 0.0098, 0.031, 0.099, 0.002);
      stripe.rotation.z = sign * -0.48;
    }
    a.box(this.steel, 0, 0.195, sign * 0.642, 0.436, 0.022, 0.051, 0.003);
    a.box(this.grille, 0, 0.154, sign * 0.694, 0.091, 0.044, 0.047, 0.006);
    if (front) {
      a.box(this.grille, 0, 0.336, 0.571, 0.302, 0.163, 0.011, 0.004);
      const grilleBars = detail === 0 ? 9 : detail === 1 ? 5 : 0;
      for (let i = 1; i <= grilleBars; i++) {
        a.box(this.steel, 0, 0.261 + 0.149 * i / (grilleBars + 1), 0.579, 0.273, 0.0034, 0.006);
      }
      for (const side of SIDES) if (detail === 0) a.box(this.steel, side * 0.062, 0.336, 0.582, 0.003, 0.145, 0.004);
      this.lens(a, this.headlights, 0, 0.422, 0.574, 0.026);
    }
    for (const side of SIDES) {
      const x = side * 0.213;
      this.lens(a, front ? this.headlights : this.rearCabMarkers, side * 0.170, 0.218, sign * 0.632, front ? 0.013 : 0.011);
      if (detail !== 2) {
        a.rod(this.safety, [x, 0.197, sign * 0.625], [x, 0.392, sign * 0.625], 0.005);
        a.rod(this.safety, [x, 0.392, sign * 0.625], [side * 0.085, 0.392, sign * 0.625], 0.005);
        for (const y of [0.131, 0.157, 0.185]) {
          a.box(this.steel, side * 0.229, y, sign * (0.614 - (y - 0.13) * 0.6),
            0.063, 0.009, 0.036, 0.002);
        }
      }
    }
  }

  private lens(a: FreightAssembly, m: THREE.Material, x: number, y: number, z: number, radius: number): void {
    a.mesh(new THREE.CylinderGeometry(radius + 0.0045, radius + 0.0045, 0.013, 14).rotateX(Math.PI / 2),
      this.grille, x, y, z);
    a.mesh(new THREE.SphereGeometry(radius, 12, 7).scale(1, 1, 0.31), m, x, y, z + Math.sign(z) * 0.009);
  }

  private buildWagon(a: FreightAssembly, carIndex: number, tail: boolean, detail: Detail): void {
    const steel = this.steel;
    for (const side of SIDES) {
      if (detail !== 2) this.sidePlate(a, this.wagonLabels[Math.min(1, carIndex - 1)], side, 0.272, 0.186, -0.233, 0.104, 0.021);
      for (const z of [-0.54, -0.18, 0.18, 0.54]) {
        a.box(steel, side * 0.259, 0.240, z, 0.020, 0.036, 0.048, 0.003);
        if (detail !== 2) a.box(this.safety, side * 0.258, 0.269, z, 0.014, 0.051, 0.023, 0.003);
      }
      if (detail === 0) for (const z of [-0.5, -0.29, 0.29, 0.50]) {
        a.box(this.frame, side * 0.209, 0.152, z, 0.074, 0.022, 0.031);
      }
    }
    if (carIndex === 1) {
      this.coil(a, 0.229, 0.174, 0.325, detail);
      this.crate(a, -0.318, DECK + 0.072, 0.311, 0.144, 0.300, detail);
      this.crate(a, -0.340, DECK + 0.194, 0.241, 0.100, 0.205, detail);
    } else {
      this.coil(a, 0.322, 0.168, 0.260, detail);
      this.coil(a, -0.028, 0.166, 0.258, detail);
      this.crate(a, -0.433, DECK + 0.080, 0.307, 0.160, 0.218, detail);
    }
    if (tail) for (const side of SIDES) this.lens(a, this.tailMarkers, side * 0.202, 0.227, -0.651, 0.010);
  }

  private crate(a: FreightAssembly, z: number, y: number, w: number, h: number, d: number, detail: Detail): void {
    a.box(this.frame, 0, y, z, w, h, d, 0.008);
    for (const side of SIDES) {
      a.box(this.steel, side * (w / 2 - 0.023), y + h / 2, z, 0.015, 0.008, d + 0.008);
      if (detail !== 2) {
        a.box(this.steel, side * (w / 2 - 0.023), y, z + d / 2, 0.015, h + 0.003, 0.008);
        a.box(this.safety, side * (w / 2 - 0.034), y + h * 0.17, z + d / 2 + 0.006, 0.027, 0.017, 0.009, 0.003);
      }
    }
  }

  private coil(a: FreightAssembly, z: number, radius: number, width: number, detail: Detail): void {
    const center = DECK + radius + 0.024;
    const inner = radius * 0.60;
    const half = width / 2;
    const bevel = 0.010;
    const profile = [
      [inner + bevel, -half], [radius - bevel, -half], [radius - 0.003, -half + bevel],
      [radius - 0.003, half - bevel], [radius - bevel, half],
      [inner + bevel, half], [inner, half - bevel], [inner, -half + bevel], [inner + bevel, -half],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const pack = new THREE.LatheGeometry(profile, detail === 0 ? 44 : detail === 1 ? 28 : 16).rotateX(Math.PI / 2);
    a.mesh(pack, this.copper, 0, center, z);
    if (detail !== 2) {
      a.mesh(coilWinding(radius - 0.001, width - 0.023, detail === 0 ? 22 : 10, detail), this.copper, 0, center, z);
    }
    for (const axial of SIDES) {
      if (detail === 0) for (let layer = 1; layer <= 5; layer++) {
        const ring = THREE.MathUtils.lerp(inner + bevel, radius - bevel, layer / 6);
        a.mesh(new THREE.TorusGeometry(ring, 0.0019, 4, 44), this.copper, 0, center, z + axial * (half + 0.0006));
      }
      const mountZ = z + axial * half * 0.68;
      a.box(this.frame, 0, DECK + 0.011, mountZ, 0.425, 0.021, 0.054, 0.003);
      for (const s of SIDES) {
        const cradle = a.box(this.wood, s * (radius * 0.59), DECK + 0.037, mountZ, 0.132, 0.044, 0.051, 0.005);
        cradle.rotation.z = s * 0.43;
        if (detail !== 2) {
          a.rod(this.safety, [s * 0.215, DECK + 0.012, mountZ], [s * (radius + 0.007), center + 0.015, mountZ], 0.0046);
          a.box(this.steel, s * 0.218, DECK + 0.037, mountZ, 0.021, 0.039, 0.028, 0.003);
        }
      }
      if (detail !== 2) {
        const strap = new THREE.TorusGeometry(radius + 0.006, 0.006, 4, detail === 0 ? 28 : 14, Math.PI);
        a.mesh(strap.scale(1, 1, 1.64), this.steel, 0, center, mountZ);
      }
    }
  }

  private seatedOperator(): THREE.BufferGeometry {
    if (this.operator) return this.operator;
    const factory = new CharacterFactory();
    const rig = factory.createArchetypeCharacter('maintenance_engineer', new SeededRandom(509), {
      prop: 'none', hairStyle: 'short_parted',
    });
    factory.setHeroLod(rig, 1);
    applyHeroAnimation(rig, {
      elapsedTime: 0.7, activity: 'seated_bench', walkPhase: 0,
      phaseOffset: 0.5, speedRatio: 0, lookTargetYaw: -0.18, switchReaction: 0,
    });
    rig.root.scale.setScalar(0.74);
    rig.root.updateMatrixWorld(true);
    const parts: THREE.BufferGeometry[] = [];
    rig.lod1Group.traverse(o => {
      if (o instanceof THREE.Mesh && o.visible) parts.push(o.geometry.clone().applyMatrix4(o.matrixWorld));
    });
    this.operator = this.track(mergePaintedGeometries(parts));
    factory.dispose();
    return this.operator;
  }

  buildBeacon(): THREE.Group {
    const group = new THREE.Group();
    group.position.set(0, 0.683, CAB_CENTER);
    const base = new THREE.Mesh(this.track(new THREE.CylinderGeometry(0.024, 0.025, 0.010, 10)), this.frame);
    const dome = new THREE.Mesh(this.track(new RoundedBoxGeometry(0.035, 0.035, 0.035, 1, 0.007)), this.beaconMaterial);
    dome.position.y = 0.022;
    group.add(base, dome);
    return group;
  }

  createBogieDetails(count: number): THREE.InstancedMesh {
    const a = new FreightAssembly();
    for (const side of SIDES) {
      a.box(this.steel, side * 0.223, AXLE_Y - 0.011, 0, 0.027, 0.032, 0.300, 0.005);
      for (const z of [-0.115, 0.115]) {
        a.box(this.steel, side * 0.233, AXLE_Y, z, 0.025, 0.049, 0.056, 0.007);
        a.mesh(new THREE.CylinderGeometry(0.016, 0.017, 0.009, 9).rotateZ(Math.PI / 2),
          this.steel, side * 0.250, AXLE_Y, z);
        for (let i = 0; i < 4; i++) {
          a.mesh(new THREE.TorusGeometry(0.014, 0.0032, 4, 9).rotateX(Math.PI / 2),
            this.steel, side * 0.229, AXLE_Y + 0.026 + i * 0.0066, z);
        }
      }
      a.rod(this.steel, [side * 0.24, 0.079, -0.095], [side * 0.24, 0.079, 0.095], 0.0058);
    }
    return this.instanceAssembly(a, this.steel, count, 'CopperFreightArticulatedBogieDetail');
  }

  createCouplings(count: number): THREE.InstancedMesh {
    const a = new FreightAssembly();
    a.box(this.frame, 0, 0, 0, 0.045, 0.030, 0.151, 0.005);
    a.box(this.frame, 0, 0.002, 0, 0.076, 0.044, 0.067, 0.006);
    a.rod(this.frame, [0.027, -0.012, -0.074], [0.027, -0.024, 0.070], 0.004);
    return this.instanceAssembly(a, this.frame, count, 'CopperFreightArticulatedCouplings');
  }

  private instanceAssembly(a: FreightAssembly, material: THREE.Material, count: number, name: string): THREE.InstancedMesh {
    a.raw.updateMatrixWorld(true);
    const parts = a.raw.children.map(obj => normalizeGeometryForMerge((obj as THREE.Mesh).geometry, obj.matrixWorld));
    const geometry = this.track(mergeGeometries(parts)!);
    for (const part of [...parts, ...a.sources]) part.dispose();
    const batch = new THREE.InstancedMesh(geometry, material, count);
    batch.name = name;
    batch.frustumCulled = false;
    return batch;
  }

  setHighlight(hovered: boolean, selected: boolean): void {
    this.safety.emissive.set('#ca782f');
    this.safety.emissiveIntensity = selected ? 0.25 : hovered ? 0.12 : 0;
  }

  dispose(): void {
    for (const resource of [...this.geometries, ...this.materials, ...this.textures]) resource.dispose();
  }
}
