import * as THREE from 'three';
import type { EnvironmentalMaterialSet } from '@/materials/EnvironmentalMaterials';
import { mergeStaticGroupMeshes, type MaterialLibrary } from '@/materials/MaterialLibrary';
import type { PickableTarget, ScenarioConfig } from '@/types/contracts';
import { SpatialExclusionRegistry } from '@/world/SpatialPlacement';

export interface VerticalClearanceReport {
  readonly checkedPoints: number;
  readonly allClear: boolean;
  readonly blockedPoints: ReadonlyArray<{ label: string; x: number; y: number; z: number }>;
}

/**
 * Hardware-mounted vertical civilization layer bridging the dark upper PC zone
 * (y in [2.8, 11.5]) with grated steel service catwalks, caged access ladders,
 * diagonal backplane support brackets, inspection bulkhead lights, and overhead
 * trussed copper conduit trays — strictly clear of all ground & elevated trains
 * and never obscuring CPU, RAM, VRM, cooling fans, or camera sightlines.
 */
export class VerticalInfrastructure {
  readonly group = new THREE.Group();

  private readonly envMaterials: EnvironmentalMaterialSet;
  private readonly registry: SpatialExclusionRegistry;
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly pickables: PickableTarget[] = [];
  private readonly bulkheadMat: THREE.MeshStandardMaterial;

  private checkedPoints = 0;
  private readonly blockedPoints: Array<{ label: string; x: number; y: number; z: number }> = [];

