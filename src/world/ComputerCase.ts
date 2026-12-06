import * as THREE from 'three';
import { CASE_BOUNDS } from '@/core/WorldLayout';
import { mergeStaticGroupMeshes, type MaterialLibrary } from '@/materials/MaterialLibrary';

/**
 * Premium chamfered brushed-graphite aluminum mid-tower computer case
 * wrapping CASE_BOUNDS (matching ref-b-exterior.jpg):
 * - Extruded chamfered front perimeter bezel with recessed hex socket bolts
 * - Brushed-silver inner glass surround lip
 * - Honeycomb side ventilation grille on the right panel
 * - Machined-aluminum & rubber cylindrical feet (y = -1.35..-0.9)
 * - Tempered front glass panel at z = +6.0 with setGlassOpacity & setGlassVisible
 */
export class ComputerCase {
  readonly group = new THREE.Group();

  private readonly materials: MaterialLibrary;
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  private frontGlassMesh: THREE.Mesh | null = null;
  private glassHighlightMesh: THREE.Mesh | null = null;
  private glassBaseVisible = true;
  private glassOpacityFactor = 1.0;

  constructor(materials: MaterialLibrary) {
    this.materials = materials;
    this.group.name = 'ComputerCase';
    this.build();
  }

  /**
   * Smoothly adjusts front tempered glass opacity (0..1) — used during the
   * cinematic intro fly-through into the PC interior.
   */
  setGlassOpacity(alpha: number): void {
    this.glassOpacityFactor = THREE.MathUtils.clamp(alpha, 0, 1);
    this.syncGlassState();
  }

  setGlassVisible(visible: boolean): void {
    this.glassBaseVisible = visible;
    this.syncGlassState();
  }

