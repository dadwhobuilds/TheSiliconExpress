import type {
  CrossingDefinition,
  CrossingState,
  PickableTarget,
  SignalControlMode,
  SignalDefinition,
  SimulationSnapshot,
  SwitchBranch,
  SwitchDefinition,
} from '@/types/contracts';
import { CROSSINGS, SIGNALS, SWITCHES } from '@/core/WorldLayout';

export interface SignalPanelCallbacks {
  onSetSignalMode: (signalId: string, mode: SignalControlMode) => void;
  onToggleSwitch: (switchId: string, branch?: SwitchBranch) => void;
  onRequestCrossing: (crossingId: string) => void;
  onClose: () => void;
}

const SIGNAL_BY_ID = new Map<string, SignalDefinition>(SIGNALS.map((s) => [s.id, s]));
const SWITCH_BY_ID = new Map<string, SwitchDefinition>(SWITCHES.map((s) => [s.id, s]));
const CROSSING_BY_ID = new Map<string, CrossingDefinition>(CROSSINGS.map((c) => [c.id, c]));

function formatControlMode(mode: SignalControlMode): string {
  switch (mode) {
    case 'auto':
      return 'Automatic';
    case 'manual_red':
      return 'Hold Red';
    case 'manual_green':
      return 'Request Green';
    case 'route_locked':
      return 'Route Locked';
  }
}

function formatCrossingState(state: CrossingState): string {
  switch (state) {
    case 'rail_permitted':
      return 'Rail Permitted';
    case 'pedestrian_requested':
      return 'Pedestrian Queued';
    case 'train_clearing':
      return 'Train Clearing';
    case 'gates_opening':
      return 'Gates Opening';
    case 'pedestrians_crossing':
      return 'Pedestrians Crossing';
    case 'pedestrians_clearing':
      return 'Clearing Walkway';
    case 'gates_closing':
      return 'Gates Closing';
    case 'rail_restoring':
      return 'Restoring Rail';
  }
}

/**
 * Compact obsidian-brass contextual control card for selected 3D signals, switches, and crossings.
 * Keeps DOM nodes stable across animation frames to prevent layout churn or dropped clicks.
 */
export class SignalPanel {
  readonly element: HTMLElement;
  private readonly callbacks: SignalPanelCallbacks;

  private activeTarget: PickableTarget | null = null;
  private primarySignalId: string | null = null;
  private linkedSwitchId: string | null = null;
  private linkedCrossingId: string | null = null;

  // Header
  private readonly eyebrowEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly aspectBadgeEl: HTMLElement;
  private readonly aspectDotEl: HTMLElement;
  private readonly aspectTextEl: HTMLElement;
  private readonly closeBtn: HTMLButtonElement;

  // Signal info rows
  private readonly signalSectionEl: HTMLElement;
  private readonly modeValueEl: HTMLElement;
  private readonly blockValueEl: HTMLElement;
  private readonly reasonValueEl: HTMLElement;

  // Signal action buttons
  private readonly btnHoldRed: HTMLButtonElement;
  private readonly btnRequestGreen: HTMLButtonElement;
  private readonly btnLockRoute: HTMLButtonElement;
  private readonly btnAutoSignal: HTMLButtonElement;

  // Linked switch section
  private readonly switchSectionEl: HTMLElement;
  private readonly switchTitleEl: HTMLElement;
  private readonly switchStateEl: HTMLElement;
  private readonly btnThrowSwitch: HTMLButtonElement;

  // Linked crossing section
  private readonly crossingSectionEl: HTMLElement;
  private readonly crossingTitleEl: HTMLElement;
  private readonly crossingStateEl: HTMLElement;
  private readonly crossingMetaEl: HTMLElement;
  private readonly btnRequestCrossing: HTMLButtonElement;

