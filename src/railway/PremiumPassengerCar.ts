import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PASSENGER_DOOR_BAYS, PASSENGER_DOOR_SILL_Y, WORLD_SCALE } from '@/core/WorldLayout';
import { SeededRandom } from '@/core/SeededRandom';
import { applyHeroAnimation } from '@/pedestrians/CharacterAnimation';
import { CharacterFactory } from '@/pedestrians/CharacterFactory';
import type { CharacterArchetype } from '@/pedestrians/CharacterTypes';
import {
  buildMergedGroupByMaterial, normalizeGeometryForMerge,
} from './TrackGeometry';
import type { QualityPreset } from '@/types/contracts';

export const PREMIUM_PASSENGER_TRAIN_ID = 'TRN-02';
export const SILICON_EXPRESS_TRAIN_ID = 'TRN-01';
export const CENTRAL_COMMUTER_TRAIN_ID = 'TRN-03';
export type PassengerLod = 0 | 1 | 2;

export function selectPassengerLod(quality: QualityPreset, distanceSquared: number, previous: PassengerLod): PassengerLod {
  if (quality === 'cinematic') return 0;
  if (distanceSquared > (previous === 2 ? 9.5 ** 2 : 11 ** 2)) return 2;
  const heroDistance = quality === 'high' ? 3.8 : quality === 'medium' ? 1.85 : 0;
  if (heroDistance > 0 && distanceSquared < (heroDistance + (previous === 0 ? 0.45 : 0)) ** 2) return 0;
  return 1;
}

const HALF_WIDTH = WORLD_SCALE.TRAIN_CAR_WIDTH / 2;
const END = WORLD_SCALE.TRAIN_CAR_LENGTH / 2 - 0.029;
const CAB_JOIN = 0.825;
const CAB_ROOF_JOIN = 0.745;
const FLOOR_Y = 0.289;
const STRIPE_Y = 0.356;
const STRIPE_HEIGHT = 0.066;
const WINDOW_Y = 0.515;
const WINDOW_HEIGHT = 0.172;
const WINDOWS = [[-0.665, 0.293], [0, 0.426], [0.665, 0.293]] as const;
const PANEL_SIDES = [[-1, -0.447], [-0.233, 0.233], [0.447, 1]] as const;
const SIDES = [-1, 1] as const;
const SILL_TOP = STRIPE_Y + STRIPE_HEIGHT / 2;
const sideWidth = (y: number) => HALF_WIDTH - 0.026 * (1 - THREE.MathUtils.smoothstep(y, 0.21, 0.35));
const roofHeight = (u: number) => 0.605 + 0.205 * Math.pow(Math.max(0, 1 - u * u), 0.315);

interface CarMaterials {
  readonly steel: THREE.MeshStandardMaterial;
  readonly roof: THREE.MeshStandardMaterial;
  readonly display: THREE.MeshStandardMaterial;
  readonly identification: THREE.MeshStandardMaterial;
  readonly headlights: THREE.MeshStandardMaterial | null;
  readonly markers: THREE.MeshStandardMaterial | null;
}

function surface(
  columns: number, rows: number, point: (u: number, v: number) => THREE.Vector3, reverse = false
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= columns; col++) {
      const u = col / columns;
      const v = row / rows;
      positions.push(...point(u, v));
      uvs.push(u, v);
      if (row === rows || col === columns) continue;
      const a = row * (columns + 1) + col;
      const b = a + columns + 1;
      if (reverse) indices.push(a, b, a + 1, a + 1, b, b + 1);
      else indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function roundedRect(path: THREE.Path, x: number, y: number, w: number, h: number, r: number): void {
  const left = x - w / 2, right = x + w / 2, bottom = y - h / 2, top = y + h / 2;
  path.moveTo(left + r, bottom);
  path.lineTo(right - r, bottom);
  path.quadraticCurveTo(right, bottom, right, bottom + r);
  path.lineTo(right, top - r);
  path.quadraticCurveTo(right, top, right - r, top);
  path.lineTo(left + r, top);
  path.quadraticCurveTo(left, top, left, top - r);
  path.lineTo(left, bottom + r);
  path.quadraticCurveTo(left, bottom, left + r, bottom);
}

class CarAssembly {
  readonly raw = new THREE.Group();
  private readonly sources: THREE.BufferGeometry[] = [];

  mesh(geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
    this.sources.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    this.raw.add(mesh);
    return mesh;
  }

  box(material: THREE.Material, x: number, y: number, z: number,
    w: number, h: number, depth: number, radius = 0): THREE.Mesh {
    const geometry = radius
      ? new RoundedBoxGeometry(w, h, depth, 1, radius)
      : new THREE.BoxGeometry(w, h, depth);
    return this.mesh(geometry, material, x, y, z);
  }

  bar(material: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, radius: number, segments = 5): void {
    const axis = b.clone().sub(a);
    const mesh = this.mesh(new THREE.CylinderGeometry(radius, radius, axis.length(), segments), material);
    mesh.position.copy(a).lerp(b, 0.5);
    mesh.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, axis.normalize());
  }

  finish(
    name: string, shadows: ReadonlySet<THREE.Material>, track: (g: THREE.BufferGeometry) => void,
    aliases: ReadonlyMap<THREE.Material, THREE.MeshStandardMaterial>
  ): THREE.Group {
    const painted = new Map<THREE.Material, THREE.BufferGeometry[]>();
    this.raw.updateMatrixWorld(true);
    for (const child of this.raw.children) {
      const mesh = child as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      const colors = mesh.geometry.getAttribute('color');
      const alias = aliases.get(mesh.material);
      if (!colors && !alias) continue;
      mesh.userData['noMerge'] = true;
      const part = normalizeGeometryForMerge(mesh.geometry, mesh.matrixWorld);
      if (colors) {
        part.setAttribute('color', colors);
      } else {
        const values = new Float32Array(part.getAttribute('position').count * 3);
        for (let i = 0; i < values.length; i += 3) mesh.material.color.toArray(values, i);
        part.setAttribute('color', new THREE.BufferAttribute(values, 3));
      }
      const material = alias ?? mesh.material;
      const bucket = painted.get(material);
      if (bucket) bucket.push(part);
      else painted.set(material, [part]);
    }
    const group = buildMergedGroupByMaterial(this.raw, {
      name, castShadowMaterials: new Set(shadows), receiveShadow: true,
      trackGeometry: g => { track(g); return g; },
    });
    group.traverse(obj => {
      if (obj instanceof THREE.Mesh) obj.userData['castsTrainShadow'] = obj.castShadow;
    });
    for (const [material, parts] of painted) {
      const geometry = mergeGeometries(parts)!;
      for (const part of parts) part.dispose();
      geometry.computeBoundingSphere();
      track(geometry);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `${name}_Painted_${material.id}`;
      group.add(mesh);
    }
    for (const source of this.sources) source.dispose();
    return group;
  }
}

