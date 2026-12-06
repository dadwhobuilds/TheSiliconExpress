/** @vitest-environment happy-dom */

import { afterEach, describe, expect, it } from 'vitest';
import { SIGNALS } from '@/core/WorldLayout';
import type { PickableTarget, SignalAspect, SimulationSnapshot } from '@/types/contracts';
import { ControlPanel } from '@/ui/ControlPanel';
import {
  RailwayMap,
  formatSignalDotLabel,
} from '@/ui/RailwayMap';

function tabbables(root: ParentNode): Element[] {
  return Array.from(
    root.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
  ).filter((el) => !el.closest('.se-hidden'));
}

function stubSnapshot(aspects: Record<string, SignalAspect>): SimulationSnapshot {
  const signals = Object.fromEntries(
    SIGNALS.map((sig) => [
      sig.id,
      {
        id: sig.id,
        aspect: aspects[sig.id] ?? 'green',
        controlMode: 'auto' as const,
        protectedBlockId: 'BLK_TEST',
        reason: 'Clear',
      },
    ])
  );
  return {
    simTime: 0,
    timeScale: 1,
    paused: false,
    scenario: 'normal',
    trains: [],
    signals,
    switches: {},
    crossings: {},
    blocks: {},
    activeAlerts: [],
  };
}

describe('formatSignalDotLabel', () => {
  it('includes the live aspect when one is available', () => {
    expect(formatSignalDotLabel('Copper Junction Entry Signal')).toBe(
      'Copper Junction Entry Signal'
    );
    expect(formatSignalDotLabel('Copper Junction Entry Signal', 'red')).toBe(
      'Copper Junction Entry Signal, red'
    );
  });
});

describe('Railway map signal keyboard access', () => {
  const maps: RailwayMap[] = [];
  const panels: ControlPanel[] = [];

  afterEach(() => {
    for (const map of maps) map.dispose();
    maps.length = 0;
    for (const panel of panels) panel.dispose();
    panels.length = 0;
    document.body.innerHTML = '';
  });

  it('makes each signal dot a focusable button after Close railway map', () => {
    const selected: PickableTarget[] = [];
    const map = new RailwayMap({
      onSelectEntity: (target) => selected.push(target),
      onClose: () => undefined,
    });
    maps.push(map);
    document.body.append(map.element);
    map.setVisible(true);

    const closeBtn = map.element.querySelector('[data-testid="btn-close-map"]');
    const buttons = map.listSignalButtons();
    expect(buttons).toHaveLength(SIGNALS.length);
    expect(buttons.every((btn) => btn.getAttribute('role') === 'button')).toBe(true);
    expect(buttons.every((btn) => btn.getAttribute('tabindex') === '0')).toBe(true);

    const order = tabbables(map.element);
    expect(order[0]).toBe(closeBtn);
    expect(order.slice(1)).toEqual(buttons);

    const copper = map.getSignalButton('SIG_SW1_ENTRY');
    expect(copper?.getAttribute('aria-label')).toBe('Copper Junction Entry Signal');
    expect(order[1]).toBe(copper);
  });

  it('updates aria-labels from the live signal aspect', () => {
    const map = new RailwayMap({
      onSelectEntity: () => undefined,
      onClose: () => undefined,
    });
    maps.push(map);
    document.body.append(map.element);
    map.setVisible(true);
    map.update(stubSnapshot({ SIG_SW1_ENTRY: 'red' }), 'SIG_SW1_ENTRY');

    expect(map.getSignalButton('SIG_SW1_ENTRY')?.getAttribute('aria-label')).toBe(
      'Copper Junction Entry Signal, red'
    );
  });

  it('opens the same signal with click, Enter, and Space', () => {
    const selected: PickableTarget[] = [];
    const map = new RailwayMap({
      onSelectEntity: (target) => selected.push(target),
      onClose: () => undefined,
    });
    maps.push(map);
    document.body.append(map.element);
    map.setVisible(true);

    const copper = map.getSignalButton('SIG_SW1_ENTRY');
    expect(copper).toBeTruthy();

    copper!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    copper!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    copper!.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    );

    expect(selected).toHaveLength(3);
    expect(selected.every((t) => t.type === 'signal' && t.id === 'SIG_SW1_ENTRY')).toBe(
      true
    );
    expect(selected[0]?.label).toBe('Copper Junction Entry Signal');
  });

  it('places map signal dots between Close railway map and Pause in the HUD tab order', () => {
    const ui = new ControlPanel();
    panels.push(ui);
    const host = document.createElement('div');
    document.body.append(host);
    ui.init(host);
    ui.toggleMap(true);

    const root = host.querySelector('.se-ui-shell');
    expect(root).toBeTruthy();
    const order = tabbables(root!);
    const closeIdx = order.findIndex((el) => el.getAttribute('data-testid') === 'btn-close-map');
    const pauseIdx = order.findIndex((el) => el.getAttribute('data-testid') === 'btn-pause');
    const firstSignal = order.findIndex((el) => el.getAttribute('data-testid') === 'map-signal-SIG_SW1_ENTRY');
    const signalCount = order.filter((el) =>
      (el.getAttribute('data-testid') ?? '').startsWith('map-signal-')
    ).length;

    expect(closeIdx).toBeGreaterThanOrEqual(0);
    expect(firstSignal).toBe(closeIdx + 1);
    expect(signalCount).toBe(SIGNALS.length);
    expect(pauseIdx).toBe(firstSignal + SIGNALS.length);
  });

  it('moves focus into the signal panel on Enter and back to the dot on dismiss', () => {
    const ui = new ControlPanel();
    panels.push(ui);
    const host = document.createElement('div');
    document.body.append(host);
    ui.init(host);
    ui.toggleMap(true);
    ui.update(stubSnapshot({ SIG_SW1_ENTRY: 'amber' }), {
      fps: 60,
      frameTimeMs: 16,
      drawCalls: 0,
      triangles: 0,
      geometries: 0,
      textures: 0,
      activeTrains: 0,
      activePedestrians: 0,
    }, {
      scenario: 'normal',
      quality: 'medium',
      cameraPreset: 'overview',
      followedTrainId: null,
      directorMode: false,
      paused: false,
      timeScale: 1,
      audio: {
        muted: true,
        masterVolume: 0.65,
        ambientVolume: 0.55,
        trainVolume: 0.75,
        uiVolume: 0.5,
      },
      glassVisible: true,
    });

    const copper = host.querySelector('[data-testid="map-signal-SIG_SW1_ENTRY"]');
    expect(copper).toBeTruthy();
    (copper as SVGElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    );

    const panel = host.querySelector('[data-testid="signal-panel"]');
    expect(panel).toBeTruthy();
    expect(panel!.classList.contains('se-hidden')).toBe(false);
    expect(document.activeElement).toBe(panel);

    expect(ui.dismissContextualPanel()).toBe(true);
    expect(panel!.classList.contains('se-hidden')).toBe(true);
    expect(document.activeElement).toBe(copper);
  });
});
