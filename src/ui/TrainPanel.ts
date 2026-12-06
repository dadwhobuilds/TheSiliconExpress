import type {
  PickableTarget,
  SimulationSnapshot,
  StationDefinition,
  TrainBehavioralState,
  TrainServiceType,
} from '@/types/contracts';
import { STATIONS } from '@/core/WorldLayout';

export interface TrainPanelCallbacks {
  onFollowTrain: (trainId: string, mode: 'follow_train' | 'driver') => void;
  onToggleTrainHold: (trainId: string) => void;
  onPlayHorn?: (trainId: string) => void;
  onClose: () => void;
}

const STATION_BY_ID = new Map<string, StationDefinition>(STATIONS.map((s) => [s.id, s]));

function formatBehavioralState(state: TrainBehavioralState): string {
  switch (state) {
    case 'cruising':
      return 'Cruising';
    case 'approaching_station':
      return 'Approaching Station';
    case 'docking':
      return 'Docking';
    case 'boarding':
      return 'Boarding Passengers';
    case 'departing':
      return 'Departing';
    case 'approaching_signal':
      return 'Approaching Signal';
    case 'waiting_signal':
      return 'Held at Signal';
    case 'approaching_crossing':
      return 'Approaching Crossing';
    case 'waiting_crossing':
      return 'Held for Crossing';
    case 'accelerating':
      return 'Accelerating';
    case 'maintenance_idle':
      return 'Maintenance Idle';
    case 'emergency_stop':
      return 'Emergency Stop';
  }
}

function formatServiceType(service: TrainServiceType): string {
  switch (service) {
    case 'express':
      return 'EXPRESS';
    case 'local':
      return 'LOCAL';
    case 'freight_maintenance':
      return 'MAINT';
  }
}

/**
 * Compact obsidian-brass telemetry and dispatch card for a selected train.
 */
export class TrainPanel {
  readonly element: HTMLElement;
  private readonly callbacks: TrainPanelCallbacks;
  private activeTrainId: string | null = null;

  private readonly eyebrowEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly serviceBadgeEl: HTMLElement;
  private readonly stateValEl: HTMLElement;
  private readonly speedValEl: HTMLElement;
  private readonly speedFillEl: HTMLElement;
  private readonly passengersValEl: HTMLElement;
  private readonly nextStationValEl: HTMLElement;
  private readonly blockValEl: HTMLElement;
  private readonly reasonRowEl: HTMLElement;
  private readonly reasonValEl: HTMLElement;

  private readonly btnFollow: HTMLButtonElement;
  private readonly btnDriver: HTMLButtonElement;
  private readonly btnHold: HTMLButtonElement;
  private readonly btnHorn: HTMLButtonElement;

  constructor(callbacks: TrainPanelCallbacks) {
    this.callbacks = callbacks;

    this.element = document.createElement('section');
    this.element.className = 'se-panel se-train-panel se-hidden';
    this.element.setAttribute('data-testid', 'train-panel');
    this.element.setAttribute('data-interactive', 'true');
    this.element.setAttribute('aria-label', 'Train Telemetry and Control');

    // Header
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

    this.serviceBadgeEl = document.createElement('span');
    this.serviceBadgeEl.className = 'se-pill-inline';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'se-icon-close';
    closeBtn.setAttribute('data-testid', 'btn-close-train-panel');
    closeBtn.setAttribute('aria-label', 'Close train panel');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => this.callbacks.onClose());

    headerRight.append(this.serviceBadgeEl, closeBtn);
    header.append(titleWrap, headerRight);

    // Body telemetry
    const body = document.createElement('div');
    body.className = 'se-panel-section';

    const speedWrap = document.createElement('div');
    speedWrap.className = 'se-speed-meter';
    const speedTop = document.createElement('div');
    speedTop.className = 'se-subsection-row';
    const speedLabel = document.createElement('span');
    speedLabel.className = 'se-meta-key';
    speedLabel.textContent = 'Velocity';
    this.speedValEl = document.createElement('span');
    this.speedValEl.className = 'se-tabular-val';
    speedTop.append(speedLabel, this.speedValEl);

    const speedTrack = document.createElement('div');
    speedTrack.className = 'se-progress-track';
    this.speedFillEl = document.createElement('div');
    this.speedFillEl.className = 'se-progress-fill';
    speedTrack.append(this.speedFillEl);
    speedWrap.append(speedTop, speedTrack);

    const metaGrid = document.createElement('div');
    metaGrid.className = 'se-meta-grid';

    const stateRow = this.createMetaRow('Status');
    this.stateValEl = stateRow.value;

    const paxRow = this.createMetaRow('Passengers');
    this.passengersValEl = paxRow.value;

