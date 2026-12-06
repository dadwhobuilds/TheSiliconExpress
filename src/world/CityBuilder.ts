import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SeededRandom } from '@/core/SeededRandom';
import { LANDMARKS, SIGNATURE_OVERLOOK } from '@/core/WorldLayout';
import {
  createEnvironmentalMaterials,
  type EnvironmentalMaterialSet,
} from '@/materials/EnvironmentalMaterials';
import { mergeStaticGroupMeshes, type MaterialLibrary } from '@/materials/MaterialLibrary';
import { createCastConcreteTextures } from '@/materials/ProceduralTextures';
import { buildOverlookCurve, sampleOverlookPoint } from '@/railway/TrackGeometry';
import type { PickableTarget, ScenarioConfig } from '@/types/contracts';
import {
  buildCableReelAndCrates,
  buildDeliveryZoneCluster,
  buildEquipmentCabinet,
  buildLuggageTrolleyAndCases,
  buildMaintenanceWorkbenchAndRack,
  buildOrganicPlanter,
  buildOrnateBench,
  type PropBuildContext,
} from '@/world/PropLibrary';
import { SpatialExclusionRegistry } from '@/world/SpatialPlacement';
import { buildMasonryGeometry, traceRectangle } from '@/world/StationModules';
import { VerticalInfrastructure } from '@/world/VerticalInfrastructure';

/**
 * Environmental storytelling architecture, vertical hardware catwalks, and
 * miniature city props strictly clear of all TRACK_EDGES, SWITCHES, SIGNALS,
 * CROSSINGS, and PedestrianGraph walkways:
 * - Station Café near Silicon Central West Plaza ([-3.55, 0, -1.55]) with
 *   striped awning valance, backlit menu board, espresso steam pipes, pastry
 *   display case, waste bin, planter, and preserved outdoor bistro chairs
 * - Maintenance Control Console & Workshop at LANDMARKS.controlDesk ([-2.2, 0, 3.62])
 *   plus South Maintenance Yard & Freight Delivery Zone (X ~ -4.5..-2.0, Z ~ 4.6..5.2)
 * - Hero Crossing waiting plaza with ornate bench, luggage, and planter
 * - Capacitor Curve Overlook (preserved exact slab, concrete, brass rail & pose clearance)
 * - Hardware-inspired IC Package Towers & Heatsink Architecture around the periphery
 * - VerticalInfrastructure grated steel catwalks, ladders, and overhead conduit bridges
 */
export class CityBuilder {
  readonly group = new THREE.Group();

  private readonly materials: MaterialLibrary;
  private readonly envMaterials: EnvironmentalMaterialSet;
  private readonly ownsEnvMaterials: boolean;
  private readonly registry: SpatialExclusionRegistry;
  private readonly verticalInfrastructure: VerticalInfrastructure;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly pickables: PickableTarget[] = [];

  private consoleGaugeMat: THREE.MeshStandardMaterial | null = null;
  private menuBoardMat: THREE.MeshStandardMaterial | null = null;
  private lanternLight: THREE.PointLight | null = null;
  private workLight: THREE.PointLight | null = null;
  private readonly globalMergeSkip = new Set<THREE.Object3D>();

  constructor(materials: MaterialLibrary, envMaterials?: EnvironmentalMaterialSet) {
    this.materials = materials;
    this.ownsEnvMaterials = !envMaterials;
    this.envMaterials = envMaterials ?? createEnvironmentalMaterials(materials);
    this.registry = new SpatialExclusionRegistry();
    this.group.name = 'CityArchitectureAndProps';

    this.buildStationCafe();
    this.buildMaintenanceControlConsole();
    this.buildMaintenanceHandTrolley();
    this.buildMaintenanceYardAndDeliveryZone();
    this.buildHeroCrossingPlazaProps();
    this.buildTracksideStorytellingProps();
    this.buildCapacitorOverlook();
    this.buildForegroundCopperConduits();
    this.buildPeripheralMicrochipTowers();
    this.buildOrnateBrassStreetLamps();

    // Merge all static CityBuilder meshes globally across subgroups by material
    // (preserving named pickable anchor meshes, InstancedMeshes, and lights)
    mergeStaticGroupMeshes(this.group, this.ownedGeometries, this.globalMergeSkip);

    this.verticalInfrastructure = new VerticalInfrastructure(
      this.materials,
      this.envMaterials,
      this.registry
    );
    this.group.add(this.verticalInfrastructure.group);
    this.pickables.push(...this.verticalInfrastructure.getPickables());
  }

  getPickables(): readonly PickableTarget[] {
    return this.pickables;
  }

  getVerticalInfrastructure(): VerticalInfrastructure {
    return this.verticalInfrastructure;
  }

  getSpatialRegistry(): SpatialExclusionRegistry {
    return this.registry;
  }

  update(dt: number, elapsedTime: number, scenario: ScenarioConfig): void {
    if (this.consoleGaugeMat) {
      const flicker = 1.0 + Math.sin(elapsedTime * 4.5) * 0.08;
      this.consoleGaugeMat.emissiveIntensity = 1.9 * flicker * scenario.interiorLightMultiplier;
    }
    if (this.menuBoardMat) {
      this.menuBoardMat.emissiveIntensity = 0.88 * scenario.interiorLightMultiplier;
    }
    if (this.lanternLight) {
      this.lanternLight.intensity = 2.6 * scenario.interiorLightMultiplier;
    }
    if (this.workLight) {
      this.workLight.intensity = 1.45 * scenario.interiorLightMultiplier;
    }
    this.verticalInfrastructure.update(dt, elapsedTime, scenario);
  }

  private get propContext(): PropBuildContext {
    return {
      materials: this.materials,
      envMaterials: this.envMaterials,
      trackGeom: this.trackGeom.bind(this),
    };
  }

  private trackGeom<T extends THREE.BufferGeometry>(geom: T): T {
    this.ownedGeometries.push(geom);
    return geom;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  private createCafeSignTexture(
    title: string,
    bgColor: string,
    textColor: string,
    subtitle?: string
  ): THREE.CanvasTexture | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = subtitle ? 256 : 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Subtle double border frame
    ctx.strokeStyle = textColor;
    ctx.lineWidth = 6;
    ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20);

    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (subtitle) {
      ctx.font = 'bold 48px Georgia, serif';
      ctx.fillText(title, canvas.width / 2, 76);
      ctx.font = '600 28px Georgia, serif';
      const lines = subtitle.split('\n');
      lines.forEach((line, idx) => {
        ctx.fillText(line, canvas.width / 2, 146 + idx * 42);
      });
    } else {
      ctx.font = 'bold 54px Georgia, serif';
      ctx.fillText(title, canvas.width / 2, canvas.height / 2 + 2);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    this.ownedTextures.push(tex);
    return tex;
  }

