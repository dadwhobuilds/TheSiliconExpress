import * as THREE from 'three';
import {
  CENTRAL_FORECOURT, CENTRAL_NORTH_RAMP, LANDMARKS, MEMORY_LOWER_PLATFORM, MEMORY_UPPER_PLATFORM, PROCESSOR_PLATFORM, STATIONS,
} from '@/core/WorldLayout';
import {
  createEnvironmentalMaterials,
  type EnvironmentalMaterialSet,
} from '@/materials/EnvironmentalMaterials';
import { mergeStaticGroupMeshes, type MaterialLibrary } from '@/materials/MaterialLibrary';
import {
  createDynamicDepartureBoard,
  type DynamicDepartureBoard,
} from '@/materials/ProceduralTextures';
import type { PickableTarget, ScenarioConfig } from '@/types/contracts';
import {
  buildArchedFacadeBay,
  buildArchedBacklitWindow,
  buildDetailedPlatform,
  buildGrandStaircase,
  buildGreeneryPlanter,
  buildLuggageCart,
  buildStationBench,
  buildStationColumn,
  buildStationSignage,
  buildTicketVendingMachine,
  buildVaultedTrainShed,
  buildWasteBin,
  createStationClockTexture,
  createStationSignageAtlasTexture,
  GeometryCollector,
  type StationModuleMaterials,
} from '@/world/StationModules';

/**
 * Hero railway stations built from reusable StationModules:
 * - Silicon Central Grand Station (segmented steel/glass vaulted train shed with
 *   rose tympanum tracery & double-faced clock, pilastered arched side pavilions,
 *   open ground concourse colonnades, twin grand staircases, departure board & fixtures)
 * - Copper Junction Platform (fine arched steel/brass canopy, detailed column bases,
 *   tactile platform coping + drainage grate, copper-roofed ticket kiosk, benches & planters)
 * - Memory Gardens Station (lower conservatory pergola with trellised screens +
 *   upper express deck with stone balustrades & fluted columns linking toward RAM towers)
 * - Processor Square Station (hardware-industrial station complex with louvered
 *   aluminum cooling vents, external vertical copper manifolds, grated service
 *   balconies, rooftop condenser fans/ductwork, and trackside loading platform)
 */
export class StationBuilder {
  readonly group = new THREE.Group();

  private readonly materials: MaterialLibrary;
  private readonly envMaterials: EnvironmentalMaterialSet;
  private readonly ownsEnvMaterials: boolean;
  private readonly modMats: StationModuleMaterials;
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly pickables: PickableTarget[] = [];
  private readonly col: GeometryCollector;

  private departureBoard: DynamicDepartureBoard | null = null;
  private boardMat: THREE.MeshStandardMaterial | null = null;
  private clockMat: THREE.MeshStandardMaterial | null = null;
  private signageMat: THREE.MeshStandardMaterial | null = null;
  private chandelierLights: THREE.PointLight[] = [];

  constructor(materials: MaterialLibrary, envMaterials?: EnvironmentalMaterialSet) {
    this.materials = materials;
    this.ownsEnvMaterials = !envMaterials;
    this.envMaterials = envMaterials ?? createEnvironmentalMaterials(materials);
    this.modMats = { base: this.materials, env: this.envMaterials };
    this.col = new GeometryCollector(this.ownedGeometries);
    this.group.name = 'Stations';

    this.initSharedStationMaterials();

    this.buildSiliconCentralStation();
    this.buildCopperJunctionPlatform();
    this.buildMemoryGardensStation();
    this.buildProcessorSquareStation();
  }

  getPickables(): readonly PickableTarget[] {
    return this.pickables;
  }

  update(_dt: number, elapsedTime: number, scenario: ScenarioConfig): void {
    this.departureBoard?.update(elapsedTime);
    if (this.boardMat) {
      this.boardMat.emissiveIntensity = 0.95 * scenario.interiorLightMultiplier;
    }
    if (this.clockMat) {
      this.clockMat.emissiveIntensity = 0.88 * scenario.interiorLightMultiplier;
    }
    if (this.signageMat) {
      this.signageMat.emissiveIntensity = 0.55 * scenario.interiorLightMultiplier;
    }
    this.materials.chandelierBulb.emissiveIntensity =
      (1.35 + Math.sin(elapsedTime * 3.1) * 0.08) * scenario.interiorLightMultiplier;
    this.materials.canopyBulb.emissiveIntensity = 0.95 * scenario.interiorLightMultiplier;

    for (const light of this.chandelierLights) {
      light.intensity = 3.2 * scenario.interiorLightMultiplier;
    }
  }