  private syncGlassState(): void {
    const effective = this.glassBaseVisible ? this.glassOpacityFactor : 0;
    const isVisible = effective > 0.01;

    if (this.frontGlassMesh) {
      this.frontGlassMesh.visible = isVisible;
      const mat = this.materials.temperedCaseGlass;
      // The interactive pane is alpha blended, so a transmissive pane's opacity
      // would lay a diffuse haze over the compartment at the same setting.
      mat.opacity = (mat.transmission > 0 ? 0.14 : 0.034) * effective;
    }
    if (this.glassHighlightMesh) {
      this.glassHighlightMesh.visible = isVisible;
      const mat = this.glassHighlightMesh.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.085 * effective;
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
    const staticShell = new THREE.Group();
    staticShell.name = 'ChassisStaticShell';
    this.group.add(staticShell);

    this.buildMainShell(staticShell);
    this.buildFrontChamferedBezel(staticShell);
    this.buildRightHoneycombVentPanel(staticShell);
    this.buildMachinedFeet(staticShell);

    // Merge static chassis geometry by material for low draw calls
    mergeStaticGroupMeshes(staticShell, this.ownedGeometries);

    this.buildHexSocketBolts();
    this.buildTemperedFrontGlass();
  }

  private buildMainShell(target: THREE.Group): void {
    const minX = CASE_BOUNDS.exteriorMinX; // -10.6
    const maxX = CASE_BOUNDS.exteriorMaxX; // +10.6
    const minY = CASE_BOUNDS.exteriorMinY; // -0.9
    const maxY = CASE_BOUNDS.exteriorMaxY; // 14.6
    const minZ = CASE_BOUNDS.exteriorMinZ; // -6.4
    const maxZ = CASE_BOUNDS.exteriorMaxZ; // +6.4

    const width = maxX - minX; // 21.2
    const height = maxY - minY; // 15.5
    const depth = maxZ - minZ; // 12.8
    const centerY = (minY + maxY) / 2; // 6.85
    const centerZ = (minZ + maxZ) / 2; // 0

    // Bottom chassis deck / PSU shroud (y = -0.9..0.0)
    const bottomGeom = this.trackGeom(new THREE.BoxGeometry(width - 0.3, 0.88, depth - 0.3));
    const bottom = new THREE.Mesh(bottomGeom, this.materials.brushedGraphite);
    bottom.position.set(0, -0.46, centerZ);
    bottom.castShadow = true;
    bottom.receiveShadow = true;
    target.add(bottom);

    // Subtle warm under-case edge light strip along bottom perimeter (ref-b)
    const underStripGeom = this.trackGeom(new THREE.BoxGeometry(width - 1.4, 0.05, 0.08));
    const underStrip = new THREE.Mesh(underStripGeom, this.materials.stairRiserGlow);
    underStrip.position.set(0, minY + 0.04, maxZ - 0.32);
    target.add(underStrip);

    // Top roof chassis slab (y = 14.0..14.6)
    const topGeom = this.trackGeom(new THREE.BoxGeometry(width - 0.3, 0.62, depth - 0.3));
    const top = new THREE.Mesh(topGeom, this.materials.brushedGraphite);
    top.position.set(0, maxY - 0.31, centerZ);
    top.castShadow = true;
    top.receiveShadow = true;
    target.add(top);

    // Top brushed chamfer edge trim strips
    const topRailGeom = this.trackGeom(new THREE.BoxGeometry(width - 0.7, 0.14, 0.18));
    const topFrontRail = new THREE.Mesh(topRailGeom, this.materials.chamferTrimMetal);
    topFrontRail.position.set(0, maxY + 0.01, maxZ - 0.25);
    target.add(topFrontRail);

    // Rear solid aluminum backplate closing z = -6.4..-5.95
    const rearGeom = this.trackGeom(new THREE.BoxGeometry(width - 0.2, height - 0.2, 0.45));
    const rear = new THREE.Mesh(rearGeom, this.materials.darkChassisInner);
    rear.position.set(0, centerY, minZ + 0.22);
    rear.receiveShadow = true;
    target.add(rear);

    // Left outer wall (x = -10.6..-10.0) fully closing left interior against follow-train cameras
    const leftWallGeom = this.trackGeom(new THREE.BoxGeometry(0.62, height - 0.15, depth - 0.15));
    const leftWall = new THREE.Mesh(leftWallGeom, this.materials.brushedGraphite);
    leftWall.position.set(minX + 0.31, centerY, centerZ);
    leftWall.castShadow = true;
    leftWall.receiveShadow = true;
    target.add(leftWall);

    // Full-coverage brushed dark-gunmetal inner left, right & ceiling structural liner panels
    // (eliminates any blank black void visible in 10-train-follow!)
    const innerLeft = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.08, 14.4, depth - 0.2)),
      this.materials.darkChassisInner
    );
    innerLeft.position.set(CASE_BOUNDS.interiorMinX - 0.04, 7.0, 0);
    innerLeft.receiveShadow = true;
    target.add(innerLeft);

    // Subtle vertical structural acoustic ribs along the left inner wall so close-ups have detail
    const ribGeom = this.trackGeom(new THREE.BoxGeometry(0.14, 13.8, 0.24));
    for (const rz of [-4.2, -2.0, 0.2, 2.4, 4.4]) {
      const rib = new THREE.Mesh(ribGeom, this.materials.brushedGraphite);
      rib.position.set(CASE_BOUNDS.interiorMinX + 0.03, 7.0, rz);
      target.add(rib);
    }

    const innerRight = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.06, 14.4, depth - 0.2)),
      this.materials.darkChassisInner
    );
    innerRight.position.set(CASE_BOUNDS.interiorMaxX + 0.04, 7.0, 0);
    target.add(innerRight);

    const innerCeiling = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(20.2, 0.08, depth - 0.2)),
      this.materials.darkChassisInner
    );
    innerCeiling.position.set(0, CASE_BOUNDS.interiorMaxY + 0.02, 0);
    target.add(innerCeiling);

    // 4 Chamfered vertical corner structural pillars
    const pillarGeom = this.trackGeom(new THREE.CylinderGeometry(0.46, 0.46, height - 0.4, 8));
    pillarGeom.rotateY(Math.PI / 8);
    const cornerCoords: [number, number][] = [
      [minX + 0.32, minZ + 0.32],
      [maxX - 0.32, minZ + 0.32],
      [minX + 0.32, maxZ - 0.32],
      [maxX - 0.32, maxZ - 0.32],
    ];
    for (const [cx, cz] of cornerCoords) {
      const pillar = new THREE.Mesh(pillarGeom, this.materials.brushedGraphite);
      pillar.position.set(cx, centerY, cz);
      pillar.castShadow = true;
      target.add(pillar);
    }
  }

  private buildFrontChamferedBezel(target: THREE.Group): void {
    const outerHW = 10.6;
    const outerMinY = -0.9;
    const outerMaxY = 14.6;
    const chamfer = 0.65;

    const outer = new THREE.Shape();
    outer.moveTo(-outerHW + chamfer, outerMinY);
    outer.lineTo(outerHW - chamfer, outerMinY);
    outer.lineTo(outerHW, outerMinY + chamfer);
    outer.lineTo(outerHW, outerMaxY - chamfer);
    outer.lineTo(outerHW - chamfer, outerMaxY);
    outer.lineTo(-outerHW + chamfer, outerMaxY);
    outer.lineTo(-outerHW, outerMaxY - chamfer);
    outer.lineTo(-outerHW, outerMinY + chamfer);
    outer.closePath();

    // Inner glass aperture cutout
    const innerHW = 9.75;
    const innerMinY = -0.08;
    const innerMaxY = 13.78;
    const innerCh = 0.42;

    const hole = new THREE.Path();
    hole.moveTo(-innerHW + innerCh, innerMinY);
    hole.lineTo(innerHW - innerCh, innerMinY);
    hole.lineTo(innerHW, innerMinY + innerCh);
    hole.lineTo(innerHW, innerMaxY - innerCh);
    hole.lineTo(innerHW - innerCh, innerMaxY);
    hole.lineTo(-innerHW + innerCh, innerMaxY);
    hole.lineTo(-innerHW, innerMaxY - innerCh);
    hole.lineTo(-innerHW, innerMinY + innerCh);
    hole.closePath();
    outer.holes.push(hole);

    const bezelGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(outer, {
        depth: 0.42,
        bevelEnabled: true,
        bevelThickness: 0.14,
        bevelSize: 0.12,
        bevelSegments: 3,
      })
    );
    const bezel = new THREE.Mesh(bezelGeom, this.materials.brushedGraphite);
    bezel.position.set(0, 0, CASE_BOUNDS.frontGlassZ - 0.14);
    bezel.castShadow = true;
    bezel.receiveShadow = true;
    target.add(bezel);

    // Outer chamfered brushed-silver metallic accent rim catching studio light (ref-b!)
    const rimOuter = new THREE.Shape();
    const roHW = outerHW + 0.04;
    const roMinY = outerMinY - 0.04;
    const roMaxY = outerMaxY + 0.04;
    rimOuter.moveTo(-roHW + chamfer, roMinY);
    rimOuter.lineTo(roHW - chamfer, roMinY);
    rimOuter.lineTo(roHW, roMinY + chamfer);
    rimOuter.lineTo(roHW, roMaxY - chamfer);
    rimOuter.lineTo(roHW - chamfer, roMaxY);
    rimOuter.lineTo(-roHW + chamfer, roMaxY);
    rimOuter.lineTo(-roHW, roMaxY - chamfer);
    rimOuter.lineTo(-roHW, roMinY + chamfer);
    rimOuter.closePath();

    const rimHole = new THREE.Path();
    const riHW = outerHW - 0.14;
    const riMinY = outerMinY + 0.14;
    const riMaxY = outerMaxY - 0.14;
    const riCh = chamfer - 0.08;
    rimHole.moveTo(-riHW + riCh, riMinY);
    rimHole.lineTo(riHW - riCh, riMinY);
    rimHole.lineTo(riHW, riMinY + riCh);
    rimHole.lineTo(riHW, riMaxY - riCh);
    rimHole.lineTo(riHW - riCh, riMaxY);
    rimHole.lineTo(-riHW + riCh, riMaxY);
    rimHole.lineTo(-riHW, riMaxY - riCh);
    rimHole.lineTo(-riHW, riMinY + riCh);
    rimHole.closePath();
    rimOuter.holes.push(rimHole);

    const outerRim = new THREE.Mesh(
      this.trackGeom(
        new THREE.ExtrudeGeometry(rimOuter, {
          depth: 0.06,
          bevelEnabled: true,
          bevelThickness: 0.02,
          bevelSize: 0.02,
          bevelSegments: 2,
        })
      ),
      this.materials.chamferTrimMetal
    );
    outerRim.position.set(0, 0, CASE_BOUNDS.frontGlassZ + 0.36);
    target.add(outerRim);

    // Inner machined brushed-silver trim lip around the glass cutout
    const lipOuter = new THREE.Shape();
    const lOutHW = innerHW + 0.16;
    const lOutMinY = innerMinY - 0.16;
    const lOutMaxY = innerMaxY + 0.16;
    lipOuter.moveTo(-lOutHW + innerCh, lOutMinY);
    lipOuter.lineTo(lOutHW - innerCh, lOutMinY);
    lipOuter.lineTo(lOutHW, lOutMinY + innerCh);
    lipOuter.lineTo(lOutHW, lOutMaxY - innerCh);
    lipOuter.lineTo(lOutHW - innerCh, lOutMaxY);
    lipOuter.lineTo(-lOutHW + innerCh, lOutMaxY);
    lipOuter.lineTo(-lOutHW, lOutMaxY - innerCh);
    lipOuter.lineTo(-lOutHW, lOutMinY + innerCh);
    lipOuter.closePath();
    lipOuter.holes.push(hole);

    const lipGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(lipOuter, {
        depth: 0.1,
        bevelEnabled: true,
        bevelThickness: 0.03,
        bevelSize: 0.03,
        bevelSegments: 2,
      })
    );
    const lip = new THREE.Mesh(lipGeom, this.materials.chamferTrimMetal);
    lip.position.set(0, 0, CASE_BOUNDS.frontGlassZ + 0.24);
    target.add(lip);
  }

  private buildHexSocketBolts(): void {
    // 10 visible recessed hex socket bolts around the front chamfered frame (ref-b)
    const boltPositions: [number, number][] = [
      [-10.12, 14.12],
      [-9.52, 14.24],
      [9.52, 14.24],
      [10.12, 14.12],
      [-10.12, -0.42],
      [-9.52, -0.54],
      [9.52, -0.54],
      [10.12, -0.42],
      [-10.22, 6.85],
      [10.22, 6.85],
      [0.0, 14.24],
      [0.0, -0.54],
    ];

    // Outer hex flange + recessed dark hex socket
    const flangeGeom = this.trackGeom(new THREE.CylinderGeometry(0.16, 0.18, 0.09, 6));
    flangeGeom.rotateX(Math.PI / 2);

    const socketGeom = this.trackGeom(new THREE.CylinderGeometry(0.08, 0.08, 0.11, 6));
    socketGeom.rotateX(Math.PI / 2);

    const flanges = new THREE.InstancedMesh(
      flangeGeom,
      this.materials.chamferTrimMetal,
      boltPositions.length
    );
    const sockets = new THREE.InstancedMesh(
      socketGeom,
      this.materials.darkChassisInner,
      boltPositions.length
    );

    const dummy = new THREE.Object3D();
    const zFace = CASE_BOUNDS.frontGlassZ + 0.42;
    boltPositions.forEach(([x, y], i) => {
      dummy.position.set(x, y, zFace);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      flanges.setMatrixAt(i, dummy.matrix);

      dummy.position.set(x, y, zFace + 0.015);
      dummy.updateMatrix();
      sockets.setMatrixAt(i, dummy.matrix);
    });
    flanges.instanceMatrix.needsUpdate = true;
    sockets.instanceMatrix.needsUpdate = true;

    this.group.add(flanges, sockets);
  }

  private buildRightHoneycombVentPanel(target: THREE.Group): void {
    const rightX = CASE_BOUNDS.exteriorMaxX; // +10.6
    const height = CASE_BOUNDS.exteriorMaxY - CASE_BOUNDS.exteriorMinY; // 15.5
    const depth = CASE_BOUNDS.exteriorMaxZ - CASE_BOUNDS.exteriorMinZ; // 12.8
    const centerY = (CASE_BOUNDS.exteriorMinY + CASE_BOUNDS.exteriorMaxY) / 2;

    // Frame with central vent cutout on the right side (X = +10.6)
    const outer = new THREE.Shape();
    const hd = depth / 2 - 0.18;
    const hh = height / 2 - 0.18;
    outer.moveTo(-hd, -hh);
    outer.lineTo(hd, -hh);
    outer.lineTo(hd, hh);
    outer.lineTo(-hd, hh);
    outer.closePath();

    const ventD = hd - 1.15;
    const ventH = hh - 1.25;
    const hole = new THREE.Path();
    hole.moveTo(-ventD, -ventH);
    hole.lineTo(ventD, -ventH);
    hole.lineTo(ventD, ventH);
    hole.lineTo(-ventD, ventH);
    hole.closePath();
    outer.holes.push(hole);

    const frameGeom = this.trackGeom(
      new THREE.ExtrudeGeometry(outer, {
        depth: 0.45,
        bevelEnabled: true,
        bevelThickness: 0.06,
        bevelSize: 0.06,
        bevelSegments: 2,
      })
    );
    frameGeom.rotateY(Math.PI / 2);
    const rightFrame = new THREE.Mesh(frameGeom, this.materials.brushedGraphite);
    rightFrame.position.set(rightX - 0.46, centerY, 0);
    rightFrame.castShadow = true;
    rightFrame.receiveShadow = true;
    target.add(rightFrame);

    // Dark honeycomb ventilation grille inside cutout
    const grilleGeom = this.trackGeom(new THREE.PlaneGeometry(ventD * 2 + 0.1, ventH * 2 + 0.1));
    grilleGeom.rotateY(Math.PI / 2);
    const grille = new THREE.Mesh(grilleGeom, this.materials.honeycombGrille);
    grille.position.set(rightX - 0.12, centerY, 0);
    target.add(grille);

    // Subtle warm interior light bleed strip visible through honeycomb mesh (ref-b)
    const bleedMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffb85c',
        transparent: true,
        opacity: 0.2,
        side: THREE.DoubleSide,
      })
    );
    const bleedGeom = this.trackGeom(new THREE.PlaneGeometry(2.6, 5.2));
    bleedGeom.rotateY(Math.PI / 2);
    const bleed = new THREE.Mesh(bleedGeom, bleedMat);
    bleed.position.set(rightX - 0.34, 4.4, -0.5);
    target.add(bleed);
  }

  private buildMachinedFeet(target: THREE.Group): void {
    // 4 Cylindrical machined-aluminum & rubber feet spanning y = -1.35..-0.9
    const footPts = [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(0.84, 0),
      new THREE.Vector2(0.88, 0.12),
      new THREE.Vector2(0.88, 0.36),
      new THREE.Vector2(0.76, 0.45),
      new THREE.Vector2(0, 0.45),
    ];
    const footMetalGeom = this.trackGeom(new THREE.LatheGeometry(footPts, 28));
    const padGeom = this.trackGeom(new THREE.CylinderGeometry(0.85, 0.85, 0.08, 24));

    const footCoords: [number, number][] = [
      [-8.6, 4.6],
      [8.6, 4.6],
      [-8.6, -4.6],
      [8.6, -4.6],
    ];

    for (const [fx, fz] of footCoords) {
      const fGroup = new THREE.Group();
      fGroup.position.set(fx, CASE_BOUNDS.rubberFeetBottomY, fz);

      const pad = new THREE.Mesh(padGeom, this.materials.matteBlackRubber);
      pad.position.y = 0.04;
      fGroup.add(pad);

      const metal = new THREE.Mesh(footMetalGeom, this.materials.chamferTrimMetal);
      metal.position.y = 0.05;
      metal.castShadow = true;
      metal.receiveShadow = true;
      fGroup.add(metal);

      target.add(fGroup);
    }
  }

  private buildTemperedFrontGlass(): void {
    // Tempered glass pane spanning front aperture at z = +6.0
    const glassW = 19.65;
    const glassH = 14.0;
    const glassGeom = this.trackGeom(new THREE.PlaneGeometry(glassW, glassH));
    const glass = new THREE.Mesh(glassGeom, this.materials.temperedCaseGlass);
    glass.name = 'TemperedFrontGlass';
    glass.position.set(0, 6.85, CASE_BOUNDS.frontGlassZ + 0.08);
    glass.renderOrder = 20;
    this.frontGlassMesh = glass;
    this.group.add(glass);

    // Ultra-subtle feathered alpha-gradient studio glass sheen (zero hard polygon edges!)
    const sheenMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: this.materials.glassSheenTexture,
        transparent: true,
        opacity: 0.085,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    const sheenGeom = this.trackGeom(new THREE.PlaneGeometry(glassW - 0.1, glassH - 0.1));
    const sheen = new THREE.Mesh(sheenGeom, sheenMat);
    sheen.position.set(0, 6.85, CASE_BOUNDS.frontGlassZ + 0.12);
    sheen.renderOrder = 21;
    this.glassHighlightMesh = sheen;
    this.group.add(sheen);

    this.syncGlassState();
  }

  dispose(): void {
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
  }
}