/** Train-local detail templates. Dynamic doors, bogies and coupling use TrainFactory's matrices. */
export class PremiumPassengerCar {
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly occupants = new Map<string, THREE.BufferGeometry>();
  private readonly mechanical = this.material('#30343a', 0.63, 0.48);
  private readonly graphite = this.material('#191d20', 0.34, 0.50);
  private readonly rubber = this.material('#151818', 0.02, 0.78);
  private readonly champagne = this.material('#b5a38b', 0.72, 0.42);
  private readonly hardware = this.material('#737b7d', 0.73, 0.43);
  private readonly waist: THREE.MeshStandardMaterial;
  private readonly windowBelt: THREE.MeshStandardMaterial | null;
  private readonly lining = this.material('#b9a68a', 0.03, 0.79, '#a37643', 0.28);
  private readonly upholstery: THREE.MeshStandardMaterial;
  private readonly light = this.material('#ffe0ad', 0, 0.58, '#ffbe73', 0.94);
  private readonly windowGlow = this.material('#8f765a', 0, 0.76, '#e6ab69', 0.39);
  private readonly gauges = this.material('#152929', 0.16, 0.48, '#78bca2', 0.32);
  private readonly people = this.material('#fff6e8', 0, 0.77, '#a7673c', 0.07);
  private readonly darkTrim = this.material('#ffffff', 0.35, 0.62);
  private readonly metalTrim = this.material('#ffffff', 0.67, 0.45);
  private readonly cabinTrim = this.material('#ffffff', 0.02, 0.81, '#996944', 0.24);
  private readonly interactiveAliases = new Map<THREE.Material, THREE.MeshStandardMaterial>([
    [this.mechanical, this.darkTrim], [this.rubber, this.darkTrim], [this.graphite, this.darkTrim],
    [this.hardware, this.metalTrim], [this.champagne, this.metalTrim],
    [this.lining, this.cabinTrim],
  ]);
  private readonly glass: THREE.MeshPhysicalMaterial;
  private readonly cabGlass: THREE.MeshPhysicalMaterial;
  private readonly modelName: string;
  private readonly express: boolean;
  private readonly commuter: boolean;
  private readonly stripeHeight: number;

