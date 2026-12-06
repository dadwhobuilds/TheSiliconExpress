import * as THREE from 'three';
import { SIGNALS, SIGNATURE_OVERLOOK } from '@/core/WorldLayout';
import { buildMergedGroupByMaterial } from '@/railway/TrackGeometry';
import type {
  PickableTarget,
  SignalAspect,
  SignalControlMode,
  SimulationSnapshot,
} from '@/types/contracts';

interface SignalRig {
  redLensIndex: number;
  amberLensIndex: number;
  greenLensIndex: number;
  haloMat: THREE.MeshBasicMaterial;
  haloMesh: THREE.Mesh;
  currentAspect: SignalAspect | null;
}

// HDR selective-bloom colors for instanced signal lenses (toneMapped: false)
const LENS_RED_ON = new THREE.Color(2.15, 0.025, 0.012);
const LENS_RED_OFF = new THREE.Color(0.015, 0.003, 0.002);
const LENS_AMBER_ON = new THREE.Color(1.8, 0.53, 0.018);
const LENS_AMBER_OFF = new THREE.Color(0.012, 0.007, 0.002);
const LENS_GREEN_ON = new THREE.Color(0.021, 1.45, 0.18);
const LENS_GREEN_OFF = new THREE.Color(0.002, 0.012, 0.004);

/**
 * Interactive 3D railway signals (fluted brass mast 3-aspect visored signals &
 * compact brass-trimmed ground dwarf signals).
 *
 * Performance architecture:
 * - All static brass/bronze/housing/conduit parts across all 10 signals are
 *   merged by material into 4 draw calls.
 * - All 30 signal lenses render in 1 single HDR InstancedMesh with selective bloom.
 * - Generous invisible raycast hitboxes and conditional override/hover halo rings
 *   keep interaction effortless at minimal GPU cost.
 */
export class SignalVisuals {
  readonly group: THREE.Group;

  private readonly rigs = new Map<string, SignalRig>();
  private readonly pickables: PickableTarget[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private lensInst: THREE.InstancedMesh | null = null;
  private hoveredId: string | null = null;
  private selectedId: string | null = null;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'RailwaySignals';
    this.buildSignals();
  }

  getPickables(): readonly PickableTarget[] {
    return this.pickables;
  }

  setHoveredId(id: string | null): void {
    this.hoveredId = id;
  }

  setSelectedId(id: string | null): void {
    this.selectedId = id;
  }

  update(elapsedTime: number, snapshot: SimulationSnapshot): void {
    const pulse = 0.5 + 0.5 * Math.sin(elapsedTime * 4.2);
    let lensesDirty = false;

    for (const [id, rig] of this.rigs) {
      const state = snapshot.signals[id];
      const aspect: SignalAspect = state?.aspect ?? 'red';
      const mode: SignalControlMode = state?.controlMode ?? 'auto';

      if (this.lensInst && rig.currentAspect !== aspect) {
        rig.currentAspect = aspect;
        this.lensInst.setColorAt(
          rig.redLensIndex,
          aspect === 'red' ? LENS_RED_ON : LENS_RED_OFF
        );
        this.lensInst.setColorAt(
          rig.amberLensIndex,
          aspect === 'amber' ? LENS_AMBER_ON : LENS_AMBER_OFF
        );
        this.lensInst.setColorAt(
          rig.greenLensIndex,
          aspect === 'green' ? LENS_GREEN_ON : LENS_GREEN_OFF
        );
        lensesDirty = true;
      }

      const isHovered = this.hoveredId === id;
      const isSelected = this.selectedId === id;
      const isOverride = mode !== 'auto';

      if (isSelected) {
        rig.haloMesh.visible = true;
        rig.haloMat.color.set('#ffd268');
        rig.haloMat.opacity = 0.65 + pulse * 0.25;
        const s = 1.05 + pulse * 0.08;
        rig.haloMesh.scale.set(s, s, 1);
      } else if (isHovered) {
        rig.haloMesh.visible = true;
        rig.haloMat.color.set('#ffe4a0');
        rig.haloMat.opacity = 0.52;
        rig.haloMesh.scale.set(1.04, 1.04, 1);
      } else if (isOverride) {
        rig.haloMesh.visible = true;
        if (mode === 'manual_red') {
          rig.haloMat.color.set('#ff473d');
        } else if (mode === 'route_locked') {
          rig.haloMat.color.set('#ffbd42');
        } else {
          rig.haloMat.color.set('#46ff88');
        }
        rig.haloMat.opacity = 0.34 + pulse * 0.32;
        const s = 0.96 + pulse * 0.08;
        rig.haloMesh.scale.set(s, s, 1);
      } else {
        rig.haloMesh.visible = false;
      }
    }

    if (lensesDirty && this.lensInst?.instanceColor) {
      this.lensInst.instanceColor.needsUpdate = true;
    }
  }