  private initSharedStationMaterials(): void {
    const clockTex = this.trackTex(createStationClockTexture());
    this.clockMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: clockTex,
        emissive: new THREE.Color('#ffdca0'),
        emissiveMap: clockTex,
        emissiveIntensity: 0.88,
        roughness: 0.28,
        metalness: 0.05,
      })
    );

    const signageTex = this.trackTex(createStationSignageAtlasTexture());
    this.signageMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: signageTex,
        emissive: new THREE.Color('#ffe0a6'),
        emissiveMap: signageTex,
        emissiveIntensity: 0.55,
        roughness: 0.36,
        metalness: 0.15,
      })
    );
  }

  private trackGeom<T extends THREE.BufferGeometry>(geom: T): T {
    return this.col.track(geom);
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  private trackTex<T extends THREE.Texture>(tex: T): T {
    this.ownedTextures.push(tex);
    return tex;
  }

  private buildAccessRamp(run: number, width: number, lowY: number, highY: number): THREE.Mesh {
    const profile = new THREE.Shape();
    profile.moveTo(0, 0);
    profile.lineTo(run, 0);
    profile.lineTo(run, highY);
    profile.lineTo(0, lowY);
    profile.closePath();
    return this.col.mesh(this.trackGeom(new THREE.ExtrudeGeometry(profile, {
      depth: width, bevelEnabled: false,
    }).translate(0, 0, -width / 2)), this.envMaterials.architecturalStone, 'structural');
  }

  // -------------------------------------------------------------------------
  // 1. Silicon Central Grand Station (ref-c centerpiece)
  // -------------------------------------------------------------------------
  private buildSiliconCentralStation(): void {
    const stnGroup = new THREE.Group();
    stnGroup.name = 'SiliconCentralGrandStation';

    // Track E_B_CENTRAL_HALL runs along z = -0.7 (clearance corridor z in [-1.22, -0.18])
    const vaultCenterZ = -1.25;
    const vaultHalfW = 2.24; // X in [-2.24, +2.24]
    const vaultLength = 3.55; // Z in [-3.025, +0.525]
    const springY = 1.68;

    // --- A. Segmented Vaulted Glass & Steel/Brass Train Shed ---
    const vaultGroup = buildVaultedTrainShed(
      {
        width: vaultHalfW * 2,
        length: vaultLength,
        springY,
        ribCount: 7,
        clockMaterial: this.clockMat ?? undefined,
        includeRoseTympanums: true,
        includeClockFinial: true,
      },
      this.modMats,
      this.col
    );
    vaultGroup.position.set(0, 0, vaultCenterZ);

    // 3 Warm Glowing Hanging Chandeliers suspended inside the barrel vault
    for (const cz of [-0.95, 0.0, 0.95]) {
      const chan = this.createChandelier();
      chan.position.set(0, springY + vaultHalfW - 0.08, cz);
      vaultGroup.add(chan);
    }
    stnGroup.add(vaultGroup);

    // Classical-industrial supporting columns along the vault springing line
    for (const side of [-1, 1]) {
      const cx = side * (vaultHalfW - 0.04);
      // North concourse columns standing on y = 0.22 platform
      for (const cz of [-2.94, -2.14, -1.34]) {
        const colMesh = buildStationColumn(
          { height: springY - 0.22, radius: 0.056, hasKneeBraces: true, braceAxis: 'z' },
          this.modMats,
          this.col
        );
        colMesh.position.set(cx, 0.22, cz);
        stnGroup.add(colMesh);
      }
      // South throat columns standing at y = 0 outside the terrace
      for (const cz of [-0.08, 0.46]) {
        const colMesh = buildStationColumn(
          { height: springY, radius: 0.058, hasKneeBraces: true, braceAxis: 'z' },
          this.modMats,
          this.col
        );
        colMesh.position.set(cx, 0, cz);
        stnGroup.add(colMesh);
      }
    }

    // --- B. Flanking Multi-Bay Pilastered Arched Side Facade Pavilions ---
    for (const side of [-1, 1] as const) {
      stnGroup.add(this.createSideFacadeWing(side));
    }

    // --- C. Interior North Concourse Platform & Live Departure Board ---
    // North main concourse platform (z in [-3.06, -1.24], height y = 0.22)
    const northPlat = buildDetailedPlatform(
      {
        width: 4.55,
        height: 0.22,
        length: 1.82,
        trackEdges: ['south'],
        tactileMaterial: this.envMaterials.satinBrassAccent,
        underGlowMaterial: this.materials.stairRiserGlow,
        jointCount: 6,
        grateCount: 3,
        hatchCount: 2,
      },
      this.modMats,
      this.col
    );
    northPlat.position.set(0, 0, -2.15);
    stnGroup.add(northPlat);

    const ramp = CENTRAL_NORTH_RAMP;
    const rampDeck = this.buildAccessRamp(ramp.highX - ramp.lowX, ramp.width, ramp.lowY, ramp.highY);
    rampDeck.position.set(ramp.lowX, 0, ramp.z);
    stnGroup.add(rampDeck);

    // Ornate rear north concourse wall with 3 pilastered arched facade bays & cathedral windows
    for (const [idx, wx] of [-1.48, 0.0, 1.48].entries()) {
      const bay = buildArchedFacadeBay(
        {
          width: 1.48,
          height: 1.76,
          depth: 0.22,
          windowWidth: 0.84,
          windowHeight: 1.2,
          windowSillY: 0.44,
          steppedParapet: idx === 1,
        },
        this.modMats,
        this.col
      );
      bay.position.set(wx, 0, -3.02);
      stnGroup.add(bay);

    }

    // Rear concourse pilasters flanking the cathedral windows
    for (const px of [-1.45, 1.45]) {
      const innerCol = buildStationColumn(
        { height: springY - 0.22, radius: 0.052, hasKneeBraces: true, braceAxis: 'x' },
        this.modMats,
        this.col
      );
      innerCol.position.set(px, 0.22, -2.84);
      stnGroup.add(innerCol);
    }

    // Live Animated Station Clock & Departure Board mounted in the central hall
    this.departureBoard = createDynamicDepartureBoard();
    this.boardMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: this.departureBoard.texture,
        emissive: new THREE.Color('#ffd48c'),
        emissiveMap: this.departureBoard.texture,
        emissiveIntensity: 1.15,
        roughness: 0.25,
        metalness: 0.15,
      })
    );
    const boardFrame = new THREE.Group();
    boardFrame.position.set(0, 1.88, -2.55);
    const housing = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(1.78, 0.92, 0.14)),
      this.envMaterials.darkIronCast,
      'structural'
    );
    const bezel = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(1.84, 0.98, 0.06)),
      this.envMaterials.satinBrassAccent,
      'trim'
    );
    bezel.position.z = 0.025;
    const screen = new THREE.Mesh(
      this.trackGeom(new THREE.PlaneGeometry(1.66, 0.82)),
      this.boardMat
    );
    screen.position.z = 0.075;
    boardFrame.add(housing, bezel, screen);

    const rodGeom = this.trackGeom(new THREE.CylinderGeometry(0.02, 0.02, 1.45, 8));
    for (const rx of [-0.68, 0.68]) {
      const rod = this.col.mesh(rodGeom, this.envMaterials.satinBrassAccent, 'trim');
      rod.position.set(rx, 1.15, 0);
      boardFrame.add(rod);
    }
    stnGroup.add(boardFrame);

    // Station signage: SILICON CENTRAL mounted on south forecourt balustrade;
    // PLATFORM 1 signs cantilevered cleanly off the north platform side columns (keeps Departure Board & Rose Hub 100% clear!)
    if (this.signageMat) {
      const facadeSign = buildStationSignage(0, 'plaque', this.signageMat, this.modMats, this.col);
      facadeSign.position.set(0, 0.55, 0.625);
      facadeSign.scale.setScalar(0.85);
      stnGroup.add(facadeSign);

      const bracketGeom = this.trackGeom(new THREE.BoxGeometry(0.42, 0.024, 0.024));
      for (const side of [-1, 1]) {
        const platSign = buildStationSignage(1, 'plaque', this.signageMat, this.modMats, this.col);
        platSign.position.set(side * 1.82, 1.08, -1.34);
        platSign.scale.setScalar(0.72);
        const arm = this.col.mesh(bracketGeom, this.envMaterials.darkIronCast, 'structural');
        arm.position.set(side * 1.99, 1.15, -1.34);
        stnGroup.add(platSign, arm);
      }
    }

    // Interior concourse fixtures on north platform (clear of CENTRAL_N_* at z = -1.42 & CENTRAL_HALL_N at z = -2.35)
    for (const bx of [-1.35, 1.35]) {
      const bench = buildStationBench(this.modMats, this.col);
      bench.position.set(bx, 0.22, -2.64);
      stnGroup.add(bench);

      const bin = buildWasteBin(this.modMats, this.col);
      bin.position.set(bx > 0 ? bx - 0.3 : bx + 0.3, 0.22, -2.66);
      stnGroup.add(bin);
    }

    for (const vx of [-2.02, 2.02]) {
      const tvm = buildTicketVendingMachine(this.modMats, this.col);
      tvm.position.set(vx, 0.22, -2.68);
      stnGroup.add(tvm);

      const planter = buildGreeneryPlanter(0.095, this.modMats, this.col);
      planter.position.set(vx, 0.22, -1.62);
      stnGroup.add(planter);
    }

    const cartW = buildLuggageCart(this.modMats, this.col);
    cartW.position.set(-0.62, 0.22, -2.68);
    cartW.rotation.y = 0.22;
    const cartE = buildLuggageCart(this.modMats, this.col);
    cartE.position.set(1.88, 0.22, -1.86);
    cartE.rotation.y = -0.35;
    stnGroup.add(cartW, cartE);

    // --- D. South Forecourt Terrace (y = 0.44, z = 0.24) & Grand Twin Front Staircases ---
    // Keeps exact X in [-1.55, +1.55] and Z in [-0.15, +0.63] clear of E_B_DIV_APPROACH!
    const terraceW = 3.1;
    const terraceH = CENTRAL_FORECOURT.terraceHeight;
    const terrace = buildDetailedPlatform(
      {
        width: terraceW,
        height: terraceH,
        length: 0.78,
        trackEdges: ['north', 'south'],
        tactileMaterial: this.envMaterials.satinBrassAccent,
        underGlowMaterial: this.materials.stairRiserGlow,
        jointCount: 4,
        grateCount: 2,
        hatchCount: 0,
      },
      this.modMats,
      this.col
    );
    terrace.position.set(0, 0, 0.24);
    stnGroup.add(terrace);

    // Central brass & iron safety balustrade overlooking central plaza
    const railPostGeom = this.trackGeom(new THREE.CylinderGeometry(0.014, 0.018, 0.22, 8));
    const centralBalustrade = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(0.65, 0.028, 0.036)),
      this.envMaterials.satinBrassAccent,
      'trim'
    );
    centralBalustrade.position.set(0.155, terraceH + 0.2, 0.6);
    stnGroup.add(centralBalustrade);
    for (const px of [-0.16, 0.05, 0.26, 0.47]) {
      const post = this.col.mesh(railPostGeom, this.envMaterials.darkIronCast, 'structural');
      post.position.set(px, terraceH + 0.1, 0.6);
      stnGroup.add(post);
    }
    for (const px of [-0.09, 0.36]) {
      const p = buildGreeneryPlanter(0.075, this.modMats, this.col);
      p.position.set(px, terraceH, 0.48);
      stnGroup.add(p);
    }

    // The narrower west flight leaves a clear approach to the plaza crossing.
    for (const flight of CENTRAL_FORECOURT.flights) {
      const stair = buildGrandStaircase(
        { width: flight.width, totalHeight: terraceH, totalRun: CENTRAL_FORECOURT.run, steps: CENTRAL_FORECOURT.steps },
        this.modMats,
        this.col
      );
      stair.position.set(flight.x, 0, CENTRAL_FORECOURT.topZ);
      stnGroup.add(stair);
    }

    // Plaza forecourt paving between & in front of the twin stairs.
    const plaza = buildDetailedPlatform(
      {
        width: 3.2,
        height: CENTRAL_FORECOURT.plazaHeight,
        length: 1.38,
        trackEdges: [],
        jointCount: 4,
        grateCount: 0,
        hatchCount: 0,
      },
      this.modMats,
      this.col
    );
    plaza.position.set(0, 0, 1.28);
    stnGroup.add(plaza);

    // Merge all static meshes in Silicon Central by material (preserves lights & dynamic board!)
    const skipSet = new Set<THREE.Object3D>([screen]);
    mergeStaticGroupMeshes(stnGroup, this.ownedGeometries, skipSet);
    this.group.add(stnGroup);

    const scDef = STATIONS.find((s) => s.id === 'STN_SILICON_CENTRAL');
    this.pickables.push({
      type: 'station',
      id: 'STN_SILICON_CENTRAL',
      label: scDef?.name ?? 'Silicon Central Grand Station',
      object: stnGroup,
      worldPosition: [0, 1.8, -1.2],
    });
  }

  private createChandelier(): THREE.Group {
    const chan = new THREE.Group();

    const rod = this.col.mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.015, 0.015, 0.95, 8)),
      this.envMaterials.darkIronCast,
      'structural'
    );
    rod.position.y = -0.48;
    chan.add(rod);

    const ringGeom = this.trackGeom(new THREE.TorusGeometry(0.32, 0.022, 6, 18));
    ringGeom.rotateX(Math.PI / 2);
    const ring = this.col.mesh(ringGeom, this.envMaterials.satinBrassAccent, 'trim');
    ring.position.y = -0.95;
    chan.add(ring);

    const bulbGeom = this.trackGeom(new THREE.SphereGeometry(0.046, 8, 6));
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2;
      const bulb = this.col.mesh(bulbGeom, this.materials.chandelierBulb, 'emissiveOrGlass');
      bulb.position.set(Math.cos(ang) * 0.32, -0.9, Math.sin(ang) * 0.32);
      chan.add(bulb);
    }

    const drop = this.col.mesh(
      this.trackGeom(new THREE.SphereGeometry(0.068, 8, 6)),
      this.materials.chandelierBulb,
      'emissiveOrGlass'
    );
    drop.position.y = -1.02;
    chan.add(drop);

    const light = new THREE.PointLight('#ffca74', 4.2, 6.2, 1.8);
    light.position.y = -1.05;
    chan.add(light);
    this.chandelierLights.push(light);

    return chan;
  }

  private createSideFacadeWing(side: -1 | 1): THREE.Group {
    const wing = new THREE.Group();
    const xInner = side * 2.24;
    const xOuter = side * 3.48;
    const xMid = (xInner + xOuter) * 0.5;
    const wingW = Math.abs(xOuter - xInner); // 1.24

    // 1. North Concourse Pavilion (z in [-3.04, -1.32]):
    //    Open inner colonnaded concourse aisle (|x| in [2.24..2.94]) so CENTRAL_HALL_NW/NE remain unobstructed,
    //    flanked by an outer 2-bay pilastered arched masonry facade wall facing +-X!
    const outerWallThickness = 0.44;
    const outerWallX = xOuter - side * (outerWallThickness * 0.5);
    const northOuterWall = buildArchedFacadeBay(
      {
        width: 1.72,
        height: 2.38,
        depth: outerWallThickness,
        includeWindow: true,
        windowWidth: 0.72,
        windowHeight: 1.12,
        steppedParapet: true,
      },
      this.modMats,
      this.col
    );
    northOuterWall.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    northOuterWall.position.set(outerWallX, 0, -2.18);
    wing.add(northOuterWall);

    // Upper gallery deck spanning the north wing (y in [1.46..2.38]) supported by columns
    const northGallery = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(wingW, 0.92, 1.72)),
      this.envMaterials.architecturalStone,
      'structural'
    );
    northGallery.position.set(xMid, 1.92, -2.18);
    wing.add(northGallery);

    for (const cz of [-2.92, -1.44]) {
      const colMesh = buildStationColumn(
        { height: 1.46, radius: 0.05, hasKneeBraces: true, braceAxis: 'both' },
        this.modMats,
        this.col
      );
      colMesh.position.set(xInner + side * 0.08, 0, cz);
      wing.add(colMesh);
    }

    // 2. South Front Tower Pavilion (z in [-0.10, +0.58], facing +Z camera):
    //    Multi-bay pilastered arched stone facade with recessed cathedral window & stepped parapet
    const southTower = buildArchedFacadeBay(
      {
        width: wingW,
        height: 2.42,
        depth: 0.68,
        includeWindow: true,
        windowWidth: 0.68,
        windowHeight: 1.24,
        steppedParapet: true,
      },
      this.modMats,
      this.col
    );
    southTower.position.set(xMid, 0, 0.24);
    wing.add(southTower);

    // Corner buttress pilasters on outer edges of wing
    const buttressGeom = this.trackGeom(new THREE.BoxGeometry(0.16, 2.46, 0.18));
    for (const bz of [-2.98, -1.36, -0.08, 0.54]) {
      const buttress = this.col.mesh(buttressGeom, this.envMaterials.architecturalStone, 'structural');
      buttress.position.set(xOuter - side * 0.06, 1.23, bz);
      wing.add(buttress);
    }

    // 3. Open Train Throat Portal (z in [-1.32, -0.08], y in [0..1.38] completely open for Loop B!)
    //    Upper gallery bridge spans y in [1.38..2.42] with clerestory window & stone voussoirs
    const bridge = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(wingW, 1.0, 1.3)),
      this.envMaterials.architecturalStone,
      'structural'
    );
    bridge.position.set(xMid, 1.9, -0.71);
    wing.add(bridge);

    // Clerestory arched window above train portal facing +-X
    const clerestory = buildArchedBacklitWindow(0.62, 0.54, this.modMats, this.col);
    clerestory.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    clerestory.position.set(xOuter + side * 0.053, 1.62, -0.71);
    wing.add(clerestory);

    // Stone voussoir arch blocks & iron architrave framing the open train throat (high clearance >= 1.15)
    const archCenterY = 0.9;
    const archR = 0.57;
    const archTrim = this.col.mesh(
      this.trackGeom(new THREE.TorusGeometry(archR, 0.036, 5, 16, Math.PI)),
      this.envMaterials.darkIronCast,
      'structural'
    );
    archTrim.rotation.y = Math.PI / 2;
    archTrim.position.set(xOuter + side * 0.015, archCenterY, -0.71);
    wing.add(archTrim);

    const voussoirGeom = this.trackGeom(new THREE.BoxGeometry(0.1, 0.1, 0.08));
    for (let v = 0; v <= 8; v++) {
      const ang = (v / 8) * Math.PI;
      const isKey = v === 4;
      const voussoir = this.col.mesh(
        voussoirGeom,
        isKey ? this.envMaterials.satinBrassAccent : this.envMaterials.architecturalStone,
        isKey ? 'trim' : 'structural'
      );
      voussoir.position.set(
        xOuter + side * 0.015,
        archCenterY + Math.sin(ang) * (archR + 0.01),
        -0.71 - Math.cos(ang) * (archR + 0.01)
      );
      voussoir.rotation.x = ang - Math.PI / 2;
      if (isKey) voussoir.scale.set(1.2, 1.35, 1.25);
      wing.add(voussoir);
    }

    // Molded horizontal cornice ledge along top of wing (y = 2.42)
    const cornice = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(wingW + 0.14, 0.09, 3.72)),
      this.envMaterials.structuralSteel,
      'structural'
    );
    cornice.position.set(xMid, 2.43, -1.24);
    const corniceBrass = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(wingW + 0.18, 0.035, 3.76)),
      this.envMaterials.satinBrassAccent,
      'trim'
    );
    corniceBrass.position.set(xMid, 2.48, -1.24);
    wing.add(cornice, corniceBrass);

    // 4. Delicately Ribbed Curved Side-Gallery Glass Roof (correct top semicircle orientation!)
    const miniGlassGeom = this.trackGeom(
      new THREE.CylinderGeometry(0.54, 0.54, 3.26, 12, 1, true, Math.PI * 0.5, Math.PI)
    );
    miniGlassGeom.rotateX(Math.PI / 2);
    const miniGlass = this.col.mesh(
      miniGlassGeom,
      this.materials.stationVaultGlass,
      'emissiveOrGlass'
    );
    miniGlass.position.set(xMid, 2.48, -1.24);
    wing.add(miniGlass);

    const miniRibGeom = this.trackGeom(new THREE.TorusGeometry(0.56, 0.026, 5, 16, Math.PI));
    for (const rz of [-2.82, -2.02, -1.24, -0.44, 0.36]) {
      const mRib = this.col.mesh(miniRibGeom, this.envMaterials.structuralSteel, 'structural');
      mRib.position.set(xMid, 2.48, rz);
      wing.add(mRib);
    }

    // Longitudinal glazing purlins & brass ridge crest on wing glass roof
    const wingPurlinGeom = this.trackGeom(new THREE.BoxGeometry(0.024, 0.024, 3.3));
    for (const frac of [0.25, 0.75]) {
      const ang = frac * Math.PI;
      const wp = this.col.mesh(wingPurlinGeom, this.envMaterials.darkIronCast, 'structural');
      wp.position.set(xMid + Math.cos(ang) * 0.55, 2.48 + Math.sin(ang) * 0.55, -1.24);
      wp.rotation.z = ang - Math.PI / 2;
      wing.add(wp);
    }
    const wingRidge = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(0.045, 0.042, 3.34)),
      this.envMaterials.satinBrassAccent,
      'trim'
    );
    wingRidge.position.set(xMid, 2.48 + 0.56, -1.24);
    wing.add(wingRidge);

    return wing;
  }

  // -------------------------------------------------------------------------
  // 2. Copper Junction Platform (ref-d hero macro — clear of E_B_DIV_APPROACH!)
  // -------------------------------------------------------------------------
  private buildCopperJunctionPlatform(): void {
    const cfg = LANDMARKS.copperJunctionPlatform;
    // Guarantee safe clearance from diverging Loop B trains (west end >= -1.27!)
    const len = Math.min(1.38, cfg.length);
    const wid = Math.min(0.44, cfg.width);
    const cx = Math.max(-0.58, cfg.center[0]);
    const cy = cfg.center[1];
    const cz = cfg.center[2];

    const platGroup = new THREE.Group();
    platGroup.name = 'CopperJunctionPlatform';
    platGroup.position.set(cx, cy, cz);

    const platH = cfg.height;
    const canopyH = cfg.canopyHeight; // 0.88

    // Beveled detailed paving platform deck (coping uses platformStone to keep draw calls lean)
    const deck = buildDetailedPlatform(
      {
        width: len,
        height: platH,
        length: wid + 0.10,
        trackEdges: ['south'],
        tactileMaterial: this.envMaterials.satinBrassAccent,
        copingMaterial: this.materials.platformStone,
        jointCount: 4,
        grateCount: 2,
        hatchCount: 1,
      },
      this.modMats,
      this.col
    );
    deck.position.z = -0.05;
    platGroup.add(deck);
    const ramp = this.buildAccessRamp(cfg.rampRun, 0.32, 0.04, platH);
    ramp.position.set(len / 2 + cfg.rampRun, 0, cfg.aisleZ - cz);
    ramp.rotation.y = Math.PI;
    platGroup.add(ramp);

    // Crystal-Clear Segmented Glass-and-Steel/Brass Canopy Shelter (strictly within X bounds)
    const canopyLen = len - 0.16;
    const canopyOffsetX = -0.05;
    const canopyR = 0.27;
    const canopyCenterY = canopyH - 0.06;

    // 4 longitudinal segmented glass pane strips (correctly oriented on top arc via rotateX + rotateY)
    const arcHalf = Math.PI * 0.45;
    const segs = 4;
    for (let s = 0; s < segs; s++) {
      const t0 = Math.PI - arcHalf + (s / segs) * (arcHalf * 2) + 0.015;
      const tLen = (arcHalf * 2) / segs - 0.03;
      const paneGeom = this.trackGeom(
        new THREE.CylinderGeometry(canopyR, canopyR, canopyLen, 3, 1, true, t0, tLen)
      );
      paneGeom.rotateX(Math.PI / 2);
      paneGeom.rotateY(Math.PI / 2);
      const pane = this.col.mesh(paneGeom, this.materials.canopyGlass, 'emissiveOrGlass');
      pane.position.set(canopyOffsetX, canopyCenterY, 0);
      platGroup.add(pane);
    }

    // 5 Fine Steel Arched Truss Ribs & Longitudinal Glazing Bars
    const ribGeom = this.trackGeom(
      new THREE.TorusGeometry(canopyR + 0.008, 0.014, 5, 16, arcHalf * 2)
    );
    ribGeom.rotateZ(Math.PI * 0.5 - arcHalf);
    ribGeom.rotateY(Math.PI / 2);
    for (let i = 0; i < 5; i++) {
      const rx = canopyOffsetX - canopyLen * 0.5 + (i / 4) * canopyLen;
      const rib = this.col.mesh(ribGeom, this.envMaterials.structuralSteel, 'structural');
      rib.position.set(rx, canopyCenterY, 0);
      platGroup.add(rib);
    }

    const glazingBarGeom = this.trackGeom(new THREE.BoxGeometry(canopyLen + 0.02, 0.014, 0.014));
    for (const frac of [-0.65, 0, 0.65]) {
      const ang = frac * arcHalf;
      const bar = this.col.mesh(
        glazingBarGeom,
        frac === 0 ? this.envMaterials.satinBrassAccent : this.envMaterials.structuralSteel,
        frac === 0 ? 'trim' : 'structural'
      );
      bar.position.set(
        canopyOffsetX,
        canopyCenterY + Math.cos(ang) * (canopyR + 0.006),
        Math.sin(ang) * (canopyR + 0.006)
      );
      platGroup.add(bar);
    }

    const gutterGeom = this.trackGeom(new THREE.BoxGeometry(canopyLen + 0.04, 0.026, 0.026));
    for (const gz of [-canopyR * Math.sin(arcHalf), canopyR * Math.sin(arcHalf)]) {
      const gutter = this.col.mesh(gutterGeom, this.envMaterials.satinBrassAccent, 'trim');
      gutter.position.set(
        canopyOffsetX,
        canopyCenterY + Math.cos(arcHalf) * canopyR,
        gz
      );
      platGroup.add(gutter);
    }

    // 6 Detailed Columns with Cast-Iron Plinths, Brass Collars & Brackets
    const colH = canopyCenterY + Math.cos(arcHalf) * canopyR - platH;
    const colGeom = this.trackGeom(new THREE.CylinderGeometry(0.016, 0.022, colH, 8));
    const colPlinthGeom = this.trackGeom(new THREE.BoxGeometry(0.056, 0.048, 0.056));
    const colCollarGeom = this.trackGeom(new THREE.CylinderGeometry(0.024, 0.026, 0.026, 8));
    const bracketGeom = this.trackGeom(new THREE.BoxGeometry(0.07, 0.014, 0.014));

    for (const colX of [
      canopyOffsetX - canopyLen * 0.44,
      canopyOffsetX,
      canopyOffsetX + canopyLen * 0.44,
    ]) {
      for (const colZ of [-0.16, 0.16]) {
        const col = this.col.mesh(colGeom, this.envMaterials.structuralSteel, 'structural');
        col.position.set(colX, platH + colH * 0.5, colZ);
        const cPlinth = this.col.mesh(colPlinthGeom, this.envMaterials.darkIronCast, 'structural');
        cPlinth.position.set(colX, platH + 0.024, colZ);
        const cCollar = this.col.mesh(colCollarGeom, this.envMaterials.satinBrassAccent, 'trim');
        cCollar.position.set(colX, platH + colH - 0.02, colZ);
        const brk = this.col.mesh(bracketGeom, this.envMaterials.darkIronCast, 'structural');
        brk.position.set(colX, platH + colH - 0.04, colZ * 0.9);
        platGroup.add(col, cPlinth, cCollar, brk);
      }
    }

    // 4 Warm Edison bulb globes underneath the clear glass canopy
    const bulbGeom = this.trackGeom(new THREE.SphereGeometry(0.03, 10, 8));
    for (let i = 0; i < 4; i++) {
      const bx = canopyOffsetX - canopyLen * 0.36 + (i / 3) * canopyLen * 0.72;
      const bulb = this.col.mesh(bulbGeom, this.materials.canopyBulb, 'emissiveOrGlass');
      bulb.position.set(bx, canopyH + 0.1, 0);
      platGroup.add(bulb);
    }

    // Benches sit behind the circulation aisle.
    for (const bx of [-0.3, 0.26]) {
      const bench = buildStationBench(this.modMats, this.col);
      bench.position.set(bx, platH, -0.165);
      platGroup.add(bench);
    }

    // 2 Potted miniature greenery planters (copper pots with brass rim)
    for (const [px, pz] of [
      [-0.58, -0.13],
      [-0.02, -0.14],
    ]) {
      const planter = buildGreeneryPlanter(0.072, this.modMats, this.col, {
        potMaterial: this.envMaterials.oxidizedCopperPipe,
      });
      planter.position.set(px, platH, pz);
      platGroup.add(planter);
    }

    // Copper Junction post signage (kept strictly inside west platform bound x >= -1.27)
    if (this.signageMat) {
      const sign = buildStationSignage(2, 'post', this.signageMat, this.modMats, this.col);
      sign.position.set(-0.44, platH + 0.3, 0.14);
      sign.scale.setScalar(0.62);
      platGroup.add(sign);
    }

    // Compact Ticket Kiosk with Pitched Copper Roof & Window Awning at east edge (clear of COPPER_PLAT_E)
    const kiosk = new THREE.Group();
    kiosk.position.set(len * 0.5 - 0.13, platH, -0.215);
    const kBase = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(0.18, 0.3, 0.18)),
      this.envMaterials.darkIronCast,
      'structural'
    );
    kBase.position.y = 0.15;
    const kTrim = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(0.195, 0.024, 0.195)),
      this.envMaterials.satinBrassAccent,
      'trim'
    );
    kTrim.position.y = 0.295;
    const kWin = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(0.14, 0.11, 0.19)),
      this.materials.creamGlowEmissive,
      'emissiveOrGlass'
    );
    kWin.position.y = 0.19;
    const kAwning = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(0.16, 0.018, 0.065)),
      this.envMaterials.satinBrassAccent,
      'trim'
    );
    kAwning.position.set(0, 0.255, 0.11);
    kAwning.rotation.x = 0.38;
    const kRoof = this.col.mesh(
      this.trackGeom(new THREE.ConeGeometry(0.165, 0.095, 4)),
      this.envMaterials.oxidizedCopperPipe,
      'structural'
    );
    kRoof.position.y = 0.355;
    kRoof.rotation.y = Math.PI / 4;
    kiosk.add(kBase, kTrim, kWin, kAwning, kRoof);
    platGroup.add(kiosk);

    mergeStaticGroupMeshes(platGroup, this.ownedGeometries);
    this.group.add(platGroup);
    this.pickables.push({
      type: 'station',
      id: 'STN_COPPER_JUNCTION',
      label: 'Copper Junction Platform',
      object: platGroup,
      worldPosition: [cx, cy, cz],
    });
  }

  // -------------------------------------------------------------------------
  // 3. Memory Gardens Station (Lower Conservatory Pergola & Upper Express Deck)
  // -------------------------------------------------------------------------
  private buildMemoryGardensStation(): void {
    const mgGroup = new THREE.Group();
    mgGroup.name = 'MemoryGardensStation';

    // A. Lower Station Platform (south of E_A_NE_CORRIDOR at z = -3.5 -> center z = -2.84)
    const lowerPlat = new THREE.Group();
    const lower = MEMORY_LOWER_PLATFORM;
    lowerPlat.position.set(lower.x, 0, lower.z);

    const deck = buildDetailedPlatform(
      {
        width: lower.width,
        height: lower.height,
        length: lower.depth,
        trackEdges: ['north'],
        tactileMaterial: this.envMaterials.satinBrassAccent,
        jointCount: 4,
        grateCount: 2,
        hatchCount: 0,
      },
      this.modMats,
      this.col
    );
    lowerPlat.add(deck);

    // Refined Garden Conservatory Pergola with fluted columns & trellised side screens
    const pergolaY = 0.94;
    const pGlass = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(2.24, 0.036, 0.56)),
      this.materials.canopyGlass,
      'emissiveOrGlass'
    );
    pGlass.position.y = pergolaY;
    const pFrame = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(2.32, 0.05, 0.62)),
      this.envMaterials.structuralSteel,
      'structural'
    );
    pFrame.position.y = pergolaY + 0.025;
    const pBrass = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(2.36, 0.024, 0.66)),
      this.envMaterials.satinBrassAccent,
      'trim'
    );
    pBrass.position.y = pergolaY + 0.056;
    lowerPlat.add(pGlass, pFrame, pBrass);

    // Pergola cross-rafters
    const rafterGeom = this.trackGeom(new THREE.BoxGeometry(0.032, 0.04, 0.64));
    for (let i = 0; i < 7; i++) {
      const rx = -1.05 + (i / 6) * 2.1;
      const rafter = this.col.mesh(rafterGeom, this.envMaterials.structuralSteel, 'structural');
      rafter.position.set(rx, pergolaY + 0.045, 0);
      lowerPlat.add(rafter);
    }

    for (const cx of [-0.98, 0.0, 0.98]) {
      for (const cz of [-0.22, 0.22]) {
        const col = buildStationColumn(
          { height: pergolaY - 0.18, radius: 0.032, hasKneeBraces: true, braceAxis: 'x' },
          this.modMats,
          this.col
        );
        col.position.set(cx, 0.18, cz);
        lowerPlat.add(col);
      }
      const lamp = this.col.mesh(
        this.trackGeom(new THREE.SphereGeometry(0.04, 10, 8)),
        this.materials.chandelierBulb,
        'emissiveOrGlass'
      );
      lamp.position.set(cx, pergolaY - 0.06, 0);
      lowerPlat.add(lamp);
    }

    // Delicate trellised side screens at both pergola ends
    const trellisBarGeom = this.trackGeom(new THREE.BoxGeometry(0.014, 0.56, 0.014));
    const trellisCrossGeom = this.trackGeom(new THREE.BoxGeometry(0.014, 0.014, 0.44));
    for (const tx of [-0.98, 1.28]) {
      for (const tz of [-0.14, 0, 0.14]) {
        const vBar = this.col.mesh(trellisBarGeom, this.envMaterials.structuralSteel, 'structural');
        vBar.position.set(tx, 0.52, tz);
        lowerPlat.add(vBar);
      }
      for (const ty of [0.38, 0.56, 0.74]) {
        const hBar = this.col.mesh(trellisCrossGeom, this.envMaterials.satinBrassAccent, 'trim');
        hBar.position.set(tx, ty, 0);
        lowerPlat.add(hBar);
      }
    }

    // Carved stone garden benches & dual-tone rooftop/platform planters
    const stoneBenchGeom = this.trackGeom(new THREE.BoxGeometry(0.4, 0.08, 0.14));
    for (const bx of [-0.5, 0.5]) {
      const sb = this.col.mesh(stoneBenchGeom, this.envMaterials.architecturalStone, 'structural');
      sb.position.set(bx, 0.22, 0.18);
      lowerPlat.add(sb);
    }
    for (const px of [-0.75, 0.0, 0.75]) {
      const p = buildGreeneryPlanter(0.105, this.modMats, this.col, { dualToneFoliage: true });
      p.position.set(px, pergolaY + 0.068, 0);
      lowerPlat.add(p);
    }
    mgGroup.add(lowerPlat);

    // B. Upper Express Deck Pavilion (north of E_C_NORTH_DECK at [4.2, 1.55, -4.2] -> z = -4.84)
    const upperPlat = new THREE.Group();
    const { x, z, baseY, deckHeight, width, depth, westOverhang } = MEMORY_UPPER_PLATFORM;
    upperPlat.position.set(x, baseY, z);

    // Upper platform deck and trackside coping.
    const uDeck = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(width + westOverhang, 0.2, depth)),
      this.materials.platformStone,
      'structural'
    );
    uDeck.position.set(-westOverhang / 2, deckHeight - 0.1, 0);
    const uCoping = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(width + westOverhang + 0.02, 0.035, 0.08)),
      this.envMaterials.architecturalStone,
      'structural'
    );
    uCoping.position.set(-westOverhang / 2, 0.13, 0.33);
    upperPlat.add(uDeck, uCoping);

    // Supporting fluted structural columns down to motherboard deck (behind MEM_GARDEN_N at local z = -0.18)
    for (const px of [-1.42, -0.48, 0.48, 1.42]) {
      const pier = buildStationColumn(
        { height: 1.5, radius: 0.095, hasKneeBraces: true, braceAxis: 'x' },
        this.modMats,
        this.col
      );
      pier.position.set(px, -1.55, -0.18);
      upperPlat.add(pier);
    }

    // Protect the ends while leaving the trackside edge open for train doors.
    const railGeom = this.trackGeom(new THREE.BoxGeometry(0.036, 0.032, depth - 0.06));
    const plinthGeom = this.trackGeom(new THREE.BoxGeometry(0.045, 0.04, depth - 0.06));
    const balPostGeom = this.trackGeom(new THREE.CylinderGeometry(0.016, 0.022, 0.15, 6));
    for (const side of [-1, 1]) {
      const endX = side * (width / 2 - 0.025) - (side < 0 ? westOverhang : 0);
      const rail = this.col.mesh(railGeom, this.envMaterials.satinBrassAccent, 'trim');
      rail.position.set(endX, 0.33, 0);
      const plinth = this.col.mesh(plinthGeom, this.envMaterials.architecturalStone, 'structural');
      plinth.position.set(endX, 0.16, 0);
      upperPlat.add(rail, plinth);
      for (const postZ of [-0.28, 0, 0.28]) {
        const post = this.col.mesh(balPostGeom, this.envMaterials.architecturalStone, 'structural');
        post.position.set(endX, 0.245, postZ);
        upperPlat.add(post);
      }
    }

    // Refined conservatory pavilion with arched steel mullions, glass roof & RAM tower link columns
    const pavW = 2.86;
    const pavH = 1.12;
    const pavD = 0.46;
    const pavBack = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(pavW, pavH, 0.08)),
      this.envMaterials.architecturalStone,
      'structural'
    );
    pavBack.position.set(0, 0.14 + pavH * 0.5, -0.26);
    upperPlat.add(pavBack);

    const paneGeo = this.trackGeom(new THREE.PlaneGeometry(0.624, 0.416));
    const iron = this.envMaterials.darkIronCast;
    const beam = this.trackGeom(new THREE.BoxGeometry(pavW - 0.06, 0.038, 0.054));
    for (const y of [0.235, 0.675, 1.115]) {
      const rail = this.col.mesh(beam, iron, 'trim');
      rail.position.set(0, y, 0.089);
      upperPlat.add(rail);
    }
    for (const x of [-1.03, -0.34, 0.34, 1.03]) {
      for (const y of [0.455, 0.895]) {
        const pane = this.col.mesh(paneGeo, this.envMaterials.windowGlass, 'emissiveOrGlass');
        pane.position.set(x, y, 0.064);
        upperPlat.add(pane);
      }
    }
    const flankGeo = this.trackGeom(new THREE.PlaneGeometry(pavD - 0.13, 0.89));
    const flankUv = flankGeo.getAttribute('uv');
    for (let i = 0; i < flankUv.count; i++) flankUv.setXY(i, 0.64 + flankUv.getX(i) * 0.33, flankUv.getY(i) * 0.44);
    for (const side of [-1, 1]) {
      const flank = this.col.mesh(flankGeo, this.envMaterials.windowGlass, 'emissiveOrGlass');
      flank.position.set(side * (pavW / 2 - 0.028), 0.68, -0.092);
      flank.rotation.y = side * Math.PI / 2;
      upperPlat.add(flank);
    }

    // Fluted structural columns framing conservatory bays & linking upward toward RAM towers
    for (const cx of [-1.38, -0.68, 0.0, 0.68, 1.38]) {
      const fCol = buildStationColumn(
        { height: pavH, radius: 0.036, hasKneeBraces: false },
        this.modMats,
        this.col
      );
      fCol.position.set(cx, 0.14, 0.12);
      upperPlat.add(fCol);

      // Upper conservatory link piers rising toward RAM towers (y = 1.32..2.26 -> world 2.87..3.81)
      if (Math.abs(cx) > 0.1) {
        const ramLink = buildStationColumn(
          { height: 0.96, radius: 0.042, hasKneeBraces: true, braceAxis: 'x' },
          this.modMats,
          this.col
        );
        ramLink.position.set(cx, 1.34, -0.14);
        upperPlat.add(ramLink);
      }
    }

    // Arched conservatory glass roof & brass cornice
    const pavCornice = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(pavW + 0.12, 0.08, pavD + 0.12)),
      this.envMaterials.structuralSteel,
      'structural'
    );
    pavCornice.position.set(0, 1.3, -0.06);
    const pavRoofGlass = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(pavW + 0.04, 0.04, pavD + 0.04)),
      this.materials.canopyGlass,
      'emissiveOrGlass'
    );
    pavRoofGlass.position.set(0, 1.355, -0.06);
    const pavBrassTrim = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(pavW + 0.16, 0.03, pavD + 0.16)),
      this.envMaterials.satinBrassAccent,
      'trim'
    );
    pavBrassTrim.position.set(0, 1.325, -0.06);
    upperPlat.add(pavCornice, pavRoofGlass, pavBrassTrim);

    // Rooftop terraced dual-tone planters & warm garden lamps
    for (const px of [-1.05, -0.35, 0.35, 1.05]) {
      const p = buildGreeneryPlanter(0.115, this.modMats, this.col, { dualToneFoliage: true });
      p.position.set(px, 1.38, -0.04);
      upperPlat.add(p);

      const lamp = this.col.mesh(
        this.trackGeom(new THREE.SphereGeometry(0.036, 8, 8)),
        this.materials.chandelierBulb,
        'emissiveOrGlass'
      );
      lamp.position.set(px, 1.24, 0.16);
      upperPlat.add(lamp);
    }

    mgGroup.add(upperPlat);
    mergeStaticGroupMeshes(mgGroup, this.ownedGeometries);
    this.group.add(mgGroup);

    this.pickables.push({
      type: 'station',
      id: 'STN_MEMORY_GARDENS',
      label: 'Memory Gardens Station',
      object: mgGroup,
      worldPosition: LANDMARKS.memoryGardensStation.center,
    });
  }

  // -------------------------------------------------------------------------
  // 4. Processor Square Station (Hardware-Industrial Station Complex)
  // -------------------------------------------------------------------------
  private buildProcessorSquareStation(): void {
    const psGroup = new THREE.Group();
    psGroup.name = 'ProcessorSquareStation';

    // Trackside Loading Platform hugging inner (east) side of E_A_WEST_NORTH (x = -7.4)
    // Positioned at x = -6.74, width 0.56 (x in [-7.02, -6.46]), length 2.35 -> safe clearance!
    const plat = buildDetailedPlatform(
      {
        width: PROCESSOR_PLATFORM.width,
        height: PROCESSOR_PLATFORM.height,
        length: PROCESSOR_PLATFORM.length,
        trackEdges: ['west'],
        tactileMaterial: this.envMaterials.safetyStripeYellow,
        copingMaterial: this.envMaterials.darkIronCast,
        hatchHandleMaterial: this.envMaterials.tinnedSolder,
        jointCount: 4,
        grateCount: 2,
        hatchCount: 2,
      },
      this.modMats,
      this.col
    );
    plat.position.set(PROCESSOR_PLATFORM.x, 0, PROCESSOR_PLATFORM.z);
    psGroup.add(plat);
    const ramp = this.buildAccessRamp(PROCESSOR_PLATFORM.rampRun, 0.36, 0.04, PROCESSOR_PLATFORM.height);
    ramp.position.set(PROCESSOR_PLATFORM.rampX, 0, PROCESSOR_PLATFORM.z + PROCESSOR_PLATFORM.length / 2 + PROCESSOR_PLATFORM.rampRun);
    ramp.rotation.y = Math.PI / 2;
    psGroup.add(ramp);

    // Industrial platform lamp posts & trackside supply cabinet
    const postGeom = this.trackGeom(new THREE.CylinderGeometry(0.016, 0.022, 0.58, 8));
    const armGeom = this.trackGeom(new THREE.BoxGeometry(0.14, 0.018, 0.018));
    const hoodGeom = this.trackGeom(new THREE.ConeGeometry(0.045, 0.035, 8));
    const bulbGeom = this.trackGeom(new THREE.SphereGeometry(0.028, 8, 8));
    for (const lz of [-1.52, -0.65, 0.22]) {
      const post = this.col.mesh(postGeom, this.envMaterials.structuralSteel, 'structural');
      post.position.set(-6.54, 0.18 + 0.29, lz);
      const arm = this.col.mesh(armGeom, this.envMaterials.structuralSteel, 'structural');
      arm.position.set(-6.61, 0.18 + 0.58, lz);
      const hood = this.col.mesh(hoodGeom, this.envMaterials.darkIronCast, 'structural');
      hood.position.set(-6.67, 0.18 + 0.565, lz);
      const bulb = this.col.mesh(bulbGeom, this.materials.chandelierBulb, 'emissiveOrGlass');
      bulb.position.set(-6.67, 0.18 + 0.535, lz);
      psGroup.add(post, arm, hood, bulb);
    }

    // Trackside cargo/equipment cabinet
    const cabinet = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(0.14, 0.22, 0.24)),
      this.envMaterials.darkIronCast,
      'structural'
    );
    cabinet.position.set(-6.55, 0.18 + 0.11, -1.1);
    const hazardBar = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(0.15, 0.025, 0.22)),
      this.envMaterials.safetyStripeYellow,
      'trim'
    );
    hazardBar.position.set(-6.55, 0.18 + 0.19, -1.1);
    psGroup.add(cabinet, hazardBar);

    // Hardware-Industrial Station Complex (x in [-6.35, -4.65], z in [-2.35, +0.15])
    const tower = new THREE.Group();
    tower.position.set(-5.5, 0.0, -1.15);

    // Tier 1: Industrial IC-facade podium + steel exoskeleton frame
    const tier1 = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(1.7, 1.42, 2.22)),
      this.envMaterials.icBuildingFacade,
      'structural'
    );
    tier1.position.y = 0.71;
    tower.add(tier1);

    const cornerPostGeom = this.trackGeom(new THREE.BoxGeometry(0.11, 1.48, 0.11));
    for (const cx of [-0.84, 0.84]) {
      for (const cz of [-1.08, 1.08]) {
        const post = this.col.mesh(cornerPostGeom, this.envMaterials.structuralSteel, 'structural');
        post.position.set(cx, 0.74, cz);
        tower.add(post);
      }
    }

    // Louvered Aluminum Cooling Vents (tinnedSolder angled louver fins in darkIronCast frames)
    const addLouverVent = (
      vx: number,
      vy: number,
      vz: number,
      w: number,
      h: number,
      rotY: number
    ) => {
      const vent = new THREE.Group();
      vent.position.set(vx, vy, vz);
      vent.rotation.y = rotY;
      const frame = this.col.mesh(
        this.trackGeom(new THREE.BoxGeometry(w, h, 0.05)),
        this.envMaterials.darkIronCast,
        'structural'
      );
      vent.add(frame);
      const bladeCount = 6;
      const bladeGeom = this.trackGeom(new THREE.BoxGeometry(w - 0.06, 0.018, 0.06));
      for (let b = 0; b < bladeCount; b++) {
        const by = -h * 0.38 + (b / (bladeCount - 1)) * (h * 0.76);
        const blade = this.col.mesh(bladeGeom, this.envMaterials.tinnedSolder, 'trim');
        blade.position.set(0, by, 0.012);
        blade.rotation.x = 0.45;
        vent.add(blade);
      }
      tower.add(vent);
    };
    addLouverVent(0, 0.74, 1.12, 1.08, 0.76, 0);
    addLouverVent(-0.86, 0.74, 0.4, 0.72, 0.76, -Math.PI / 2);
    addLouverVent(-0.86, 0.74, -0.55, 0.72, 0.76, -Math.PI / 2);
    addLouverVent(0.86, 0.74, 0.0, 1.25, 0.76, Math.PI / 2);

    // Riveted Steel Grated Service Balconies around Tier 1 roof (y = 1.48) & Tier 2 roof (y = 2.58)
    const addServiceBalcony = (
      bx: number,
      by: number,
      bz: number,
      bw: number,
      bd: number
    ) => {
      const frame = this.col.mesh(
        this.trackGeom(new THREE.BoxGeometry(bw, 0.055, bd)),
        this.envMaterials.structuralSteel,
        'structural'
      );
      frame.position.set(bx, by, bz);
      const grate = this.col.mesh(
        this.trackGeom(new THREE.BoxGeometry(bw - 0.06, 0.012, bd - 0.06)),
        this.envMaterials.gratedCatwalk,
        'structural'
      );
      grate.position.set(bx, by + 0.032, bz);
      tower.add(frame, grate);

      // Perimeter safety railing
      const railH = 0.16;
      const topRailNS = this.trackGeom(new THREE.BoxGeometry(bw, 0.016, 0.016));
      const topRailEW = this.trackGeom(new THREE.BoxGeometry(0.016, 0.016, bd));
      for (const rz of [bz - bd * 0.48, bz + bd * 0.48]) {
        const r = this.col.mesh(topRailNS, this.envMaterials.darkIronCast, 'structural');
        r.position.set(bx, by + railH, rz);
        tower.add(r);
      }
      for (const rx of [bx - bw * 0.48, bx + bw * 0.48]) {
        const r = this.col.mesh(topRailEW, this.envMaterials.darkIronCast, 'structural');
        r.position.set(rx, by + railH, bz);
        tower.add(r);
      }
      const rPostGeom = this.trackGeom(new THREE.CylinderGeometry(0.01, 0.01, railH, 6));
      for (const px of [bx - bw * 0.48, bx, bx + bw * 0.48]) {
        for (const pz of [bz - bd * 0.48, bz + bd * 0.48]) {
          const rp = this.col.mesh(rPostGeom, this.envMaterials.darkIronCast, 'structural');
          rp.position.set(px, by + railH * 0.5, pz);
          tower.add(rp);
        }
      }
    };

    addServiceBalcony(0, 1.48, 0, 1.94, 2.46);

    // Tier 2: Upper processor hall (y = 1.52..2.54)
    const tier2 = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(1.34, 1.02, 1.7)),
      this.envMaterials.icBuildingFacade,
      'structural'
    );
    tier2.position.set(0.08, 2.02, -0.12);
    tower.add(tier2);
    addLouverVent(0.08, 2.04, 0.74, 0.88, 0.56, 0);
    addLouverVent(-0.6, 2.04, -0.12, 1.0, 0.56, -Math.PI / 2);

    addServiceBalcony(0.08, 2.56, -0.12, 1.56, 1.92);

    // Tier 3: Penthouse & Rooftop Condenser Fans + Ductwork (y = 2.60..3.45)
    const tier3 = this.col.mesh(
      this.trackGeom(new THREE.BoxGeometry(0.92, 0.62, 1.12)),
      this.envMaterials.structuralSteel,
      'structural'
    );
    tier3.position.set(0.12, 2.9, -0.25);
    tower.add(tier3);

    const addCondenserFan = (fx: number, fy: number, fz: number, r: number) => {
      const shroud = this.col.mesh(
        this.trackGeom(new THREE.CylinderGeometry(r, r * 1.05, 0.14, 16, 1, true)),
        this.envMaterials.darkIronCast,
        'structural'
      );
      shroud.position.set(fx, fy + 0.07, fz);
      const hub = this.col.mesh(
        this.trackGeom(new THREE.CylinderGeometry(r * 0.28, r * 0.28, 0.08, 12)),
        this.envMaterials.tinnedSolder,
        'trim'
      );
      hub.position.set(fx, fy + 0.08, fz);
      tower.add(shroud, hub);

      const bladeGeom = this.trackGeom(new THREE.BoxGeometry(r * 0.72, 0.015, r * 0.24));
      for (let b = 0; b < 5; b++) {
        const ang = (b / 5) * Math.PI * 2;
        const blade = this.col.mesh(bladeGeom, this.envMaterials.tinnedSolder, 'trim');
        blade.position.set(
          fx + Math.cos(ang) * r * 0.48,
          fy + 0.08,
          fz + Math.sin(ang) * r * 0.48
        );
        blade.rotation.y = -ang;
        blade.rotation.x = 0.35;
        tower.add(blade);
      }
    };

    addCondenserFan(-0.12, 3.21, -0.25, 0.24);
    addCondenserFan(0.38, 3.21, -0.25, 0.24);
    addCondenserFan(-0.32, 2.59, 0.56, 0.18);

    // Cylindrical aluminum exhaust ductwork on Tier 2/3 roof with mitered elbow, collars & supports
    const ductH = this.col.mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.08, 0.08, 0.62, 12)),
      this.envMaterials.tinnedSolder,
      'trim'
    );
    ductH.rotation.z = Math.PI / 2;
    ductH.position.set(0.27, 2.74, 0.54);

    // Rear branch connecting left end of ductH cleanly into Tier 3 bulkhead wall (z = 0.31)
    const ductFeed = this.col.mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.08, 0.08, 0.26, 12)),
      this.envMaterials.tinnedSolder,
      'trim'
    );
    ductFeed.rotation.x = Math.PI / 2;
    ductFeed.position.set(-0.04, 2.74, 0.41);

    const ductV = this.col.mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.08, 0.08, 0.36, 12)),
      this.envMaterials.tinnedSolder,
      'trim'
    );
    ductV.position.set(0.58, 2.92, 0.54);

    // Elbow knuckles + dark-iron flanged joint collars + deck support saddles + exhaust cowl
    const elbowSphereGeom = this.trackGeom(new THREE.SphereGeometry(0.082, 12, 10));
    const elbowLeft = this.col.mesh(elbowSphereGeom, this.envMaterials.tinnedSolder, 'trim');
    elbowLeft.position.set(-0.04, 2.74, 0.54);
    const elbowRight = this.col.mesh(elbowSphereGeom, this.envMaterials.tinnedSolder, 'trim');
    elbowRight.position.set(0.58, 2.74, 0.54);

    const collarRingGeom = this.trackGeom(new THREE.CylinderGeometry(0.094, 0.094, 0.032, 12));
    const collarV = this.col.mesh(collarRingGeom, this.envMaterials.darkIronCast, 'structural');
    collarV.position.set(0.58, 2.83, 0.54);
    const collarTop = this.col.mesh(collarRingGeom, this.envMaterials.darkIronCast, 'structural');
    collarTop.position.set(0.58, 3.09, 0.54);
    const cowlCap = this.col.mesh(
      this.trackGeom(new THREE.ConeGeometry(0.115, 0.055, 12)),
      this.envMaterials.darkIronCast,
      'structural'
    );
    cowlCap.position.set(0.58, 3.165, 0.54);

    const collarH = this.col.mesh(collarRingGeom, this.envMaterials.darkIronCast, 'structural');
    collarH.rotation.z = Math.PI / 2;
    collarH.position.set(0.49, 2.74, 0.54);
    const wallFlange = this.col.mesh(collarRingGeom, this.envMaterials.darkIronCast, 'structural');
    wallFlange.rotation.x = Math.PI / 2;
    wallFlange.position.set(-0.04, 2.74, 0.32);

    const saddleGeom = this.trackGeom(new THREE.BoxGeometry(0.05, 0.14, 0.14));
    const saddle1 = this.col.mesh(saddleGeom, this.envMaterials.darkIronCast, 'structural');
    saddle1.position.set(0.18, 2.65, 0.54);
    const saddle2 = this.col.mesh(saddleGeom, this.envMaterials.darkIronCast, 'structural');
    saddle2.position.set(0.44, 2.65, 0.54);

    tower.add(
      ductH,
      ductFeed,
      ductV,
      elbowLeft,
      elbowRight,
      collarV,
      collarTop,
      cowlCap,
      collarH,
      wallFlange,
      saddle1,
      saddle2
    );

    // External Vertical Copper Cooling Manifolds with flanged clamp collars
    const riserGeom = this.trackGeom(new THREE.CylinderGeometry(0.036, 0.036, 2.55, 10));
    const clampGeom = this.trackGeom(new THREE.CylinderGeometry(0.052, 0.052, 0.04, 10));
    const headerGeom = this.trackGeom(new THREE.CylinderGeometry(0.042, 0.042, 0.84, 10));
    headerGeom.rotateX(Math.PI / 2);

    for (const mz of [-0.62, -0.34, -0.06]) {
      const riser = this.col.mesh(riserGeom, this.envMaterials.oxidizedCopperPipe, 'structural');
      riser.position.set(-0.9, 1.42, mz);
      tower.add(riser);
      for (const cy of [0.45, 1.25, 2.15]) {
        const clamp = this.col.mesh(clampGeom, this.envMaterials.darkIronCast, 'structural');
        clamp.position.set(-0.9, cy, mz);
        tower.add(clamp);
      }
    }
    const headerTop = this.col.mesh(headerGeom, this.envMaterials.oxidizedCopperPipe, 'structural');
    headerTop.position.set(-0.9, 2.7, -0.34);
    const headerBot = this.col.mesh(headerGeom, this.envMaterials.oxidizedCopperPipe, 'structural');
    headerBot.position.set(-0.9, 0.2, -0.34);
    tower.add(headerTop, headerBot);

    // Front vertical copper manifold pipes (+Z)
    for (const mx of [-0.58, 0.58]) {
      const fRiser = this.col.mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.03, 0.03, 1.4, 10)),
        this.envMaterials.oxidizedCopperPipe,
        'structural'
      );
      fRiser.position.set(mx, 0.78, 1.15);
      tower.add(fRiser);
    }

    // Grounded industrial stanchion lamps on service balconies (deck -> post -> collar -> bulb -> hood)
    const stanchionBaseGeom = this.trackGeom(new THREE.BoxGeometry(0.055, 0.025, 0.055));
    const stanchionPostGeom = this.trackGeom(new THREE.CylinderGeometry(0.012, 0.014, 0.17, 8));
    const stanchionHoodGeom = this.trackGeom(new THREE.ConeGeometry(0.042, 0.03, 8));
    for (const [lx, deckY, lz] of [
      [-0.86, 1.51, 1.12],
      [0.86, 1.51, 1.12],
      [-0.6, 2.59, 0.76],
      [0.74, 2.59, 0.76],
    ]) {
      const sBase = this.col.mesh(stanchionBaseGeom, this.envMaterials.darkIronCast, 'structural');
      sBase.position.set(lx, deckY + 0.012, lz);
      const sPost = this.col.mesh(stanchionPostGeom, this.envMaterials.darkIronCast, 'structural');
      sPost.position.set(lx, deckY + 0.1, lz);
      const b = this.col.mesh(bulbGeom, this.materials.chandelierBulb, 'emissiveOrGlass');
      b.position.set(lx, deckY + 0.195, lz);
      const sHood = this.col.mesh(stanchionHoodGeom, this.envMaterials.darkIronCast, 'structural');
      sHood.position.set(lx, deckY + 0.225, lz);
      tower.add(sBase, sPost, b, sHood);
    }

    psGroup.add(tower);
    mergeStaticGroupMeshes(psGroup, this.ownedGeometries);
    this.group.add(psGroup);

    this.pickables.push({
      type: 'station',
      id: 'STN_PROCESSOR_SQUARE',
      label: 'Processor Square Station',
      object: psGroup,
      worldPosition: LANDMARKS.processorSquareStation.center,
    });
  }

  dispose(): void {
    this.departureBoard?.dispose();
    this.departureBoard = null;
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