  constructor(
    _materials: MaterialLibrary,
    envMaterials: EnvironmentalMaterialSet,
    registry: SpatialExclusionRegistry = new SpatialExclusionRegistry()
  ) {
    this.envMaterials = envMaterials;
    this.registry = registry;
    this.group.name = 'VerticalInfrastructure';

    this.bulkheadMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ffe8b8',
        emissive: new THREE.Color('#eba448'),
        emissiveIntensity: 1.05,
        roughness: 0.24,
        metalness: 0.08,
      })
    );

    this.buildRamDistrictServiceMezzanine();
    this.buildCpuMonumentInspectionGantry();
    this.buildVrmHeatPipeServiceWalkway();
    this.buildProcessorSquareCondenserBalcony();
    this.buildOverheadConduitAndCableBridges();

    // Merge all static vertical infrastructure by (material, castShadow, receiveShadow)
    // so total draw calls stay <= 10!
    mergeStaticGroupMeshes(this.group, this.ownedGeometries);
  }

  getPickables(): readonly PickableTarget[] {
    return this.pickables;
  }

  getClearanceReport(): VerticalClearanceReport {
    return {
      checkedPoints: this.checkedPoints,
      allClear: this.blockedPoints.length === 0,
      blockedPoints: this.blockedPoints,
    };
  }

  update(_dt: number, elapsedTime: number, scenario: ScenarioConfig): void {
    const pulse = 1.0 + Math.sin(elapsedTime * 1.7) * 0.04;
    this.bulkheadMat.emissiveIntensity = 1.05 * pulse * scenario.interiorLightMultiplier;
  }

  private trackGeom<T extends THREE.BufferGeometry>(geom: T): T {
    this.ownedGeometries.push(geom);
    return geom;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  private verifyPoint(label: string, x: number, y: number, z: number, radius = 0.08): boolean {
    this.checkedPoints++;
    const ok = this.registry.isElevatedPointClear(x, y, z, radius);
    if (!ok) {
      this.blockedPoints.push({ label, x, y, z });
    }
    return ok;
  }

  /**
   * Builds a modular grated steel catwalk span with I-beam side stringers,
   * toe-kick guard, tubular safety railings (brass top rail + steel mid-rail),
   * and diagonal support brackets anchored back toward the motherboard wall.
   */
  private createCatwalkSpan(options: {
    label: string;
    centerX: number;
    y: number;
    centerZ: number;
    length: number;
    depth: number;
    backplaneZ?: number;
    railingFront?: boolean;
    railingBack?: boolean;
    railingLeft?: boolean;
    railingRight?: boolean;
    bracketXs?: readonly number[];
    bulkheadXs?: readonly number[];
  }): THREE.Group {
    const {
      label,
      centerX,
      y,
      centerZ,
      length,
      depth,
      backplaneZ = -5.48,
      railingFront = true,
      railingBack = false,
      railingLeft = true,
      railingRight = true,
      bracketXs = [-length * 0.36, 0, length * 0.36],
      bulkheadXs = [],
    } = options;

    // Verify endpoints & center against train envelopes
    for (const sx of [-length * 0.45, 0, length * 0.45]) {
      this.verifyPoint(`${label}_deck`, centerX + sx, y, centerZ, 0.1);
    }

    const span = new THREE.Group();
    span.position.set(centerX, y, centerZ);

    // Perforated diamond-grate steel walkway surface
    const grateGeom = this.trackGeom(new THREE.PlaneGeometry(length - 0.04, depth - 0.04));
    grateGeom.rotateX(-Math.PI / 2);
    const grate = new THREE.Mesh(grateGeom, this.envMaterials.gratedCatwalk);
    grate.position.y = 0.014;
    grate.receiveShadow = true;
    span.add(grate);

    // Steel perimeter C-channel stringers + cross floor joists
    const longBeamGeom = this.trackGeom(new THREE.BoxGeometry(length, 0.038, 0.028));
    for (const bz of [-depth * 0.5, depth * 0.5]) {
      const beam = new THREE.Mesh(longBeamGeom, this.envMaterials.structuralSteel);
      beam.position.set(0, 0, bz);
      span.add(beam);
    }
    const crossCount = Math.max(3, Math.round(length / 0.55) + 1);
    const crossGeom = this.trackGeom(new THREE.BoxGeometry(0.024, 0.032, depth));
    for (let i = 0; i < crossCount; i++) {
      const jx = -length * 0.48 + (i / (crossCount - 1)) * length * 0.96;
      const joist = new THREE.Mesh(crossGeom, this.envMaterials.structuralSteel);
      joist.position.set(jx, -0.004, 0);
      span.add(joist);
    }

    // Subtle yellow safety toe-kick strip along front lip
    if (railingFront) {
      const kick = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(length - 0.02, 0.024, 0.008)),
        this.envMaterials.safetyStripeYellow
      );
      kick.position.set(0, 0.03, depth * 0.5 - 0.006);
      span.add(kick);
    }

    // Helper for tubular safety railings (brass top handrail + steel mid-rail + 4-sided stanchions)
    const railH = 0.24;
    const postGeom = this.trackGeom(new THREE.CylinderGeometry(0.009, 0.01, railH, 4));
    const addRailingRun = (x0: number, z0: number, x1: number, z1: number) => {
      const dx = x1 - x0;
      const dz = z1 - z0;
      const runLen = Math.hypot(dx, dz);
      if (runLen < 0.08) return;
      const midX = (x0 + x1) * 0.5;
      const midZ = (z0 + z1) * 0.5;
      const yaw = Math.atan2(dx, dz);

      const postSteps = Math.max(2, Math.round(runLen / 0.48) + 1);
      for (let i = 0; i < postSteps; i++) {
        const t = i / (postSteps - 1);
        const post = new THREE.Mesh(postGeom, this.envMaterials.structuralSteel);
        post.position.set(x0 + dx * t, railH * 0.5 + 0.015, z0 + dz * t);
        span.add(post);
      }

      const topBar = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.011, 0.011, runLen, 5)),
        this.envMaterials.satinBrassAccent
      );
      topBar.rotation.x = Math.PI / 2;
      topBar.rotation.z = -yaw;
      topBar.position.set(midX, railH + 0.015, midZ);
      span.add(topBar);

      const midBar = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.007, 0.007, runLen, 4)),
        this.envMaterials.structuralSteel
      );
      midBar.rotation.x = Math.PI / 2;
      midBar.rotation.z = -yaw;
      midBar.position.set(midX, railH * 0.52 + 0.015, midZ);
      span.add(midBar);
    };

    const hx = length * 0.5 - 0.015;
    const hz = depth * 0.5 - 0.015;
    if (railingFront) addRailingRun(-hx, hz, hx, hz);
    if (railingBack) addRailingRun(-hx, -hz, hx, -hz);
    if (railingLeft) addRailingRun(-hx, -hz, -hx, hz);
    if (railingRight) addRailingRun(hx, -hz, hx, hz);

    // Diagonal structural steel brackets anchored cleanly to rear backplane
    const wallOffset = backplaneZ - centerZ;
    if (wallOffset < -depth * 0.45) {
      const horizSpan = Math.abs(wallOffset) + depth * 0.3;
      const drop = Math.min(0.46, horizSpan * 0.65);
      const braceLen = Math.hypot(horizSpan, drop);
      const braceAngle = Math.atan2(drop, horizSpan);

      const braceGeom = this.trackGeom(new THREE.BoxGeometry(0.026, 0.03, braceLen));
      const plateGeom = this.trackGeom(new THREE.BoxGeometry(0.09, 0.14, 0.024));
      const topTieGeom = this.trackGeom(new THREE.BoxGeometry(0.026, 0.026, Math.abs(wallOffset) - depth * 0.4));

      for (const bx of bracketXs) {
        this.verifyPoint(`${label}_bracket`, centerX + bx, y - drop * 0.5, (centerZ + backplaneZ) * 0.5, 0.06);

        const plate = new THREE.Mesh(plateGeom, this.envMaterials.darkIronCast);
        plate.position.set(bx, -drop, wallOffset);
        span.add(plate);

        const brace = new THREE.Mesh(braceGeom, this.envMaterials.structuralSteel);
        brace.position.set(bx, -drop * 0.52, wallOffset + horizSpan * 0.5);
        brace.rotation.x = -braceAngle;
        span.add(brace);

        if (Math.abs(wallOffset) - depth * 0.4 > 0.06) {
          const tie = new THREE.Mesh(topTieGeom, this.envMaterials.structuralSteel);
          tie.position.set(bx, -0.01, wallOffset * 0.5 - depth * 0.25);
          span.add(tie);
        }
      }
    }

    // Miniature caged inspection bulkhead lights mounted on rear or stanchions
    const hoodGeom = this.trackGeom(new THREE.BoxGeometry(0.064, 0.044, 0.038));
    const lensGeom = this.trackGeom(new THREE.BoxGeometry(0.048, 0.028, 0.016));
    for (const lx of bulkheadXs) {
      const hood = new THREE.Mesh(hoodGeom, this.envMaterials.darkIronCast);
      hood.position.set(lx, railH + 0.02, -hz + 0.02);
      const lens = new THREE.Mesh(lensGeom, this.bulkheadMat);
      lens.position.set(lx, railH + 0.02, -hz + 0.036);
      span.add(hood, lens);
    }

    return span;
  }

  /**
   * Builds a vertical access ladder with side rails, rungs, and optional safety cage hoops.
   */
  private createAccessLadder(options: {
    label: string;
    x: number;
    z: number;
    bottomY: number;
    topY: number;
    facingYaw?: number;
    caged?: boolean;
  }): THREE.Group {
    const { label, x, z, bottomY, topY, facingYaw = 0, caged = true } = options;
    const height = Math.max(0.25, topY - bottomY);
    this.verifyPoint(`${label}_bot`, x, bottomY + 0.08, z, 0.06);
    this.verifyPoint(`${label}_top`, x, topY - 0.08, z, 0.06);

    const ladder = new THREE.Group();
    ladder.position.set(x, bottomY, z);
    ladder.rotation.y = facingYaw;

    const width = 0.16;
    const railGeom = this.trackGeom(new THREE.CylinderGeometry(0.008, 0.008, height + 0.18, 4));
    for (const rx of [-width * 0.5, width * 0.5]) {
      const rail = new THREE.Mesh(railGeom, this.envMaterials.structuralSteel);
      rail.position.set(rx, height * 0.5 + 0.09, 0);
      ladder.add(rail);
    }

    const rungCount = Math.max(3, Math.round(height / 0.12));
    const rungGeom = this.trackGeom(new THREE.CylinderGeometry(0.005, 0.005, width, 4));
    rungGeom.rotateZ(Math.PI / 2);
    for (let i = 0; i < rungCount; i++) {
      const ry = 0.08 + (i / Math.max(1, rungCount - 1)) * (height - 0.1);
      const rung = new THREE.Mesh(rungGeom, this.envMaterials.satinBrassAccent);
      rung.position.set(0, ry, 0);
      ladder.add(rung);
    }

    // Safety cage hoops for tall industrial ladders
    if (caged && height >= 0.75) {
      const hoopGeom = this.trackGeom(new THREE.TorusGeometry(0.115, 0.005, 4, 10, Math.PI * 1.25));
      const hoopCount = Math.max(2, Math.floor(height / 0.36));
      for (let i = 0; i < hoopCount; i++) {
        const hy = 0.35 + (i / Math.max(1, hoopCount - 1)) * (height - 0.3);
        const hoop = new THREE.Mesh(hoopGeom, this.envMaterials.structuralSteel);
        hoop.rotation.x = Math.PI / 2;
        hoop.rotation.z = -Math.PI * 0.125;
        hoop.position.set(0, hy, 0.06);
        ladder.add(hoop);
      }
      // Vertical cage tie straps
      const strapGeom = this.trackGeom(new THREE.CylinderGeometry(0.004, 0.004, height - 0.28, 4));
      for (const [sx, sz] of [
        [-0.095, 0.11],
        [0, 0.165],
        [0.095, 0.11],
      ]) {
        const strap = new THREE.Mesh(strapGeom, this.envMaterials.structuralSteel);
        strap.position.set(sx, height * 0.5 + 0.14, sz);
        ladder.add(strap);
      }
    }

    return ladder;
  }

  // -------------------------------------------------------------------------
  // 1. RAM District Service Mezzanine (y = 3.85, X in [3.1..6.0], Z = -4.25)
  // -------------------------------------------------------------------------
  private buildRamDistrictServiceMezzanine(): void {
    const mezzanine = new THREE.Group();
    mezzanine.name = 'RamDistrictServiceMezzanine';

    // Main grated steel catwalk linking the 4 Golden RAM Towers just above Memory Gardens Express Deck
    const catwalk = this.createCatwalkSpan({
      label: 'RAM_Mezzanine',
      centerX: 4.55,
      y: 3.85,
      centerZ: -4.22,
      length: 2.9, // X in [3.10, 6.00]
      depth: 0.44,
      backplaneZ: -5.48,
      railingFront: true,
      railingBack: false,
      railingLeft: true,
      railingRight: true,
      bracketXs: [-1.15, -0.38, 0.38, 1.15],
      bulkheadXs: [-0.95, 0.0, 0.95],
    });
    mezzanine.add(catwalk);

    // Side access spur at X = 3.05 connecting back toward Memory Gardens Upper pavilion roof (y = 2.90, Z = -4.88)
    const spur = this.createCatwalkSpan({
      label: 'RAM_Mezzanine_Landing',
      centerX: 3.02,
      y: 3.85,
      centerZ: -4.64,
      length: 0.36,
      depth: 0.52,
      backplaneZ: -5.48,
      railingFront: false,
      railingBack: true,
      railingLeft: true,
      railingRight: false,
      bracketXs: [0],
    });
    mezzanine.add(spur);

    // Caged vertical access ladder descending cleanly to Memory Gardens Upper pavilion roof (y = 2.86 > 2.65!)
    const ladder = this.createAccessLadder({
      label: 'RAM_AccessLadder',
      x: 3.02,
      z: -4.88,
      bottomY: 2.88,
      topY: 3.85,
      facingYaw: Math.PI,
      caged: true,
    });
    mezzanine.add(ladder);

    // Trackside junction terminal box on mezzanine west end
    const jbox = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.18, 0.22, 0.12)),
      this.envMaterials.darkIronCast
    );
    jbox.position.set(3.38, 4.02, -4.42);
    mezzanine.add(jbox);

    this.group.add(mezzanine);
    this.pickables.push({
      type: 'hardware',
      id: 'vert_ram_mezzanine',
      label: 'RAM District Service Mezzanine',
      object: mezzanine,
      worldPosition: [4.55, 3.85, -4.22],
    });
  }

  // -------------------------------------------------------------------------
  // 2. CPU Monument Lower Inspection Gantry (y = 5.65, X in [-1.2..2.2], Z = -4.55)
  // -------------------------------------------------------------------------
  private buildCpuMonumentInspectionGantry(): void {
    const gantry = new THREE.Group();
    gantry.name = 'CpuMonumentInspectionGantry';

    // Narrow grated maintenance balcony beneath the CPU Retention Socket (CPU bottom ~ y = 6.5)
    const catwalk = this.createCatwalkSpan({
      label: 'CPU_InspectionGantry',
      centerX: 0.5,
      y: 5.65,
      centerZ: -4.55,
      length: 3.4, // X in [-1.2, +2.2]
      depth: 0.46,
      backplaneZ: -5.48,
      railingFront: true,
      railingBack: false,
      railingLeft: true,
      railingRight: true,
      bracketXs: [-1.35, -0.45, 0.45, 1.35],
      bulkheadXs: [-1.05, 0.0, 1.05],
    });
    gantry.add(catwalk);

    // Junction terminal cabinet & sensor conduit on gantry
    const terminalBox = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.26, 0.28, 0.14)),
      this.envMaterials.darkIronCast
    );
    terminalBox.position.set(-0.78, 5.84, -4.74);
    const terminalPlate = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.1, 0.06, 0.02)),
      this.envMaterials.safetyStripeYellow
    );
    terminalPlate.position.set(-0.78, 5.86, -4.66);
    gantry.add(terminalBox, terminalPlate);

    // Caged ladder descending cleanly onto north-east backplane tower (anchored down to y = 2.88)
    const ladder = this.createAccessLadder({
      label: 'CPU_GantryLadder',
      x: 1.45,
      z: -4.74,
      bottomY: 2.88,
      topY: 5.65,
      facingYaw: 0,
      caged: true,
    });
    gantry.add(ladder);

    // Steel standoff mounting brackets bolting CPU_GantryLadder solidly into NE tower & roof cornice
    const ladderBraceGeom = this.trackGeom(new THREE.BoxGeometry(0.22, 0.036, 0.24));
    for (const ly of [2.94, 3.28]) {
      this.verifyPoint('CPU_GantryLadder_brace', 1.45, ly, -4.86, 0.05);
      const brace = new THREE.Mesh(ladderBraceGeom, this.envMaterials.darkIronCast);
      brace.position.set(1.45, ly, -4.86);
      gantry.add(brace);
    }

    // Copper instrument riser descending from CPU gantry through tower roof collar down to y = 2.40
    this.verifyPoint('CPU_CopperRiser_mid', -0.78, 3.15, -4.88, 0.05);
    this.verifyPoint('CPU_CopperRiser_bot', -0.78, 2.42, -4.88, 0.05);
    const pipeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.78, 5.72, -4.78),
      new THREE.Vector3(-0.78, 4.9, -4.84),
      new THREE.Vector3(-0.78, 3.94, -4.88),
      new THREE.Vector3(-0.78, 2.4, -4.88),
    ]);
    const riser = new THREE.Mesh(
      this.trackGeom(new THREE.TubeGeometry(pipeCurve, 18, 0.028, 8, false)),
      this.envMaterials.oxidizedCopperPipe
    );
    const roofCollar = new THREE.Mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.052, 0.058, 0.045, 10)),
      this.envMaterials.satinBrassAccent
    );
    roofCollar.position.set(-0.78, 3.95, -4.88);
    const lowerManifold = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.14, 0.18, 0.14)),
      this.envMaterials.darkIronCast
    );
    lowerManifold.position.set(-0.78, 2.4, -4.88);
    gantry.add(riser, roofCollar, lowerManifold);

    this.group.add(gantry);
    this.pickables.push({
      type: 'hardware',
      id: 'vert_cpu_gantry',
      label: 'CPU Inspection Gantry',
      object: gantry,
      worldPosition: [0.5, 5.65, -4.55],
    });
  }

  // -------------------------------------------------------------------------
  // 3. VRM & Heat-Pipe Service Walkway (y = 4.85, X in [-4.4..-1.8], Z = -4.45)
  // -------------------------------------------------------------------------
  private buildVrmHeatPipeServiceWalkway(): void {
    const walkway = new THREE.Group();
    walkway.name = 'VrmHeatPipeServiceWalkway';

    const catwalk = this.createCatwalkSpan({
      label: 'VRM_Walkway',
      centerX: -3.1,
      y: 4.85,
      centerZ: -4.45,
      length: 2.6, // X in [-4.4, -1.8]
      depth: 0.44,
      backplaneZ: -5.48,
      railingFront: true,
      railingBack: false,
      railingLeft: true,
      railingRight: true,
      bracketXs: [-1.0, 0.0, 1.0],
      bulkheadXs: [-0.75, 0.75],
    });
    walkway.add(catwalk);

    // Pipe-clamp tie bridge extending west from walkway to tie Copper Heat Pipes (x ~ -5.4) visually
    const clampBeam = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(1.75, 0.08, 0.14)),
      this.envMaterials.darkIronCast
    );
    clampBeam.position.set(-5.05, 4.85, -4.22);
    walkway.add(clampBeam);

    // Individual bronze saddle clamps gripping the 4 copper heat pipes around x = -5.45
    const saddleGeom = this.trackGeom(new THREE.TorusGeometry(0.14, 0.024, 8, 16));
    for (let i = 0; i < 4; i++) {
      const offset = (i - 1.5) * 0.34;
      const saddle = new THREE.Mesh(saddleGeom, this.envMaterials.weatheredBronze);
      saddle.rotation.x = Math.PI / 2;
      saddle.position.set(-5.48 + offset * 0.75, 4.88, -4.18);
      walkway.add(saddle);
    }

    // Access ladder connecting VRM walkway (y = 4.85) down onto NW backplane tower roof (x = -3.2, z = -4.74, y ~ 3.38)
    const ladder = this.createAccessLadder({
      label: 'VRM_AccessLadder',
      x: -3.2,
      z: -4.68,
      bottomY: 3.36,
      topY: 4.85,
      facingYaw: 0,
      caged: true,
    });
    walkway.add(ladder);

    this.group.add(walkway);
  }

  // -------------------------------------------------------------------------
  // 4. Processor Square Upper Condenser Balcony (y = 3.45, X in [-6.4..-4.6], Z = -2.0)
  // -------------------------------------------------------------------------
  private buildProcessorSquareCondenserBalcony(): void {
    const balcony = new THREE.Group();
    balcony.name = 'ProcessorSquareCondenserBalcony';

    // Elevated service terrace crowning Processor Square tower & linking to heat pipes
    const catwalk = this.createCatwalkSpan({
      label: 'ProcSq_Balcony',
      centerX: -5.45,
      y: 3.45,
      centerZ: -1.96,
      length: 1.65, // X in [-6.275, -4.625]
      depth: 0.62,
      backplaneZ: -2.0, // No backplane wall here; supports mount onto Processor Square crown below
      railingFront: true,
      railingBack: true,
      railingLeft: true,
      railingRight: true,
      bulkheadXs: [-0.45, 0.45],
    });
    balcony.add(catwalk);

    // Vertical structural stanchion legs anchoring balcony cleanly onto Processor Square Tier 2/3 roof
    const legGeom = this.trackGeom(new THREE.CylinderGeometry(0.022, 0.026, 0.85, 8));
    for (const lx of [-6.05, -4.85]) {
      for (const lz of [-2.18, -1.74]) {
        this.verifyPoint('ProcSq_Balcony_leg', lx, 3.05, lz, 0.04);
        const leg = new THREE.Mesh(legGeom, this.envMaterials.structuralSteel);
        leg.position.set(lx, 3.02, lz);
        balcony.add(leg);
      }
    }

    // Access ladder descending onto Processor Square Tier 2 terrace (y = 2.61)
    const ladder = this.createAccessLadder({
      label: 'ProcSq_Ladder',
      x: -6.12,
      z: -1.62,
      bottomY: 2.61,
      topY: 3.45,
      facingYaw: 0,
      caged: false,
    });
    balcony.add(ladder);

    // Copper condenser manifold risers curving from balcony into the main heat pipes at z ~ -3.2
    for (let i = 0; i < 2; i++) {
      const mx = -5.65 + i * 0.36;
      const manifoldCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(mx, 3.46, -2.2),
        new THREE.Vector3(mx, 3.68, -2.55),
        new THREE.Vector3(mx, 3.55, -3.15),
        new THREE.Vector3(mx, 3.15, -3.55),
      ]);
      this.verifyPoint(`ProcSq_Manifold_${i}`, mx, 3.55, -2.85, 0.06);
      const manifold = new THREE.Mesh(
        this.trackGeom(new THREE.TubeGeometry(manifoldCurve, 18, 0.032, 8, false)),
        this.envMaterials.oxidizedCopperPipe
      );
      balcony.add(manifold);
    }

    this.group.add(balcony);
  }

  // -------------------------------------------------------------------------
  // 5. Overhead Copper Conduit & Structural Cable Bridges (y in [5.2..6.5], Z ~ -4.9)
  // -------------------------------------------------------------------------
  private buildOverheadConduitAndCableBridges(): void {
    const bridges = new THREE.Group();
    bridges.name = 'OverheadConduitBridges';

    // Slender trussed cable tray spanning rear hardware wall cleanly below VRM (y=6.3) & CPU (y=6.5)
    const addTrussedTray = (
      label: string,
      x0: number,
      x1: number,
      y: number,
      z: number,
      conduitCount: number
    ) => {
      const len = Math.abs(x1 - x0);
      const cx = (x0 + x1) * 0.5;
      this.verifyPoint(`${label}_L`, x0 + 0.1, y, z, 0.08);
      this.verifyPoint(`${label}_M`, cx, y, z, 0.08);
      this.verifyPoint(`${label}_R`, x1 - 0.1, y, z, 0.08);

      // Upper & lower steel side rails
      const railGeom = this.trackGeom(new THREE.BoxGeometry(len, 0.024, 0.022));
      for (const rz of [z - 0.09, z + 0.09]) {
        for (const ry of [y - 0.05, y + 0.05]) {
          const rail = new THREE.Mesh(railGeom, this.envMaterials.structuralSteel);
          rail.position.set(cx, ry, rz);
          bridges.add(rail);
        }
      }

      // Diagonal Warren truss web struts
      const bays = Math.max(4, Math.round(len / 0.48));
      const bayW = len / bays;
      const diagLen = Math.hypot(bayW, 0.1);
      const diagAng = Math.atan2(0.1, bayW);
      const strutGeom = this.trackGeom(new THREE.BoxGeometry(diagLen, 0.014, 0.014));
      for (let i = 0; i < bays; i++) {
        const bx = x0 + (i + 0.5) * bayW;
        const strut = new THREE.Mesh(strutGeom, this.envMaterials.structuralSteel);
        strut.position.set(bx, y, z + 0.09);
        strut.rotation.z = i % 2 === 0 ? diagAng : -diagAng;
        bridges.add(strut);
      }

      // Parallel copper conduit pipes carried inside the cable tray
      const pipeGeom = this.trackGeom(new THREE.CylinderGeometry(0.024, 0.024, len + 0.08, 10));
      pipeGeom.rotateZ(Math.PI / 2);
      for (let c = 0; c < conduitCount; c++) {
        const cz = z + (c - (conduitCount - 1) * 0.5) * 0.068;
        const pipe = new THREE.Mesh(pipeGeom, this.envMaterials.oxidizedCopperPipe);
        pipe.position.set(cx, y - 0.01, cz);
        bridges.add(pipe);
      }

      // Wall standoff brackets anchoring tray to rear PCB backplane (z = -5.56)
      const bracketCount = Math.max(2, Math.round(len / 1.6) + 1);
      const armGeom = this.trackGeom(new THREE.BoxGeometry(0.036, 0.036, Math.abs(-5.52 - z)));
      for (let b = 0; b < bracketCount; b++) {
        const bx = x0 + 0.25 + (b / Math.max(1, bracketCount - 1)) * (len - 0.5);
        const arm = new THREE.Mesh(armGeom, this.envMaterials.darkIronCast);
        arm.position.set(bx, y - 0.055, (z - 5.52) * 0.5);
        bridges.add(arm);
      }
    };

    // Main horizontal rear trunk cable bridge (y = 5.32, X in [-4.5..3.3], Z = -4.92)
    addTrussedTray('TrunkBridge_Main', -4.5, 3.3, 5.32, -4.92, 3);

    // Upper west VRM-to-CPU feeder bridge (y = 6.12, X in [-4.9..-1.4], Z = -4.96)
    addTrussedTray('FeederBridge_West', -4.9, -1.4, 6.12, -4.96, 2);

    // Upper east RAM-to-24pin feeder bridge (y = 5.95, X in [5.75..6.85], Z = -4.98)
    addTrussedTray('FeederBridge_East', 5.75, 6.85, 5.95, -4.98, 2);

    // Curved vertical copper risers tying TrunkBridge into CPU Gantry & VRM Walkway
    const riserEndpoints: ReadonlyArray<[number, number, number, number]> = [
      [-1.15, 5.32, 5.65, -4.74],
      [2.15, 5.32, 5.65, -4.74],
      [-4.3, 4.85, 5.32, -4.72],
    ];
    for (const [rx, y0, y1, rz] of riserEndpoints) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(rx, y0, -4.92),
        new THREE.Vector3(rx, (y0 + y1) * 0.5, rz),
        new THREE.Vector3(rx, y1, -4.68),
      ]);
      const riser = new THREE.Mesh(
        this.trackGeom(new THREE.TubeGeometry(curve, 12, 0.022, 8, false)),
        this.envMaterials.oxidizedCopperPipe
      );
      bridges.add(riser);
    }

    this.group.add(bridges);
  }

  dispose(): void {
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
  }
}