  constructor(callbacks: SignalPanelCallbacks) {
    this.callbacks = callbacks;

    this.element = document.createElement('section');
    this.element.className = 'se-panel se-signal-panel se-hidden';
    this.element.setAttribute('data-testid', 'signal-panel');
    this.element.setAttribute('data-interactive', 'true');
    this.element.setAttribute('aria-label', 'Signal and Interlocking Control');
    this.element.setAttribute('tabindex', '-1');

    // --- Header ---
    const header = document.createElement('div');
    header.className = 'se-panel-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'se-panel-title-wrap';

    this.eyebrowEl = document.createElement('div');
    this.eyebrowEl.className = 'se-panel-eyebrow';

    this.titleEl = document.createElement('h3');
    this.titleEl.className = 'se-panel-title';

    titleWrap.append(this.eyebrowEl, this.titleEl);

    const headerRight = document.createElement('div');
    headerRight.className = 'se-panel-header-right';

    this.aspectBadgeEl = document.createElement('span');
    this.aspectBadgeEl.className = 'se-aspect-badge';
    this.aspectDotEl = document.createElement('span');
    this.aspectDotEl.className = 'se-aspect-dot';
    this.aspectTextEl = document.createElement('span');
    this.aspectBadgeEl.append(this.aspectDotEl, this.aspectTextEl);

    this.closeBtn = document.createElement('button');
    this.closeBtn.type = 'button';
    this.closeBtn.className = 'se-icon-close';
    this.closeBtn.setAttribute('data-testid', 'btn-close-panel');
    this.closeBtn.setAttribute('aria-label', 'Close signal panel');
    this.closeBtn.textContent = '×';
    this.closeBtn.addEventListener('click', () => this.callbacks.onClose());

    headerRight.append(this.aspectBadgeEl, this.closeBtn);
    header.append(titleWrap, headerRight);

    // --- Signal Details & Controls ---
    this.signalSectionEl = document.createElement('div');
    this.signalSectionEl.className = 'se-panel-section';

    const metaGrid = document.createElement('div');
    metaGrid.className = 'se-meta-grid';

    const modeRow = this.createMetaRow('Mode');
    this.modeValueEl = modeRow.value;

    const blockRow = this.createMetaRow('Protected Block');
    this.blockValueEl = blockRow.value;

    const reasonRow = this.createMetaRow('Interlocking');
    reasonRow.row.classList.add('se-meta-row-wide');
    this.reasonValueEl = reasonRow.value;

    metaGrid.append(modeRow.row, blockRow.row, reasonRow.row);

    const actions = document.createElement('div');
    actions.className = 'se-btn-grid';

    this.btnHoldRed = this.createActionButton('Hold Red', 'btn-hold-red', 'se-btn-danger');
    this.btnHoldRed.addEventListener('click', () => {
      if (this.primarySignalId) {
        this.callbacks.onSetSignalMode(this.primarySignalId, 'manual_red');
      }
    });

    this.btnRequestGreen = this.createActionButton(
      'Request Green',
      'btn-request-green',
      'se-btn-success'
    );
    this.btnRequestGreen.addEventListener('click', () => {
      if (this.primarySignalId) {
        this.callbacks.onSetSignalMode(this.primarySignalId, 'manual_green');
      }
    });

    this.btnLockRoute = this.createActionButton('Lock Route', 'btn-lock-route', 'se-btn-amber');
    this.btnLockRoute.addEventListener('click', () => {
      if (this.primarySignalId) {
        this.callbacks.onSetSignalMode(this.primarySignalId, 'route_locked');
      }
    });

    this.btnAutoSignal = this.createActionButton('Restore Auto', 'btn-auto-signal', 'se-btn-ghost');
    this.btnAutoSignal.addEventListener('click', () => {
      if (this.primarySignalId) {
        this.callbacks.onSetSignalMode(this.primarySignalId, 'auto');
      }
    });

    actions.append(
      this.btnHoldRed,
      this.btnRequestGreen,
      this.btnLockRoute,
      this.btnAutoSignal
    );

    this.signalSectionEl.append(metaGrid, actions);

    // --- Linked Switch Section ---
    this.switchSectionEl = document.createElement('div');
    this.switchSectionEl.className = 'se-panel-section se-panel-divider se-hidden';

    const swHeader = document.createElement('div');
    swHeader.className = 'se-subsection-row';
    this.switchTitleEl = document.createElement('span');
    this.switchTitleEl.className = 'se-subsection-label';
    this.switchStateEl = document.createElement('span');
    this.switchStateEl.className = 'se-pill-inline';
    swHeader.append(this.switchTitleEl, this.switchStateEl);

    this.btnThrowSwitch = this.createActionButton(
      'Throw Switch',
      'btn-throw-switch',
      'se-btn-brass se-btn-full'
    );
    this.btnThrowSwitch.addEventListener('click', () => {
      if (this.linkedSwitchId) {
        this.callbacks.onToggleSwitch(this.linkedSwitchId);
      }
    });

    this.switchSectionEl.append(swHeader, this.btnThrowSwitch);

    // --- Linked Crossing Section ---
    this.crossingSectionEl = document.createElement('div');
    this.crossingSectionEl.className = 'se-panel-section se-panel-divider se-hidden';

    const crHeader = document.createElement('div');
    crHeader.className = 'se-subsection-row';
    this.crossingTitleEl = document.createElement('span');
    this.crossingTitleEl.className = 'se-subsection-label';
    this.crossingStateEl = document.createElement('span');
    this.crossingStateEl.className = 'se-pill-inline';
    crHeader.append(this.crossingTitleEl, this.crossingStateEl);

    this.crossingMetaEl = document.createElement('div');
    this.crossingMetaEl.className = 'se-subsection-meta';

    this.btnRequestCrossing = this.createActionButton(
      'Request Crossing',
      'btn-request-crossing',
      'se-btn-brass se-btn-full'
    );
    this.btnRequestCrossing.addEventListener('click', () => {
      if (this.linkedCrossingId) {
        this.callbacks.onRequestCrossing(this.linkedCrossingId);
      }
    });

    this.crossingSectionEl.append(crHeader, this.crossingMetaEl, this.btnRequestCrossing);

    this.element.append(header, this.signalSectionEl, this.switchSectionEl, this.crossingSectionEl);
  }

