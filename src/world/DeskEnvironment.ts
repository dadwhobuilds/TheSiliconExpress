import * as THREE from 'three';
import { CASE_BOUNDS } from '@/core/WorldLayout';
import type { ScenarioConfig } from '@/types/contracts';
import { mergeStaticGroupMeshes, type MaterialLibrary } from '@/materials/MaterialLibrary';

/**
 * Exterior desktop studio environment matching ref-b-exterior.jpg:
 * walnut desk surface, stitched desk mat, mechanical keyboard with warm underglow,
 * ergonomic wireless mouse, articulated brass/matte-black desk lamp, ceramic espresso
 * cup & saucer (with steam anchor), armillary sphere, glass vase with sprig, rainy
 * evening bokeh window on back-left, and dark walnut bookshelf with vintage camera,
 * softly glowing antique globe, and hardcover books on back-right.
 */
export class DeskEnvironment {
  readonly group = new THREE.Group();

  private readonly materials: MaterialLibrary;
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  private readonly steamAnchor = new THREE.Vector3();
  private lampBulbMat: THREE.MeshStandardMaterial | null = null;
  private lampPoolLight: THREE.PointLight | null = null;
  private globeLight: THREE.PointLight | null = null;
  private shelfStripMats: THREE.MeshStandardMaterial[] = [];
  private keyboardGlowMat: THREE.MeshStandardMaterial | null = null;

  constructor(materials: MaterialLibrary) {
    this.materials = materials;
    this.group.name = 'DeskEnvironment';
    this.build();
  }

  getSteamAnchor(): THREE.Vector3 {
    return this.steamAnchor.clone();
  }