    const nextRow = this.createMetaRow('Next Station');
    this.nextStationValEl = nextRow.value;

    const blockRow = this.createMetaRow('Current Block');
    this.blockValEl = blockRow.value;

    const reasonRow = this.createMetaRow('Notice');
    reasonRow.row.classList.add('se-meta-row-wide', 'se-hidden');
    this.reasonRowEl = reasonRow.row;
    this.reasonValEl = reasonRow.value;

    metaGrid.append(
      stateRow.row,
      paxRow.row,
      nextRow.row,
      blockRow.row,
      reasonRow.row
    );

    const actions = document.createElement('div');
    actions.className = 'se-btn-grid';

    this.btnFollow = this.createButton('Follow Camera', 'btn-follow-train', 'se-btn-brass');
    this.btnFollow.addEventListener('click', () => {
      if (this.activeTrainId) {
        this.callbacks.onFollowTrain(this.activeTrainId, 'follow_train');
      }
    });

    this.btnDriver = this.createButton('Driver Cab', 'btn-driver-cab', 'se-btn-brass');
    this.btnDriver.addEventListener('click', () => {
      if (this.activeTrainId) {
        this.callbacks.onFollowTrain(this.activeTrainId, 'driver');
      }
    });

    this.btnHold = this.createButton('Hold / Release', 'btn-hold-train', 'se-btn-amber');
    this.btnHold.addEventListener('click', () => {
      if (this.activeTrainId) {
        this.callbacks.onToggleTrainHold(this.activeTrainId);
      }
    });

    this.btnHorn = this.createButton('Sound Horn', 'btn-train-horn', 'se-btn-ghost');
    this.btnHorn.addEventListener('click', () => {
      if (this.activeTrainId) {
        this.callbacks.onPlayHorn?.(this.activeTrainId);
      }
    });

    actions.append(this.btnFollow, this.btnDriver, this.btnHold, this.btnHorn);
    body.append(speedWrap, metaGrid, actions);
    this.element.append(header, body);
  }

  setTarget(target: PickableTarget | null): void {
    if (!target || target.type !== 'train') {
      this.activeTrainId = null;
      this.element.classList.add('se-hidden');
      return;
    }

    this.activeTrainId = target.id;
    this.eyebrowEl.textContent = `CONSIST · ${target.id}`;
    this.titleEl.textContent = target.label;
    this.element.classList.remove('se-hidden');
  }

  update(
    snapshot: SimulationSnapshot | null,
    followedTrainId: string | null,
    cameraPreset: string
  ): void {
    if (!this.activeTrainId || !snapshot) return;
    const train = snapshot.trains.find((t) => t.id === this.activeTrainId);
    if (!train) return;

    this.titleEl.textContent = train.name;
    this.serviceBadgeEl.textContent = formatServiceType(train.serviceType);
    this.stateValEl.textContent = formatBehavioralState(train.state);

    // Display realistic miniature scale speed (1 u/s ≈ 22 scale km/h)
    const scaleKmh = Math.round(train.speed * 22);
    this.speedValEl.textContent = `${scaleKmh} km/h (${train.speed.toFixed(2)} u/s)`;
    const pct = train.maxSpeed > 0 ? Math.min(100, (train.speed / train.maxSpeed) * 100) : 0;
    this.speedFillEl.style.width = `${pct.toFixed(1)}%`;

    this.passengersValEl.textContent = `${train.passengerLoad} / ${train.passengerCapacity}`;

    const nextStation = train.nextStationId ? STATION_BY_ID.get(train.nextStationId) : null;
    this.nextStationValEl.textContent = nextStation
      ? `${nextStation.shortCode} · ${nextStation.name}`
      : 'Loop Service';

    this.blockValEl.textContent = train.currentBlockId;

    if (train.blockingReason) {
      this.reasonRowEl.classList.remove('se-hidden');
      this.reasonValEl.textContent = train.blockingReason;
    } else if (train.state === 'boarding' && train.dwellRemaining > 0) {
      this.reasonRowEl.classList.remove('se-hidden');
      this.reasonValEl.textContent = `Departing in ${train.dwellRemaining.toFixed(1)}s`;
    } else {
      this.reasonRowEl.classList.add('se-hidden');
    }

    const isFollowed = followedTrainId === train.id;
    this.btnFollow.classList.toggle('se-active', isFollowed && cameraPreset === 'follow_train');
    this.btnDriver.classList.toggle('se-active', isFollowed && cameraPreset === 'driver');

    const isHeld =
      train.state === 'emergency_stop' ||
      (train.blockingReason?.toLowerCase().includes('manual') ?? false);
    this.btnHold.textContent = isHeld ? 'Release Hold' : 'Hold Train';
    this.btnHold.classList.toggle('se-active', isHeld);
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

  private createButton(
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