  setTarget(target: PickableTarget | null): void {
    if (
      !target ||
      (target.type !== 'signal' && target.type !== 'switch' && target.type !== 'crossing')
    ) {
      this.activeTarget = null;
      this.primarySignalId = null;
      this.linkedSwitchId = null;
      this.linkedCrossingId = null;
      this.element.classList.add('se-hidden');
      return;
    }

    this.activeTarget = target;
    this.primarySignalId = null;
    this.linkedSwitchId = null;
    this.linkedCrossingId = null;

    if (target.type === 'signal') {
      const def = SIGNAL_BY_ID.get(target.id);
      this.primarySignalId = target.id;
      this.linkedSwitchId = def?.switchId ?? null;
      this.linkedCrossingId = def?.crossingId ?? null;
      this.eyebrowEl.textContent = `SIGNAL · ${target.id}`;
      this.titleEl.textContent = def?.label ?? target.label;
    } else if (target.type === 'switch') {
      const def = SWITCH_BY_ID.get(target.id);
      this.linkedSwitchId = target.id;
      const linkedSig = SIGNALS.find((s) => s.switchId === target.id);
      this.primarySignalId = linkedSig?.id ?? null;
      this.eyebrowEl.textContent = `TURNOUT · ${target.id}`;
      this.titleEl.textContent = def?.label ?? target.label;
    } else if (target.type === 'crossing') {
      const def = CROSSING_BY_ID.get(target.id);
      this.linkedCrossingId = target.id;
      this.primarySignalId = def?.signalIds[0] ?? null;
      this.eyebrowEl.textContent = `CROSSING · ${target.id}`;
      this.titleEl.textContent = def?.label ?? target.label;
    }

    this.signalSectionEl.classList.toggle('se-hidden', !this.primarySignalId);
    this.switchSectionEl.classList.toggle('se-hidden', !this.linkedSwitchId);
    this.crossingSectionEl.classList.toggle('se-hidden', !this.linkedCrossingId);
    this.aspectBadgeEl.classList.toggle('se-hidden', !this.primarySignalId);

    this.element.classList.remove('se-hidden');
  }