  setShadowsEnabled(enabled: boolean): void {
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.userData['castsSignalShadow']) {
        obj.castShadow = enabled;
        obj.receiveShadow = enabled;
      }
    });
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.rigs.clear();
    this.pickables.length = 0;
    this.lensInst = null;
  }

  private trackGeom<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private buildSignals(): void {
    const brassMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#a18a63',
        metalness: 0.88,
        roughness: 0.37,
      })
    );
    const bronzeMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#6f6252',
        metalness: 0.82,
        roughness: 0.36,
      })
    );
    const housingMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#2b3234',
        metalness: 0.62,
        roughness: 0.44,
      })
    );
    const conduitMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#b86c3b',
        metalness: 0.84,
        roughness: 0.3,
      })
    );
    const lensMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        vertexColors: true,
      })
    );
    const hitboxMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        visible: false,
      })
    );

    const tempGeoms: THREE.BufferGeometry[] = [];
    const tmp = <T extends THREE.BufferGeometry>(g: T): T => {
      tempGeoms.push(g);
      return g;
    };

    // Temporary source geometries for static merging
    const plinthLowGeom = tmp(new THREE.CylinderGeometry(0.085, 0.105, 0.045, 8));
    const plinthMidGeom = tmp(new THREE.CylinderGeometry(0.056, 0.074, 0.06, 8));
    const poleGeom = tmp(new THREE.CylinderGeometry(0.018, 0.021, 0.62, 12));
    const collarGeom = tmp(new THREE.TorusGeometry(0.032, 0.009, 6, 10));
    collarGeom.rotateX(Math.PI / 2);

    const headShape = new THREE.Shape();
    const hw = 0.072;
    const hh = 0.145;
    headShape.moveTo(-hw, -hh + hw);
    headShape.absarc(0, -hh + hw, hw, Math.PI, Math.PI * 2, false);
    headShape.lineTo(hw, hh - hw);
    headShape.absarc(0, hh - hw, hw, 0, Math.PI, false);
    headShape.closePath();

    const headGeom = tmp(
      new THREE.ExtrudeGeometry(headShape, {
        depth: 0.078,
        bevelEnabled: true,
        bevelThickness: 0.012,
        bevelSize: 0.008,
        bevelSegments: 2,
      })
    );
    headGeom.translate(0, 0, -0.048);

    const visorGeom = tmp(
      new THREE.CylinderGeometry(0.039, 0.042, 0.037, 12, 1, true, -Math.PI * 0.42, Math.PI * 0.84)
    );
    visorGeom.rotateX(-Math.PI / 2);

    const lensRingGeom = tmp(new THREE.TorusGeometry(0.033, 0.005, 6, 12));
    const junctionBoxGeom = tmp(new THREE.BoxGeometry(0.075, 0.095, 0.055));
    const idPlateGeom = tmp(new THREE.BoxGeometry(0.088, 0.032, 0.008));
    const conduitGeom = tmp(new THREE.CylinderGeometry(0.008, 0.008, 0.42, 6));
    const baseBoltGeom = tmp(new THREE.CylinderGeometry(0.008, 0.009, 0.012, 6));
    const cabinetGeom = tmp(new THREE.BoxGeometry(0.17, 0.21, 0.12));
    const cabinetDoorGeom = tmp(new THREE.BoxGeometry(0.135, 0.17, 0.011));

    const dwarfPlinthGeom = tmp(new THREE.BoxGeometry(0.2, 0.045, 0.18));
    const dwarfBodyGeom = tmp(new THREE.BoxGeometry(0.155, 0.165, 0.14));
    const dwarfCapGeom = tmp(new THREE.BoxGeometry(0.178, 0.024, 0.16));
    const dwarfFinialGeom = tmp(new THREE.ConeGeometry(0.04, 0.045, 6));

    // Persistent geometries for hitboxes, halos, and instanced lenses
    const mastHitboxGeom = this.trackGeom(new THREE.CylinderGeometry(0.35, 0.35, 1.25, 10));
    const dwarfHitboxGeom = this.trackGeom(new THREE.CylinderGeometry(0.32, 0.32, 0.72, 10));
    const haloGeom = this.trackGeom(new THREE.RingGeometry(0.14, 0.22, 24));
    const lensGeom = this.trackGeom(new THREE.SphereGeometry(0.031, 10, 8));
    const lensPositions = lensGeom.getAttribute('position');
    const lensColors = [];
    for (let i = 0; i < lensPositions.count; i++) {
      const incidence = THREE.MathUtils.clamp(lensPositions.getZ(i) / 0.031, 0, 1);
      const shade = 0.45 + 0.55 * incidence;
      lensColors.push(shade, shade, shade);
    }
    lensGeom.setAttribute('color', new THREE.Float32BufferAttribute(lensColors, 3));

    const staticRaw = new THREE.Group();
    staticRaw.name = 'SignalsStaticRaw';

    const lensMatrices: THREE.Matrix4[] = [];
    const lensInitialColors: THREE.Color[] = [];
    const localLensMat = new THREE.Matrix4();
    const worldLensMat = new THREE.Matrix4();
    const qIdent = new THREE.Quaternion();

    for (const def of SIGNALS) {
      const sigGroup = new THREE.Group();
      sigGroup.position.set(def.position[0], def.position[1], def.position[2]);
      sigGroup.rotation.y = Math.atan2(def.facingDirection[0], def.facingDirection[2]);
      sigGroup.updateMatrixWorld(true);

      let redIdx = 0;
      let amberIdx = 0;
      let greenIdx = 0;
      let hitbox: THREE.Mesh;

      const pushLens = (pos: THREE.Vector3, scale: THREE.Vector3, initColor: THREE.Color) => {
        localLensMat.compose(pos, qIdent, scale);
        worldLensMat.multiplyMatrices(sigGroup.matrixWorld, localLensMat);
        const idx = lensMatrices.length;
        lensMatrices.push(worldLensMat.clone());
        lensInitialColors.push(initColor);
        return idx;
      };

      if (def.isDwarf) {
        const basePlinth = new THREE.Mesh(dwarfPlinthGeom, brassMat);
        basePlinth.position.y = 0.0225;
        const body = new THREE.Mesh(dwarfBodyGeom, housingMat);
        body.position.y = 0.125;
        const cap = new THREE.Mesh(dwarfCapGeom, brassMat);
        cap.position.y = 0.215;
        const finial = new THREE.Mesh(dwarfFinialGeom, brassMat);
        finial.position.y = 0.248;
        sigGroup.add(basePlinth, body, cap, finial);

        for (const yPos of [0.158, 0.088]) {
          const ring = new THREE.Mesh(lensRingGeom, brassMat);
          ring.scale.setScalar(0.88);
          ring.position.set(0, yPos, 0.073);
          const visor = new THREE.Mesh(visorGeom, housingMat);
          visor.scale.setScalar(0.86);
          visor.position.set(0, yPos + 0.008, 0.092);
          sigGroup.add(ring, visor);
        }

        redIdx = pushLens(
          new THREE.Vector3(0, 0.158, 0.072),
          new THREE.Vector3(0.85, 0.85, 0.5),
          LENS_RED_OFF
        );
        amberIdx = pushLens(
          new THREE.Vector3(0.048, 0.125, 0.072),
          new THREE.Vector3(0.5, 0.5, 0.4),
          LENS_AMBER_OFF
        );
        greenIdx = pushLens(
          new THREE.Vector3(0, 0.088, 0.072),
          new THREE.Vector3(0.85, 0.85, 0.5),
          LENS_GREEN_OFF
        );

        hitbox = new THREE.Mesh(dwarfHitboxGeom, hitboxMat);
        hitbox.position.set(def.position[0], def.position[1] + 0.34, def.position[2]);
      } else {
        const plinth1 = new THREE.Mesh(plinthLowGeom, bronzeMat);
        plinth1.position.y = 0.0225;
        const plinth2 = new THREE.Mesh(plinthMidGeom, brassMat);
        plinth2.position.y = 0.075;
        const pole = new THREE.Mesh(poleGeom, bronzeMat);
        pole.position.y = 0.4;
        const collar1 = new THREE.Mesh(collarGeom, bronzeMat);
        collar1.position.y = 0.13;
        const collar2 = new THREE.Mesh(collarGeom, bronzeMat);
        collar2.position.y = 0.66;

        const jBox = new THREE.Mesh(junctionBoxGeom, housingMat);
        jBox.position.set(0.052, 0.22, -0.02);
        const conduit = new THREE.Mesh(conduitGeom, conduitMat);
        conduit.position.set(0.036, 0.42, -0.015);
        const idPlate = new THREE.Mesh(idPlateGeom, brassMat);
        idPlate.position.set(0, 0.46, 0.032);

        const headGroup = new THREE.Group();
        headGroup.position.set(0, 0.84, 0.015);
        const headMesh = new THREE.Mesh(headGeom, housingMat);
        headGroup.add(headMesh);

        for (const yOff of [0.082, 0.0, -0.082]) {
          const ring = new THREE.Mesh(lensRingGeom, bronzeMat);
          ring.position.set(0, yOff, 0.041);
          const visor = new THREE.Mesh(visorGeom, housingMat);
          visor.position.set(0, yOff + 0.006, 0.063);
          headGroup.add(ring, visor);
        }

        sigGroup.add(plinth1, plinth2, pole, collar1, collar2, jBox, conduit, idPlate, headGroup);

        if (def.id === SIGNATURE_OVERLOOK.signalId) {
          for (const x of [-0.052, 0.052]) {
            for (const z of [-0.052, 0.052]) {
              const bolt = new THREE.Mesh(baseBoltGeom, brassMat);
              bolt.position.set(x, 0.047, z);
              sigGroup.add(bolt);
            }
          }
          const cabinet = new THREE.Mesh(cabinetGeom, housingMat);
          cabinet.position.set(0.267, 0.107, -0.10);
          const door = new THREE.Mesh(cabinetDoorGeom, bronzeMat);
          door.position.copy(cabinet.position).add(new THREE.Vector3(0, 0, 0.063));
          const latch = new THREE.Mesh(baseBoltGeom, brassMat);
          latch.rotation.x = Math.PI / 2;
          latch.position.copy(door.position).add(new THREE.Vector3(0.044, 0, 0.01));
          const wiring = new THREE.CatmullRomCurve3([
            new THREE.Vector3(0.025, 0.19, -0.012), new THREE.Vector3(0.030, 0.047, -0.012),
            new THREE.Vector3(0.070, 0.018, -0.038), new THREE.Vector3(0.219, 0.018, -0.102),
          ]);
          sigGroup.add(cabinet, door, latch, new THREE.Mesh(
            tmp(new THREE.TubeGeometry(wiring, 12, 0.006, 6, false)), conduitMat
          ));
        }

        redIdx = pushLens(
          new THREE.Vector3(0, 0.84 + 0.082, 0.060),
          new THREE.Vector3(1, 1, 0.48),
          LENS_RED_OFF
        );
        amberIdx = pushLens(
          new THREE.Vector3(0, 0.84, 0.060),
          new THREE.Vector3(1, 1, 0.48),
          LENS_AMBER_OFF
        );
        greenIdx = pushLens(
          new THREE.Vector3(0, 0.84 - 0.082, 0.060),
          new THREE.Vector3(1, 1, 0.48),
          LENS_GREEN_OFF
        );

        hitbox = new THREE.Mesh(mastHitboxGeom, hitboxMat);
        hitbox.position.set(def.position[0], def.position[1] + 0.6, def.position[2]);
      }

      staticRaw.add(sigGroup);

      // Ground highlight halo ring
      const haloMat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: '#ffd268',
          transparent: true,
          opacity: 0.0,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      const haloMesh = new THREE.Mesh(haloGeom, haloMat);
      haloMesh.rotation.x = -Math.PI / 2;
      haloMesh.position.set(def.position[0], def.position[1] + 0.015, def.position[2]);
      haloMesh.visible = false;
      this.group.add(haloMesh);

      hitbox.name = `SignalHitbox_${def.id}`;
      hitbox.userData['pickable'] = {
        type: 'signal',
        id: def.id,
        label: def.label,
      };
      this.group.add(hitbox);

      this.rigs.set(def.id, {
        redLensIndex: redIdx,
        amberLensIndex: amberIdx,
        greenLensIndex: greenIdx,
        haloMat,
        haloMesh,
        currentAspect: null,
      });

      this.pickables.push({
        type: 'signal',
        id: def.id,
        label: def.label,
        object: hitbox,
        worldPosition: def.position,
      });
    }

    // Collapse all static parts of all 10 signals into 4 merged meshes!
    const mergedStatic = buildMergedGroupByMaterial(staticRaw, {
      name: 'SignalsStaticMerged',
      castShadowMaterials: new Set<THREE.Material>([brassMat, housingMat]),
      receiveShadow: true,
      trackGeometry: (g) => this.trackGeom(g),
    });
    mergedStatic.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.userData['castsSignalShadow'] = obj.castShadow;
      }
    });
    this.group.add(mergedStatic);

    // 1 InstancedMesh for all 30 selective-bloom lenses across all 10 signals!
    this.lensInst = new THREE.InstancedMesh(lensGeom, lensMat, lensMatrices.length);
    this.lensInst.name = 'InstancedSignalLenses';
    for (let i = 0; i < lensMatrices.length; i++) {
      this.lensInst.setMatrixAt(i, lensMatrices[i]);
      this.lensInst.setColorAt(i, lensInitialColors[i]);
    }
    this.lensInst.instanceMatrix.needsUpdate = true;
    if (this.lensInst.instanceColor) this.lensInst.instanceColor.needsUpdate = true;
    this.group.add(this.lensInst);

    for (const g of tempGeoms) g.dispose();
  }
}
