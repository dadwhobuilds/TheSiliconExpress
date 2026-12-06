import * as THREE from 'three';
import type {
  CameraPresetId,
  IInteractionController,
  PickableEntityType,
  PickableTarget,
} from '@/types/contracts';

export interface PointerScreenPos {
  readonly x: number;
  readonly y: number;
}

export type QuickActionType =
  | 'toggle_signal'
  | 'toggle_switch'
  | 'request_crossing'
  | 'focus_train';

export interface InteractionCallbacks {
  onHoverChange?: (target: PickableTarget | null, screenPos: PointerScreenPos | null) => void;
  onSelect?: (target: PickableTarget | null) => void;
  onQuickAction?: (target: PickableTarget, action: QuickActionType) => void;
  onTogglePause?: () => void;
  onSetCameraPreset?: (preset: CameraPresetId) => void;
  onReplayIntro?: () => void;
  onPlaySignatureSequence?: (holdRed: boolean) => void;
  onToggleMap?: () => void;
  onToggleHud?: () => void;
  onTogglePresentation?: () => void;
  onEscape?: () => void;
}

interface InternalTargetRecord {
  target: PickableTarget;
  worldPos: THREE.Vector3;
  pickRadius: number;
}

const DRAG_THRESHOLD_PX = 6;
const HOVER_THROTTLE_MS = 32;

const SHORTCUT_TO_PRESET: Readonly<Record<string, CameraPresetId>> = {
  '1': 'exterior',
  '2': 'overview',
  '3': 'macro_junction',
  '0': 'signature_macro',
  '4': 'crossing',
  '5': 'central_station',
  '6': 'follow_train',
  '7': 'driver',
  '8': 'free',
  '9': 'director',
};

const TYPE_PICK_RADIUS: Readonly<Record<PickableEntityType, number>> = {
  signal: 0.42,
  switch: 0.52,
  crossing: 0.78,
  train: 0.65,
  station: 1.05,
  fan: 1.25,
  hardware: 0.95,
};

const TYPE_PRIORITY: Readonly<Record<PickableEntityType, number>> = {
  signal: 5,
  switch: 4,
  crossing: 4,
  train: 3,
  station: 2,
  fan: 1,
  hardware: 1,
};

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

/**
 * 3D raycast interaction manager + global keyboard shortcut handler.
 * Distinguishes orbit drags from clicks via a 6px pointer-travel threshold
 * and supports both Object3D mesh raycasting and world-position proximity picking.
 */
export class InteractionManager implements IInteractionController {
  private camera: THREE.PerspectiveCamera | null = null;
  private domElement: HTMLElement | null = null;
  private scene: THREE.Scene | null = null;
  private callbacks: InteractionCallbacks;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpClosest = new THREE.Vector3();

  private targets: InternalTargetRecord[] = [];
  private targetById = new Map<string, PickableTarget>();
  private objectToTarget = new Map<THREE.Object3D, PickableTarget>();
  private pickableObjects: THREE.Object3D[] = [];

  private hoveredTarget: PickableTarget | null = null;
  private selectedTarget: PickableTarget | null = null;
  private pointerScreenPos: PointerScreenPos | null = null;

  private activePointerId: number | null = null;
  private pointerDownPos: { x: number; y: number } | null = null;
  private pointerMovedBeyondThreshold = false;
  private lastHoverRaycastMs = 0;
  private elapsedTime = 0;

  // Subtle brass 3D highlight reticles (hover + selection)
  private hoverRing: THREE.Mesh | null = null;
  private selectRing: THREE.Mesh | null = null;
  private reticleGroup: THREE.Group | null = null;

  private initialized = false;
  private disposed = false;