  update(_dt: number, elapsedTime: number, scenario: ScenarioConfig): void {
    const lampScale = scenario.deskLampIntensity;
    if (this.lampBulbMat) {
      this.lampBulbMat.emissiveIntensity = 3.2 * lampScale;
    }
    if (this.lampPoolLight) {
      this.lampPoolLight.intensity = 18 * lampScale;
    }
    if (this.globeLight) {
      const gentlePulse = 1 + Math.sin(elapsedTime * 0.7) * 0.04;
      this.globeLight.intensity = 6.5 * scenario.interiorLightMultiplier * gentlePulse;
    }
    for (const mat of this.shelfStripMats) {
      mat.emissiveIntensity = 1.6 * lampScale;
    }
    if (this.keyboardGlowMat) {
      this.keyboardGlowMat.emissiveIntensity = 1.45 * scenario.interiorLightMultiplier;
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

  private build(): void {
    const deskY = CASE_BOUNDS.deskSurfaceY; // -1.35

    this.buildWalnutDesk(deskY);
    this.buildDeskMatAndPeripherals(deskY);
    this.buildEspressoCupAndSaucer(deskY);
    this.buildDeskLamp(deskY);
    this.buildLeftCollectibles(deskY);
    this.buildStudioBackdropAndWindow(deskY);
    this.buildRightBookshelf(deskY);

    mergeStaticGroupMeshes(this.group, this.ownedGeometries);
  }

  private buildWalnutDesk(deskY: number): void {
    const deskGroup = new THREE.Group();
    deskGroup.name = 'WalnutDesk';

    // Rounded-front walnut tabletop extruded vertically
    const shape = new THREE.Shape();
    const hw = 30;
    const dBack = -14;
    const dFront = 19;
    const r = 0.6;
    shape.moveTo(-hw + r, dBack);
    shape.lineTo(hw - r, dBack);
    shape.quadraticCurveTo(hw, dBack, hw, dBack + r);
    shape.lineTo(hw, dFront - r);
    shape.quadraticCurveTo(hw, dFront, hw - r, dFront);
    shape.lineTo(-hw + r, dFront);
    shape.quadraticCurveTo(-hw, dFront, -hw, dFront - r);
    shape.lineTo(-hw, dBack + r);
    shape.quadraticCurveTo(-hw, dBack, -hw + r, dBack);

    const geom = this.trackGeom(
      new THREE.ExtrudeGeometry(shape, {
        depth: 1.05,
        bevelEnabled: true,
        bevelThickness: 0.08,
        bevelSize: 0.08,
        bevelSegments: 4,
      })
    );
    geom.rotateX(Math.PI / 2);
    // Normalize UVs for smooth walnut grain across the surface
    const pos = geom.attributes.position;
    const uv = geom.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(i, (pos.getX(i) + hw) / (hw * 2), (pos.getZ(i) - dBack) / (dFront - dBack));
    }
    uv.needsUpdate = true;

    const topMesh = new THREE.Mesh(geom, this.materials.walnutDesk);
    topMesh.position.y = deskY - 0.08;
    topMesh.receiveShadow = true;
    deskGroup.add(topMesh);

    // Subtle dark steel under-apron beneath desk slab
    const apronGeom = this.trackGeom(new THREE.BoxGeometry(56, 1.8, 28));
    const apron = new THREE.Mesh(apronGeom, this.materials.darkChassisInner);
    apron.position.set(0, deskY - 2.0, 2);
    deskGroup.add(apron);

    this.group.add(deskGroup);
  }

  private buildDeskMatAndPeripherals(deskY: number): void {
    const periGroup = new THREE.Group();
    periGroup.name = 'DeskPeripherals';

    // Stitched dark desk mat (front-left)
    const matW = 16.5;
    const matD = 8.4;
    const matShape = this.roundedRectShape(matW, matD, 0.45);
    const matGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(matShape, {
        depth: 0.04,
        bevelEnabled: true,
        bevelThickness: 0.02,
        bevelSize: 0.02,
        bevelSegments: 2,
      })
    );
    matGeom.rotateX(-Math.PI / 2);
    const deskMat = new THREE.Mesh(matGeom, this.materials.deskMatFabric);
    deskMat.position.set(-6.5, deskY + 0.02, 12.2);
    deskMat.receiveShadow = true;
    periGroup.add(deskMat);

    // Subtle stitched brass-bronze border rim around desk mat
    const rimPoints = matShape.getSpacedPoints(80).map((p) => new THREE.Vector3(p.x, 0, -p.y));
    const rimCurve = new THREE.CatmullRomCurve3(rimPoints, true);
    const rimGeom = this.trackGeom(new THREE.TubeGeometry(rimCurve, 96, 0.022, 6, true));
    const rimMesh = new THREE.Mesh(rimGeom, this.materials.antiqueDarkBrass);
    rimMesh.position.set(-6.5, deskY + 0.065, 12.2);
    periGroup.add(rimMesh);

    // Mechanical Keyboard (front-left on desk mat)
    const kbGroup = new THREE.Group();
    kbGroup.name = 'MechanicalKeyboard';
    kbGroup.position.set(-9.4, deskY + 0.06, 12.0);
    kbGroup.rotation.y = 0.16;

    const kbW = 9.2;
    const kbD = 3.45;
    const kbBaseShape = this.roundedRectShape(kbW, kbD, 0.18);
    const kbBaseGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(kbBaseShape, {
        depth: 0.36,
        bevelEnabled: true,
        bevelThickness: 0.05,
        bevelSize: 0.05,
        bevelSegments: 3,
      })
    );
    kbBaseGeom.rotateX(-Math.PI / 2);
    const kbBase = new THREE.Mesh(kbBaseGeom, this.materials.brushedGraphite);
    kbBase.castShadow = true;
    kbBase.receiveShadow = true;
    kbGroup.add(kbBase);

