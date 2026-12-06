import * as THREE from 'three';
import type {
  IWorldScene,
  PickableTarget,
  QualitySettings,
  ScenarioConfig,
} from '@/types/contracts';
import { MaterialLibrary } from '@/materials/MaterialLibrary';
import {
  createEnvironmentalMaterials,
  type EnvironmentalMaterialSet,
} from '@/materials/EnvironmentalMaterials';
import { DeskEnvironment } from '@/world/DeskEnvironment';
import { ComputerCase } from '@/world/ComputerCase';
import { Motherboard } from '@/world/Motherboard';
import { HardwareFactory } from '@/world/HardwareFactory';
import { StationBuilder } from '@/world/StationBuilder';
import { CityBuilder } from '@/world/CityBuilder';

/**
 * Unified 3D World Scene for PROJECT: SILICON EXPRESS.
 * Coordinates the desktop studio environment, chamfered brushed-graphite PC
 * chassis, horizontal & vertical PCB motherboards, monumental internal hardware,
 * grand vaulted railway stations, and environmental storytelling city props.
 */
export class WorldScene implements IWorldScene {
  readonly group = new THREE.Group();

  private materials: MaterialLibrary | null = null;
  private envMaterials: EnvironmentalMaterialSet | null = null;
  private deskEnvironment: DeskEnvironment | null = null;
  private computerCase: ComputerCase | null = null;
  private motherboard: Motherboard | null = null;
  private hardwareFactory: HardwareFactory | null = null;
  private stationBuilder: StationBuilder | null = null;
  private cityBuilder: CityBuilder | null = null;

  private parentScene: THREE.Scene | null = null;
  private initialized = false;
  private disposed = false;

  private glassVisible = true;
  private glassOpacity = 1.0;

  constructor() {
    this.group.name = 'SiliconExpressWorldScene';
  }

  init(scene: THREE.Scene): void {
    if (this.initialized || this.disposed) return;
    this.initialized = true;
    this.parentScene = scene;

    const materials = new MaterialLibrary();
    const envMaterials = createEnvironmentalMaterials(materials);
    this.materials = materials;
    this.envMaterials = envMaterials;

    this.deskEnvironment = new DeskEnvironment(materials);
    this.computerCase = new ComputerCase(materials);
    this.motherboard = new Motherboard(materials, envMaterials);
    this.hardwareFactory = new HardwareFactory(materials, envMaterials);
    this.stationBuilder = new StationBuilder(materials, envMaterials);
    this.cityBuilder = new CityBuilder(materials, envMaterials);

    this.group.add(
      this.deskEnvironment.group,
      this.computerCase.group,
      this.motherboard.group,
      this.hardwareFactory.group,
      this.stationBuilder.group,
      this.cityBuilder.group
    );

    this.computerCase.setGlassVisible(this.glassVisible);
    this.computerCase.setGlassOpacity(this.glassOpacity);

    scene.add(this.group);
  }

  update(dt: number, elapsedTime: number, scenario: ScenarioConfig): void {
    if (!this.initialized || this.disposed) return;

    this.deskEnvironment?.update(dt, elapsedTime, scenario);
    this.motherboard?.update(dt, elapsedTime, scenario);
    this.hardwareFactory?.update(dt, elapsedTime, scenario);
    this.stationBuilder?.update(dt, elapsedTime, scenario);
    this.cityBuilder?.update(dt, elapsedTime, scenario);
  }

  setQuality(quality: QualitySettings): void {
    this.materials?.applyQuality(quality);
    this.computerCase?.setGlassOpacity(this.glassOpacity);

    // Toggle castShadow/receiveShadow cleanly when shadows are disabled on low tier
    const allowShadows = quality.shadowsEnabled;
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (obj.userData.defaultCastShadow === undefined) {
          obj.userData.defaultCastShadow = obj.castShadow;
          obj.userData.defaultReceiveShadow = obj.receiveShadow;
        }
        obj.castShadow = allowShadows && Boolean(obj.userData.defaultCastShadow);
        obj.receiveShadow = allowShadows && Boolean(obj.userData.defaultReceiveShadow);
      }
    });
  }

  /**
   * Smoothly fades front tempered glass opacity (0..1) — used during the
   * cinematic intro fly-through transition into the PC interior.
   */
  setGlassOpacity(alpha: number): void {
    this.glassOpacity = THREE.MathUtils.clamp(alpha, 0, 1);
    this.computerCase?.setGlassOpacity(this.glassOpacity);
  }

  setGlassVisible(visible: boolean): void {
    this.glassVisible = visible;
    this.computerCase?.setGlassVisible(visible);
  }

  /**
   * Returns world-space steam emitter anchor directly above the front-right
   * ceramic espresso cup on the walnut desk.
   */
  getSteamAnchor(): THREE.Vector3 {
    if (this.deskEnvironment) {
      return this.deskEnvironment.getSteamAnchor();
    }
    return new THREE.Vector3(13.4, 0.5, 10.6);
  }

  getPickables(): readonly PickableTarget[] {
    const targets: PickableTarget[] = [];
    if (this.motherboard) targets.push(...this.motherboard.getPickables());
    if (this.hardwareFactory) targets.push(...this.hardwareFactory.getPickables());
    if (this.stationBuilder) targets.push(...this.stationBuilder.getPickables());
    if (this.cityBuilder) targets.push(...this.cityBuilder.getPickables());
    return targets;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.deskEnvironment?.dispose();
    this.computerCase?.dispose();
    this.motherboard?.dispose();
    this.hardwareFactory?.dispose();
    this.stationBuilder?.dispose();
    this.cityBuilder?.dispose();
    this.envMaterials?.dispose();
    this.materials?.dispose();

    this.group.clear();
    if (this.parentScene) {
      this.parentScene.remove(this.group);
      this.parentScene = null;
    }

    this.deskEnvironment = null;
    this.computerCase = null;
    this.motherboard = null;
    this.hardwareFactory = null;
    this.stationBuilder = null;
    this.cityBuilder = null;
    this.envMaterials = null;
    this.materials = null;
    this.initialized = false;
  }
}