  constructor(callbacks: InteractionCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  setCallbacks(callbacks: InteractionCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  init(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
    scene: THREE.Scene
  ): void {
    if (this.initialized) {
      this.detachListeners();
    }
    this.camera = camera;
    this.domElement = domElement;
    this.scene = scene;
    this.initialized = true;

    this.buildReticles();
    this.attachListeners();
  }

  registerPickables(targets: readonly PickableTarget[]): void {
    this.targets = [];
    this.targetById.clear();
    this.objectToTarget.clear();
    this.pickableObjects = [];

    for (const target of targets) {
      const worldPos = new THREE.Vector3();
      if (target.worldPosition) {
        worldPos.set(...target.worldPosition);
      } else if (target.object) {
        target.object.getWorldPosition(worldPos);
      }

      this.targets.push({
        target,
        worldPos,
        pickRadius: TYPE_PICK_RADIUS[target.type] ?? 0.5,
      });
      this.targetById.set(target.id, target);

      if (target.object) {
        this.pickableObjects.push(target.object);
        this.objectToTarget.set(target.object, target);
        target.object.traverse((child) => {
          this.objectToTarget.set(child, target);
        });
      }
    }

    // Re-sync selected/hovered references if IDs still exist
    if (this.selectedTarget) {
      this.selectedTarget = this.targetById.get(this.selectedTarget.id) ?? null;
    }
    if (this.hoveredTarget) {
      this.hoveredTarget = this.targetById.get(this.hoveredTarget.id) ?? null;
    }
  }

  getSelectedTarget(): PickableTarget | null {
    return this.selectedTarget;
  }

  getHoveredTarget(): PickableTarget | null {
    return this.hoveredTarget;
  }

  getPointerScreenPosition(): PointerScreenPos | null {
    return this.pointerScreenPos;
  }

  selectById(id: string): PickableTarget | null {
    const found = this.targetById.get(id) ?? null;
    this.setSelectedTarget(found);
    return found;
  }

  selectTarget(target: PickableTarget | null): void {
    this.setSelectedTarget(target);
  }

  clearSelection(): void {
    if (this.selectedTarget !== null) {
      this.selectedTarget = null;
      this.callbacks.onSelect?.(null);
    }
  }

  update(dt: number): void {
    if (!this.initialized || this.disposed) return;
    this.elapsedTime += Math.max(0, dt);
    this.updateReticles();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachListeners();

    if (this.domElement) {
      this.domElement.style.cursor = '';
    }

    if (this.reticleGroup && this.scene) {
      this.scene.remove(this.reticleGroup);
    }
    if (this.hoverRing) {
      this.hoverRing.geometry.dispose();
      (this.hoverRing.material as THREE.Material).dispose();
      this.hoverRing = null;
    }
    if (this.selectRing) {
      this.selectRing.geometry.dispose();
      (this.selectRing.material as THREE.Material).dispose();
      this.selectRing = null;
    }
    this.reticleGroup = null;

    this.targets = [];
    this.targetById.clear();
    this.objectToTarget.clear();
    this.pickableObjects = [];
    this.hoveredTarget = null;
    this.selectedTarget = null;
  }

  // -------------------------------------------------------------------------
  // 3D Brass Selection / Hover Reticles
  // -------------------------------------------------------------------------

  private buildReticles(): void {
    if (!this.scene) return;
    if (this.reticleGroup) {
      this.scene.remove(this.reticleGroup);
    }

    const group = new THREE.Group();
    group.name = 'InteractionReticles';

    const hoverGeom = new THREE.RingGeometry(0.28, 0.34, 32);
    hoverGeom.rotateX(-Math.PI / 2);
    const hoverMat = new THREE.MeshBasicMaterial({
      color: '#e8bd6d',
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const hoverRing = new THREE.Mesh(hoverGeom, hoverMat);
    hoverRing.visible = false;
    hoverRing.renderOrder = 5;
    hoverRing.raycast = () => {};

    const selectGeom = new THREE.RingGeometry(0.34, 0.42, 40);
    selectGeom.rotateX(-Math.PI / 2);
    const selectMat = new THREE.MeshBasicMaterial({
      color: '#f7d288',
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const selectRing = new THREE.Mesh(selectGeom, selectMat);
    selectRing.visible = false;
    selectRing.renderOrder = 6;
    selectRing.raycast = () => {};

    group.add(hoverRing, selectRing);
    this.scene.add(group);
    this.reticleGroup = group;
    this.hoverRing = hoverRing;
    this.selectRing = selectRing;
  }

  private resolveTargetPosition(target: PickableTarget, out: THREE.Vector3): boolean {
    if (target.object) {
      target.object.getWorldPosition(out);
      return true;
    }
    if (target.worldPosition) {
      out.set(...target.worldPosition);
      return true;
    }
    return false;
  }

  private updateReticles(): void {
    const pulse = 1 + Math.sin(this.elapsedTime * 4.2) * 0.06;

    if (this.hoverRing) {
      if (
        this.hoveredTarget &&
        this.hoveredTarget.id !== this.selectedTarget?.id &&
        this.resolveTargetPosition(this.hoveredTarget, this.tmpVec)
      ) {
        const scale = (TYPE_PICK_RADIUS[this.hoveredTarget.type] ?? 0.5) * 1.35 * pulse;
        this.hoverRing.position.set(this.tmpVec.x, this.tmpVec.y + 0.035, this.tmpVec.z);
        this.hoverRing.scale.setScalar(scale);
        this.hoverRing.visible = true;
      } else {
        this.hoverRing.visible = false;
      }
    }

    if (this.selectRing) {
      if (
        this.selectedTarget &&
        this.resolveTargetPosition(this.selectedTarget, this.tmpVec)
      ) {
        const scale = (TYPE_PICK_RADIUS[this.selectedTarget.type] ?? 0.5) * 1.45 * pulse;
        this.selectRing.position.set(this.tmpVec.x, this.tmpVec.y + 0.04, this.tmpVec.z);
        this.selectRing.scale.setScalar(scale);
        this.selectRing.rotation.y = this.elapsedTime * 0.5;
        this.selectRing.visible = true;
      } else {
        this.selectRing.visible = false;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Event Binding
  // -------------------------------------------------------------------------

  private attachListeners(): void {
    if (!this.domElement) return;
    this.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.domElement.addEventListener('pointermove', this.handlePointerMove);
    this.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.domElement.addEventListener('pointercancel', this.handlePointerCancel);
    this.domElement.addEventListener('pointerleave', this.handlePointerLeave);
    this.domElement.addEventListener('dblclick', this.handleDoubleClick);
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private detachListeners(): void {
    if (this.domElement) {
      this.domElement.removeEventListener('pointerdown', this.handlePointerDown);
      this.domElement.removeEventListener('pointermove', this.handlePointerMove);
      this.domElement.removeEventListener('pointerup', this.handlePointerUp);
      this.domElement.removeEventListener('pointercancel', this.handlePointerCancel);
      this.domElement.removeEventListener('pointerleave', this.handlePointerLeave);
      this.domElement.removeEventListener('dblclick', this.handleDoubleClick);
    }
    window.removeEventListener('keydown', this.handleKeyDown);
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    this.activePointerId = event.pointerId;
    this.pointerDownPos = { x: event.clientX, y: event.clientY };
    this.pointerMovedBeyondThreshold = false;
    this.pointerScreenPos = { x: event.clientX, y: event.clientY };
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    this.pointerScreenPos = { x: event.clientX, y: event.clientY };

    if (this.activePointerId === event.pointerId && this.pointerDownPos) {
      const dx = event.clientX - this.pointerDownPos.x;
      const dy = event.clientY - this.pointerDownPos.y;
      if (Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
        this.pointerMovedBeyondThreshold = true;
        if (this.hoveredTarget) {
          this.setHoveredTarget(null, null);
        }
        return;
      }
    }

    // Throttle hover raycasts for smooth frame times
    const now = performance.now();
    if (now - this.lastHoverRaycastMs < HOVER_THROTTLE_MS) {
      if (this.hoveredTarget) {
        this.callbacks.onHoverChange?.(this.hoveredTarget, this.pointerScreenPos);
      }
      return;
    }
    this.lastHoverRaycastMs = now;

    const hit = this.pickAtClientCoords(event.clientX, event.clientY);
    this.setHoveredTarget(hit, hit ? this.pointerScreenPos : null);
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.activePointerId !== event.pointerId) return;

    const wasDrag = this.pointerMovedBeyondThreshold;
    const downPos = this.pointerDownPos;
    this.activePointerId = null;
    this.pointerDownPos = null;
    this.pointerMovedBeyondThreshold = false;

    if (wasDrag) return;
    if (downPos) {
      const travel = Math.hypot(event.clientX - downPos.x, event.clientY - downPos.y);
      if (travel > DRAG_THRESHOLD_PX) return;
    }

    const hit = this.pickAtClientCoords(event.clientX, event.clientY);
    if (!hit) {
      this.clearSelection();
      return;
    }

    // Shift+Click triggers an immediate quick action without losing selection
    if (event.shiftKey) {
      this.triggerQuickAction(hit);
    }

    this.setSelectedTarget(hit);
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    if (this.activePointerId === event.pointerId) {
      this.activePointerId = null;
      this.pointerDownPos = null;
      this.pointerMovedBeyondThreshold = false;
    }
  };

  private readonly handlePointerLeave = (): void => {
    this.pointerScreenPos = null;
    this.setHoveredTarget(null, null);
  };

  private readonly handleDoubleClick = (event: MouseEvent): void => {
    const hit = this.pickAtClientCoords(event.clientX, event.clientY);
    if (!hit) return;
    this.setSelectedTarget(hit);
    this.triggerQuickAction(hit);
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableElement(event.target)) return;

    const key = event.key;

    if (key === ' ') {
      event.preventDefault();
      this.callbacks.onTogglePause?.();
      return;
    }

    const preset = SHORTCUT_TO_PRESET[key];
    if (preset) {
      event.preventDefault();
      this.callbacks.onSetCameraPreset?.(preset);
      return;
    }

    const lower = key.toLowerCase();
    if (lower === 'f') {
      event.preventDefault();
      if (!event.repeat) this.callbacks.onPlaySignatureSequence?.(event.shiftKey);
      return;
    }
    if (lower === 'r') {
      event.preventDefault();
      this.callbacks.onReplayIntro?.();
      return;
    }
    if (lower === 'm') {
      event.preventDefault();
      this.callbacks.onToggleMap?.();
      return;
    }
    if (lower === 'h') {
      event.preventDefault();
      this.callbacks.onToggleHud?.();
      return;
    }
    if (lower === 'p') {
      event.preventDefault();
      this.callbacks.onTogglePresentation?.();
      return;
    }
    if (key === 'Escape') {
      this.clearSelection();
      this.callbacks.onEscape?.();
    }
  };

  // -------------------------------------------------------------------------
  // Raycasting & Picking
  // -------------------------------------------------------------------------

  private pickAtClientCoords(clientX: number, clientY: number): PickableTarget | null {
    if (!this.camera || !this.domElement || this.targets.length === 0) {
      return null;
    }

    const rect = this.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    // 1. Direct mesh intersection against registered Object3D pickables
    if (this.pickableObjects.length > 0) {
      const intersections = this.raycaster.intersectObjects(this.pickableObjects, true);
      let bestDirect: { target: PickableTarget; score: number } | null = null;

      for (const hit of intersections) {
        const target = this.findTargetForObject(hit.object);
        if (!target) continue;
        // Prefer closer hits, with a small tie-breaker favoring interactive rail controls
        const priorityBonus = (TYPE_PRIORITY[target.type] ?? 1) * 0.25;
        const score = hit.distance - priorityBonus;
        if (!bestDirect || score < bestDirect.score) {
          bestDirect = { target, score };
        }
      }

      if (bestDirect) {
        return bestDirect.target;
      }
    }

    // 2. Ray-sphere proximity picking (ensures thin signal masts and position-only targets pick effortlessly)
    const ray = this.raycaster.ray;
    let bestProx: { target: PickableTarget; metric: number } | null = null;

    for (const rec of this.targets) {
      if (rec.target.object) {
        rec.target.object.getWorldPosition(rec.worldPos);
      }
      const along = ray.direction.dot(
        this.tmpVec.copy(rec.worldPos).sub(ray.origin)
      );
      if (along < 0.05) continue;

      ray.closestPointToPoint(rec.worldPos, this.tmpClosest);
      const distToRay = this.tmpClosest.distanceTo(rec.worldPos);

      // Scale pick radius gently with camera distance for tiny diorama signals
      const effectiveRadius = rec.pickRadius * Math.min(1.6, Math.max(0.85, along * 0.08));
      if (distToRay <= effectiveRadius) {
        const normalized = distToRay / effectiveRadius;
        const priorityBias = (TYPE_PRIORITY[rec.target.type] ?? 1) * 0.08;
        const metric = normalized - priorityBias + along * 0.002;
        if (!bestProx || metric < bestProx.metric) {
          bestProx = { target: rec.target, metric };
        }
      }
    }

    return bestProx?.target ?? null;
  }

  private findTargetForObject(obj: THREE.Object3D): PickableTarget | null {
    let curr: THREE.Object3D | null = obj;
    while (curr) {
      const mapped = this.objectToTarget.get(curr);
      if (mapped) return mapped;
      const userId = curr.userData?.pickableId as string | undefined;
      if (userId) {
        const byId = this.targetById.get(userId);
        if (byId) return byId;
      }
      curr = curr.parent;
    }
    return null;
  }

  private setHoveredTarget(
    target: PickableTarget | null,
    screenPos: PointerScreenPos | null
  ): void {
    const changed = target?.id !== this.hoveredTarget?.id;
    this.hoveredTarget = target;

    if (this.domElement) {
      this.domElement.style.cursor = target ? 'pointer' : '';
    }

    if (changed || target !== null) {
      this.callbacks.onHoverChange?.(target, screenPos);
    }
  }

  private setSelectedTarget(target: PickableTarget | null): void {
    this.selectedTarget = target;
    this.callbacks.onSelect?.(target);
  }

  private triggerQuickAction(target: PickableTarget): void {
    switch (target.type) {
      case 'signal':
        this.callbacks.onQuickAction?.(target, 'toggle_signal');
        break;
      case 'switch':
        this.callbacks.onQuickAction?.(target, 'toggle_switch');
        break;
      case 'crossing':
        this.callbacks.onQuickAction?.(target, 'request_crossing');
        break;
      case 'train':
        this.callbacks.onQuickAction?.(target, 'focus_train');
        break;
      default:
        break;
    }
  }
}