    // Warm amber backplate underglow peeking between keys
    this.keyboardGlowMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ffc978',
        emissive: new THREE.Color('#ffaa42'),
        emissiveIntensity: 1.45,
        roughness: 0.35,
      })
    );
    const plateGeom = this.trackGeom(new THREE.PlaneGeometry(kbW - 0.38, kbD - 0.38));
    plateGeom.rotateX(-Math.PI / 2);
    const glowPlate = new THREE.Mesh(plateGeom, this.keyboardGlowMat);
    glowPlate.position.y = 0.415;
    kbGroup.add(glowPlate);

    // Instanced sculpted tapered keycaps (5 rows of crisp keys)
    const keyGeom = this.trackGeom(new THREE.CylinderGeometry(0.18, 0.23, 0.24, 4, 1));
    keyGeom.rotateY(Math.PI / 4);

    interface KeySpec {
      x: number;
      z: number;
      sx: number;
    }
    const keys: KeySpec[] = [];
    const rowZs = [-1.18, -0.6, -0.02, 0.56, 1.14];
    const rowCols = [15, 15, 14, 13, 8];

    rowZs.forEach((rz, rIdx) => {
      const cols = rowCols[rIdx];
      if (rIdx === 4) {
        // Bottom row with wide spacebar
        const bottomLayout: [number, number][] = [
          [-3.95, 1.15],
          [-3.25, 1.1],
          [-2.55, 1.1],
          [-0.25, 6.2],
          [2.05, 1.1],
          [2.75, 1.1],
          [3.4, 1.0],
          [4.0, 1.0],
        ];
        for (const [kx, sx] of bottomLayout) {
          keys.push({ x: kx, z: rz, sx });
        }
      } else {
        const span = 8.2;
        const step = span / cols;
        for (let c = 0; c < cols; c++) {
          const kx = -span / 2 + (c + 0.5) * step;
          keys.push({ x: kx, z: rz, sx: (step * 0.86) / 0.46 });
        }
      }
    });

    const keyInst = new THREE.InstancedMesh(keyGeom, this.materials.keycapMatte, keys.length);
    const dummy = new THREE.Object3D();
    keys.forEach((k, i) => {
      dummy.position.set(k.x, 0.52, k.z);
      dummy.scale.set(k.sx, 1, 1.05);
      dummy.rotation.set(0.06, 0, 0);
      dummy.updateMatrix();
      keyInst.setMatrixAt(i, dummy.matrix);
    });
    keyInst.instanceMatrix.needsUpdate = true;
    keyInst.castShadow = true;
    keyInst.receiveShadow = true;
    kbGroup.add(keyInst);

    // Brass chamfer side badge on keyboard
    const badgeGeom = this.trackGeom(new THREE.BoxGeometry(0.14, 0.14, 1.2));
    const badge = new THREE.Mesh(badgeGeom, this.materials.agedBrass);
    badge.position.set(kbW / 2 + 0.03, 0.24, 0);
    kbGroup.add(badge);

    periGroup.add(kbGroup);

    // Ergonomic Wireless Mouse (front-center-left on desk mat)
    const mouseGroup = new THREE.Group();
    mouseGroup.name = 'WirelessMouse';
    mouseGroup.position.set(-1.3, deskY + 0.06, 12.7);
    mouseGroup.rotation.y = -0.14;

    // Sculpted upper shell (stretched dome with tapered rear)
    const shellGeom = this.trackGeom(new THREE.SphereGeometry(0.95, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.52));
    shellGeom.scale(0.95, 0.72, 1.58);
    const mouseShell = new THREE.Mesh(shellGeom, this.materials.brushedGraphite);
    mouseShell.position.y = 0.05;
    mouseShell.castShadow = true;
    mouseShell.receiveShadow = true;
    mouseGroup.add(mouseShell);

    // Mouse bottom skate base
    const baseGeom = this.trackGeom(new THREE.CylinderGeometry(0.86, 0.88, 0.12, 24));
    baseGeom.scale(0.95, 1, 1.56);
    const mouseBase = new THREE.Mesh(baseGeom, this.materials.matteBlackRubber);
    mouseBase.position.y = 0.06;
    mouseGroup.add(mouseBase);

    // Machined brass scroll wheel
    const wheelGeom = this.trackGeom(new THREE.CylinderGeometry(0.14, 0.14, 0.16, 18));
    wheelGeom.rotateZ(Math.PI / 2);
    const wheel = new THREE.Mesh(wheelGeom, this.materials.agedBrass);
    wheel.position.set(0, 0.56, -0.78);
    mouseGroup.add(wheel);

    periGroup.add(mouseGroup);
    this.group.add(periGroup);
  }

  private buildEspressoCupAndSaucer(deskY: number): void {
    const cupGroup = new THREE.Group();
    cupGroup.name = 'EspressoCupAndSaucer';
    const cx = 13.4;
    const cz = 10.6;
    cupGroup.position.set(cx, deskY, cz);

    // Sculpted Lathe saucer
    const saucerPts = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(1.15, 0.0),
      new THREE.Vector2(1.75, 0.12),
      new THREE.Vector2(2.05, 0.34),
      new THREE.Vector2(1.98, 0.39),
      new THREE.Vector2(1.62, 0.2),
      new THREE.Vector2(0.98, 0.14),
      new THREE.Vector2(0.0, 0.14),
    ];
    const saucerGeom = this.trackGeom(new THREE.LatheGeometry(saucerPts, 36));
    const saucer = new THREE.Mesh(saucerGeom, this.materials.ceramicEspresso);
    saucer.castShadow = true;
    saucer.receiveShadow = true;
    cupGroup.add(saucer);

    // Subtle brass rim accent on saucer
    const saucerRimGeom = this.trackGeom(new THREE.TorusGeometry(2.01, 0.018, 8, 40));
    saucerRimGeom.rotateX(Math.PI / 2);
    const saucerRim = new THREE.Mesh(saucerRimGeom, this.materials.agedBrass);
    saucerRim.position.y = 0.37;
    cupGroup.add(saucerRim);

    // Sculpted Lathe ceramic espresso cup
    const cupPts = [
      new THREE.Vector2(0.0, 0.14),
      new THREE.Vector2(0.84, 0.14),
      new THREE.Vector2(1.08, 0.55),
      new THREE.Vector2(1.24, 1.32),
      new THREE.Vector2(1.3, 1.92),
      new THREE.Vector2(1.21, 1.94),
      new THREE.Vector2(1.13, 1.3),
      new THREE.Vector2(0.94, 0.42),
      new THREE.Vector2(0.0, 0.32),
    ];
    const cupGeom = this.trackGeom(new THREE.LatheGeometry(cupPts, 36));
    const cup = new THREE.Mesh(cupGeom, this.materials.ceramicEspresso);
    cup.castShadow = true;
    cup.receiveShadow = true;
    cupGroup.add(cup);

    // Curved cup handle
    const handleCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(1.22, 1.62, 0),
      new THREE.Vector3(1.78, 1.56, 0),
      new THREE.Vector3(1.86, 1.05, 0),
      new THREE.Vector3(1.52, 0.66, 0),
      new THREE.Vector3(1.06, 0.68, 0),
    ]);
    const handleGeom = this.trackGeom(new THREE.TubeGeometry(handleCurve, 24, 0.1, 10, false));
    const handle = new THREE.Mesh(handleGeom, this.materials.ceramicEspresso);
    handle.castShadow = true;
    cupGroup.add(handle);

    // Espresso surface disc with warm crema sheen
    const liquidGeom = this.trackGeom(new THREE.CircleGeometry(1.16, 32));
    liquidGeom.rotateX(-Math.PI / 2);
    const liquid = new THREE.Mesh(liquidGeom, this.materials.espressoLiquid);
    liquid.position.y = 1.68;
    cupGroup.add(liquid);

    // Gold espresso cup rim accent
    const cupRimGeom = this.trackGeom(new THREE.TorusGeometry(1.255, 0.016, 8, 36));
    cupRimGeom.rotateX(Math.PI / 2);
    const cupRim = new THREE.Mesh(cupRimGeom, this.materials.agedBrass);
    cupRim.position.y = 1.93;
    cupGroup.add(cupRim);

    // Exported steam anchor point directly above coffee surface
    this.steamAnchor.set(cx, deskY + 1.85, cz);

    this.group.add(cupGroup);
  }

  private buildDeskLamp(deskY: number): void {
    const lampGroup = new THREE.Group();
    lampGroup.name = 'ArticulatedDeskLamp';
    lampGroup.position.set(-16.8, deskY, 1.8);
    lampGroup.rotation.y = 0.42;

    // Stepped weighted circular base (Lathe)
    const basePts = [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(2.3, 0),
      new THREE.Vector2(2.3, 0.24),
      new THREE.Vector2(2.05, 0.36),
      new THREE.Vector2(1.45, 0.5),
      new THREE.Vector2(0.5, 0.62),
      new THREE.Vector2(0, 0.62),
    ];
    const baseGeom = this.trackGeom(new THREE.LatheGeometry(basePts, 32));
    const base = new THREE.Mesh(baseGeom, this.materials.brushedGraphite);
    base.castShadow = true;
    base.receiveShadow = true;
    lampGroup.add(base);

    // Brass collar ring at base
    const collarGeom = this.trackGeom(new THREE.TorusGeometry(2.16, 0.045, 10, 32));
    collarGeom.rotateX(Math.PI / 2);
    const collar = new THREE.Mesh(collarGeom, this.materials.agedBrass);
    collar.position.y = 0.27;
    lampGroup.add(collar);

    // Lower articulated brass arm
    const lowerArmCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.55, 0),
      new THREE.Vector3(-1.8, 5.2, 0),
      new THREE.Vector3(-2.6, 8.8, 0),
    ]);
    const lowerArmGeom = this.trackGeom(new THREE.TubeGeometry(lowerArmCurve, 20, 0.14, 10, false));
    const lowerArm = new THREE.Mesh(lowerArmGeom, this.materials.agedBrass);
    lowerArm.castShadow = true;
    lampGroup.add(lowerArm);

    // Elbow joint knob
    const jointGeom = this.trackGeom(new THREE.CylinderGeometry(0.32, 0.32, 0.48, 18));
    jointGeom.rotateX(Math.PI / 2);
    const elbow = new THREE.Mesh(jointGeom, this.materials.agedBrass);
    elbow.position.set(-2.6, 8.8, 0);
    lampGroup.add(elbow);

    // Upper articulated arm sweeping toward PC & desk
    const upperArmCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-2.6, 8.8, 0),
      new THREE.Vector3(-0.6, 12.2, 0),
      new THREE.Vector3(2.2, 13.4, 0),
    ]);
    const upperArmGeom = this.trackGeom(new THREE.TubeGeometry(upperArmCurve, 20, 0.12, 10, false));
    const upperArm = new THREE.Mesh(upperArmGeom, this.materials.agedBrass);
    upperArm.castShadow = true;
    lampGroup.add(upperArm);

    // Lamp shade assembly angled down-right
    const shadePivot = new THREE.Group();
    shadePivot.position.set(2.4, 13.25, 0);
    shadePivot.rotation.z = 0.52;

    const shadePts = [
      new THREE.Vector2(0.0, 1.35),
      new THREE.Vector2(0.62, 1.3),
      new THREE.Vector2(0.82, 0.72),
      new THREE.Vector2(1.45, -0.35),
      new THREE.Vector2(2.35, -1.65),
      new THREE.Vector2(2.24, -1.68),
      new THREE.Vector2(1.36, -0.4),
      new THREE.Vector2(0.68, 0.72),
    ];
    const shadeGeom = this.trackGeom(new THREE.LatheGeometry(shadePts, 32));
    const shade = new THREE.Mesh(shadeGeom, this.materials.brushedGraphite);
    shade.castShadow = true;
    shadePivot.add(shade);

    // Brass shade neck & rim accent
    const rimGeom = this.trackGeom(new THREE.TorusGeometry(2.3, 0.04, 10, 32));
    rimGeom.rotateX(Math.PI / 2);
    const shadeRim = new THREE.Mesh(rimGeom, this.materials.agedBrass);
    shadeRim.position.y = -1.66;
    shadePivot.add(shadeRim);

    // Glowing Edison bulb inside shade
    this.lampBulbMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#fff4d6',
        emissive: new THREE.Color('#ffcc78'),
        emissiveIntensity: 3.2,
        roughness: 0.15,
      })
    );
    const bulbGeom = this.trackGeom(new THREE.SphereGeometry(0.62, 20, 16));
    const bulb = new THREE.Mesh(bulbGeom, this.lampBulbMat);
    bulb.position.y = -0.55;
    shadePivot.add(bulb);

    // Soft warm lamp pool point light on the desk
    this.lampPoolLight = new THREE.PointLight('#ffbe66', 18, 28, 1.6);
    this.lampPoolLight.position.set(0, -1.8, 0);
    shadePivot.add(this.lampPoolLight);

    lampGroup.add(shadePivot);
    this.group.add(lampGroup);
  }

  private buildLeftCollectibles(deskY: number): void {
    const colGroup = new THREE.Group();
    colGroup.name = 'LeftDeskCollectibles';

    // Two stacked hardcover vintage books at (-14.4, deskY, 4.8)
    const b1Geom = this.trackGeom(new THREE.BoxGeometry(3.6, 0.56, 2.5));
    const b1 = new THREE.Mesh(b1Geom, this.materials.bookCovers[0]);
    b1.position.set(-14.4, deskY + 0.28, 4.8);
    b1.rotation.y = 0.12;
    b1.castShadow = true;
    b1.receiveShadow = true;
    colGroup.add(b1);

    const b2Geom = this.trackGeom(new THREE.BoxGeometry(3.2, 0.48, 2.2));
    const b2 = new THREE.Mesh(b2Geom, this.materials.bookCovers[3]);
    b2.position.set(-14.3, deskY + 0.8, 4.75);
    b2.rotation.y = -0.06;
    b2.castShadow = true;
    b2.receiveShadow = true;
    colGroup.add(b2);

    // Brass Armillary Sphere resting atop the stacked books
    const armGroup = new THREE.Group();
    armGroup.position.set(-14.3, deskY + 1.04, 4.75);

    const pedPts = [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(0.76, 0),
      new THREE.Vector2(0.68, 0.16),
      new THREE.Vector2(0.24, 0.34),
      new THREE.Vector2(0.14, 0.92),
      new THREE.Vector2(0.28, 1.02),
      new THREE.Vector2(0, 1.02),
    ];
    const pedGeom = this.trackGeom(new THREE.LatheGeometry(pedPts, 24));
    const ped = new THREE.Mesh(pedGeom, this.materials.agedBrass);
    ped.castShadow = true;
    armGroup.add(ped);

    const sphereCenterY = 2.15;
    const ringConfigs: [number, number, number, number][] = [
      [1.12, 0.04, 0, 0],
      [1.06, 0.036, Math.PI / 2, 0.35],
      [0.98, 0.032, Math.PI / 3, -0.52],
      [0.88, 0.03, -Math.PI / 4, 0.85],
    ];
    for (const [r, tube, rx, ry] of ringConfigs) {
      const rGeom = this.trackGeom(new THREE.TorusGeometry(r, tube, 10, 36));
      const ring = new THREE.Mesh(rGeom, this.materials.agedBrass);
      ring.position.y = sphereCenterY;
      ring.rotation.set(rx, ry, 0.25);
      ring.castShadow = true;
      armGroup.add(ring);
    }

    const coreGeom = this.trackGeom(new THREE.SphereGeometry(0.22, 16, 12));
    const core = new THREE.Mesh(coreGeom, this.materials.polishedCopper);
    core.position.y = sphereCenterY;
    armGroup.add(core);

    const axisGeom = this.trackGeom(new THREE.CylinderGeometry(0.024, 0.024, 2.5, 8));
    const axis = new THREE.Mesh(axisGeom, this.materials.agedBrass);
    axis.position.y = sphereCenterY;
    axis.rotation.z = 0.41;
    armGroup.add(axis);
    colGroup.add(armGroup);

    // Small glass apothecary vase with botanical sprig on far-left front
    const vaseGroup = new THREE.Group();
    vaseGroup.position.set(-16.5, deskY, 6.6);

    const vasePts = [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(0.72, 0),
      new THREE.Vector2(0.82, 0.35),
      new THREE.Vector2(0.84, 1.95),
      new THREE.Vector2(0.62, 2.38),
      new THREE.Vector2(0.46, 2.68),
      new THREE.Vector2(0.52, 2.86),
      new THREE.Vector2(0.44, 2.86),
    ];
    const vaseGeom = this.trackGeom(new THREE.LatheGeometry(vasePts, 28));
    const vaseMesh = new THREE.Mesh(vaseGeom, this.materials.canopyGlass);
    vaseGroup.add(vaseMesh);

    // Branching botanical stems + instanced leaves
    const stemCurves = [
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.3, 0),
        new THREE.Vector3(0.08, 2.6, 0.05),
        new THREE.Vector3(0.65, 4.6, 0.15),
        new THREE.Vector3(1.45, 5.7, 0.3),
      ]),
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.04, 0.35, -0.04),
        new THREE.Vector3(-0.1, 2.7, -0.05),
        new THREE.Vector3(-0.68, 4.35, 0.2),
        new THREE.Vector3(-1.2, 5.4, 0.35),
      ]),
    ];
    for (const sc of stemCurves) {
      const sGeom = this.trackGeom(new THREE.TubeGeometry(sc, 16, 0.035, 6, false));
      const stem = new THREE.Mesh(sGeom, this.materials.foliageDarkGreen);
      vaseGroup.add(stem);
    }

    const leafGeom = this.trackGeom(new THREE.SphereGeometry(0.28, 10, 8));
    leafGeom.scale(1.6, 0.25, 0.72);
    const leafCoords: [number, number, number, number][] = [
      [0.45, 3.6, 0.18, 0.4],
      [0.85, 4.4, 0.05, -0.35],
      [1.18, 5.1, 0.28, 0.5],
      [1.52, 5.75, 0.32, 0.2],
      [-0.45, 3.7, 0.1, -0.5],
      [-0.85, 4.5, 0.25, 0.3],
      [-1.24, 5.45, 0.36, -0.25],
      [0.12, 4.2, -0.22, 0.8],
    ];
    const leaves = new THREE.InstancedMesh(
      leafGeom,
      this.materials.foliageDarkGreen,
      leafCoords.length
    );
    const dummy = new THREE.Object3D();
    leafCoords.forEach(([x, y, z, rz], idx) => {
      dummy.position.set(x, y, z);
      dummy.rotation.set(0.25, idx * 0.85, rz);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      leaves.setMatrixAt(idx, dummy.matrix);
    });
    leaves.instanceMatrix.needsUpdate = true;
    vaseGroup.add(leaves);

    colGroup.add(vaseGroup);
    this.group.add(colGroup);
  }

  private buildStudioBackdropAndWindow(deskY: number): void {
    const bgGroup = new THREE.Group();
    bgGroup.name = 'StudioBackdrop';

    // Dark matte studio back wall
    const wallGeom = this.trackGeom(new THREE.PlaneGeometry(78, 36));
    const backWall = new THREE.Mesh(wallGeom, this.materials.studioWallDark);
    backWall.position.set(0, deskY + 14, -15.5);
    bgGroup.add(backWall);

    // Recessed rainy window pane with warm golden bokeh on back-left (ref-b)
    const winW = 15.5;
    const winH = 19.0;
    const winX = -17.5;
    const winY = deskY + 10.2;
    const winZ = -14.8;

    const paneGeom = this.trackGeom(new THREE.PlaneGeometry(winW, winH));
    const pane = new THREE.Mesh(paneGeom, this.materials.rainyWindowBackdrop);
    pane.position.set(winX, winY, winZ);
    bgGroup.add(pane);

    // Dark window casing & grid mullions
    const mullionVGeom = this.trackGeom(new THREE.BoxGeometry(0.32, winH + 0.4, 0.4));
    for (const mx of [-winW / 2, -winW / 6, winW / 6, winW / 2]) {
      const bar = new THREE.Mesh(mullionVGeom, this.materials.darkChassisInner);
      bar.position.set(winX + mx, winY, winZ + 0.16);
      bgGroup.add(bar);
    }

    const mullionHGeom = this.trackGeom(new THREE.BoxGeometry(winW + 0.5, 0.32, 0.4));
    for (const my of [-winH / 2, -winH / 6, winH / 6, winH / 2]) {
      const bar = new THREE.Mesh(mullionHGeom, this.materials.darkChassisInner);
      bar.position.set(winX, winY + my, winZ + 0.16);
      bgGroup.add(bar);
    }

    this.group.add(bgGroup);
  }

  private buildRightBookshelf(deskY: number): void {
    const shelfGroup = new THREE.Group();
    shelfGroup.name = 'StudioBookshelf';
    shelfGroup.position.set(17.2, deskY, -9.8);

    const width = 8.4;
    const depth = 3.2;
    const height = 17.5;

    // Two vertical dark steel uprights
    const uprightGeom = this.trackGeom(new THREE.BoxGeometry(0.28, height, depth));
    for (const sx of [-width / 2, width / 2]) {
      const post = new THREE.Mesh(uprightGeom, this.materials.darkChassisInner);
      post.position.set(sx, height / 2, 0);
      shelfGroup.add(post);
    }

    // 3 Dark walnut horizontal shelves with subtle warm under-shelf LED bar
    const shelfYs = [3.6, 8.8, 13.8];
    const plankGeom = this.trackGeom(new THREE.BoxGeometry(width, 0.32, depth));
    const stripGeom = this.trackGeom(new THREE.BoxGeometry(width - 0.8, 0.06, 0.14));

    for (const sy of shelfYs) {
      const plank = new THREE.Mesh(plankGeom, this.materials.walnutDesk);
      plank.position.set(0, sy, 0);
      plank.receiveShadow = true;
      shelfGroup.add(plank);

      const stripMat = this.trackMat(
        new THREE.MeshStandardMaterial({
          color: '#ffdf9e',
          emissive: new THREE.Color('#ffba5e'),
          emissiveIntensity: 1.6,
          roughness: 0.3,
        })
      );
      this.shelfStripMats.push(stripMat);
      const strip = new THREE.Mesh(stripGeom, stripMat);
      strip.position.set(0, sy - 0.18, -depth * 0.32);
      shelfGroup.add(strip);
    }

    // Softly glowing antique desk globe on lower shelf (y = 3.76)
    const globeGroup = new THREE.Group();
    globeGroup.position.set(1.2, 3.76, 0.1);

    const gStandPts = [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(0.85, 0),
      new THREE.Vector2(0.75, 0.2),
      new THREE.Vector2(0.24, 0.45),
      new THREE.Vector2(0.16, 1.0),
      new THREE.Vector2(0, 1.0),
    ];
    const gStandGeom = this.trackGeom(new THREE.LatheGeometry(gStandPts, 24));
    const gStand = new THREE.Mesh(gStandGeom, this.materials.agedBrass);
    globeGroup.add(gStand);

    const arcGeom = this.trackGeom(new THREE.TorusGeometry(1.75, 0.06, 10, 32, Math.PI * 1.12));
    const arc = new THREE.Mesh(arcGeom, this.materials.agedBrass);
    arc.position.y = 2.5;
    arc.rotation.z = -Math.PI * 0.56;
    globeGroup.add(arc);

    const globeSphereGeom = this.trackGeom(new THREE.SphereGeometry(1.52, 28, 22));
    const globeSphere = new THREE.Mesh(globeSphereGeom, this.materials.antiqueGlobe);
    globeSphere.position.y = 2.5;
    globeSphere.rotation.set(0.32, -0.8, 0.18);
    globeGroup.add(globeSphere);

    this.globeLight = new THREE.PointLight('#ffca74', 6.5, 11, 1.8);
    this.globeLight.position.set(0, 2.5, 1.2);
    globeGroup.add(this.globeLight);
    shelfGroup.add(globeGroup);

    // Row of hardcover books beside the globe
    const bookHeights = [2.45, 2.75, 2.25, 2.6, 2.35, 2.55];
    let bx = -3.45;
    bookHeights.forEach((bh, idx) => {
      const bw = 0.42;
      const bGeom = this.trackGeom(new THREE.BoxGeometry(bw, bh, 1.9));
      const bMesh = new THREE.Mesh(
        bGeom,
        this.materials.bookCovers[idx % this.materials.bookCovers.length]
      );
      bMesh.position.set(bx, 3.76 + bh / 2, 0.05);
      shelfGroup.add(bMesh);

      // Gold spine band
      const bandGeom = this.trackGeom(new THREE.BoxGeometry(bw + 0.01, 0.08, 0.04));
      const band = new THREE.Mesh(bandGeom, this.materials.agedBrass);
      band.position.set(bx, 3.76 + bh * 0.78, 1.0);
      shelfGroup.add(band);

      bx += bw + 0.05;
    });

    // Vintage miniature camera on middle shelf (y = 8.96)
    const camGroup = new THREE.Group();
    camGroup.position.set(0.2, 8.96, 0.15);
    camGroup.rotation.y = -0.22;

    const camBodyGeom = this.trackGeom(new THREE.BoxGeometry(2.7, 1.38, 1.05));
    const camBody = new THREE.Mesh(camBodyGeom, this.materials.matteBlackRubber);
    camBody.position.y = 0.72;
    camGroup.add(camBody);

    const camTopGeom = this.trackGeom(new THREE.BoxGeometry(2.74, 0.36, 1.08));
    const camTop = new THREE.Mesh(camTopGeom, this.materials.brushedSilver);
    camTop.position.y = 1.54;
    camGroup.add(camTop);

    // Stepped vintage camera lens barrel (Lathe)
    const lensPts = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.62, 0.0),
      new THREE.Vector2(0.62, 0.34),
      new THREE.Vector2(0.56, 0.42),
      new THREE.Vector2(0.58, 0.85),
      new THREE.Vector2(0.46, 0.88),
      new THREE.Vector2(0.42, 0.76),
      new THREE.Vector2(0.0, 0.76),
    ];
    const lensGeom = this.trackGeom(new THREE.LatheGeometry(lensPts, 28));
    lensGeom.rotateX(Math.PI / 2);
    const lens = new THREE.Mesh(lensGeom, this.materials.darkGunmetal);
    lens.position.set(0.12, 0.78, 0.52);
    camGroup.add(lens);

    const lensRingGeom = this.trackGeom(new THREE.TorusGeometry(0.55, 0.035, 8, 28));
    const lensRing = new THREE.Mesh(lensRingGeom, this.materials.brushedSilver);
    lensRing.position.set(0.12, 0.78, 1.34);
    camGroup.add(lensRing);

    const dialGeom = this.trackGeom(new THREE.CylinderGeometry(0.22, 0.22, 0.24, 18));
    const dial = new THREE.Mesh(dialGeom, this.materials.brushedSilver);
    dial.position.set(-0.92, 1.82, 0.0);
    camGroup.add(dial);

    shelfGroup.add(camGroup);

    this.group.add(shelfGroup);
  }

  private roundedRectShape(width: number, height: number, radius: number): THREE.Shape {
    const s = new THREE.Shape();
    const hw = width / 2;
    const hh = height / 2;
    const r = Math.min(radius, hw * 0.45, hh * 0.45);
    s.moveTo(-hw + r, -hh);
    s.lineTo(hw - r, -hh);
    s.quadraticCurveTo(hw, -hh, hw, -hh + r);
    s.lineTo(hw, hh - r);
    s.quadraticCurveTo(hw, hh, hw - r, hh);
    s.lineTo(-hw + r, hh);
    s.quadraticCurveTo(-hw, hh, -hw, hh - r);
    s.lineTo(-hw, -hh + r);
    s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
    return s;
  }

  dispose(): void {
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
  }
}