  // -------------------------------------------------------------------------
  // 1. Station Café near Silicon Central West Plaza ([-3.55, 0, -1.55])
  //    CRITICAL: Preserves the 4 outdoor bistro chair positions intact!
  // -------------------------------------------------------------------------
  private buildStationCafe(): void {
    const cafe = new THREE.Group();
    cafe.name = 'SiliconCentralStationCafe';
    // Positioned cleanly in West Plaza pocket: x in [-4.25, -2.85], z in [-2.15, -0.55]
    cafe.position.set(-3.55, 0.0, -1.55);

    // Stone sidewalk patio extending slightly south toward plaza (top surface strictly y = 0.05)
    const patio = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(1.56, 0.05, 1.65)),
      this.materials.platformStone
    );
    patio.position.set(0, 0.025, 0.18);
    patio.receiveShadow = true;
    cafe.add(patio);

    // Set the core back behind the window reveals on the front and side walls.
    const groundBody = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(1.15, 0.72, 0.78)),
      this.envMaterials.architecturalStone
    );
    groundBody.position.set(0, 0.41, -0.185);
    groundBody.castShadow = true;
    cafe.add(groundBody);
    this.globalMergeSkip.add(groundBody);

    const pilasterGeom = this.trackGeom(new THREE.BoxGeometry(0.11, 0.76, 0.98));
    for (const px of [-0.62, 0.62]) {
      const pilaster = new THREE.Mesh(pilasterGeom, this.envMaterials.architecturalStone);
      pilaster.position.set(px, 0.43, -0.12);
      cafe.add(pilaster);
    }

    const upperBody = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(1.06, 0.56, 0.77)),
      this.envMaterials.architecturalStone
    );
    upperBody.position.set(0, 1.05, -0.185);
    cafe.add(upperBody);

    type StorefrontOpening = readonly [x: number, bottom: number, width: number, height: number, door?: boolean];
    const addElevation = (wall: THREE.Group, width: number, bottom: number, height: number, apertures: readonly StorefrontOpening[]) => {
      const outline = new THREE.Shape();
      traceRectangle(outline, -width / 2, bottom, width, height);
      for (const [x, y, w, h, door] of apertures) {
        const opening = new THREE.Path();
        traceRectangle(opening, x - w / 2, y, w, h);
        outline.holes.push(opening);
        const glass = new THREE.Mesh(this.trackGeom(new THREE.PlaneGeometry(w, h)), this.envMaterials.windowGlass);
        glass.position.set(x, y + h / 2, -0.046);
        wall.add(glass);
        const stile = this.trackGeom(new THREE.BoxGeometry(0.017, h, 0.030));
        for (const offset of [-w / 2 + 0.007, door ? undefined : 0, w / 2 - 0.007]) {
          if (offset === undefined) continue;
          const m = new THREE.Mesh(stile, this.envMaterials.darkIronCast);
          m.position.set(x + offset, y + h / 2, -0.037);
          wall.add(m);
        }
        const rail = this.trackGeom(new THREE.BoxGeometry(w, 0.018, 0.031));
        for (const level of [0.018, door ? h * 0.26 : h * 0.73, h - 0.009]) {
          const railMesh = new THREE.Mesh(rail, this.envMaterials.darkIronCast);
          railMesh.position.set(x, y + level, -0.037);
          wall.add(railMesh);
        }
        if (!door) {
          for (const edge of [y - 0.013, y + h + 0.015]) {
            const trim = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(w + 0.075, 0.025, 0.083)), this.envMaterials.architecturalStone);
            trim.position.set(x, edge, -0.012);
            wall.add(trim);
          }
        }
      }
      const face = new THREE.Mesh(this.trackGeom(buildMasonryGeometry(outline, 0.064)), this.envMaterials.facadeMasonry);
      face.position.z = -0.064;
      face.castShadow = true;
      face.receiveShadow = true;
      wall.add(face);
    };

    const front = new THREE.Group();
    front.position.z = 0.34;
    addElevation(front, 1.22, 0.05, 0.72, [[-0.351, 0.244, 0.31, 0.383], [0, 0.083, 0.247, 0.544, true], [0.351, 0.244, 0.31, 0.383]]);
    const mezzanine = new THREE.Group();
    mezzanine.position.z = 0.29;
    addElevation(mezzanine, 1.18, 0.77, 0.56, [-0.34, 0, 0.34].map(x => [x, 0.92, 0.218, 0.286] as const));
    cafe.add(front, mezzanine);
    for (const side of [-1, 1]) {
      const flank = new THREE.Group();
      flank.position.set(side * 0.624, 0, -0.12);
      flank.rotation.y = side * Math.PI / 2;
      addElevation(flank, 0.92, 0.05, 0.72, [[-0.215, 0.273, 0.275, 0.34], [0.215, 0.273, 0.275, 0.34]]);
      const upperFlank = new THREE.Group();
      upperFlank.position.set(side * 0.589, 0, -0.14);
      upperFlank.rotation.y = flank.rotation.y;
      addElevation(upperFlank, 0.86, 0.77, 0.56, [[-0.177, 0.92, 0.218, 0.286], [0.177, 0.92, 0.218, 0.286]]);
      cafe.add(flank, upperFlank);
    }

    const roofCornice = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(1.32, 0.09, 1.0)),
      this.envMaterials.architecturalStone
    );
    roofCornice.position.set(0, 1.36, -0.14);
    cafe.add(roofCornice);
    const flashing = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(1.28, 0.021, 0.96)), this.envMaterials.weatheredBronze);
    flashing.position.set(0, 1.411, -0.14);
    const roof = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(1.20, 0.017, 0.88)), this.envMaterials.darkIronCast);
    roof.position.set(0, 1.425, -0.14);
    cafe.add(flashing, roof);
    const chimney = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.13, 0.19, 0.12)), this.envMaterials.architecturalStone);
    chimney.position.set(-0.38, 1.521, -0.34);
    const chimneyCap = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.16, 0.027, 0.15)), this.envMaterials.darkIronCast);
    chimneyCap.position.set(-0.38, 1.626, -0.34);
    cafe.add(chimney, chimneyCap);

    // Sloped striped fabric awning + sleek pleated valance overhanging storefront patio
    const awningGroup = new THREE.Group();
    awningGroup.position.set(0, 0.68, 0.48);
    awningGroup.rotation.x = 0.34;
    const stripeCount = 9;
    const stripeW = 1.24 / stripeCount;
    const stripeGeom = this.trackGeom(new THREE.PlaneGeometry(stripeW, 0.44, 1, 8).rotateX(-Math.PI / 2));
    const canvasPosition = stripeGeom.getAttribute('position');
    for (let i = 0; i < canvasPosition.count; i++) {
      const along = (canvasPosition.getZ(i) + 0.22) / 0.44;
      canvasPosition.setY(i, -0.021 * Math.sin(along * Math.PI));
    }
    stripeGeom.computeVertexNormals();
    const halfStripe = stripeW / 2;
    const hem = new THREE.Shape();
    hem.moveTo(-halfStripe, 0);
    hem.lineTo(halfStripe, 0);
    hem.lineTo(halfStripe, -0.026);
    hem.quadraticCurveTo(0, -0.066, -halfStripe, -0.026);
    hem.closePath();
    const valanceGeom = this.trackGeom(new THREE.ShapeGeometry(hem, 6));
    const redCanvas = this.trackMat(this.materials.cafeAwning.clone());
    const creamCanvas = this.trackMat(new THREE.MeshStandardMaterial({ color: '#c9ab80', roughness: 0.91 }));
    redCanvas.side = THREE.DoubleSide;
    creamCanvas.side = THREE.DoubleSide;
    for (let i = 0; i < stripeCount; i++) {
      const sx = -0.62 + (i + 0.5) * stripeW;
      const mat = i % 2 === 0 ? redCanvas : creamCanvas;
      const stripe = new THREE.Mesh(stripeGeom, mat);
      stripe.position.x = sx;
      awningGroup.add(stripe);

      const scallop = new THREE.Mesh(valanceGeom, mat);
      scallop.position.set(sx, 0, 0.22);
      scallop.rotation.x = -0.34;
      awningGroup.add(scallop);
    }
    // Brass awning tie-rods anchoring back to facade
    const rodGeom = this.trackGeom(new THREE.CylinderGeometry(0.008, 0.008, 0.44, 6));
    for (const rx of [-0.54, 0.54]) {
      const rod = new THREE.Mesh(rodGeom, this.envMaterials.satinBrassAccent);
      rod.position.set(rx, -0.08, 0.04);
      rod.rotation.x = -0.78;
      awningGroup.add(rod);
    }
    cafe.add(awningGroup);

    // Brass café sign plaque above awning with crisp "SILICON CAFÉ" CanvasTexture
    const signBar = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.84, 0.12, 0.05)),
      this.envMaterials.satinBrassAccent
    );
    signBar.position.set(0, 0.82, 0.36);
    const signTex = this.createCafeSignTexture('SILICON CAFÉ', '#c9a25c', '#261a10');
    const signFaceMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#ffffff',
        ...(signTex ? { map: signTex } : { color: '#c9a25c' }),
        metalness: 0.42,
        roughness: 0.36,
      })
    );
    const signFace = new THREE.Mesh(
      this.trackGeom(new THREE.PlaneGeometry(0.78, 0.1)),
      signFaceMat
    );
    signFace.position.set(0, 0.82, 0.387);
    cafe.add(signBar, signFace);

    // Warm backlit chalk-style menu board on west storefront pier
    const menuTex = this.createCafeSignTexture(
      'CAFÉ MENU',
      '#1e1c1a',
      '#f4ddb2',
      'ESPRESSO · LATTE\nCROISSANT · TEA'
    );
    this.menuBoardMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#f5e2ba',
        ...(menuTex ? { map: menuTex, emissiveMap: menuTex } : {}),
        emissive: new THREE.Color('#e8b262'),
        emissiveIntensity: 0.88,
        roughness: 0.32,
      })
    );
    const menuFrame = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.22, 0.26, 0.026)),
      this.envMaterials.darkIronCast
    );
    menuFrame.position.set(-0.56, 0.42, 0.37);
    const menuFace = new THREE.Mesh(
      this.trackGeom(new THREE.PlaneGeometry(0.18, 0.22)),
      this.menuBoardMat
    );
    menuFace.position.set(-0.56, 0.42, 0.385);
    cafe.add(menuFrame, menuFace);

    // Storefront service counter, gleaming copper espresso machine + steam pipes & pastry case
    const counter = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.78, 0.24, 0.22)),
      this.materials.benchWood
    );
    counter.position.set(0.05, 0.17, 0.35);
    const counterTop = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.8, 0.02, 0.24)),
      this.envMaterials.architecturalStone
    );
    counterTop.position.set(0.05, 0.295, 0.35);
    cafe.add(counter, counterTop);

    // Copper espresso boiler & vertical steam pipes
    const espressoBody = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.16, 0.12, 0.12)),
      this.envMaterials.oxidizedCopperPipe
    );
    espressoBody.position.set(0.2, 0.365, 0.35);
    const dome = new THREE.Mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.042, 0.048, 0.075, 12)),
      this.envMaterials.satinBrassAccent
    );
    dome.position.set(0.2, 0.455, 0.35);
    const steamCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.25, 0.45, 0.35),
      new THREE.Vector3(0.28, 0.56, 0.33),
      new THREE.Vector3(0.28, 0.72, 0.28),
    ]);
    const steamPipe = new THREE.Mesh(
      this.trackGeom(new THREE.TubeGeometry(steamCurve, 12, 0.011, 8, false)),
      this.envMaterials.oxidizedCopperPipe
    );
    cafe.add(espressoBody, dome, steamPipe);

    // Glass pastry display case on counter left
    const pastryBase = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.2, 0.02, 0.14)),
      this.envMaterials.satinBrassAccent
    );
    pastryBase.position.set(-0.14, 0.315, 0.36);
    const pastryGlass = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.19, 0.11, 0.13)),
      this.materials.canopyGlass
    );
    pastryGlass.position.set(-0.14, 0.38, 0.36);
    const croissantGeom = this.trackGeom(new THREE.TorusGeometry(0.016, 0.008, 6, 10, Math.PI * 1.4));
    for (const px of [-0.18, -0.14, -0.1]) {
      const pastry = new THREE.Mesh(croissantGeom, this.envMaterials.ceramicTan);
      pastry.rotation.x = Math.PI / 2;
      pastry.position.set(px, 0.335, 0.36);
      cafe.add(pastry);
    }
    cafe.add(pastryBase, pastryGlass);

    // Street waste bin & corner organic planter on patio flanks (clear of chairs at z = 0.68!)
    const binBody = new THREE.Mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.045, 0.04, 0.14, 10)),
      this.envMaterials.darkIronCast
    );
    binBody.position.set(-0.66, 0.12, 0.42);
    const binRim = new THREE.Mesh(
      this.trackGeom(new THREE.TorusGeometry(0.046, 0.007, 6, 12)),
      this.envMaterials.satinBrassAccent
    );
    binRim.rotation.x = Math.PI / 2;
    binRim.position.set(-0.66, 0.19, 0.42);
    cafe.add(binBody, binRim);

    const cornerPlanter = buildOrganicPlanter(this.propContext, 0.1);
    cornerPlanter.position.set(0.64, 0.05, 0.4);
    cafe.add(cornerPlanter);

    // 3 Tiny outdoor bistro tables with chairs & miniature espresso cups
    // EXACT preserved chair coords: [-4.13, 0.05, -0.87], [-3.81, 0.05, -0.87],
    // [-3.29, 0.05, -0.87], [-2.97, 0.05, -0.87]
    const tableTopGeom = this.trackGeom(new THREE.CylinderGeometry(0.12, 0.12, 0.018, 14));
    const tableLegGeom = this.trackGeom(new THREE.CylinderGeometry(0.015, 0.024, 0.18, 8));
    const chairSeatGeom = this.trackGeom(new THREE.CylinderGeometry(0.055, 0.055, 0.016, 10));
    const cupGeom = this.trackGeom(new THREE.CylinderGeometry(0.018, 0.014, 0.022, 8));

    for (const tx of [-0.42, 0.0, 0.42]) {
      const tz = 0.68;
      const top = new THREE.Mesh(tableTopGeom, this.envMaterials.satinBrassAccent);
      top.position.set(tx, 0.23, tz);
      const leg = new THREE.Mesh(tableLegGeom, this.envMaterials.darkIronCast);
      leg.position.set(tx, 0.14, tz);
      cafe.add(top, leg);

      // Two tiny espresso cups on each bistro table
      for (const cx of [-0.04, 0.04]) {
        const cup = new THREE.Mesh(cupGeom, this.materials.creamGlowEmissive);
        cup.position.set(tx + cx, 0.25, tz + cx * 0.4);
        cafe.add(cup);
      }

      // Flanking miniature bistro chairs (exact coordinates!)
      for (const side of [-1, 1]) {
        const seat = new THREE.Mesh(chairSeatGeom, this.materials.benchWood);
        seat.position.set(tx + side * 0.16, 0.15, tz);
        const back = new THREE.Mesh(
          this.trackGeom(new THREE.BoxGeometry(0.016, 0.12, 0.09)),
          this.envMaterials.darkIronCast
        );
        back.position.set(tx + side * 0.21, 0.2, tz);
        cafe.add(seat, back);
      }
    }

    this.group.add(cafe);
    this.pickables.push({
      type: 'station',
      id: 'city_station_cafe',
      label: 'Silicon Central Station Café',
      object: cafe,
      worldPosition: [-3.55, 0.65, -1.45],
    });
  }

  // -------------------------------------------------------------------------
  // 2. Maintenance Control Console (grounded flush to y = 0.0, clear of rails!)
  //    CRITICAL: Preserves stool local [-0.02, 0.04+0.16, +0.26] & supervisor clearance!
  // -------------------------------------------------------------------------
  private buildMaintenanceControlConsole(): void {
    const rawPos = LANDMARKS.controlDesk.position;
    const pos: [number, number, number] = [rawPos[0], 0.0, rawPos[2]];

    const deskGroup = new THREE.Group();
    deskGroup.name = 'MaintenanceControlConsole';
    deskGroup.position.set(...pos);
    deskGroup.rotation.y = 0.18;

    // Compact grounded stone maintenance apron slab sitting STRICTLY flush at y = 0.0
    // (0.88 x 0.48 centered at [-0.08, 0.11] keeps z clear of E_A_SOUTH_HERO and E_SIDING_MAIN)
    const slabH = 0.024;
    const apron = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.88, slabH, 0.48)),
      this.materials.platformStone
    );
    apron.position.set(-0.08, slabH / 2, 0.11);
    apron.receiveShadow = true;
    deskGroup.add(apron);

    const curb = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.92, 0.018, 0.52)),
      this.envMaterials.weatheredBronze
    );
    curb.position.set(-0.08, 0.009, 0.11);
    deskGroup.add(curb);

    // Main riveted steel & brass console cabinet seated directly on apron (y = slabH)
    const cabinet = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.46, 0.34, 0.28)),
      this.envMaterials.structuralSteel
    );
    cabinet.position.set(0, slabH + 0.17, 0);
    cabinet.castShadow = true;
    cabinet.receiveShadow = true;
    deskGroup.add(cabinet);
    this.globalMergeSkip.add(cabinet);

    const panelBack = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.48, 0.22, 0.18)),
      this.envMaterials.darkIronCast
    );
    panelBack.position.set(0, slabH + 0.4, -0.05);
    panelBack.rotation.x = 0.28;
    deskGroup.add(panelBack);

    this.consoleGaugeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#f5d48e',
        emissive: new THREE.Color('#e8a446'),
        emissiveIntensity: 1.3,
        roughness: 0.2,
      })
    );

    const gaugeRimGeom = this.trackGeom(new THREE.TorusGeometry(0.036, 0.008, 8, 16));
    const gaugeFaceGeom = this.trackGeom(new THREE.CircleGeometry(0.032, 14));
    for (let i = 0; i < 4; i++) {
      const gx = -0.15 + i * 0.1;
      const rim = new THREE.Mesh(gaugeRimGeom, this.envMaterials.satinBrassAccent);
      rim.position.set(gx, slabH + 0.42, 0.045);
      rim.rotation.x = 0.28;
      const face = new THREE.Mesh(gaugeFaceGeom, this.consoleGaugeMat);
      face.position.set(gx, slabH + 0.42, 0.048);
      face.rotation.x = 0.28;
      deskGroup.add(rim, face);
    }

    const leverStemGeom = this.trackGeom(new THREE.CylinderGeometry(0.007, 0.007, 0.085, 6));
    const leverKnobGeom = this.trackGeom(new THREE.SphereGeometry(0.015, 8, 8));
    for (let i = 0; i < 3; i++) {
      const lx = -0.08 + i * 0.08;
      const lPivot = new THREE.Group();
      lPivot.position.set(lx, slabH + 0.34, 0.08);
      lPivot.rotation.x = i === 1 ? -0.35 : 0.35;
      const stem = new THREE.Mesh(leverStemGeom, this.envMaterials.satinBrassAccent);
      stem.position.y = 0.042;
      const knob = new THREE.Mesh(leverKnobGeom, this.envMaterials.oxidizedCopperPipe);
      knob.position.y = 0.088;
      lPivot.add(stem, knob);
      deskGroup.add(lPivot);
    }

    const openDoor = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.18, 0.24, 0.018)),
      this.materials.chamferTrimMetal
    );
    openDoor.position.set(0.18, slabH + 0.14, 0.17);
    openDoor.rotation.y = -0.68;
    deskGroup.add(openDoor);

    const lantern = new THREE.Group();
    lantern.position.set(0.18, slabH + 0.52, -0.05);
    const lBase = new THREE.Mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.052, 0.058, 0.03, 12)),
      this.envMaterials.satinBrassAccent
    );
    const lGlow = new THREE.Mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.038, 0.038, 0.09, 12)),
      this.materials.canopyBulb
    );
    lGlow.position.y = 0.06;
    const lCap = new THREE.Mesh(
      this.trackGeom(new THREE.ConeGeometry(0.058, 0.045, 12)),
      this.envMaterials.satinBrassAccent
    );
    lCap.position.y = 0.125;
    lantern.add(lBase, lGlow, lCap);

    this.lanternLight = new THREE.PointLight('#ffbe66', 2.2, 3.0, 2.0);
    this.lanternLight.position.y = 0.08;
    lantern.add(this.lanternLight);
    deskGroup.add(lantern);

    // PRESERVED engineer stool at local [-0.02, 0.04+0.16, 0.26] (wait: slabH=0.024, seat at slabH+0.16)
    const stoolTop = new THREE.Mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.065, 0.065, 0.022, 12)),
      this.materials.benchWood
    );
    stoolTop.position.set(-0.02, slabH + 0.16, 0.26);
    const stoolLeg = new THREE.Mesh(
      this.trackGeom(new THREE.CylinderGeometry(0.016, 0.045, 0.16, 8)),
      this.envMaterials.darkIronCast
    );
    stoolLeg.position.set(-0.02, slabH + 0.08, 0.26);
    deskGroup.add(stoolTop, stoolLeg);

    const equipCrate = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.22, 0.17, 0.17)),
      this.materials.chamferTrimMetal
    );
    equipCrate.position.set(-0.36, slabH + 0.085, 0.06);
    equipCrate.rotation.y = 0.22;

    const toolbox = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.16, 0.1, 0.1)),
      this.materials.cafeAwning
    );
    toolbox.position.set(-0.46, slabH + 0.05, 0.18);
    toolbox.rotation.y = -0.28;
    deskGroup.add(equipCrate, toolbox);

    // Auxiliary copper conduit feeding console side (strictly clear of stool & supervisor!)
    const sideConduitCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.24, slabH + 0.22, -0.04),
      new THREE.Vector3(0.32, slabH + 0.2, -0.06),
      new THREE.Vector3(0.32, 0.0, -0.06),
    ]);
    const sideConduit = new THREE.Mesh(
      this.trackGeom(new THREE.TubeGeometry(sideConduitCurve, 10, 0.014, 8, false)),
      this.envMaterials.oxidizedCopperPipe
    );
    deskGroup.add(sideConduit);

    this.group.add(deskGroup);
    this.pickables.push({
      type: 'hardware',
      id: 'city_control_console',
      label: 'Copper Junction Control Console',
      object: deskGroup,
      worldPosition: pos,
    });
  }

  // -------------------------------------------------------------------------
  // 3. Yellow Maintenance Hand Trolley (wheels grounded flush at y = 0.0, in south yard)
  // -------------------------------------------------------------------------
  private buildMaintenanceHandTrolley(): void {
    const trolley = new THREE.Group();
    trolley.name = 'MaintenanceHandTrolley';
    trolley.position.set(-3.45, 0.0, 4.48);
    trolley.rotation.y = 0.14;

    const deck = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.54, 0.052, 0.3)),
      this.envMaterials.safetyStripeYellow
    );
    deck.position.y = 0.125;
    deck.castShadow = true;
    deck.receiveShadow = true;
    trolley.add(deck);
    this.globalMergeSkip.add(deck);

    const wheelGeom = this.trackGeom(new THREE.CylinderGeometry(0.068, 0.068, 0.036, 10));
    wheelGeom.rotateX(Math.PI / 2);
    for (const wx of [-0.18, 0.18]) {
      for (const wz of [-0.13, 0.13]) {
        const wheel = new THREE.Mesh(wheelGeom, this.envMaterials.darkIronCast);
        wheel.position.set(wx, 0.068, wz);
        trolley.add(wheel);
      }
    }

    const railPostGeom = this.trackGeom(new THREE.CylinderGeometry(0.012, 0.012, 0.14, 5));
    for (const px of [-0.24, 0, 0.24]) {
      for (const pz of [-0.13, 0.13]) {
        const post = new THREE.Mesh(railPostGeom, this.envMaterials.safetyStripeYellow);
        post.position.set(px, 0.205, pz);
        trolley.add(post);
      }
    }
    const sideBarGeom = this.trackGeom(new THREE.BoxGeometry(0.52, 0.02, 0.02));
    for (const pz of [-0.13, 0.13]) {
      const bar = new THREE.Mesh(sideBarGeom, this.envMaterials.safetyStripeYellow);
      bar.position.set(0, 0.265, pz);
      trolley.add(bar);
    }

    const spool = new THREE.Group();
    spool.position.set(0.11, 0.152, 0.0);

    const flangeGeom = this.trackGeom(new THREE.CylinderGeometry(0.125, 0.125, 0.024, 12));
    const botFlange = new THREE.Mesh(flangeGeom, this.envMaterials.darkIronCast);
    botFlange.position.y = 0.012;
    const topFlange = new THREE.Mesh(flangeGeom, this.envMaterials.darkIronCast);
    topFlange.position.y = 0.205;

    const coilPts = [
      new THREE.Vector2(0.092, 0.02),
      new THREE.Vector2(0.104, 0.04),
      new THREE.Vector2(0.1, 0.07),
      new THREE.Vector2(0.106, 0.1),
      new THREE.Vector2(0.101, 0.13),
      new THREE.Vector2(0.105, 0.16),
      new THREE.Vector2(0.1, 0.19),
      new THREE.Vector2(0.092, 0.2),
    ];
    const coilGeom = this.trackGeom(new THREE.LatheGeometry(coilPts, 12));
    const coil = new THREE.Mesh(coilGeom, this.envMaterials.oxidizedCopperPipe);
    spool.add(botFlange, topFlange, coil);
    trolley.add(spool);

    const case1 = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.19, 0.115, 0.2)),
      this.envMaterials.structuralSteel
    );
    case1.position.set(-0.13, 0.21, 0.0);
    const case2 = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.14, 0.078, 0.15)),
      this.envMaterials.weatheredBronze
    );
    case2.position.set(-0.14, 0.305, -0.02);
    case2.rotation.y = 0.15;
    trolley.add(case1, case2);

    this.group.add(trolley);
    this.pickables.push({
      type: 'hardware',
      id: 'city_maint_trolley',
      label: 'Copper Spool Maintenance Trolley',
      object: trolley,
      worldPosition: [-3.45, 0.22, 4.48],
    });
  }

  // -------------------------------------------------------------------------
  // 3B. Maintenance Workshop South Yard & Freight Delivery Zone
  //     Strictly verified with SpatialExclusionRegistry (clear of E_SIDING_MAIN!)
  // -------------------------------------------------------------------------
  private buildMaintenanceYardAndDeliveryZone(): void {
    const yard = new THREE.Group();
    yard.name = 'MaintenanceWorkshopAndDeliveryZone';
    const ctx = this.propContext;

    const isWorkshopSpotClear = (cx: number, cz: number, pad: number): boolean =>
      this.registry.getGroundTrackDistance(cx, cz) >= 0.52 + pad &&
      this.registry.getWalkwayDistance(cx, cz) >= 0.28 + pad;

    // 1. Trackside Maintenance Workbench + Tool Rack south of siding & trolley
    //    (Uses track/walkway clearance since this sits inside its own SpatialPlacement landmark box)
    if (isWorkshopSpotClear(-3.72, 4.94, 0.28)) {
      const benchApron = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(1.18, 0.018, 0.54)),
        this.envMaterials.architecturalStone
      );
      benchApron.position.set(-3.68, 0.009, 4.94);
      benchApron.receiveShadow = true;
      yard.add(benchApron);
      this.globalMergeSkip.add(benchApron);

      const workbench = buildMaintenanceWorkbenchAndRack(ctx);
      workbench.position.set(-3.84, 0.018, 4.94);
      workbench.rotation.y = 0.12;
      yard.add(workbench);

      const cableCluster = buildCableReelAndCrates(ctx);
      cableCluster.position.set(-3.26, 0.018, 4.92);
      cableCluster.rotation.y = -0.24;
      yard.add(cableCluster);

      // Warm miniature portable work-lamp spill
      this.workLight = new THREE.PointLight('#ffca7a', 1.4, 2.2, 2.0);
      this.workLight.position.set(-3.22, 0.34, 4.8);
      yard.add(this.workLight);
    }

    // 2. Trackside Equipment Cabinet on west edge of workshop yard
    if (isWorkshopSpotClear(-4.65, 4.88, 0.2)) {
      const cabinet = buildEquipmentCabinet(ctx);
      cabinet.position.set(-4.65, 0.0, 4.88);
      cabinet.rotation.y = 0.08;
      yard.add(cabinet);
    }

    // 3. Freight Cargo Delivery Zone near maintenance siding buffer stop (X ~ -2.35, Z ~ 4.92)
    if (isWorkshopSpotClear(-2.36, 4.92, 0.28)) {
      const deliveryZone = buildDeliveryZoneCluster(ctx);
      deliveryZone.position.set(-2.36, 0.0, 4.92);
      deliveryZone.rotation.y = -0.05;
      yard.add(deliveryZone);
    }

    this.group.add(yard);

    this.pickables.push({
      type: 'hardware',
      id: 'city_freight_delivery_zone',
      label: 'Maintenance Yard & Freight Deck',
      object: yard,
      worldPosition: [-2.85, 0.22, 4.9],
    });
  }

  // -------------------------------------------------------------------------
  // 4. Hero Crossing South Waiting Plaza Props
  //    CRITICAL: Preserves Hero Crossing seated commuter bench [1.62, 0.06, 3.90]!
  // -------------------------------------------------------------------------
  private buildHeroCrossingPlazaProps(): void {
    const plaza = new THREE.Group();
    plaza.name = 'HeroCrossingWaitingPlaza';
    const ctx = this.propContext;

    // Raised stone commuter plaza on south side of Hero Crossing CR-1 (pos [0.8, 0, 2.8])
    const slab = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(2.05, 0.06, 0.92)),
      this.materials.platformStone
    );
    slab.position.set(1.2, 0.03, 3.74);
    slab.receiveShadow = true;
    plaza.add(slab);

    // Ornate brass safety railing flanking the east side of the crossing walkway
    const railPostGeom = this.trackGeom(new THREE.CylinderGeometry(0.016, 0.018, 0.24, 6));
    const railTopGeom = this.trackGeom(new THREE.BoxGeometry(0.86, 0.028, 0.028));
    const rail = new THREE.Mesh(railTopGeom, this.envMaterials.satinBrassAccent);
    rail.position.set(1.72, 0.28, 3.34);
    plaza.add(rail);
    for (const px of [1.32, 1.58, 1.85, 2.12]) {
      const p = new THREE.Mesh(railPostGeom, this.envMaterials.satinBrassAccent);
      p.position.set(px, 0.17, 3.34);
      plaza.add(p);
    }

    // Ornate cast-iron & wooden-slat commuter bench centered at [1.75, 0.06, 3.92]
    // West half [1.62, 0.06, 3.90] hosts hero_bench_cr1_south facing -Z!
    const ornateBench = buildOrnateBench(ctx, { width: 0.56, withCenterArmrest: true });
    ornateBench.position.set(1.75, 0.06, 3.92);
    ornateBench.rotation.y = Math.PI; // Faces -Z toward Hero Crossing CR-1
    plaza.add(ornateBench);

    // Vintage leather suitcase resting on EAST half of bench (clear of seated figure at x = 1.62!)
    const suitcase = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.14, 0.095, 0.072)),
      this.materials.cafeAwning
    );
    suitcase.position.set(1.9, 0.21, 3.91);
    suitcase.rotation.y = -0.14;
    plaza.add(suitcase);

    // Brass-bound planter at east corner of plaza slab
    const plazaPlanter = buildOrganicPlanter(ctx, 0.1);
    plazaPlanter.position.set(2.1, 0.06, 3.96);
    plaza.add(plazaPlanter);

    this.group.add(plaza);
  }

  // -------------------------------------------------------------------------
  // 4B. Trackside Storytelling Props (strictly verified via SpatialExclusionRegistry)
  // -------------------------------------------------------------------------
  private buildTracksideStorytellingProps(): void {
    const props = new THREE.Group();
    props.name = 'TracksideStorytellingProps';
    const ctx = this.propContext;

    // 1. Trackside equipment cabinets in verified open PCB pockets
    const cabinetPlacements: ReadonlyArray<[number, number, number]> = [
      [-5.5, 1.78, 0.28], // West promenade north of E_A_WEST_SOUTH
      [6.95, 2.45, -1.2], // South-east signal relay pocket
      [5.48, -1.44, -0.35], // Memory Gardens south approach
      [-5.15, -4.65, 0.12], // North-west backplane service pocket
    ];
    for (const [cx, cz, rotY] of cabinetPlacements) {
      if (this.registry.isFootprintClear(cx, cz, 0.18, 0.14, { allowNearTracks: true })) {
        const cab = buildEquipmentCabinet(ctx);
        cab.position.set(cx, 0.0, cz);
        cab.rotation.y = rotY;
        props.add(cab);
      }
    }

    // 2. Station luggage trolley in East Plaza forecourt (clear of tracks & walkways)
    if (this.registry.isFootprintClear(3.98, 1.42, 0.18, 0.12)) {
      const trolley = buildLuggageTrolleyAndCases(ctx);
      trolley.position.set(3.98, 0.0, 1.42);
      trolley.rotation.y = -0.45;
      props.add(trolley);
    }

    // 3. Ornate benches + organic planters in verified plaza & promenade pockets
    const benchPlacements: ReadonlyArray<[number, number, number]> = [
      [4.14, 1.87, -2.55], // East plaza overlooking SE curve
      [-5.95, 1.55, 0.25], // West promenade overlooking Processor Square approach
    ];
    for (const [bx, bz, rotY] of benchPlacements) {
      if (this.registry.isFootprintClear(bx, bz, 0.26, 0.12)) {
        const bench = buildOrnateBench(ctx, { width: 0.46, withCenterArmrest: true });
        bench.position.set(bx, 0.0, bz);
        bench.rotation.y = rotY;
        props.add(bench);
      }
    }

    const planterPlacements: ReadonlyArray<[number, number, number]> = [
      [-3.94, 0.27, 0.11], // West plaza near Station Cafe & Silicon Central approach
      [4.39, -1.96, 0.11], // Memory Gardens south terrace
      [6.41, 3.39, 0.11], // Foreground SE pocket beside Capacitor Curve
      [-5.98, 4.45, 0.12], // Foreground SW pocket east of left IC chip
    ];
    for (const [px, pz, sc] of planterPlacements) {
      if (this.registry.isDeckPointClear(px, pz, sc * 1.1)) {
        const planter = buildOrganicPlanter(ctx, sc);
        planter.position.set(px, 0.0, pz);
        props.add(planter);
      }
    }

    this.group.add(props);
  }

  // -------------------------------------------------------------------------
  // 5. Capacitor Curve Overlook (PRESERVED EXACTLY!)
  // -------------------------------------------------------------------------
  private buildCapacitorOverlook(): void {
    const overlook = new THREE.Group();
    overlook.name = 'CapacitorCurveOverlook';
    const { startFraction, endFraction, innerOffset, width, height } = SIGNATURE_OVERLOOK;
    const curve = buildOverlookCurve();
    const pointAt = (progress: number, offset: number, y: number) =>
      sampleOverlookPoint(curve, THREE.MathUtils.lerp(startFraction, endFraction, progress), offset, y);
    const makeEdge = (offset: number, y: number) =>
      Array.from({ length: 27 }, (_, i) => pointAt(i / 26, offset, y));

    const surface = createCastConcreteTextures();
    for (const texture of new Set([surface.map, surface.bumpMap, surface.roughnessMap])) {
      if (texture) this.ownedTextures.push(texture);
    }
    const concrete = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#9c9a96',
        map: surface.map,
        bumpMap: surface.bumpMap,
        bumpScale: 0.0018,
        roughness: 0.91,
        roughnessMap: surface.roughnessMap,
        metalness: 0,
      })
    );

    const slabShape = new THREE.Shape();
    const edge = [...makeEdge(innerOffset, 0), ...makeEdge(innerOffset + width, 0).reverse()];
    slabShape.moveTo(edge[0].x, -edge[0].z);
    for (const point of edge.slice(1)) slabShape.lineTo(point.x, -point.z);
    slabShape.closePath();
    const slab = new THREE.Mesh(
      this.trackGeom(
        new THREE.ExtrudeGeometry(slabShape, {
          depth: height - 0.012,
          bevelEnabled: true,
          bevelSegments: 1,
          bevelThickness: 0.006,
          bevelSize: 0.006,
        })
          .rotateX(-Math.PI / 2)
          .translate(0, 0.006, 0)
      ),
      concrete
    );
    slab.receiveShadow = true;
    overlook.add(slab);

    const railing = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#b29a67',
        metalness: 0.86,
        roughness: 0.33,
      })
    );
    const postGeom = this.trackGeom(new THREE.CylinderGeometry(0.01, 0.012, 0.194, 8));
    const footGeom = this.trackGeom(new THREE.BoxGeometry(0.042, 0.01, 0.037));
    const finialGeom = this.trackGeom(new THREE.SphereGeometry(0.013, 8, 6));
    const railOffset = innerOffset + 0.034;
    for (const [y, radius] of [
      [0.093, 0.007],
      [0.19, 0.01],
    ]) {
      const path = new THREE.CatmullRomCurve3(makeEdge(railOffset, height + y));
      const tube = new THREE.Mesh(
        this.trackGeom(new THREE.TubeGeometry(path, 27, radius, 7, false)),
        railing
      );
      tube.castShadow = true;
      tube.receiveShadow = true;
      overlook.add(tube);
    }
    for (let i = 0; i <= 8; i++) {
      const progress = i / 8;
      const foot = new THREE.Mesh(footGeom, this.materials.darkGunmetal);
      foot.position.copy(pointAt(progress, railOffset, height + 0.005));
      const post = new THREE.Mesh(postGeom, railing);
      post.position.copy(pointAt(progress, railOffset, height + 0.097));
      const finial = new THREE.Mesh(finialGeom, railing);
      finial.position.copy(pointAt(progress, railOffset, height + 0.19));
      post.castShadow = true;
      post.receiveShadow = true;
      finial.castShadow = true;
      finial.receiveShadow = true;
      foot.receiveShadow = true;
      overlook.add(foot, post, finial);
    }

    const tileGeom = this.trackGeom(new THREE.BoxGeometry(0.004, 0.0018, width - 0.022));
    for (const progress of [0.16, 0.32, 0.48, 0.64, 0.8, 0.96]) {
      const joint = new THREE.Mesh(tileGeom, this.materials.darkGunmetal);
      joint.position.copy(pointAt(progress, innerOffset + width / 2, height + 0.001));
      const tangent = curve.getTangentAt(THREE.MathUtils.lerp(startFraction, endFraction, progress));
      joint.rotation.y = -Math.atan2(tangent.z, tangent.x);
      joint.receiveShadow = true;
      overlook.add(joint);
    }
    const start = pointAt(0, innerOffset + width / 2, 0.042);
    const step = new THREE.Mesh(
      this.trackGeom(new THREE.BoxGeometry(0.15, 0.044, width - 0.045)),
      concrete
    );
    step.position.copy(start).add(new THREE.Vector3(-0.08, -0.02, 0.025));
    step.receiveShadow = true;
    overlook.add(step);

    this.group.add(overlook);
  }

  private buildForegroundCopperConduits(): void {
    const conduits = new THREE.Group();
    conduits.name = 'ForegroundCopperConduits';

    for (let i = 0; i < 3; i++) {
      const off = (i - 1) * 0.18;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(1.55 + off, 0.0, 4.55 + off * 0.5),
        new THREE.Vector3(1.62 + off, 0.34, 4.58 + off * 0.5),
        new THREE.Vector3(1.92 + off, 0.38, 4.72 + off * 0.4),
        new THREE.Vector3(2.45 + off, 0.24, 5.02 + off * 0.35),
        new THREE.Vector3(2.95 + off, 0.04, 5.32 + off * 0.25),
      ]);
      const geom = this.trackGeom(new THREE.TubeGeometry(curve, 16, 0.048, 7, false));
      const pipe = new THREE.Mesh(geom, this.envMaterials.oxidizedCopperPipe);
      pipe.castShadow = false;
      conduits.add(pipe);

      const flange = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.08, 0.095, 0.05, 8)),
        this.envMaterials.satinBrassAccent
      );
      flange.position.set(1.55 + off, 0.025, 4.55 + off * 0.5);
      conduits.add(flange);
    }

    for (let i = 0; i < 2; i++) {
      const off = i * 0.16;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-6.2 + off, 0.0, 4.75),
        new THREE.Vector3(-6.2 + off, 0.28, 4.8),
        new THREE.Vector3(-5.85 + off, 0.26, 5.15),
        new THREE.Vector3(-5.6 + off, 0.02, 5.45),
      ]);
      const geom = this.trackGeom(new THREE.TubeGeometry(curve, 14, 0.042, 7, false));
      const pipe = new THREE.Mesh(geom, this.envMaterials.oxidizedCopperPipe);
      conduits.add(pipe);
    }

    this.group.add(conduits);
  }

  // -------------------------------------------------------------------------
  // 6. Authentic Hardware-Inspired Peripheral Microchip & Heatsink Towers
  // -------------------------------------------------------------------------
  private buildPeripheralMicrochipTowers(): void {
    const towersGroup = new THREE.Group();
    towersGroup.name = 'PeripheralMicrochipTowers';

    interface TowerSpec {
      x: number;
      z: number;
      w: number;
      h: number;
      d: number;
      tiers: number;
      style: 'ic_package' | 'heatsink';
    }

    // Carefully positioned outside ALL ground AND elevated track envelopes!
    const specs: TowerSpec[] = [
      // Far North-West corner (outside Loop A/C) — IC Package Tower
      { x: -8.9, z: -4.65, w: 1.45, h: 3.4, d: 1.25, tiers: 3, style: 'ic_package' },
      // North-West backplane terrace (north of E_C_NORTH_DECK at z = -4.2) — Heatsink Tower
      { x: -3.2, z: -5.0, w: 1.55, h: 3.1, d: 0.72, tiers: 2, style: 'heatsink' },
      // North-Center backplane tower behind Silicon Central (north of z = -4.2) — IC Package Tower
      { x: -0.6, z: -5.02, w: 1.85, h: 3.6, d: 0.68, tiers: 3, style: 'ic_package' },
      // North-Center-East backplane tower — Heatsink Tower
      { x: 1.45, z: -5.02, w: 1.45, h: 2.9, d: 0.68, tiers: 2, style: 'heatsink' },
      // Far West outer edge (west of x = -8.0) — IC Package Tower
      { x: -9.15, z: -1.45, w: 1.05, h: 2.6, d: 1.8, tiers: 2, style: 'ic_package' },
      // East outer periphery (south-east pocket) — Heatsink Tower
      { x: 9.05, z: 1.35, w: 1.15, h: 2.4, d: 1.35, tiers: 2, style: 'heatsink' },
      // Mid-west inner pocket (between Processor Sq and E_B_DIV_APPROACH) — IC Package Tower
      { x: -4.2, z: -2.6, w: 1.1, h: 2.1, d: 0.9, tiers: 2, style: 'ic_package' },
    ];

    const bulbGeom = this.trackGeom(new THREE.SphereGeometry(0.032, 6, 5));
    const trunkGeom = this.trackGeom(new THREE.CylinderGeometry(0.022, 0.032, 0.14, 5));
    const blobGeom = this.trackGeom(new THREE.DodecahedronGeometry(0.11, 0));
    const paneGeom = this.trackGeom(new THREE.PlaneGeometry(1, 1));
    const shadedPane = this.trackGeom(paneGeom.clone());
    const shadedUv = shadedPane.getAttribute('uv');
    for (let i = 0; i < shadedUv.count; i++) shadedUv.setXY(i, 1 - shadedUv.getX(i), shadedUv.getY(i) * 0.71);
    const frameGeom = this.trackGeom(new THREE.BoxGeometry(1, 1, 1));

    let markedTowerAnchor = false;
    for (const s of specs) {
      const tGroup = new THREE.Group();
      tGroup.position.set(s.x, 0, s.z);

      let curY = 0;
      for (let t = 0; t < s.tiers; t++) {
        const shrink = 1 - t * 0.2;
        const tw = s.w * shrink;
        const td = s.d * shrink;
        const th = (s.h / s.tiers) * (t === 0 ? 1.2 : 0.9);

        if (s.style === 'ic_package') {
          // Matte-black epoxy structural core with recessed IC facade window bays
          const epoxyCore = new THREE.Mesh(
            this.trackGeom(new THREE.BoxGeometry(tw * 0.96, th, td * 0.96)),
            this.envMaterials.epoxyPackage
          );
          epoxyCore.position.y = curY + th / 2;
          epoxyCore.castShadow = t === 0;
          epoxyCore.receiveShadow = true;
          tGroup.add(epoxyCore);
          if (!markedTowerAnchor) {
            markedTowerAnchor = true;
            this.globalMergeSkip.add(epoxyCore);
          }

          // The metal heat fins also form the window jambs, in front of the glass.
          const rng = new SeededRandom(`${s.x}:${s.z}:${t}`);
          const bays = Math.max(3, Math.round(tw / 0.25));
          const floors = Math.max(2, Math.round(th / 0.26));
          const bayWidth = tw * 0.84 / bays;
          const floorHeight = (th - 0.14) / floors;
          const minX = -tw * 0.42;
          const minY = curY + 0.07;
          for (let bay = 0; bay <= bays; bay++) {
            const fin = new THREE.Mesh(frameGeom, this.envMaterials.structuralSteel);
            fin.position.set(minX + bay * bayWidth, curY + th / 2, 0);
            fin.scale.set(0.033, th * 0.96, td + 0.05);
            tGroup.add(fin);
          }
          for (const face of [-1, 1]) {
            for (let floor = 0; floor <= floors; floor++) {
              const lintel = new THREE.Mesh(frameGeom, this.envMaterials.darkIronCast);
              lintel.position.set(0, minY + floor * floorHeight, face * td * 0.495);
              lintel.scale.set(tw * 0.85, floor === 0 ? 0.055 : 0.040, 0.043);
              tGroup.add(lintel);
            }
            for (let floor = 0; floor < floors; floor++) {
              for (let bay = 0; bay < bays; bay++) {
                const lit = rng.chance(0.38);
                const pane = new THREE.Mesh(lit && rng.chance(0.48) ? shadedPane : paneGeom,
                  lit ? this.envMaterials.windowGlass : this.envMaterials.unlitWindowGlass);
                pane.position.set(minX + (bay + 0.5) * bayWidth, minY + (floor + 0.5) * floorHeight,
                  face * (td * 0.48 + 0.004));
                pane.scale.set(bayWidth - 0.019, floorHeight - 0.029, 1);
                if (face < 0) pane.rotation.y = Math.PI;
                tGroup.add(pane);
              }
            }
          }

          // Bent metallic gull-wing IC pin pilasters descending along left & right flanks
          const pinPairs = Math.max(2, Math.round(td / 0.36));
          for (let p = 0; p < pinPairs; p++) {
            const pz = -td * 0.34 + (p / Math.max(1, pinPairs - 1)) * td * 0.68;
            for (const side of [-1, 1]) {
              const pinCurve = new THREE.CatmullRomCurve3([
                new THREE.Vector3(side * (tw * 0.48), curY + th * 0.88, pz),
                new THREE.Vector3(side * (tw * 0.54), curY + th * 0.82, pz),
                new THREE.Vector3(side * (tw * 0.54), curY + 0.04, pz),
                new THREE.Vector3(side * (tw * 0.61), curY + 0.015, pz),
              ]);
              const pin = new THREE.Mesh(
                this.trackGeom(new THREE.TubeGeometry(pinCurve, 6, 0.018, 4, false)),
                this.envMaterials.tinnedSolder
              );
              tGroup.add(pin);
            }
          }

          // Vertical copper bus conduit riser on front-side corner
          const busGeom = this.trackGeom(new THREE.CylinderGeometry(0.022, 0.022, th, 6));
          const bus = new THREE.Mesh(busGeom, this.envMaterials.oxidizedCopperPipe);
          bus.position.set(-tw * 0.44, curY + th * 0.5, td * 0.51);
          tGroup.add(bus);
        } else {
          // Heatsink Architecture: dark core with dense brushed-aluminum vertical louver arrays
          const body = new THREE.Mesh(
            this.trackGeom(new THREE.BoxGeometry(tw * 0.9, th, td * 0.9)),
            this.envMaterials.icBuildingFacade
          );
          body.position.y = curY + th / 2;
          body.receiveShadow = true;
          tGroup.add(body);

          // Dense brushed-aluminum vertical louver fins
          const louverCount = Math.max(5, Math.round(tw / 0.16));
          const louverGeom = this.trackGeom(new THREE.BoxGeometry(0.028, th * 0.96, td + 0.06));
          for (let l = 0; l < louverCount; l++) {
            const lx = -tw * 0.46 + (l / Math.max(1, louverCount - 1)) * tw * 0.92;
            const louver = new THREE.Mesh(louverGeom, this.materials.brushedSilver);
            louver.position.set(lx, curY + th / 2, 0);
            tGroup.add(louver);
          }

          // Horizontal thermal tie-bands & warm illuminated maintenance access hatch
          const bandGeom = this.trackGeom(new THREE.BoxGeometry(tw + 0.04, 0.045, td + 0.07));
          for (const bf of [0.33, 0.67]) {
            const band = new THREE.Mesh(bandGeom, this.envMaterials.structuralSteel);
            band.position.y = curY + th * bf;
            tGroup.add(band);
          }

          const hatchFrame = new THREE.Mesh(
            this.trackGeom(new THREE.BoxGeometry(0.24, 0.28, 0.04)),
            this.envMaterials.darkIronCast
          );
          hatchFrame.position.set(0, curY + 0.16, td * 0.5 + 0.02);
          const hatchGlow = new THREE.Mesh(
            this.trackGeom(new THREE.BoxGeometry(0.14, 0.18, 0.02)),
            this.materials.canopyBulb
          );
          hatchGlow.position.set(0, curY + 0.16, td * 0.5 + 0.036);
          tGroup.add(hatchFrame, hatchGlow);
        }

        // Stepped heatsink cornice + narrow grated perimeter service ledge
        const cornice = new THREE.Mesh(
          this.trackGeom(new THREE.BoxGeometry(tw + 0.12, 0.085, td + 0.12)),
          this.envMaterials.structuralSteel
        );
        cornice.position.y = curY + th + 0.042;
        const brassLip = new THREE.Mesh(
          this.trackGeom(new THREE.BoxGeometry(tw + 0.06, 0.032, td + 0.06)),
          this.envMaterials.satinBrassAccent
        );
        brassLip.position.y = curY + th + 0.098;
        tGroup.add(cornice, brassLip);

        curY += th + 0.115;
      }

      // Stepped heatsink rooftop penthouse with micro-vents
      const hvac = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(s.w * 0.3, 0.16, s.d * 0.3)),
        this.envMaterials.darkIronCast
      );
      hvac.position.set(-s.w * 0.14, curY + 0.08, -s.d * 0.1);
      tGroup.add(hvac);

      const ventFinGeom = this.trackGeom(new THREE.BoxGeometry(s.w * 0.28, 0.02, 0.02));
      for (let v = 0; v < 3; v++) {
        const vf = new THREE.Mesh(ventFinGeom, this.envMaterials.structuralSteel);
        vf.position.set(-s.w * 0.14, curY + 0.17, -s.d * 0.1 + (v - 1) * 0.05);
        tGroup.add(vf);
      }

      // Multi-cluster organic miniature rooftop tree with molded stone/brass planter curb
      const treeX = s.w * 0.14;
      const treeZ = s.d * 0.1;
      const treeCurb = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.22, 0.044, 0.22)),
        this.envMaterials.architecturalStone
      );
      treeCurb.position.set(treeX, curY + 0.022, treeZ);
      const treeLip = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(0.24, 0.016, 0.24)),
        this.envMaterials.satinBrassAccent
      );
      treeLip.position.set(treeX, curY + 0.048, treeZ);
      const trunk = new THREE.Mesh(trunkGeom, this.materials.benchWood);
      trunk.position.set(treeX, curY + 0.09, treeZ);
      tGroup.add(treeCurb, treeLip, trunk);

      const canopyClusters: [number, number, number, number, boolean][] = [
        [0, 0.2, 0, 1.05, false],
        [-0.08, 0.17, 0.06, 0.78, true],
        [0.09, 0.18, -0.05, 0.82, true],
        [0.02, 0.27, 0.03, 0.72, false],
        [-0.04, 0.24, -0.07, 0.65, true],
      ];
      for (const [ox, oy, oz, sc, mid] of canopyClusters) {
        const blob = new THREE.Mesh(
          blobGeom,
          mid ? this.materials.foliageMidGreen : this.materials.foliageDarkGreen
        );
        blob.position.set(treeX + ox, curY + oy, treeZ + oz);
        blob.scale.set(sc * 1.1, sc * 0.86, sc);
        tGroup.add(blob);
      }

      // Grounded rooftop beacon mast (base flange + steel post + warm beacon globe)
      const beaconX = -s.w * 0.22;
      const beaconZ = s.d * 0.18;
      const beaconFlange = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.036, 0.042, 0.024, 6)),
        this.envMaterials.darkIronCast
      );
      beaconFlange.position.set(beaconX, curY + 0.012, beaconZ);
      const beaconMast = new THREE.Mesh(
        this.trackGeom(new THREE.CylinderGeometry(0.011, 0.013, 0.16, 6)),
        this.envMaterials.structuralSteel
      );
      beaconMast.position.set(beaconX, curY + 0.095, beaconZ);
      const beacon = new THREE.Mesh(bulbGeom, this.materials.canopyBulb);
      beacon.position.set(beaconX, curY + 0.185, beaconZ);
      tGroup.add(beaconFlange, beaconMast, beacon);

      towersGroup.add(tGroup);
    }

    this.group.add(towersGroup);
  }

  // -------------------------------------------------------------------------
  // 7. Ornate Brass Street Lamps across Plazas & Walkways (Instanced, zero shadow cost)
  // -------------------------------------------------------------------------
  private buildOrnateBrassStreetLamps(): void {
    const lampCoords: [number, number, number][] = [
      [-1.55, 0, 1.82],
      [1.55, 0, 1.82],
      [-2.35, 0, 0.72],
      [2.35, 0, 0.72],
      [-4.22, 0, -0.78],
      [-2.85, 0, -0.78],
      [2.16, 0, 3.38],
      [0.22, 0, 3.45],
      [0.18, 0, 2.22],
      [-1.34, 0, 2.02],
      [3.0, 0, -2.55],
      [5.4, 0, -2.55],
      [2.95, 1.69, -4.86],
      [5.45, 1.69, -4.86],
      [-6.55, 0, 0.45],
      [-6.55, 0, -1.72],
      [-4.45, 0, 4.35],
    ];

    const baseGeom = this.trackGeom(new THREE.CylinderGeometry(0.032, 0.052, 0.14, 8));
    const poleGeomRaw = new THREE.CylinderGeometry(0.016, 0.024, 0.62, 6);
    poleGeomRaw.translate(0, 0.42, 0);
    const capGeomRaw = new THREE.ConeGeometry(0.068, 0.055, 6);
    capGeomRaw.translate(0, 0.84, 0);
    const poleAndCapRaw = mergeGeometries([poleGeomRaw.toNonIndexed(), capGeomRaw.toNonIndexed()], false);
    poleGeomRaw.dispose();
    capGeomRaw.dispose();
    const poleAndCapGeom = this.trackGeom(
      poleAndCapRaw ?? new THREE.CylinderGeometry(0.016, 0.024, 0.62, 6)
    );
    const globeGeom = this.trackGeom(new THREE.SphereGeometry(0.052, 8, 6));

    const bases = new THREE.InstancedMesh(
      baseGeom,
      this.envMaterials.weatheredBronze,
      lampCoords.length
    );
    const polesAndCaps = new THREE.InstancedMesh(
      poleAndCapGeom,
      this.envMaterials.satinBrassAccent,
      lampCoords.length
    );
    const globes = new THREE.InstancedMesh(
      globeGeom,
      this.materials.canopyBulb,
      lampCoords.length
    );

    const dummy = new THREE.Object3D();
    lampCoords.forEach(([x, y, z], i) => {
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);

      dummy.position.set(x, y + 0.07, z);
      dummy.updateMatrix();
      bases.setMatrixAt(i, dummy.matrix);

      dummy.position.set(x, y, z);
      dummy.updateMatrix();
      polesAndCaps.setMatrixAt(i, dummy.matrix);

      dummy.position.set(x, y + 0.77, z);
      dummy.updateMatrix();
      globes.setMatrixAt(i, dummy.matrix);
    });

    bases.instanceMatrix.needsUpdate = true;
    polesAndCaps.instanceMatrix.needsUpdate = true;
    globes.instanceMatrix.needsUpdate = true;

    polesAndCaps.castShadow = false;
    this.globalMergeSkip.add(bases);
    this.globalMergeSkip.add(polesAndCaps);
    this.globalMergeSkip.add(globes);
    this.group.add(bases, polesAndCaps, globes);
  }

  dispose(): void {
    this.verticalInfrastructure.dispose();
    if (this.ownsEnvMaterials) {
      this.envMaterials.dispose();
    }
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
  }
}
