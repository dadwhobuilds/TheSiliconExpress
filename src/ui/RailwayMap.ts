import type {
  PickableTarget,
  SignalAspect,
  SimulationSnapshot,
  TrackEdge,
  Vec3Tuple,
} from '@/types/contracts';
import { WORLD_LAYOUT } from '@/core/WorldLayout';

export interface RailwayMapCallbacks {
  onSelectEntity: (target: PickableTarget) => void;
  onClose: () => void;
}


export function formatSignalDotLabel(label: string, aspect?: SignalAspect | null): string {
  return aspect ? `${label}, ${aspect}` : label;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEW_W = 420;
const VIEW_H = 236;
const PAD_X = 24;
const PAD_Y = 22;

const WORLD_MIN_X = -9.4;
const WORLD_MAX_X = 9.4;
const WORLD_MIN_Z = -5.0;
const WORLD_MAX_Z = 4.6;

function project(pos: Vec3Tuple): { x: number; y: number } {
  const nx = (pos[0] - WORLD_MIN_X) / (WORLD_MAX_X - WORLD_MIN_X);
  const nz = (pos[2] - WORLD_MIN_Z) / (WORLD_MAX_Z - WORLD_MIN_Z);
  return {
    x: PAD_X + nx * (VIEW_W - PAD_X * 2),
    y: PAD_Y + nz * (VIEW_H - PAD_Y * 2),
  };
}

/**
 * Converts Catmull-Rom waypoints into a smooth SVG cubic Bezier path string.
 */
function buildSmoothPath(waypoints: readonly Vec3Tuple[]): string {
  if (waypoints.length === 0) return '';
  const pts = waypoints.map(project);
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  if (pts.length === 2) {
    return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
  }

  const cmds: string[] = [`M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`];
  const tension = 0.25;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) * tension;
    const cp1y = p1.y + (p2.y - p0.y) * tension;
    const cp2x = p2.x - (p3.x - p1.x) * tension;
    const cp2y = p2.y - (p3.y - p1.y) * tension;

    cmds.push(
      `C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
    );
  }
  return cmds.join(' ');
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {}
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

/**
 * Interactive collapsible SVG schematic railway map generated LIVE from WORLD_LAYOUT
 * and updated in real time from SimulationSnapshot.
 */
export class RailwayMap {
  readonly element: HTMLElement;
  private readonly callbacks: RailwayMapCallbacks;
  private visible = false;

  private readonly edgeOverlays = new Map<string, SVGPathElement>();
  private readonly signalDots = new Map<string, SVGCircleElement>();
  private readonly signalButtons = new Map<string, SVGGElement>();
  private readonly signalHalos = new Map<string, SVGCircleElement>();
  private readonly crossingMarkers = new Map<string, SVGRectElement>();
  private readonly switchMarkers = new Map<string, SVGPolygonElement>();
  private readonly trainGroup: SVGGElement;
  private readonly trainNodes = new Map<
    string,
    { group: SVGGElement; circle: SVGCircleElement; label: SVGTextElement }
  >();

  constructor(callbacks: RailwayMapCallbacks) {
    this.callbacks = callbacks;

    this.element = document.createElement('section');
    this.element.className = 'se-panel se-railway-map se-hidden';
    this.element.setAttribute('data-testid', 'railway-map');
    this.element.setAttribute('data-interactive', 'true');
    this.element.setAttribute('aria-label', 'Live Schematic Railway Map');

    // Header
    const header = document.createElement('div');
    header.className = 'se-panel-header se-map-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'se-panel-title-wrap';
    const eyebrow = document.createElement('div');
    eyebrow.className = 'se-panel-eyebrow';
    eyebrow.textContent = 'LIVE DISPATCH SCHEMATIC';
    const title = document.createElement('h3');
    title.className = 'se-panel-title';
    title.textContent = 'Silicon Express Network';
    titleWrap.append(eyebrow, title);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'se-icon-close';
    closeBtn.setAttribute('data-testid', 'btn-close-map');
    closeBtn.setAttribute('aria-label', 'Close railway map');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => this.callbacks.onClose());

    header.append(titleWrap, closeBtn);

    // SVG Canvas
    const svg = createSvgEl('svg', {
      viewBox: `0 0 ${VIEW_W} ${VIEW_H}`,
      class: 'se-map-svg',
      role: 'group',
      'aria-label': 'Interactive miniature railway track schematic',
    });

    // Subtle PCB grid backdrop
    const gridGroup = createSvgEl('g', { class: 'se-map-grid' });
    for (let x = 40; x < VIEW_W; x += 40) {
      gridGroup.appendChild(
        createSvgEl('line', {
          x1: String(x),
          y1: '10',
          x2: String(x),
          y2: String(VIEW_H - 10),
        })
      );
    }
    for (let y = 36; y < VIEW_H; y += 36) {
      gridGroup.appendChild(
        createSvgEl('line', {
          x1: '12',
          y1: String(y),
          x2: String(VIEW_W - 12),
          y2: String(y),
        })
      );
    }
    svg.appendChild(gridGroup);

    // Separate layers: Ground tracks -> Block highlights -> Viaduct tracks -> Stations -> Crossings -> Switches -> Signals -> Trains
    const groundLayer = createSvgEl('g', { class: 'se-map-ground-tracks' });
    const elevatedLayer = createSvgEl('g', { class: 'se-map-elevated-tracks' });
    const blockOverlayLayer = createSvgEl('g', { class: 'se-map-block-overlays' });
    const stationLayer = createSvgEl('g', { class: 'se-map-stations' });
    const crossingLayer = createSvgEl('g', { class: 'se-map-crossings' });
    const switchLayer = createSvgEl('g', { class: 'se-map-switches' });
    const signalLayer = createSvgEl('g', { class: 'se-map-signals' });
    this.trainGroup = createSvgEl('g', { class: 'se-map-trains' });

    const addEdge = (edge: TrackEdge) => {
      const d = buildSmoothPath(edge.waypoints);
      const baseClass =
        edge.level === 'elevated'
          ? 'se-track-elevated'
          : edge.level === 'siding'
            ? 'se-track-siding'
            : 'se-track-ground';

      const basePath = createSvgEl('path', {
        d,
        class: baseClass,
        'data-edge-id': edge.id,
      });
      if (edge.level === 'elevated') {
        // Soft shadow underneath viaduct
        elevatedLayer.appendChild(
          createSvgEl('path', {
            d,
            class: 'se-track-elevated-shadow',
          })
        );
        elevatedLayer.appendChild(basePath);
      } else {
        groundLayer.appendChild(basePath);
      }

      // Dynamic occupied/reserved overlay path
      const overlay = createSvgEl('path', {
        d,
        class: 'se-track-overlay',
        'data-block-id': edge.blockId,
      });
      blockOverlayLayer.appendChild(overlay);
      this.edgeOverlays.set(edge.id, overlay);
    };

    for (const edge of WORLD_LAYOUT.edges) {
      addEdge(edge);
    }

    // Stations
    for (const stn of WORLD_LAYOUT.stations) {
      const pt = project(stn.position);
      const g = createSvgEl('g', {
        class: 'se-map-station',
        transform: `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`,
      });
      g.appendChild(
        createSvgEl('rect', {
          x: '-14',
          y: '-6.5',
          width: '28',
          height: '13',
          rx: '3',
          class: stn.level === 'elevated' ? 'se-map-stn-box-el' : 'se-map-stn-box',
        })
      );
      const txt = createSvgEl('text', {
        x: '0',
        y: '2.8',
        'text-anchor': 'middle',
        class: 'se-map-stn-label',
      });
      txt.textContent = stn.shortCode;
      const titleEl = createSvgEl('title');
      titleEl.textContent = stn.name;
      g.append(titleEl, txt);
      stationLayer.appendChild(g);
    }

    // Crossings (clickable)
    for (const cr of WORLD_LAYOUT.crossings) {
      const pt = project(cr.position);
      const g = createSvgEl('g', {
        class: 'se-map-clickable',
        transform: `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`,
        'data-testid': `map-crossing-${cr.id}`,
      });
      const rect = createSvgEl('rect', {
        x: '-5.5',
        y: '-5.5',
        width: '11',
        height: '11',
        rx: '2',
        class: 'se-map-crossing-box',
      });
      const titleEl = createSvgEl('title');
      titleEl.textContent = `${cr.id}: ${cr.label}`;
      g.append(titleEl, rect);
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onSelectEntity({
          type: 'crossing',
          id: cr.id,
          label: cr.label,
          worldPosition: cr.position,
        });
      });
      crossingLayer.appendChild(g);
      this.crossingMarkers.set(cr.id, rect);
    }

    // Switches (clickable diamonds)
    for (const sw of WORLD_LAYOUT.switches) {
      const pt = project(sw.position);
      const g = createSvgEl('g', {
        class: 'se-map-clickable',
        transform: `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`,
        'data-testid': `map-switch-${sw.id}`,
      });
      const diamond = createSvgEl('polygon', {
        points: '0,-5.5 5.5,0 0,5.5 -5.5,0',
        class: 'se-map-switch-diamond',
      });
      const titleEl = createSvgEl('title');
      titleEl.textContent = `${sw.id}: ${sw.label}`;
      g.append(titleEl, diamond);
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onSelectEntity({
          type: 'switch',
          id: sw.id,
          label: sw.label,
          worldPosition: sw.position,
        });
      });
      switchLayer.appendChild(g);
      this.switchMarkers.set(sw.id, diamond);
    }

    // Signals (keyboard-focusable live colored dots)
    for (const sig of WORLD_LAYOUT.signals) {
      const pt = project(sig.position);
      const g = createSvgEl('g', {
        class: 'se-map-clickable se-map-signal-node',
        transform: `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`,
        'data-testid': `map-signal-${sig.id}`,
        role: 'button',
        tabindex: '0',
        'aria-label': formatSignalDotLabel(sig.label),
      });
      const halo = createSvgEl('circle', {
        r: '7.5',
        class: 'se-map-signal-halo',
      });
      const dot = createSvgEl('circle', {
        r: '4.1',
        class: 'se-map-signal-dot',
      });
      const titleEl = createSvgEl('title');
      titleEl.textContent = `${sig.id}: ${sig.label} (Click to control)`;
      g.append(titleEl, halo, dot);
      const selectSignal = (): void => {
        this.callbacks.onSelectEntity({
          type: 'signal',
          id: sig.id,
          label: sig.label,
          worldPosition: sig.position,
        });
      };
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        selectSignal();
      });
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          selectSignal();
        }
      });
      signalLayer.appendChild(g);
      this.signalHalos.set(sig.id, halo);
      this.signalDots.set(sig.id, dot);
      this.signalButtons.set(sig.id, g);
    }

    svg.append(
      groundLayer,
      elevatedLayer,
      blockOverlayLayer,
      stationLayer,
      crossingLayer,
      switchLayer,
      signalLayer,
      this.trainGroup
    );

    // Legend footer
    const legend = document.createElement('div');
    legend.className = 'se-map-legend';
    legend.innerHTML = [
      '<span class="se-legend-item"><i class="se-swatch se-swatch-ground"></i>Ground</span>',
      '<span class="se-legend-item"><i class="se-swatch se-swatch-elevated"></i>Viaduct</span>',
      '<span class="se-legend-item"><i class="se-swatch se-swatch-occupied"></i>Occupied</span>',
      '<span class="se-legend-item"><i class="se-swatch se-swatch-signal"></i>Signal (Click)</span>',
      '<span class="se-legend-item"><i class="se-swatch se-swatch-crossing"></i>Crossing</span>',
    ].join('');

    this.element.append(header, svg, legend);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.element.classList.toggle('se-hidden', !visible);
  }

  isVisible(): boolean {
    return this.visible;
  }

  update(snapshot: SimulationSnapshot | null, selectedId: string | null): void {
    if (!this.visible || !snapshot) return;

    // 1. Update block occupancy overlays
    for (const edge of WORLD_LAYOUT.edges) {
      const overlay = this.edgeOverlays.get(edge.id);
      if (!overlay) continue;
      const blk = snapshot.blocks[edge.blockId];
      if (blk?.occupiedByTrainId) {
        overlay.setAttribute('data-state', 'occupied');
      } else if (blk?.reservedByTrainId) {
        overlay.setAttribute('data-state', 'reserved');
      } else {
        overlay.setAttribute('data-state', 'clear');
      }
    }

    // 2. Update live signal dots
    for (const sigDef of WORLD_LAYOUT.signals) {
      const state = snapshot.signals[sigDef.id];
      const dot = this.signalDots.get(sigDef.id);
      const halo = this.signalHalos.get(sigDef.id);
      if (!state || !dot || !halo) continue;
      dot.setAttribute('data-aspect', state.aspect);
      halo.setAttribute('data-aspect', state.aspect);
      halo.setAttribute('data-selected', selectedId === sigDef.id ? 'true' : 'false');
      const button = this.signalButtons.get(sigDef.id);
      button?.setAttribute('aria-label', formatSignalDotLabel(sigDef.label, state.aspect));
    }

    // 3. Update crossings
    for (const crDef of WORLD_LAYOUT.crossings) {
      const cr = snapshot.crossings[crDef.id];
      const marker = this.crossingMarkers.get(crDef.id);
      if (!cr || !marker) continue;
      const active = cr.state !== 'rail_permitted';
      marker.setAttribute('data-active', active ? 'true' : 'false');
      marker.setAttribute('data-selected', selectedId === crDef.id ? 'true' : 'false');
    }

    // 4. Update switches
    for (const swDef of WORLD_LAYOUT.switches) {
      const sw = snapshot.switches[swDef.id];
      const marker = this.switchMarkers.get(swDef.id);
      if (!sw || !marker) continue;
      marker.setAttribute('data-branch', sw.branch);
      marker.setAttribute('data-selected', selectedId === swDef.id ? 'true' : 'false');
    }

    // 5. Update live moving train dots
    const seen = new Set<string>();
    for (const train of snapshot.trains) {
      const lead = train.cars[0];
      if (!lead) continue;
      seen.add(train.id);

      let entry = this.trainNodes.get(train.id);
      if (!entry) {
        const g = createSvgEl('g', {
          class: 'se-map-clickable se-map-train',
          'data-testid': `map-train-${train.id}`,
        });
        const circle = createSvgEl('circle', {
          r: '7.5',
          class: 'se-map-train-dot',
        });
        const label = createSvgEl('text', {
          x: '0',
          y: '3',
          'text-anchor': 'middle',
          class: 'se-map-train-label',
        });
        const shortNum = train.id.replace(/^TRN-?/i, '');
        label.textContent = shortNum;
        const titleEl = createSvgEl('title');
        titleEl.textContent = `${train.name} (${train.id})`;
        g.append(titleEl, circle, label);

        const trainId = train.id;
        const trainName = train.name;
        g.addEventListener('click', (e) => {
          e.stopPropagation();
          this.callbacks.onSelectEntity({
            type: 'train',
            id: trainId,
            label: trainName,
          });
        });

        this.trainGroup.appendChild(g);
        entry = { group: g, circle, label };
        this.trainNodes.set(train.id, entry);
      }

      const pt = project(lead.position);
      entry.group.setAttribute(
        'transform',
        `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`
      );
      entry.circle.setAttribute('data-service', train.serviceType);
      entry.circle.setAttribute(
        'data-selected',
        selectedId === train.id ? 'true' : 'false'
      );
    }

    for (const [id, entry] of this.trainNodes.entries()) {
      if (!seen.has(id)) {
        entry.group.remove();
        this.trainNodes.delete(id);
      }
    }
  }

  getSignalButton(signalId: string): SVGGElement | null {
    return this.signalButtons.get(signalId) ?? null;
  }

  listSignalButtons(): SVGGElement[] {
    return WORLD_LAYOUT.signals
      .map((sig) => this.signalButtons.get(sig.id))
      .filter((el): el is SVGGElement => el !== undefined);
  }

  dispose(): void {
    this.element.remove();
    this.edgeOverlays.clear();
    this.signalDots.clear();
    this.signalButtons.clear();
    this.signalHalos.clear();
    this.crossingMarkers.clear();
    this.switchMarkers.clear();
    this.trainNodes.clear();
  }
}