  constructor(baseGlass: THREE.MeshPhysicalMaterial, variant: 'local' | 'express' | 'commuter' = 'local') {
    this.express = variant === 'express';
    this.commuter = variant === 'commuter';
    this.modelName = this.commuter ? 'CentralHallCommuter' : this.express ? 'SiliconExpress' : 'CopperLine';
    this.stripeHeight = this.commuter ? 0.019 : this.express ? 0.010 : STRIPE_HEIGHT;
    this.waist = this.material(this.commuter ? '#398c89' : this.express ? '#c7a673' : '#0b4a38',
      this.express ? 0.60 : 0.30, 0.36);
    this.windowBelt = this.commuter ? this.material('#1d3038', 0.43, 0.32)
      : this.express ? this.material('#203650', 0.43, 0.38) : null;
    this.upholstery = this.commuter
      ? this.material('#365760', 0.02, 0.87, '#425c62', 0.23)
      : this.express
      ? this.material('#31435e', 0.02, 0.87, '#414a58', 0.23)
      : this.material('#285c4e', 0.02, 0.87, '#4d5c3a', 0.23);
    this.interactiveAliases.set(this.upholstery, this.cabinTrim);
    for (const material of [this.people, this.darkTrim, this.metalTrim, this.cabinTrim]) {
      material.vertexColors = true;
    }
    // A restrained diffuse bounce keeps creases and costume colours readable under the roof.
    this.people.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * vec3(0.44, 0.26, 0.12);');
    };
    this.glass = baseGlass.clone();
    this.glass.name = `${this.modelName} thin cabin glazing`;
    this.glass.color.set('#9baba7');
    this.glass.opacity = 0.19;
    this.glass.roughness = 0.16;
    this.glass.side = THREE.FrontSide;
    this.glass.onBeforeCompile = baseGlass.onBeforeCompile;
    this.materials.push(this.glass);
    this.cabGlass = this.glass;
    if (this.commuter) {
      this.cabGlass = this.glass.clone();
      this.cabGlass.name = 'Central Hall smoked panoramic cab visor';
      this.cabGlass.color.set('#29434a');
      this.cabGlass.opacity = 0.61;
      this.cabGlass.onBeforeCompile = baseGlass.onBeforeCompile;
      this.materials.push(this.cabGlass);
    }
  }

  build(carIndex: number, front: boolean, rear: boolean, mats: CarMaterials): readonly [THREE.Group, THREE.Group, THREE.Group] {
    const buildLevel = (lod: PassengerLod) => {
      const a = new CarAssembly();
      this.buildShell(a, front, rear, mats, lod);
      this.buildInterior(a, carIndex, front, rear, lod);
      this.buildEquipment(a, mats, lod);
      if (front || rear) this.buildCab(a, mats, front, lod);
      const group = a.finish(`${this.modelName}_Car${carIndex}_LOD${lod}`, new Set([mats.steel, mats.roof]),
        g => this.geometries.push(g), lod === 0 ? new Map() : this.interactiveAliases);
      group.visible = lod === 1;
      return group;
    };
    return [buildLevel(0), buildLevel(1), buildLevel(2)];
  }

  private material(color: string, metalness: number, roughness: number, emissive = '#000000', emissiveIntensity = 0): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({ color, metalness, roughness, emissive, emissiveIntensity });
    this.materials.push(material);
    return material;
  }

  private roofY(across: number): number {
    if (!this.commuter) return roofHeight(across);
    const distance = Math.abs(across);
    return distance <= 0.74
      ? THREE.MathUtils.lerp(0.809, 0.784, distance / 0.74)
      : THREE.MathUtils.lerp(0.784, 0.605, (distance - 0.74) / 0.26);
  }

  private buildShell(a: CarAssembly, front: boolean, rear: boolean, mats: CarMaterials, lod: PassengerLod): void {
    const near = rear ? -CAB_JOIN : -END;
    const far = front ? CAB_JOIN : END;
    const resolution = lod === 0 ? 20 : lod === 1 ? 12 : 8;
    const stripeStart = SILL_TOP - this.stripeHeight;
    a.mesh(surface(resolution, 1, (u, v) => {
      const angle = (u - 0.5) * Math.PI;
      const across = Math.sin(angle);
      return new THREE.Vector3(HALF_WIDTH * across, this.roofY(across),
        THREE.MathUtils.lerp(rear ? -CAB_ROOF_JOIN : near, front ? CAB_ROOF_JOIN : far, v));
    }, true), mats.roof);

    for (const side of SIDES) {
      for (const [index, span] of PANEL_SIDES.entries()) {
        const start = Math.max(near, span[0]);
        const end = Math.min(far, span[1]);
        const width = end - start;
        const center = (start + end) * 0.5;
        const [window, fullWidth] = WINDOWS[index];
        const clearWidth = Math.min(fullWidth, width - 0.026);
        const glassCenter = THREE.MathUtils.clamp(window, start + clearWidth / 2 + 0.010, end - clearWidth / 2 - 0.010);
        const lower = (bottom: number, top: number, steps: number) =>
          surface(1, steps, (u, v) => {
            const y = THREE.MathUtils.lerp(bottom, top, v);
            return new THREE.Vector3(side * sideWidth(y), y, THREE.MathUtils.lerp(start, end, u));
          }, side > 0);
        a.mesh(lower(0.194, stripeStart, lod === 0 ? 6 : 3), mats.steel);
        a.mesh(lower(stripeStart, SILL_TOP, 2), this.waist);
        a.mesh(lower(SILL_TOP, 0.427, 1), mats.steel);

        const wall = new THREE.Shape();
        wall.moveTo(-width / 2, -0.095);
        wall.lineTo(width / 2, -0.095);
        wall.lineTo(width / 2, 0.097);
        wall.lineTo(-width / 2, 0.097);
        wall.closePath();
        const hole = new THREE.Path();
        roundedRect(hole, (center - glassCenter) * side, 0, clearWidth, WINDOW_HEIGHT, 0.023);
        wall.holes.push(hole);
        const panel = a.mesh(new THREE.ShapeGeometry(wall, lod === 0 ? 5 : 3), this.windowBelt ?? mats.steel,
          side * (HALF_WIDTH - 0.001), WINDOW_Y + 0.003, center);
        panel.rotation.y = side * Math.PI / 2;
        const seal = new THREE.Shape();
        roundedRect(seal, 0, 0, clearWidth + 0.004, WINDOW_HEIGHT + 0.005, 0.023);
        const opening = new THREE.Path();
        roundedRect(opening, 0, 0, clearWidth - 0.014, WINDOW_HEIGHT - 0.014, 0.019);
        seal.holes.push(opening);
        const rim = a.mesh(new THREE.ShapeGeometry(seal, 4), this.rubber, side * HALF_WIDTH, WINDOW_Y + 0.003, glassCenter);
        rim.rotation.y = side * Math.PI / 2;
        const face = new THREE.Shape();
        roundedRect(face, 0, 0, clearWidth - 0.009, WINDOW_HEIGHT - 0.009, 0.019);
        const pane = a.mesh(new THREE.ShapeGeometry(face, 4), lod === 2 ? this.windowGlow : this.glass,
          side * (HALF_WIDTH - 0.011), WINDOW_Y + 0.003, glassCenter);
        pane.rotation.y = side * Math.PI / 2;

        if (lod === 0 && !this.express && !this.commuter) {
          for (const y of [0.241, 0.258, 0.276, 0.292, 0.309]) {
            a.box(mats.steel, side * sideWidth(y), y, center, 0.006, 0.005, width - 0.025, 0.002);
          }
          a.box(this.champagne, side * (HALF_WIDTH - 0.001), 0.422, center, 0.005, 0.006, width - 0.012);
        }
      }

      for (const bay of PASSENGER_DOOR_BAYS) {
        // Fit the jambs outside the sliding leaves and boarding coordinates.
        for (const z of [bay - 0.118, bay + 0.118]) {
          a.box(this.rubber, side * (HALF_WIDTH - 0.007), 0.421, z, 0.012, 0.382, 0.012, 0.003);
        }
        a.box(this.champagne, side * (HALF_WIDTH - 0.008), PASSENGER_DOOR_SILL_Y - 0.005, bay,
          0.026, 0.010, 0.221, 0.003);
      }
      if (lod !== 2) {
        const plate = a.mesh(new THREE.PlaneGeometry(this.express ? 0.159 : 0.114, 0.021), mats.identification,
          side * (HALF_WIDTH + 0.003), 0.407, -0.644);
        plate.rotation.y = side * Math.PI / 2;
      }
    }

    for (const sign of SIDES) {
      if ((sign === 1 && front) || (sign === -1 && rear)) continue;
      a.box(this.rubber, 0, 0.417, sign * (END - 0.005), 0.51, 0.43, 0.022, 0.010);
      a.mesh(surface(resolution, 1, (u, v) => {
        const across = Math.sin((u - 0.5) * Math.PI);
        return new THREE.Vector3(HALF_WIDTH * across, THREE.MathUtils.lerp(0.606, this.roofY(across), v),
          sign * (END - 0.001));
      }, sign < 0), mats.roof);
      a.box(this.mechanical, 0, 0.17, sign * (END + 0.006), 0.098, 0.053, 0.065, 0.007);
    }
  }

  private buildCab(a: CarAssembly, mats: CarMaterials, lead: boolean, lod: PassengerLod): void {
    const sign = lead ? 1 : -1;
    const curvature = lod === 0 ? 20 : lod === 1 ? 12 : 8;
    const shoulder = (u: number) => Math.max(0, (Math.abs(u) - 0.60) / 0.40);
    const visorLine = (u: number) => this.commuter ? 0.713 - 0.074 * shoulder(u)
      : this.express ? 0.687 - 0.073 * u ** 4 : 0.671 - 0.057 * u ** 4;
    const point = (u: number, y: number, offset = 0) => {
      if (this.commuter) {
        const rake = THREE.MathUtils.clamp((y - 0.433) / 0.28, 0, 1);
        const chin = 1 - THREE.MathUtils.smoothstep(y, 0.193, 0.348);
        const center = 0.976 - 0.128 * rake - 0.078 * chin;
        const corner = 0.839 - 0.010 * chin;
        return new THREE.Vector3(sign * u * sideWidth(y), y,
          sign * (THREE.MathUtils.lerp(center, corner, shoulder(u)) + offset));
      }
      if (this.express) {
        const rake = THREE.MathUtils.smoothstep(y, 0.406, 0.704);
        const chin = 1 - THREE.MathUtils.smoothstep(y, 0.193, 0.346);
        const center = 0.973 - 0.170 * rake - 0.068 * chin;
        const shoulder = 0.818 - 0.071 * rake - 0.043 * chin;
        return new THREE.Vector3(sign * u * sideWidth(y), y,
          sign * (THREE.MathUtils.lerp(center, shoulder, Math.abs(u) ** 2.35) + offset));
      }
      const rake = 0.135 * THREE.MathUtils.smoothstep(y, 0.41, 0.816);
      return new THREE.Vector3(sign * u * sideWidth(y), y,
        sign * (0.964 - 0.090 * u * u - rake + offset));
    };
    const band = (material: THREE.Material, left: number, right: number,
      bottom: number | ((u: number) => number), top: number | ((u: number) => number),
      offset = 0, rows = 3) => {
      // Give the visor, lights and body the same crease at each facet boundary.
      const splits = this.commuter ? [-0.60, 0.60].filter(u => left < u && u < right) : [];
      const edges = [left, ...splits, right];
      for (let index = 1; index < edges.length; index++) {
        const from = edges[index - 1];
        const to = edges[index];
        const segments = Math.max(1, Math.ceil(curvature * (to - from) * 0.5));
        a.mesh(surface(segments, rows, (u, v) => {
          const across = THREE.MathUtils.lerp(from, to, u);
          const y0 = typeof bottom === 'number' ? bottom : bottom(across);
          const y1 = typeof top === 'number' ? top : top(across);
          return point(across, THREE.MathUtils.lerp(y0, y1, v), offset);
        }), material);
      }
    };
    const stripeStart = SILL_TOP - this.stripeHeight;
    const mask = this.windowBelt ?? this.graphite;
    const glassTop = (u: number) => visorLine(u) - (this.commuter ? 0.055 : this.express ? 0.041 : 0.034);
    band(mats.steel, -1, 1, 0.193, stripeStart, 0, 5);
    band(this.waist, -1, 1, stripeStart, SILL_TOP, 0, 3);
    band(mats.steel, -1, 1, SILL_TOP, 0.411, 0, 2);
    band(mask, -1, 1, 0.411, 0.434, 0, 2);
    band(mask, -1, 1, glassTop, visorLine, 0, 3);
    band(mask, -1, -0.9, 0.434, glassTop, 0.001, 3);
    band(mask, 0.9, 1, 0.434, glassTop, 0.001, 3);
    const glazing = lod === 2 ? (this.commuter ? mask : this.windowGlow) : this.cabGlass;
    band(glazing, -0.906, 0.906, 0.431, u => glassTop(u) + 0.002, -0.003, 5);
    // Fine upright glazing posts follow the curved wrap.
    if (this.express) {
      band(this.graphite, -0.023, 0.023, 0.429, glassTop, 0.002, 5);
    } else if (!this.commuter) {
      for (const x of [-0.49, 0.49]) band(this.graphite, x - 0.023, x + 0.023, 0.429, 0.636, 0.002, 3);
    }
    // Loft from the visor into the same crown and the same subdivisions as the carriage roof.
    a.mesh(surface(curvature, lod === 0 ? 8 : 4, (u, v) => {
      const across = Math.sin((u - 0.5) * Math.PI);
      const lip = point(across, visorLine(across));
      const crown = new THREE.Vector3(sign * across * HALF_WIDTH, this.roofY(across), sign * CAB_ROOF_JOIN);
      const result = lip.clone().lerp(crown, v);
      if (!this.commuter) result.y = THREE.MathUtils.lerp(lip.y, crown.y, Math.sin(v * Math.PI / 2));
      return result;
    }), this.commuter ? mats.steel : mats.roof);

    for (const side of SIDES) {
      // Metal return closes the curve into the side panels behind the cab.
      const returnBand = (material: THREE.Material, bottom: number, top: number) => {
        a.mesh(surface(1, 3, (u, v) => {
          const y = THREE.MathUtils.lerp(bottom, top, v);
          return point(side, y).lerp(new THREE.Vector3(sign * side * sideWidth(y), y, sign * CAB_JOIN), u);
        }, side < 0), material);
      };
      returnBand(mats.steel, 0.194, stripeStart);
      returnBand(this.waist, stripeStart, SILL_TOP);
      returnBand(mats.steel, SILL_TOP, 0.411);
      returnBand(mask, 0.411, this.commuter ? 0.612 : visorLine(side));
      if (this.commuter) {
        a.mesh(surface(1, 1, (u, v) => {
          const y = THREE.MathUtils.lerp(0.612, THREE.MathUtils.lerp(visorLine(side), 0.612, u), v);
          return point(side, y).lerp(new THREE.Vector3(sign * side * HALF_WIDTH, y, sign * CAB_JOIN), u);
        }, side < 0), mask);
      }
    }

    if (this.commuter) {
      band(mats.display, -0.47, 0.47, 0.668, 0.697, 0.004, 2);
      if (mats.headlights) {
        band(mats.headlights, -0.94, 0.94, 0.414, 0.422, 0.008, 2);
      }
      if (mats.markers) {
        band(mats.markers, -0.92, -0.61, 0.415, 0.422, 0.008, 2);
        band(mats.markers, 0.61, 0.92, 0.415, 0.422, 0.008, 2);
      }
      band(this.mechanical, -0.76, 0.76, 0.196, 0.253, 0.004);
      band(this.graphite, -0.27, 0.27, 0.223, 0.267, 0.006);
      a.box(this.hardware, 0, 0.165, sign * 0.947, 0.104, 0.043, 0.108, 0.009);
      if (lod === 0) {
        a.bar(this.rubber, point(-0.20, 0.438, 0.008), point(0.43, 0.503, 0.010), 0.0035);
      }
      return;
    }

    if (this.express) {
      band(this.graphite, -0.49, 0.49, 0.643, 0.674, 0.005, 3);
      band(mats.display, -0.45, 0.45, 0.648, 0.669, 0.007, 3);
      for (const side of SIDES) {
        const [left, right] = side < 0 ? [-0.87, -0.34] : [0.34, 0.87];
        band(this.graphite, left - 0.02, right + 0.02, 0.404, 0.429, 0.005, 2);
        if (mats.headlights) band(mats.headlights, left, right, 0.415, 0.422, 0.009, 2);
        if (mats.markers) band(mats.markers, left + 0.05, right - 0.05, 0.407, 0.412, 0.009, 2);
        if (lod === 0) {
          a.bar(this.rubber, point(side * 0.16, 0.442, 0.008), point(side * 0.54, 0.545, 0.010), 0.0039);
          a.bar(this.rubber, point(side * 0.54, 0.545, 0.010), point(side * 0.62, 0.489, 0.010), 0.0028);
        }
      }
      band(this.mechanical, -0.75, 0.75, 0.195, 0.253, 0.003, 3);
      band(this.graphite, -0.27, 0.27, 0.222, 0.271, 0.005, 2);
      a.box(this.mechanical, 0, 0.162, sign * 0.919, 0.166, 0.052, 0.131, 0.014);
      a.box(this.hardware, 0, 0.160, sign * 0.994, 0.082, 0.031, 0.043, 0.006);
      return;
    }

    const plaque = a.box(this.graphite, 0, 0.645, sign * 0.888, 0.212, 0.036, 0.028, 0.007);
    plaque.rotation.x = sign * -0.24;
    const text = a.mesh(new THREE.PlaneGeometry(0.188, 0.025), mats.display, 0, 0.645, sign * 0.904);
    text.rotation.set(sign * -0.24, lead ? 0 : Math.PI, 0, 'YXZ');

    for (const side of SIDES) {
      const lampCenter = point(side * 0.72, 0.315, 0.001);
      const pod = a.box(this.graphite, lampCenter.x, lampCenter.y, lampCenter.z,
        0.115, 0.053, 0.019, 0.010);
      pod.rotation.y = (lead ? 0 : Math.PI) + side * 0.34;
      for (const delta of [-0.068, 0.068]) {
        const lensOrigin = point(side * 0.72 + delta, 0.316, 0.011);
        const ring = a.mesh(new THREE.TorusGeometry(0.018, 0.003, 5, 12), this.champagne, ...lensOrigin);
        ring.rotation.y = pod.rotation.y;
        if (mats.headlights) {
          a.mesh(new THREE.SphereGeometry(0.0156, 10, 6).scale(1, 1, 0.33), mats.headlights, ...lensOrigin);
        }
      }
      const marker = point(side * 0.61, 0.257, 0.008);
      a.mesh(new THREE.SphereGeometry(0.014, 9, 5).scale(1, 1, 0.38), this.graphite, ...marker);
      if (mats.markers) {
        marker.z += sign * 0.006;
        a.mesh(new THREE.SphereGeometry(0.009, 9, 5).scale(1, 1, 0.42), mats.markers, ...marker);
      }
      if (lod === 0) {
        const base = point(side * 0.23, 0.441, 0.006);
        const tip = point(side * 0.50, 0.585, 0.008);
        a.bar(this.rubber, base, tip, 0.0044);
        a.bar(this.rubber, tip, point(side * 0.59, 0.505, 0.008), 0.0032);
      }
    }

    a.box(this.mechanical, 0, 0.205, sign * 0.939, 0.478, 0.044, 0.065, 0.012);
    a.box(this.hardware, 0, 0.161, sign * 1.004, 0.135, 0.057, 0.103, 0.009);
    a.box(this.graphite, 0, 0.162, sign * 1.059, 0.076, 0.035, 0.031, 0.005);
    if (lod === 0) {
      for (const side of SIDES) {
        a.bar(this.champagne, new THREE.Vector3(side * 0.098, 0.194, sign * 0.943),
          new THREE.Vector3(side * 0.054, 0.151, sign * 1.04), 0.008, 7);
        for (const x of [0.045, 0.086]) {
          a.mesh(new THREE.SphereGeometry(0.008, 5, 4), this.champagne, side * x, 0.174, sign * 1.038);
        }
      }
    }
  }

  private buildInterior(a: CarAssembly, index: number, front: boolean, rear: boolean, lod: PassengerLod): void {
    if (lod === 2) return;
    a.box(this.lining, 0, FLOOR_Y - 0.009, 0, 0.49, 0.018, 1.71);
    a.box(this.mechanical, 0, FLOOR_Y + 0.001, 0, 0.151, 0.007, 1.55);
    const ceilingStart = (this.express || this.commuter) && rear ? -0.719 : -0.84;
    const ceilingEnd = (this.express || this.commuter) && front ? 0.719 : 0.84;
    const center = (ceilingStart + ceilingEnd) / 2;
    const length = ceilingEnd - ceilingStart;
    a.box(this.lining, 0, 0.599, center, 0.46, 0.014, length);
    // Built-in light strips and bright reveals give the cabin a warm wash.
    for (const side of SIDES) {
      a.box(this.light, side * 0.196, 0.583, center, 0.036, 0.010, length - 0.070, 0.003);
      for (const [start, end] of [[-0.84, -0.455], [-0.225, 0.225], [0.455, 0.84]]) {
        a.box(this.lining, side * 0.249, 0.367, (start + end) * 0.5, 0.012, 0.151, end - start);
      }
      if (lod === 0) {
        a.bar(this.champagne, new THREE.Vector3(side * 0.112, 0.556, -0.72),
          new THREE.Vector3(side * 0.112, 0.556, 0.72), 0.006);
      }
      for (const [seatIndex, z] of [-0.678, -0.128, 0.124, 0.665].entries()) {
        if ((front && z > 0.56) || (rear && z < -0.56)) continue;
        a.box(this.upholstery, side * 0.173, 0.358, z, 0.133, 0.022, 0.190, lod === 0 ? 0.008 : 0);
        a.box(this.upholstery, side * 0.231, 0.404, z, 0.025, 0.090, 0.187, lod === 0 ? 0.009 : 0);
        a.box(this.hardware, side * 0.182, 0.321, z, 0.022, 0.040, 0.026);
        if (lod === 0 && (index + seatIndex + (side > 0 ? 1 : 0)) % 4 !== 2) {
          const variant = (index + seatIndex * 2 + (side > 0 ? 1 : 0)) % 4;
          const mesh = a.mesh(this.seatedFigure(variant).clone(), this.people, side * 0.174, FLOOR_Y, z);
          mesh.rotation.y = -side * Math.PI / 2;
        }
      }
      if (lod === 0) {
        for (const z of [-0.51, -0.16, 0.16, 0.51]) {
          a.bar(this.champagne, new THREE.Vector3(side * 0.101, 0.542, z),
            new THREE.Vector3(side * 0.101, 0.556, z), 0.0036);
          const strap = a.mesh(new THREE.TorusGeometry(0.012, 0.003, 4, 8), this.lining, side * 0.101, 0.532, z);
          strap.rotation.y = Math.PI / 2;
        }
      }
    }
    for (const z of [-0.477, 0.477]) {
      a.bar(this.champagne, new THREE.Vector3(0.089, FLOOR_Y, z), new THREE.Vector3(0.089, 0.592, z), 0.006);
      a.box(this.lining, 0, 0.566, z, 0.205, 0.045, 0.017, 0.003);
      a.box(this.gauges, 0, 0.563, z + 0.011, 0.133, 0.014, 0.004);
    }
    if (front || rear) {
      const sign = front ? 1 : -1;
      a.box(this.commuter ? this.graphite : this.lining, 0, 0.432, sign * 0.573, 0.420, 0.286, 0.027, 0.006);
      a.box(this.upholstery, sign * 0.097, 0.358, sign * 0.706, 0.129, 0.022, 0.127, 0.009);
      a.box(this.upholstery, sign * 0.097, 0.403, sign * 0.657, 0.119, 0.094, 0.022, 0.008);
      const consoleZ = this.commuter ? 0.827 : 0.863;
      a.box(this.graphite, 0, 0.427, sign * consoleZ, 0.428, 0.057, 0.111, 0.012);
      a.box(this.gauges, sign * 0.112, 0.458, sign * (consoleZ - 0.004), 0.091, 0.007, 0.040, 0.002);
      if (lod === 0) {
        a.bar(this.hardware, new THREE.Vector3(sign * 0.037, 0.451, sign * 0.857),
          new THREE.Vector3(sign * 0.031, 0.478, sign * 0.823), 0.0047);
        if (front) a.mesh(this.seatedFigure(4).clone(), this.people, 0.097, FLOOR_Y, 0.717);
      }
    }
  }

  private seatedFigure(variant: number): THREE.BufferGeometry {
    const key = String(variant);
    const existing = this.occupants.get(key);
    if (existing) return existing;
    const archetypes: CharacterArchetype[] = ['seated_passenger', 'woman_long_coat', 'phone_commuter', 'business_commuter', 'station_supervisor'];
    const factory = new CharacterFactory();
    const rig = factory.createArchetypeCharacter(archetypes[variant], new SeededRandom(113 + variant * 37), {
      prop: variant === 2 ? 'phone' : 'none',
    });
    if (variant !== 4) factory.setHeroLod(rig, 1);
    applyHeroAnimation(rig, {
      elapsedTime: 1.2 + variant, activity: variant === 2 ? 'seated_cafe' : 'seated_bench',
      walkPhase: 0, phaseOffset: variant * 0.7, speedRatio: 0,
      lookTargetYaw: variant === 4 ? -0.11 : 0.44 - variant * 0.24, switchReaction: 0,
    });
    rig.root.scale.setScalar(variant === 4 ? 0.77 : 0.74);
    rig.root.updateMatrixWorld(true);
    const parts: THREE.BufferGeometry[] = [];
    (rig.currentLod === 0 ? rig.lod0Group : rig.lod1Group).traverse(obj => {
      if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
      const part = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
      for (const name of Object.keys(part.attributes)) {
        if (!['position', 'normal', 'uv', 'color'].includes(name)) part.deleteAttribute(name);
      }
      part.applyMatrix4(obj.matrixWorld);
      parts.push(part);
    });
    const figure = mergeGeometries(parts)!;
    for (const part of parts) part.dispose();
    factory.dispose();
    this.geometries.push(figure);
    this.occupants.set(key, figure);
    return figure;
  }

  private buildEquipment(a: CarAssembly, mats: CarMaterials, lod: PassengerLod): void {
    a.box(this.mechanical, 0, 0.174, 0, 0.46, 0.057, 1.735);
    for (const z of [-0.46, 0.46]) {
      a.box(mats.roof, 0, 0.804, z, 0.278, 0.040, 0.321, lod === 0 ? 0.016 : 0.009);
      if (lod === 2) continue;
      a.mesh(new THREE.CylinderGeometry(0.076, 0.073, 0.004, 16), this.graphite, 0, 0.825, z);
      const ring = a.mesh(new THREE.TorusGeometry(0.078, 0.003, 5, 16), this.hardware, 0, 0.830, z);
      ring.rotation.x = -Math.PI / 2;
      for (const side of SIDES) {
        a.box(this.graphite, side * 0.117, 0.827, z, 0.038, 0.015, 0.239, 0.004);
        if (lod === 0) {
          for (let i = -5; i <= 5; i++) {
            a.box(this.hardware, side * 0.118, 0.835, z + i * 0.0185, 0.035, 0.005, 0.007);
          }
          for (const dz of [-0.128, 0.128]) {
            a.mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.005, 5), this.champagne, side * 0.090, 0.837, z + dz);
          }
        }
      }
    }
    if (lod === 2) return;
    a.box(mats.roof, 0, 0.814, 0, 0.199, 0.018, 0.206, 0.008);
    for (const side of SIDES) {
      a.box(this.mechanical, side * 0.176, 0.142, 0, 0.113, 0.087, 0.435, 0.009);
      if (lod === 0) {
        a.box(this.hardware, side * 0.232, 0.144, 0.045, 0.016, 0.068, 0.214, 0.005);
        for (let i = 0; i < 6; i++) {
          a.box(this.graphite, side * 0.241, 0.135 + i * 0.008, 0.050, 0.006, 0.0038, 0.124);
        }
        a.bar(this.champagne, new THREE.Vector3(side * 0.183, 0.797, -0.62),
          new THREE.Vector3(side * 0.183, 0.797, 0.62), 0.004);
        a.bar(this.hardware, new THREE.Vector3(side * 0.224, 0.121, -0.30),
          new THREE.Vector3(side * 0.224, 0.121, 0.30), 0.008);
        a.box(this.hardware, side * 0.236, 0.153, -0.17, 0.016, 0.054, 0.082, 0.005);
      }
    }
  }

  /** Both door leaves share one articulated instance batch. */
  createDoorDetails(carCount: number): THREE.InstancedMesh {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geometry: THREE.BufferGeometry, x: number, y: number, z: number, color: string | THREE.Color) => {
      const part = normalizeGeometryForMerge(geometry, new THREE.Matrix4().makeTranslation(x, y, z));
      const tint = new THREE.Color(color);
      const colors = new Float32Array(part.getAttribute('position').count * 3);
      for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i);
      part.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      parts.push(part);
      geometry.dispose();
    };
    const doorPaint = this.commuter ? '#c5d5d5' : '#c6c3ba';
    const doorFrame = this.windowBelt?.color;
    for (const side of SIDES) {
      for (const bay of PASSENGER_DOOR_BAYS) {
        const x = side * (HALF_WIDTH + 0.007);
        const bank = side * (HALF_WIDTH - 0.003);
        add(new RoundedBoxGeometry(0.018, 0.204, 0.105, 1, 0.004), bank, 0.324, bay, doorPaint);
        add(new RoundedBoxGeometry(0.018, 0.037, 0.105, 1, 0.004), bank, 0.599, bay, doorFrame ?? '#bcbab1');
        for (const end of SIDES) {
          add(new RoundedBoxGeometry(0.017, 0.183, 0.015, 1, 0.003), bank, 0.505, bay + end * 0.044, doorFrame ?? doorPaint);
          add(new THREE.BoxGeometry(0.010, 0.156, 0.008), x - side * 0.006, 0.506, bay + end * 0.037, '#181a1b');
        }
        add(new THREE.BoxGeometry(0.0019, this.stripeHeight, 0.104), x, SILL_TOP - this.stripeHeight / 2, bay,
          this.waist.color);
        add(new RoundedBoxGeometry(0.006, 0.029, 0.009, 1, 0.002), x, 0.442, bay + 0.033,
          this.commuter ? '#83979b' : '#b5a38b');
        add(new THREE.SphereGeometry(0.005, 6, 4), x, 0.576, bay + 0.036, '#80b480');
      }
    }
    const geometry = mergeGeometries(parts)!;
    for (const part of parts) part.dispose();
    this.geometries.push(geometry);
    const material = this.material('#ffffff', 0.70, 0.39);
    material.vertexColors = true;
    const details = new THREE.InstancedMesh(geometry, material, carCount * 2);
    details.name = `${this.modelName}AnimatedDoors`;
    details.frustumCulled = false;
    return details;
  }

  createBogieDetails(count: number): THREE.InstancedMesh {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geometry: THREE.BufferGeometry, x: number, y: number, z: number) => {
      parts.push(normalizeGeometryForMerge(geometry, new THREE.Matrix4().makeTranslation(x, y, z)));
      geometry.dispose();
    };
    const axle = WORLD_SCALE.RAIL_TOP_HEIGHT + 0.052;
    for (const side of SIDES) {
      for (const z of [-0.112, 0.112]) {
        add(new RoundedBoxGeometry(0.020, 0.060, 0.073, 1, 0.005), side * 0.237, axle + 0.009, z);
        for (let i = 0; i < 5; i++) {
          add(new THREE.TorusGeometry(0.018, 0.0038, 4, 9).rotateX(Math.PI / 2),
            side * 0.231, axle + 0.037 + i * 0.008, z);
        }
        add(new THREE.CylinderGeometry(0.018, 0.017, 0.010, 8).rotateZ(Math.PI / 2),
          side * 0.252, axle, z);
      }
      add(new RoundedBoxGeometry(0.025, 0.026, 0.14, 1, 0.005), side * 0.233, axle - 0.023, 0);
    }
    add(new RoundedBoxGeometry(0.110, 0.055, 0.098, 1, 0.010), 0.044, axle + 0.003, 0.035);
    const geometry = mergeGeometries(parts)!;
    for (const part of parts) part.dispose();
    this.geometries.push(geometry);
    const details = new THREE.InstancedMesh(geometry, this.hardware, count);
    details.name = `${this.modelName}ArticulatedBogieDetail`;
    details.frustumCulled = false;
    return details;
  }

  setHighlight(hovered: boolean, selected: boolean): void {
    this.champagne.emissive.set(selected ? '#ffca66' : '#e8b35a');
    this.champagne.emissiveIntensity = selected ? 0.38 : hovered ? 0.17 : 0;
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.occupants.clear();
  }
}