  update(snapshot: SimulationSnapshot | null): void {
    if (!this.activeTarget || !snapshot) return;

    // 1. Signal state
    if (this.primarySignalId) {
      const sig = snapshot.signals[this.primarySignalId];
      if (sig) {
        this.aspectBadgeEl.dataset.aspect = sig.aspect;
        this.aspectTextEl.textContent = sig.aspect.toUpperCase();
        this.modeValueEl.textContent = formatControlMode(sig.controlMode);

        const block = snapshot.blocks[sig.protectedBlockId];
        if (block?.occupiedByTrainId) {
          this.blockValueEl.textContent = `${sig.protectedBlockId} · ${block.occupiedByTrainId}`;
          this.blockValueEl.dataset.state = 'occupied';
        } else if (block?.reservedByTrainId) {
          this.blockValueEl.textContent = `${sig.protectedBlockId} · Reserved`;
          this.blockValueEl.dataset.state = 'reserved';
        } else {
          this.blockValueEl.textContent = `${sig.protectedBlockId} · Clear`;
          this.blockValueEl.dataset.state = 'clear';
        }

        this.reasonValueEl.textContent = sig.reason;

        this.btnHoldRed.classList.toggle('se-active', sig.controlMode === 'manual_red');
        this.btnRequestGreen.classList.toggle('se-active', sig.controlMode === 'manual_green');
        this.btnLockRoute.classList.toggle('se-active', sig.controlMode === 'route_locked');
        this.btnAutoSignal.classList.toggle('se-active', sig.controlMode === 'auto');
      }
    }

    // 2. Linked switch state
    if (this.linkedSwitchId) {
      const swDef = SWITCH_BY_ID.get(this.linkedSwitchId);
      const sw = snapshot.switches[this.linkedSwitchId];
      this.switchTitleEl.textContent = swDef
        ? `${swDef.id} · ${swDef.label}`
        : `Switch ${this.linkedSwitchId}`;
      if (sw) {
        const branchLabel = sw.branch === 'main' ? 'MAIN' : 'DIVERGE';
        this.switchStateEl.textContent = sw.locked
          ? `${branchLabel} · LOCKED`
          : branchLabel;
        this.switchStateEl.dataset.state = sw.locked ? 'warning' : 'ok';
        this.btnThrowSwitch.disabled = sw.locked;
        this.btnThrowSwitch.textContent = sw.locked
          ? `Locked by ${sw.lockedByTrainId ?? 'Train'}`
          : `Throw Switch → ${sw.branch === 'main' ? 'Diverge' : 'Main'}`;
      }
    }

    // 3. Linked crossing state
    if (this.linkedCrossingId) {
      const crDef = CROSSING_BY_ID.get(this.linkedCrossingId);
      const cr = snapshot.crossings[this.linkedCrossingId];
      this.crossingTitleEl.textContent = crDef
        ? `${crDef.id} · ${crDef.label}`
        : `Crossing ${this.linkedCrossingId}`;
      if (cr) {
        this.crossingStateEl.textContent = formatCrossingState(cr.state);
        this.crossingStateEl.dataset.state =
          cr.state === 'rail_permitted' ? 'ok' : 'warning';

        const gatePct = Math.round(cr.gateOpenRatio * 100);
        const approachText = cr.approachingTrainId
          ? ` · Train ${cr.approachingTrainId} approaching`
          : '';
        this.crossingMetaEl.textContent = `Gates ${gatePct}% open · ${cr.waitingPedestrians} waiting · ${cr.crossingPedestrians} crossing${approachText}`;

        const busy = cr.state !== 'rail_permitted';
        this.btnRequestCrossing.textContent = busy
          ? `Crossing Active (${formatCrossingState(cr.state)})`
          : 'Request Pedestrian Crossing';
      }
    }
  }

  isOpen(): boolean {
    return !this.element.classList.contains('se-hidden');
  }

  focusPanel(): void {
    if (!this.isOpen()) return;
    this.element.focus();
  }

  dispose(): void {
    this.element.remove();
  }

  private createMetaRow(label: string): { row: HTMLElement; value: HTMLElement } {
    const row = document.createElement('div');
    row.className = 'se-meta-row';
    const key = document.createElement('span');
    key.className = 'se-meta-key';
    key.textContent = label;
    const value = document.createElement('span');
    value.className = 'se-meta-val';
    value.textContent = '—';
    row.append(key, value);
    return { row, value };
  }

  private createActionButton(
    label: string,
    testId: string,
    extraClass: string
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `se-btn ${extraClass}`;
    btn.setAttribute('data-testid', testId);
    btn.textContent = label;
    return btn;
  }
}
