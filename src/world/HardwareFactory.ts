import * as THREE from 'three';
import { LANDMARKS } from '@/core/WorldLayout';
import type { PickableTarget, ScenarioConfig } from '@/types/contracts';
import { mergeStaticGroupMeshes, type MaterialLibrary } from '@/materials/MaterialLibrary';
import {
  createEnvironmentalMaterials,
  type EnvironmentalMaterialSet,
} from '@/materials/EnvironmentalMaterials';
import { createMlccCapacitorGeometries } from '@/world/ElectronicComponents';

interface AnimatedFan {
  readonly rotor: THREE.Group;
  readonly axis: 'y' | 'z';
  readonly baseRadPerSec: number;
}

/**
 * Generates a subtle transparent laser-etched marking texture for the CPU IHS.
 * Safe in headless/Node environments (returns null when `document` is absent).
 */
function createIhsLaserEtchingTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const w = 512;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, w, h);

  // Subtle etched border hairline
  ctx.strokeStyle = 'rgba(28, 32, 38, 0.35)';
  ctx.lineWidth = 4;
  ctx.strokeRect(36, 36, w - 72, h - 72);

  // Pin-1 corner chevron
  ctx.fillStyle = 'rgba(182, 138, 58, 0.78)';
  ctx.beginPath();
  ctx.moveTo(46, h - 46);
  ctx.lineTo(94, h - 46);
  ctx.lineTo(46, h - 94);
  ctx.closePath();
  ctx.fill();

  // Laser-etched CPU family & clock typography
  ctx.fillStyle = 'rgba(26, 30, 36, 0.62)';
  ctx.textAlign = 'center';
  ctx.font = 'bold 34px monospace';
  ctx.fillText('SILICON CORE', w / 2, 162);

  ctx.font = 'bold 42px monospace';
  ctx.fillText('SX-9900X', w / 2, 224);

  ctx.fillStyle = 'rgba(38, 44, 52, 0.52)';
  ctx.font = '24px monospace';
  ctx.fillText('4.20 GHZ  16C / 32T', w / 2, 286);
  ctx.fillText('SOCKET LGA-1700', w / 2, 326);

  // Micro data-matrix fiducial square
  const mx = w - 122;
  const my = h - 122;
  const cell = 7;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (r === 0 || c === 0 || (r * 7 + c * 13) % 3 === 0) {
        ctx.fillStyle = 'rgba(30, 34, 40, 0.45)';
        ctx.fillRect(mx + c * cell, my + r * cell, cell - 1, cell - 1);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Monumental internal PC hardware landmarks matching references/ref-c-interior.jpg:
 * - CPU Monument Socket with scalloped metallic retention bracket, corner torque plates,
 *   LGA substrate SMD decoupling ring, chamfered load lever, and laser-etched IHS
 * - 4 Golden RAM Skyscrapers with rear PCB gold finger teeth, fine louver fins,
 *   upper cross-tie bracket, and balanced bronze/gunmetal anodized contrast
 * - Rear Exhaust Fan (with concentric wire finger-guard) + 2 Top Ceiling Fans with
 *   shroud rivet bolts and hub cap bolts
 * - 4 Gleaming Curved Copper Heat Pipes + Dense VRM Fin Array + 24-Pin Braided Cables
 * - Chamfered Industrial Stone & Brushed-Steel East Microchip Tunnel Portal with
 *   voussoir arch ribs, ribbed inner liner, inspection door/ladder, and louvered vents
 */
export class HardwareFactory {
  readonly group = new THREE.Group();

  private readonly materials: MaterialLibrary;
  private readonly envMaterials: EnvironmentalMaterialSet;
  private readonly ownsEnvMaterials: boolean;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly pickables: PickableTarget[] = [];

  private readonly animatedFans: AnimatedFan[] = [];
  private readonly ramStripMaterials: THREE.MeshStandardMaterial[] = [];
  private tunnelRingMat: THREE.MeshStandardMaterial | null = null;

  constructor(materials: MaterialLibrary, envMaterials?: EnvironmentalMaterialSet) {
    this.materials = materials;
    if (envMaterials) {
      this.envMaterials = envMaterials;
      this.ownsEnvMaterials = false;
    } else {
      this.envMaterials = createEnvironmentalMaterials(materials);
      this.ownsEnvMaterials = true;
    }

    this.group.name = 'HardwareMonuments';

    this.buildCpuMonumentSocket();
    this.buildGoldenRamSkyscrapers();
    this.buildCoolingFans();
    this.buildCopperHeatPipes();
    this.buildVrmHeatsink();
    this.buildBraidedPowerCables();
    this.buildEastTunnelPortal();
  }

  getPickables(): readonly PickableTarget[] {
    return this.pickables;
  }

  update(dt: number, elapsedTime: number, scenario: ScenarioConfig): void {
    const rpmScale = scenario.fanRpmMultiplier;
    for (const fan of this.animatedFans) {
      const delta = fan.baseRadPerSec * rpmScale * dt;
      if (fan.axis === 'z') {
        fan.rotor.rotation.z -= delta;
      } else {
        fan.rotor.rotation.y += delta;
      }
    }

    const heatPulse = 1.0 + Math.sin(elapsedTime * 2.2) * 0.06 * scenario.cpuHeatIntensity;
    this.materials.cpuEdgeGlow.emissiveIntensity =
      (0.95 + scenario.cpuHeatIntensity * 1.15) * heatPulse * scenario.interiorLightMultiplier;

    this.ramStripMaterials.forEach((mat, idx) => {
      const wave =
        0.5 +
        0.5 * Math.sin(elapsedTime * 1.9 * scenario.ramPulseSpeed - idx * 0.85);
      mat.emissiveIntensity = (0.78 + wave * 0.30) * scenario.interiorLightMultiplier;
    });

    this.materials.fanRimGlow.emissiveIntensity =
      (0.95 + scenario.cpuHeatIntensity * 0.38) * scenario.interiorLightMultiplier;
    if (this.tunnelRingMat) {
      this.tunnelRingMat.emissiveIntensity = 0.85 * scenario.interiorLightMultiplier;
    }
  }

  private trackGeom<T extends THREE.BufferGeometry>(geom: T): T {
    this.ownedGeometries.push(geom);
    return geom;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  private buildCpuMonumentSocket(): void {
    const cfg = LANDMARKS.cpuSocket;
    const [cx, cy, cz] = cfg.center;
    const s = cfg.size; // 3.4

    const cpuGroup = new THREE.Group();
    cpuGroup.name = 'CpuMonumentSocket';
    cpuGroup.position.set(cx, cy, cz);

    // 1. Dark recessed LGA socket backplate mounted against backplane
    const baseGeom = this.trackGeom(new THREE.BoxGeometry(s * 1.14, s * 1.14, 0.34));
    const base = new THREE.Mesh(baseGeom, this.envMaterials.darkIronCast);
    base.position.z = -0.35;
    cpuGroup.add(base);

    // 2. Layered scalloped metallic retention bracket
    const h = s * 0.54;
    const ear = 0.42;
    const bracketShape = new THREE.Shape();
    bracketShape.moveTo(-h - ear, -h);
    bracketShape.lineTo(-h + 0.35, -h - ear * 0.55);
    bracketShape.lineTo(h - 0.35, -h - ear * 0.55);
    bracketShape.lineTo(h + ear, -h);
    bracketShape.lineTo(h + ear * 0.6, -h + 0.42);
    bracketShape.lineTo(h + ear * 0.6, h - 0.42);
    bracketShape.lineTo(h + ear, h);
    bracketShape.lineTo(h - 0.35, h + ear * 0.55);
    bracketShape.lineTo(-h + 0.35, h + ear * 0.55);
    bracketShape.lineTo(-h - ear, h);
    bracketShape.lineTo(-h - ear * 0.6, h - 0.42);
    bracketShape.lineTo(-h - ear * 0.6, -h + 0.42);
    bracketShape.closePath();

    const ih = s * 0.42;
    const ch = 0.22;
    const hole = new THREE.Path();
    hole.moveTo(-ih + ch, -ih);
    hole.lineTo(ih - ch, -ih);
    hole.lineTo(ih, -ih + ch);
    hole.lineTo(ih, ih - ch);
    hole.lineTo(ih - ch, ih);
    hole.lineTo(-ih + ch, ih);
    hole.lineTo(-ih, ih - ch);
    hole.lineTo(-ih, -ih + ch);
    hole.closePath();
    bracketShape.holes.push(hole);

    const bracketGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(bracketShape, {
        depth: 0.34,
        bevelEnabled: true,
        bevelThickness: 0.06,
        bevelSize: 0.06,
        bevelSegments: 3,
      })
    );
    const bracket = new THREE.Mesh(bracketGeom, this.materials.chamferTrimMetal);
    bracket.position.z = -0.18;
    bracket.castShadow = true;
    bracket.receiveShadow = true;
    cpuGroup.add(bracket);

    // 3. Recessed warm amber edge-glow frame encircling the IHS
    const glowOuter = new THREE.Shape();
    const go = ih + 0.03;
    glowOuter.moveTo(-go + ch, -go);
    glowOuter.lineTo(go - ch, -go);
    glowOuter.lineTo(go, -go + ch);
    glowOuter.lineTo(go, go - ch);
    glowOuter.lineTo(go - ch, go);
    glowOuter.lineTo(-go + ch, go);
    glowOuter.lineTo(-go, go - ch);
    glowOuter.lineTo(-go, -go + ch);
    glowOuter.closePath();

    const gi = ih - 0.14;
    const glowHole = new THREE.Path();
    glowHole.moveTo(-gi + ch * 0.7, -gi);
    glowHole.lineTo(gi - ch * 0.7, -gi);
    glowHole.lineTo(gi, -gi + ch * 0.7);
    glowHole.lineTo(gi, gi - ch * 0.7);
    glowHole.lineTo(gi - ch * 0.7, gi);
    glowHole.lineTo(-gi + ch * 0.7, gi);
    glowHole.lineTo(-gi, gi - ch * 0.7);
    glowHole.lineTo(-gi, -gi + ch * 0.7);
    glowHole.closePath();
    glowOuter.holes.push(glowHole);

    const glowGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(glowOuter, { depth: 0.22, bevelEnabled: false })
    );
    const glowFrame = new THREE.Mesh(glowGeom, this.materials.cpuEdgeGlow);
    glowFrame.position.z = -0.11;
    cpuGroup.add(glowFrame);

    // 4. Recessed LGA substrate flange + perimeter SMD decoupling capacitor ring
    const subH = gi - 0.02;
    const subShape = new THREE.Shape();
    const sch = 0.14;
    subShape.moveTo(-subH + sch, -subH);
    subShape.lineTo(subH - sch, -subH);
    subShape.lineTo(subH, -subH + sch);
    subShape.lineTo(subH, subH - sch);
    subShape.lineTo(subH - sch, subH);
    subShape.lineTo(-subH + sch, subH);
    subShape.lineTo(-subH, subH - sch);
    subShape.lineTo(-subH, -subH + sch);
    subShape.closePath();

    const subGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(subShape, { depth: 0.14, bevelEnabled: false })
    );
    const substrate = new THREE.Mesh(subGeom, this.envMaterials.epoxyPackage);
    substrate.position.z = -0.02;
    cpuGroup.add(substrate);

    // Perimeter SMD MLCC decoupling ring mounted on the exposed LGA substrate flange
    const mlccGeoms = createMlccCapacitorGeometries(1);
    this.ownedGeometries.push(mlccGeoms.body, mlccGeoms.endCaps);
    const smdRingDist = subH - 0.095;
    for (const side of [-1, 1]) {
      for (const offset of [-0.65, -0.22, 0.22, 0.65]) {
        // Top & bottom substrate edges
        const bodyH = new THREE.Mesh(mlccGeoms.body, this.envMaterials.ceramicTan);
        bodyH.position.set(offset, side * smdRingDist, 0.12);
        bodyH.rotation.x = Math.PI / 2;
        bodyH.scale.set(0.16, 0.055, 0.085);
        const capH = new THREE.Mesh(mlccGeoms.endCaps, this.envMaterials.tinnedSolder);
        capH.position.copy(bodyH.position);
        capH.rotation.copy(bodyH.rotation);
        capH.scale.copy(bodyH.scale);
        cpuGroup.add(bodyH, capH);

        // Left & right substrate edges
        const bodyV = new THREE.Mesh(mlccGeoms.body, this.envMaterials.ceramicTan);
        bodyV.position.set(side * smdRingDist, offset, 0.12);
        bodyV.rotation.set(Math.PI / 2, 0, Math.PI / 2);
        bodyV.scale.set(0.16, 0.055, 0.085);
        const capV = new THREE.Mesh(mlccGeoms.endCaps, this.envMaterials.tinnedSolder);
        capV.position.copy(bodyV.position);
        capV.rotation.copy(bodyV.rotation);
        capV.scale.copy(bodyV.scale);
        cpuGroup.add(bodyV, capV);
      }
    }

    // 5. Chamfered brushed-silver Integrated Heat Spreader (IHS) monument slab
    const ihsH = subH - 0.18;
    const ihsShape = new THREE.Shape();
    const ich = 0.2;
    ihsShape.moveTo(-ihsH + ich, -ihsH);
    ihsShape.lineTo(ihsH - ich, -ihsH);
    ihsShape.lineTo(ihsH, -ihsH + ich);
    ihsShape.lineTo(ihsH, ihsH - ich);
    ihsShape.lineTo(ihsH - ich, ihsH);
    ihsShape.lineTo(-ihsH + ich, ihsH);
    ihsShape.lineTo(-ihsH, ihsH - ich);
    ihsShape.lineTo(-ihsH, -ihsH + ich);
    ihsShape.closePath();

    const ihsGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(ihsShape, {
        depth: 0.26,
        bevelEnabled: true,
        bevelThickness: 0.075,
        bevelSize: 0.075,
        bevelSegments: 3,
      })
    );
    const ihs = new THREE.Mesh(ihsGeom, this.materials.brushedSilver);
    ihs.position.z = 0.02;
    ihs.castShadow = true;
    ihs.receiveShadow = true;
    cpuGroup.add(ihs);

    // Laser-etched IHS surface markings
    const ihsEtchTex = createIhsLaserEtchingTexture();
    if (ihsEtchTex) {
      this.ownedTextures.push(ihsEtchTex);
      const etchMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          map: ihsEtchTex,
          transparent: true,
          opacity: 0.85,
          roughness: 0.5,
          metalness: 0.25,
          depthWrite: false,
        })
      );
      const etchPlane = new THREE.Mesh(
        this.trackGeom(new THREE.PlaneGeometry(ihsH * 1.85, ihsH * 1.85)),
        etchMat
      );
      etchPlane.position.z = 0.358;
      cpuGroup.add(etchPlane);
    }

    // 6. Multi-stepped machined corner torque plates + Torx mounting bolts
    const plateBaseGeom = this.trackGeom(new THREE.CylinderGeometry(0.32, 0.35, 0.08, 8));
    plateBaseGeom.rotateX(Math.PI / 2);
    const washerGeom = this.trackGeom(new THREE.CylinderGeometry(0.24, 0.24, 0.06, 16));
    washerGeom.rotateX(Math.PI / 2);
    const boltGeom = this.trackGeom(new THREE.CylinderGeometry(0.15, 0.17, 0.22, 6));
    boltGeom.rotateX(Math.PI / 2);

    const boltOffsets: [number, number][] = [
      [-h - 0.14, -h + 0.05],
      [h + 0.14, -h + 0.05],
      [-h - 0.14, h - 0.05],
      [h + 0.14, h - 0.05],
    ];
    for (const [bx, by] of boltOffsets) {
      const torquePlate = new THREE.Mesh(plateBaseGeom, this.envMaterials.structuralSteel);
      torquePlate.position.set(bx, by, 0.16);
      const washer = new THREE.Mesh(washerGeom, this.envMaterials.darkIronCast);
      washer.position.set(bx, by, 0.22);
      const bolt = new THREE.Mesh(boltGeom, this.envMaterials.satinBrassAccent);
      bolt.position.set(bx, by, 0.26);
      cpuGroup.add(torquePlate, washer, bolt);
    }

    // 7. Chamfered socket retention lever arm along right flank
    const leverCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(h + 0.34, h - 0.15, -0.04),
      new THREE.Vector3(h + 0.46, h - 0.35, 0.08),
      new THREE.Vector3(h + 0.46, 0.0, 0.12),
      new THREE.Vector3(h + 0.46, -h + 0.25, 0.12),
      new THREE.Vector3(h + 0.58, -h - 0.12, 0.22),
      new THREE.Vector3(h + 0.28, -h - 0.24, 0.26),
    ]);
    const leverGeom = this.trackGeom(new THREE.TubeGeometry(leverCurve, 28, 0.055, 10, false));
    const lever = new THREE.Mesh(leverGeom, this.envMaterials.structuralSteel);
    lever.castShadow = false;
    cpuGroup.add(lever);

    const pivotCollarGeom = this.trackGeom(new THREE.CylinderGeometry(0.11, 0.11, 0.22, 12));
    const pivotCollar = new THREE.Mesh(pivotCollarGeom, this.envMaterials.satinBrassAccent);
    pivotCollar.position.set(h + 0.36, h - 0.15, -0.02);
    const tabGeom = this.trackGeom(new THREE.BoxGeometry(0.32, 0.11, 0.14));
    const pullTab = new THREE.Mesh(tabGeom, this.envMaterials.darkIronCast);
    pullTab.position.set(h + 0.26, -h - 0.24, 0.26);
    cpuGroup.add(pivotCollar, pullTab);

    mergeStaticGroupMeshes(cpuGroup, this.ownedGeometries);
    this.group.add(cpuGroup);
    this.pickables.push({
      type: 'hardware',
      id: 'hw_cpu_socket',
      label: 'CPU Monument Socket',
      object: cpuGroup,
      worldPosition: cfg.center,
    });
  }

  private buildGoldenRamSkyscrapers(): void {
    const cfg = LANDMARKS.ramTowers;
    const height = cfg.maxY - cfg.minY; // 7.8
    const centerY = (cfg.minY + cfg.maxY) / 2; // 7.7

    const ramGroup = new THREE.Group();
    ramGroup.name = 'GoldenRamSkyscrapers';

    const finGeom = this.trackGeom(new THREE.BoxGeometry(0.41, 0.055, 0.70));
    const toothGeom = this.trackGeom(new THREE.BoxGeometry(0.08, 0.11, 0.24));

    cfg.positionsX.forEach((rx, idx) => {
      const stick = new THREE.Group();
      stick.name = `RamTower_${idx + 1}`;
      stick.position.set(rx, centerY, cfg.z);

      // Dark DIMM slot housing mounted on backplane
      const slotGeom = this.trackGeom(new THREE.BoxGeometry(0.32, height + 0.55, 0.42));
      const slot = new THREE.Mesh(slotGeom, this.materials.darkChassisInner);
      slot.position.z = -0.55;
      stick.add(slot);

      // Top & bottom machined retention latch clips
      const latchGeom = this.trackGeom(new THREE.BoxGeometry(0.38, 0.32, 0.56));
      const topLatch = new THREE.Mesh(latchGeom, this.envMaterials.structuralSteel);
      topLatch.position.set(0, height / 2 + 0.26, -0.25);
      const botLatch = new THREE.Mesh(latchGeom, this.envMaterials.structuralSteel);
      botLatch.position.set(0, -height / 2 - 0.26, -0.25);
      stick.add(topLatch, botLatch);

      // Dark epoxy PCB spine + discrete PCB gold edge contact finger teeth along rear
      const pcbGeom = this.trackGeom(new THREE.BoxGeometry(0.06, height - 0.2, 0.28));
      const pcbSpine = new THREE.Mesh(pcbGeom, this.envMaterials.epoxyPackage);
      pcbSpine.position.z = -0.32;
      stick.add(pcbSpine);

      const toothCount = 34;
      for (let t = 0; t < toothCount; t++) {
        const ty = -height * 0.46 + (t / (toothCount - 1)) * height * 0.92;
        const tooth = new THREE.Mesh(toothGeom, this.materials.goldContacts);
        tooth.position.set(0, ty, -0.37);
        stick.add(tooth);
      }

      // Balanced anodized bronze heatsink core + dark gunmetal flank armor
      const bodyGeom = this.trackGeom(new THREE.BoxGeometry(0.36, height, 0.62));
      const body = new THREE.Mesh(bodyGeom, this.envMaterials.weatheredBronze);
      body.castShadow = true;
      body.receiveShadow = true;
      stick.add(body);

      const armorGeom = this.trackGeom(new THREE.BoxGeometry(0.39, height * 0.88, 0.32));
      const armor = new THREE.Mesh(armorGeom, this.envMaterials.darkIronCast);
      armor.position.z = -0.08;
      stick.add(armor);

      // Finer horizontal architectural heatsink louver grooves (28 fins per tower!)
      const ribCount = 28;
      for (let r = 0; r < ribCount; r++) {
        const ry = -height * 0.46 + (r / (ribCount - 1)) * height * 0.92;
        const fin = new THREE.Mesh(finGeom, this.envMaterials.darkIronCast);
        fin.position.set(0, ry, 0.02);
        stick.add(fin);
      }

      // Restrained metallic collar bands balancing steel & weathered bronze
      const collarGeom = this.trackGeom(new THREE.BoxGeometry(0.42, 0.22, 0.69));
      for (const ty of [-height * 0.34, 0, height * 0.34]) {
        const collar = new THREE.Mesh(collarGeom, this.envMaterials.structuralSteel);
        collar.position.set(0, ty, 0.0);
        stick.add(collar);
      }

      // Slimmer refined warm vertical architectural diffuser strip on the front spine
      const stripMat = this.trackMat(this.materials.ramLightStrip.clone());
      this.ramStripMaterials.push(stripMat);

      const stripGeom = this.trackGeom(new THREE.BoxGeometry(0.09, height - 0.55, 0.09));
      const strip = new THREE.Mesh(stripGeom, stripMat);
      strip.position.set(0, 0, 0.32);
      stick.add(strip);

      // Subtle bronze diffuser side rails flanking the light strip
      const railGeom = this.trackGeom(new THREE.BoxGeometry(0.04, height - 0.45, 0.08));
      for (const sx of [-0.075, 0.075]) {
        const rail = new THREE.Mesh(railGeom, this.envMaterials.satinBrassAccent);
        rail.position.set(sx, 0, 0.31);
        stick.add(rail);
      }

      ramGroup.add(stick);
    });

    // Upper cross-tie retention bracket spanning all 4 RAM towers + 4 brass thumbscrews
    const minRx = cfg.positionsX[0];
    const maxRx = cfg.positionsX[cfg.positionsX.length - 1];
    const bridgeW = maxRx - minRx + 0.72;
    const bridgeCenterX = (minRx + maxRx) * 0.5;
    const bridgeY = cfg.maxY + 0.22;

    const bridgeGeom = this.trackGeom(new THREE.BoxGeometry(bridgeW, 0.16, 0.64));
    const bridge = new THREE.Mesh(bridgeGeom, this.envMaterials.structuralSteel);
    bridge.position.set(bridgeCenterX, bridgeY, cfg.z - 0.12);
    bridge.castShadow = true;
    ramGroup.add(bridge);

    const earGeom = this.trackGeom(new THREE.BoxGeometry(0.18, 0.36, 0.56));
    for (const ex of [minRx - 0.34, maxRx + 0.34]) {
      const ear = new THREE.Mesh(earGeom, this.envMaterials.darkIronCast);
      ear.position.set(ex, bridgeY - 0.04, cfg.z - 0.36);
      ramGroup.add(ear);
    }

    const thumbGeom = this.trackGeom(new THREE.CylinderGeometry(0.09, 0.09, 0.16, 12));
    for (const rx of cfg.positionsX) {
      const screw = new THREE.Mesh(thumbGeom, this.envMaterials.satinBrassAccent);
      screw.position.set(rx, bridgeY + 0.14, cfg.z + 0.02);
      ramGroup.add(screw);
    }

    mergeStaticGroupMeshes(ramGroup, this.ownedGeometries);
    this.group.add(ramGroup);
    this.pickables.push({
      type: 'hardware',
      id: 'hw_ram_towers',
      label: 'Golden RAM Skyscrapers',
      object: ramGroup,
      worldPosition: [4.5, centerY, cfg.z],
    });
  }

  private buildCoolingFans(): void {
    const rearCfg = LANDMARKS.rearCoolingFan;
    const rearFan = this.createCoolingFanAssembly(
      'RearExhaustFan',
      rearCfg.radius,
      true
    );
    rearFan.group.position.set(...rearCfg.center);
    rearFan.group.rotation.y = 0.28;
    this.group.add(rearFan.group);
    this.animatedFans.push({
      rotor: rearFan.rotor,
      axis: 'z',
      baseRadPerSec: 4.8,
    });
    this.pickables.push({
      type: 'fan',
      id: 'fan_rear_exhaust',
      label: 'Rear Exhaust Turbine Fan',
      object: rearFan.group,
      worldPosition: rearCfg.center,
    });

    LANDMARKS.topCeilingFans.forEach((fanCfg, idx) => {
      const topFan = this.createCoolingFanAssembly(
        `TopCeilingFan_${idx + 1}`,
        fanCfg.radius,
        false
      );
      topFan.group.position.set(...fanCfg.center);
      topFan.group.rotation.x = Math.PI / 2;
      this.group.add(topFan.group);
      this.animatedFans.push({
        rotor: topFan.rotor,
        axis: 'z',
        baseRadPerSec: idx === 0 ? 4.2 : -4.4,
      });
      this.pickables.push({
        type: 'fan',
        id: fanCfg.id,
        label: idx === 0 ? 'North-West Ceiling Fan' : 'North-East Ceiling Fan',
        object: topFan.group,
        worldPosition: fanCfg.center,
      });
    });
  }

  private createCoolingFanAssembly(
    name: string,
    radius: number,
    isRearExhaust: boolean
  ): { group: THREE.Group; rotor: THREE.Group } {
    const fanGroup = new THREE.Group();
    fanGroup.name = name;

    const half = radius * 1.08;
    const ch = radius * 0.14;

    const outer = new THREE.Shape();
    outer.moveTo(-half + ch, -half);
    outer.lineTo(half - ch, -half);
    outer.lineTo(half, -half + ch);
    outer.lineTo(half, half - ch);
    outer.lineTo(half - ch, half);
    outer.lineTo(-half + ch, half);
    outer.lineTo(-half, half - ch);
    outer.lineTo(-half, -half + ch);
    outer.closePath();

    const hole = new THREE.Path();
    hole.absarc(0, 0, radius * 0.94, 0, Math.PI * 2, true);
    outer.holes.push(hole);

    const frameGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(outer, {
        depth: 0.62,
        bevelEnabled: true,
        bevelThickness: 0.06,
        bevelSize: 0.06,
        bevelSegments: 2,
      })
    );
    frameGeom.translate(0, 0, -0.31);
    const frame = new THREE.Mesh(frameGeom, this.materials.brushedGraphite);
    frame.castShadow = true;
    frame.receiveShadow = true;
    fanGroup.add(frame);

    const haloGeom = this.trackGeom(new THREE.TorusGeometry(radius * 0.93, 0.05, 10, 42));
    const halo = new THREE.Mesh(haloGeom, this.materials.fanRimGlow);
    halo.position.z = 0.24;
    fanGroup.add(halo);

    // Corner mounting screws + vibration damper pads
    const damperGeom = this.trackGeom(new THREE.CylinderGeometry(0.18, 0.19, 0.08, 12));
    damperGeom.rotateX(Math.PI / 2);
    const screwGeom = this.trackGeom(new THREE.CylinderGeometry(0.11, 0.11, 0.15, 6));
    screwGeom.rotateX(Math.PI / 2);
    const sOff = half - 0.26;
    for (const [sx, sy] of [
      [-sOff, -sOff],
      [sOff, -sOff],
      [-sOff, sOff],
      [sOff, sOff],
    ]) {
      const damper = new THREE.Mesh(damperGeom, this.materials.matteBlackRubber);
      damper.position.set(sx, sy, 0.32);
      const screw = new THREE.Mesh(screwGeom, this.envMaterials.structuralSteel);
      screw.position.set(sx, sy, 0.36);
      fanGroup.add(damper, screw);
    }

    // Fan-frame shroud rivet bolts encircling the circular aperture
    const rivetGeom = this.trackGeom(new THREE.CylinderGeometry(0.048, 0.048, 0.06, 8));
    rivetGeom.rotateX(Math.PI / 2);
    const rivetCount = 8;
    for (let i = 0; i < rivetCount; i++) {
      const ang = (i / rivetCount) * Math.PI * 2 + Math.PI / 8;
      const rr = radius * 1.015;
      const rivet = new THREE.Mesh(rivetGeom, this.envMaterials.structuralSteel);
      rivet.position.set(Math.cos(ang) * rr, Math.sin(ang) * rr, 0.33);
      fanGroup.add(rivet);
    }

    if (isRearExhaust) {
      // Rear stator support struts behind blades
      const strutGeom = this.trackGeom(new THREE.BoxGeometry(radius * 1.88, 0.09, 0.06));
      for (let i = 0; i < 2; i++) {
        const strut = new THREE.Mesh(strutGeom, this.materials.darkChassisInner);
        strut.position.z = -0.26;
        strut.rotation.z = (i * Math.PI) / 2 + Math.PI / 4;
        fanGroup.add(strut);
      }

      // Protective concentric wire finger-guard rings on the rear exhaust shroud (clear of blades!)
      const guardZ = 0.39;
      for (const ringFrac of [0.24, 0.44, 0.64, 0.84]) {
        const wireRingGeom = this.trackGeom(
          new THREE.TorusGeometry(radius * ringFrac, 0.022, 6, 36)
        );
        const wireRing = new THREE.Mesh(wireRingGeom, this.envMaterials.structuralSteel);
        wireRing.position.z = guardZ;
        fanGroup.add(wireRing);
      }

      const wireStrutLen = radius * 2.04;
      const wireStrutGeom = this.trackGeom(
        new THREE.CylinderGeometry(0.022, 0.022, wireStrutLen, 6)
      );
      for (let i = 0; i < 2; i++) {
        const wireStrut = new THREE.Mesh(wireStrutGeom, this.envMaterials.structuralSteel);
        wireStrut.position.z = guardZ;
        wireStrut.rotation.z = (i * Math.PI) / 2 + Math.PI / 4;
        fanGroup.add(wireStrut);
      }
    }

    // Rotating hub & 9 sculpted curved airfoil blades + hub cap bolts
    const rotor = new THREE.Group();
    rotor.name = `${name}_Rotor`;

    const hubGeom = this.trackGeom(
      new THREE.CylinderGeometry(radius * 0.27, radius * 0.3, 0.44, 24)
    );
    hubGeom.rotateX(Math.PI / 2);
    const hub = new THREE.Mesh(hubGeom, this.materials.brushedSilver);
    rotor.add(hub);

    const capRingGeom = this.trackGeom(new THREE.TorusGeometry(radius * 0.24, 0.03, 8, 24));
    const capRing = new THREE.Mesh(capRingGeom, this.envMaterials.satinBrassAccent);
    capRing.position.z = 0.22;
    rotor.add(capRing);

    const hubBoltGeom = this.trackGeom(new THREE.CylinderGeometry(0.038, 0.038, 0.05, 6));
    hubBoltGeom.rotateX(Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const hb = new THREE.Mesh(hubBoltGeom, this.envMaterials.darkIronCast);
      hb.position.set(Math.cos(a) * radius * 0.14, Math.sin(a) * radius * 0.14, 0.23);
      rotor.add(hb);
    }

    const bladeLen = radius * 0.64;
    const bladeShape = new THREE.Shape();
    bladeShape.moveTo(0, -0.12);
    bladeShape.quadraticCurveTo(bladeLen * 0.5, -0.26, bladeLen, -0.06);
    bladeShape.quadraticCurveTo(bladeLen * 1.04, 0.14, bladeLen * 0.88, 0.26);
    bladeShape.quadraticCurveTo(bladeLen * 0.45, 0.22, 0, 0.14);
    bladeShape.closePath();

    const bladeGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(bladeShape, {
        depth: 0.04,
        bevelEnabled: true,
        bevelThickness: 0.012,
        bevelSize: 0.012,
        bevelSegments: 2,
      })
    );
    bladeGeom.translate(radius * 0.24, 0, -0.02);

    const bladeCount = 9;
    for (let i = 0; i < bladeCount; i++) {
      const holder = new THREE.Group();
      holder.rotation.z = (i / bladeCount) * Math.PI * 2;
      const blade = new THREE.Mesh(bladeGeom, this.materials.chamferTrimMetal);
      blade.rotation.x = 0.56;
      blade.castShadow = false;
      holder.add(blade);
      rotor.add(holder);
    }

    mergeStaticGroupMeshes(rotor, this.ownedGeometries);
    fanGroup.add(rotor);
    mergeStaticGroupMeshes(fanGroup, this.ownedGeometries, new Set([rotor]));
    return { group: fanGroup, rotor };
  }

  private buildCopperHeatPipes(): void {
    const pipeGroup = new THREE.Group();
    pipeGroup.name = 'CopperHeatPipes';

    const pipeCount = 4;
    for (let i = 0; i < pipeCount; i++) {
      const offset = (i - 1.5) * 0.34;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-6.9 + offset * 0.85, 13.7, -3.55 - i * 0.08),
        new THREE.Vector3(-6.75 + offset * 0.9, 12.1, -3.95 - i * 0.05),
        new THREE.Vector3(-5.75 + offset * 0.88, 10.2, -4.35),
        new THREE.Vector3(-5.4 + offset * 0.78, 8.1, -4.45),
        new THREE.Vector3(-5.45 + offset * 0.75, 5.6, -4.25),
        new THREE.Vector3(-5.55 + offset * 0.75, 3.1, -3.55),
        new THREE.Vector3(-5.6 + offset * 0.75, 1.5, -2.55),
      ]);

      const tubeGeom = this.trackGeom(new THREE.TubeGeometry(curve, 44, 0.12, 14, false));
      const pipe = new THREE.Mesh(tubeGeom, this.materials.polishedCopper);
      pipe.castShadow = true;
      pipe.receiveShadow = true;
      pipeGroup.add(pipe);
    }

    const clampGeom = this.trackGeom(new THREE.BoxGeometry(1.55, 0.24, 0.42));
    for (const [cx, cy, cz] of [
      [-5.65, 9.8, -4.38],
      [-5.42, 7.2, -4.42],
      [-5.5, 4.4, -3.98],
    ]) {
      const clamp = new THREE.Mesh(clampGeom, this.envMaterials.satinBrassAccent);
      clamp.position.set(cx, cy, cz);
      clamp.castShadow = true;
      pipeGroup.add(clamp);
    }

    mergeStaticGroupMeshes(pipeGroup, this.ownedGeometries);
    this.group.add(pipeGroup);
    this.pickables.push({
      type: 'hardware',
      id: 'hw_copper_heatpipes',
      label: 'Copper Thermal Heat Pipes',
      object: pipeGroup,
      worldPosition: [-5.4, 8.2, -4.4],
    });
  }

  private buildVrmHeatsink(): void {
    const cfg = LANDMARKS.vrmHeatsink;
    const [vx, vy, vz] = cfg.center;

    const vrmGroup = new THREE.Group();
    vrmGroup.name = 'VrmHeatsink';
    vrmGroup.position.set(vx, vy, vz);

    const baseGeom = this.trackGeom(new THREE.BoxGeometry(cfg.width, cfg.height, 0.28));
    const base = new THREE.Mesh(baseGeom, this.envMaterials.darkIronCast);
    base.position.z = -cfg.depth / 2 + 0.14;
    vrmGroup.add(base);

    const finCount = 20;
    const finGeom = this.trackGeom(new THREE.BoxGeometry(0.052, cfg.height - 0.12, cfg.depth));
    const fins = new THREE.InstancedMesh(finGeom, this.materials.brushedSilver, finCount);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < finCount; i++) {
      const fx = -cfg.width * 0.46 + (i / (finCount - 1)) * cfg.width * 0.92;
      dummy.position.set(fx, 0, 0.05);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      fins.setMatrixAt(i, dummy.matrix);
    }
    fins.instanceMatrix.needsUpdate = true;
    fins.castShadow = true;
    fins.receiveShadow = true;
    vrmGroup.add(fins);

    const capGeom = this.trackGeom(new THREE.BoxGeometry(cfg.width + 0.08, 0.16, cfg.depth + 0.08));
    const topCap = new THREE.Mesh(capGeom, this.envMaterials.structuralSteel);
    topCap.position.set(0, cfg.height / 2 + 0.05, 0.05);
    const botCap = new THREE.Mesh(capGeom, this.envMaterials.structuralSteel);
    botCap.position.set(0, -cfg.height / 2 - 0.05, 0.05);
    vrmGroup.add(topCap, botCap);

    mergeStaticGroupMeshes(vrmGroup, this.ownedGeometries);
    this.group.add(vrmGroup);
    this.pickables.push({
      type: 'hardware',
      id: 'hw_vrm_heatsink',
      label: 'VRM Cooling Fin Array',
      object: vrmGroup,
      worldPosition: cfg.center,
    });
  }

  private buildBraidedPowerCables(): void {
    const cableGroup = new THREE.Group();
    cableGroup.name = 'BraidedPowerCableBundle';

    const headerGeom = this.trackGeom(new THREE.BoxGeometry(0.55, 2.35, 0.48));
    const header = new THREE.Mesh(headerGeom, this.materials.darkChassisInner);
    header.position.set(6.48, 8.2, -5.25);
    cableGroup.add(header);

    const strands = 7;
    for (let layer = 0; layer < 2; layer++) {
      const zOff = layer * 0.24;
      for (let i = 0; i < strands; i++) {
        const yOff = (i - (strands - 1) / 2) * 0.26;
        const curve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(6.55, 8.2 + yOff, -5.05 + zOff),
          new THREE.Vector3(7.35, 8.2 + yOff, -4.35 + zOff),
          new THREE.Vector3(8.55, 8.2 + yOff, -4.25 + zOff),
          new THREE.Vector3(9.45, 8.2 + yOff, -4.75 + zOff),
          new THREE.Vector3(9.8, 8.2 + yOff, -5.4 + zOff * 0.5),
        ]);
        const geom = this.trackGeom(new THREE.TubeGeometry(curve, 24, 0.085, 8, false));
        const mat =
          i % 3 === 0 ? this.materials.chamferTrimMetal : this.materials.braidedCableSheath;
        const strand = new THREE.Mesh(geom, mat);
        strand.castShadow = false;
        cableGroup.add(strand);
      }
    }

    for (let i = 0; i < 4; i++) {
      const xOff = (i - 1.5) * 0.22;
      const epsCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(9.2 + xOff * 0.6, 13.6, -4.9),
        new THREE.Vector3(8.4 + xOff * 0.8, 12.2, -4.65),
        new THREE.Vector3(7.6 + xOff * 0.8, 10.6, -4.85),
        new THREE.Vector3(7.4 + xOff * 0.8, 9.2, -5.15),
      ]);
      const epsGeom = this.trackGeom(new THREE.TubeGeometry(epsCurve, 20, 0.08, 8, false));
      const eps = new THREE.Mesh(epsGeom, this.materials.braidedCableSheath);
      cableGroup.add(eps);
    }

    const combGeom = this.trackGeom(new THREE.BoxGeometry(0.18, 2.05, 0.56));
    for (const cx of [7.45, 8.65]) {
      const comb = new THREE.Mesh(combGeom, this.envMaterials.structuralSteel);
      comb.position.set(cx, 8.2, -4.22);
      cableGroup.add(comb);
    }

    mergeStaticGroupMeshes(cableGroup, this.ownedGeometries);
    this.group.add(cableGroup);
    this.pickables.push({
      type: 'hardware',
      id: 'hw_atx_cables',
      label: '24-Pin Braided Power Cables',
      object: cableGroup,
      worldPosition: LANDMARKS.braidedCableBundle.center,
    });
  }

  private buildEastTunnelPortal(): void {
    // Chamfered industrial-architectural stone & brushed-steel portal centered around BOTH:
    // - Ground Loop A: [7.8, 0.0, -2.0]
    // - Elevated Loop C: [8.0, 1.55, -1.8]
    // Preserves inner clear bore (half-width >= 1.04, crown >= 2.92) for full train clearance!
    const portalGroup = new THREE.Group();
    portalGroup.name = 'EastMicrochipTunnelPortal';
    portalGroup.position.set(7.92, 0.0, -1.9);
    portalGroup.rotation.y = 0.08;

    const outerHW = 1.66;
    const outerH = 3.62;
    const innerHW = 1.08;
    const archSpringY = 1.88;
    const archRad = innerHW; // crown = 2.96
    const shroudDepth = 1.48;

    // 1. Chamfered architectural stone portal masonry wall with clean arched bore
    const wallShape = new THREE.Shape();
    wallShape.moveTo(-outerHW, 0);
    wallShape.lineTo(outerHW, 0);
    wallShape.lineTo(outerHW, outerH - 0.34);
    wallShape.lineTo(outerHW - 0.34, outerH);
    wallShape.lineTo(-outerHW + 0.34, outerH);
    wallShape.lineTo(-outerHW, outerH - 0.34);
    wallShape.closePath();

    const tunnelHole = new THREE.Path();
    tunnelHole.moveTo(-innerHW, 0);
    tunnelHole.lineTo(-innerHW, archSpringY);
    tunnelHole.absarc(0, archSpringY, archRad, Math.PI, 0, true);
    tunnelHole.lineTo(innerHW, 0);
    tunnelHole.closePath();
    wallShape.holes.push(tunnelHole);

    const wallGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(wallShape, {
        depth: shroudDepth,
        bevelEnabled: true,
        bevelThickness: 0.06,
        bevelSize: 0.06,
        bevelSegments: 2,
      })
    );
    wallGeom.translate(0, 0, -shroudDepth / 2);
    const wallMesh = new THREE.Mesh(wallGeom, this.envMaterials.architecturalStone);
    wallMesh.castShadow = true;
    wallMesh.receiveShadow = true;
    portalGroup.add(wallMesh);

    // 2. Brushed-steel corner pilaster buttresses + cast-iron plinth bases
    const pilasterGeom = this.trackGeom(new THREE.BoxGeometry(0.28, outerH - 0.36, shroudDepth + 0.14));
    const plinthGeom = this.trackGeom(new THREE.BoxGeometry(0.36, 0.32, shroudDepth + 0.24));
    for (const side of [-1, 1]) {
      const px = side * (outerHW - 0.10);
      const pilaster = new THREE.Mesh(pilasterGeom, this.envMaterials.structuralSteel);
      pilaster.position.set(px, (outerH - 0.36) * 0.5 + 0.12, 0);
      pilaster.castShadow = true;
      const plinth = new THREE.Mesh(plinthGeom, this.envMaterials.darkIronCast);
      plinth.position.set(px, 0.16, 0);
      portalGroup.add(pilaster, plinth);
    }

    // 3. Segmented voussoir arch ribs + prominent stepped keystone on front (+Z) & back (-Z)
    const voussoirCount = 11;
    const innerR = archRad + 0.02;
    const outerR = archRad + 0.25;
    for (let i = 0; i < voussoirCount; i++) {
      const isKeystone = i === Math.floor(voussoirCount / 2);
      const a0 = (i / voussoirCount) * Math.PI + 0.015;
      const a1 = ((i + 1) / voussoirCount) * Math.PI - 0.015;
      const vOuter = isKeystone ? outerR + 0.10 : outerR;

      const vShape = new THREE.Shape();
      vShape.absarc(0, archSpringY, vOuter, a0, a1, false);
      vShape.absarc(0, archSpringY, innerR, a1, a0, true);
      vShape.closePath();

      const vGeom = this.trackGeom(
        new THREE.ExtrudeGeometry(vShape, {
          depth: isKeystone ? 0.16 : 0.11,
          bevelEnabled: true,
          bevelThickness: 0.02,
          bevelSize: 0.02,
          bevelSegments: 1,
        })
      );
      const mat = isKeystone
        ? this.envMaterials.satinBrassAccent
        : i % 2 === 0
          ? this.envMaterials.structuralSteel
          : this.envMaterials.weatheredBronze;

      for (const zFace of [shroudDepth / 2 + 0.02, -shroudDepth / 2 - (isKeystone ? 0.18 : 0.13)]) {
        const block = new THREE.Mesh(vGeom, mat);
        block.position.z = zFace;
        portalGroup.add(block);
      }
    }

    // 4. Recessed ribbed concrete/steel inner tunnel liner (preserving >= 1.04u clear radius!)
    const linerArcGeom = this.trackGeom(
      new THREE.TorusGeometry(archRad - 0.015, 0.035, 8, 28, Math.PI)
    );
    const linerPierGeom = this.trackGeom(new THREE.BoxGeometry(0.06, archSpringY, 0.08));
    for (const rz of [-0.6, -0.36, -0.12, 0.12, 0.36, 0.6]) {
      const rib = new THREE.Mesh(linerArcGeom, this.envMaterials.darkIronCast);
      rib.position.set(0, archSpringY, rz);
      portalGroup.add(rib);

      for (const side of [-1, 1]) {
        const pier = new THREE.Mesh(linerPierGeom, this.envMaterials.darkIronCast);
        pier.position.set(side * (innerHW - 0.02), archSpringY * 0.5, rz);
        portalGroup.add(pier);
      }
    }

    // 5. Louvered ventilation intake grilles on upper-left & upper-right front spandrels
    const grilleFrameGeom = this.trackGeom(new THREE.BoxGeometry(0.42, 0.34, 0.06));
    const slatGeom = this.trackGeom(new THREE.BoxGeometry(0.34, 0.028, 0.05));
    for (const side of [-1, 1]) {
      const gx = side * 1.18;
      const gy = 3.04;
      const gz = shroudDepth / 2 + 0.03;

      const gFrame = new THREE.Mesh(grilleFrameGeom, this.envMaterials.darkIronCast);
      gFrame.position.set(gx, gy, gz);
      portalGroup.add(gFrame);

      for (let s = 0; s < 5; s++) {
        const slat = new THREE.Mesh(slatGeom, this.envMaterials.structuralSteel);
        slat.position.set(gx, gy - 0.11 + s * 0.055, gz + 0.015);
        slat.rotation.x = 0.35;
        portalGroup.add(slat);
      }
    }

    // 6. Side maintenance inspection door + vertical ladder rungs on west-facing flank (-X)
    const doorFrameGeom = this.trackGeom(new THREE.BoxGeometry(0.07, 0.92, 0.52));
    const doorPanelGeom = this.trackGeom(new THREE.BoxGeometry(0.05, 0.80, 0.40));
    const doorHandleGeom = this.trackGeom(new THREE.BoxGeometry(0.05, 0.12, 0.03));

    const doorFrame = new THREE.Mesh(doorFrameGeom, this.envMaterials.structuralSteel);
    doorFrame.position.set(-outerHW - 0.02, 0.78, 0.16);
    const doorPanel = new THREE.Mesh(doorPanelGeom, this.envMaterials.darkIronCast);
    doorPanel.position.set(-outerHW - 0.035, 0.78, 0.16);
    const handle = new THREE.Mesh(doorHandleGeom, this.envMaterials.satinBrassAccent);
    handle.position.set(-outerHW - 0.065, 0.78, 0.02);
    portalGroup.add(doorFrame, doorPanel, handle);

    // Vertical steel ladder climbing west flank to parapet roof
    const ladderRailGeom = this.trackGeom(new THREE.CylinderGeometry(0.022, 0.022, 3.35, 8));
    const ladderRungGeom = this.trackGeom(new THREE.CylinderGeometry(0.016, 0.016, 0.28, 8));
    ladderRungGeom.rotateX(Math.PI / 2);

    for (const lz of [-0.54, -0.26]) {
      const rail = new THREE.Mesh(ladderRailGeom, this.envMaterials.structuralSteel);
      rail.position.set(-outerHW - 0.10, 1.92, lz);
      portalGroup.add(rail);
    }
    for (let r = 0; r < 10; r++) {
      const rung = new THREE.Mesh(ladderRungGeom, this.envMaterials.structuralSteel);
      rung.position.set(-outerHW - 0.10, 0.42 + r * 0.33, -0.40);
      portalGroup.add(rung);
    }

    // 7. Restrained warm arch sconce lights (front pier sconces + subtle inner tunnel down-wash)
    this.tunnelRingMat = this.trackMat(this.materials.warmAmberEmissive.clone());
    const sconceBodyGeom = this.trackGeom(new THREE.CylinderGeometry(0.06, 0.045, 0.14, 10));
    const sconceBulbGeom = this.trackGeom(new THREE.SphereGeometry(0.048, 10, 8));
    for (const side of [-1, 1]) {
      const sx = side * 1.32;
      const sy = 1.65;
      const sz = shroudDepth / 2 + 0.09;
      const housing = new THREE.Mesh(sconceBodyGeom, this.envMaterials.weatheredBronze);
      housing.position.set(sx, sy + 0.04, sz);
      const lens = new THREE.Mesh(sconceBulbGeom, this.tunnelRingMat);
      lens.position.set(sx, sy - 0.03, sz);
      portalGroup.add(housing, lens);
    }

    // Subtle interior tunnel crown strip sconces (restrained, never blinding)
    const innerSconceGeom = this.trackGeom(
      new THREE.TorusGeometry(archRad - 0.01, 0.022, 8, 24, Math.PI * 0.42)
    );
    for (const rz of [-0.25, 0.25]) {
      const innerLight = new THREE.Mesh(innerSconceGeom, this.tunnelRingMat);
      innerLight.position.set(0, archSpringY, rz);
      innerLight.rotation.z = Math.PI * 0.29;
      portalGroup.add(innerLight);
    }

    // 8. Stepped stone & steel parapet cornice with 2 restrained brass bollard lanterns
    const lowerCorniceGeom = this.trackGeom(
      new THREE.BoxGeometry(outerHW * 2 + 0.16, 0.12, shroudDepth + 0.22)
    );
    const lowerCornice = new THREE.Mesh(lowerCorniceGeom, this.envMaterials.structuralSteel);
    lowerCornice.position.y = outerH + 0.04;

    const capCorniceGeom = this.trackGeom(
      new THREE.BoxGeometry(outerHW * 2 + 0.28, 0.14, shroudDepth + 0.34)
    );
    const capCornice = new THREE.Mesh(capCorniceGeom, this.envMaterials.architecturalStone);
    capCornice.position.y = outerH + 0.16;
    portalGroup.add(lowerCornice, capCornice);

    const postGeom = this.trackGeom(new THREE.CylinderGeometry(0.032, 0.045, 0.22, 8));
    const lanternCapGeom = this.trackGeom(new THREE.CylinderGeometry(0.055, 0.08, 0.04, 8));
    const bulbGeom = this.trackGeom(new THREE.SphereGeometry(0.055, 10, 8));
    for (const lx of [-1.18, 1.18]) {
      const post = new THREE.Mesh(postGeom, this.envMaterials.darkIronCast);
      post.position.set(lx, outerH + 0.33, shroudDepth / 2 - 0.06);
      const bulb = new THREE.Mesh(bulbGeom, this.tunnelRingMat);
      bulb.position.set(lx, outerH + 0.46, shroudDepth / 2 - 0.06);
      const cap = new THREE.Mesh(lanternCapGeom, this.envMaterials.satinBrassAccent);
      cap.position.set(lx, outerH + 0.52, shroudDepth / 2 - 0.06);
      portalGroup.add(post, bulb, cap);
    }

    mergeStaticGroupMeshes(portalGroup, this.ownedGeometries);
    this.group.add(portalGroup);
    this.pickables.push({
      type: 'hardware',
      id: 'hw_east_tunnel',
      label: 'East Microchip Tunnel Portal',
      object: portalGroup,
      worldPosition: LANDMARKS.eastTunnelPortal.center,
    });
  }

  dispose(): void {
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    if (this.ownsEnvMaterials) {
      this.envMaterials.dispose();
    }
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
  }
}
