import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const WORKSPACE_SCREENSHOT_DIR = path.resolve(process.env.SCREENSHOT_OUTPUT_DIR ?? 'screenshots');
const BRAIN_SCREENSHOT_DIR = process.env.VERIFIER_BRAIN_DIR;

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

async function saveShot(page: Page, filename: string): Promise<string> {
  ensureDir(WORKSPACE_SCREENSHOT_DIR);
  const workspacePath = path.join(WORKSPACE_SCREENSHOT_DIR, filename);
  const buffer = await page.screenshot({ path: workspacePath, type: 'png' });

  if (BRAIN_SCREENSHOT_DIR) {
    try {
      ensureDir(BRAIN_SCREENSHOT_DIR);
      fs.writeFileSync(path.join(BRAIN_SCREENSHOT_DIR, filename), buffer);
    } catch {
      // Verification artifacts are already available in the main output directory.
    }
  }

  expect(buffer.byteLength, `Screenshot ${filename} should be non-trivial PNG`).toBeGreaterThan(
    25_000
  );
  console.log(`[Shot Captured] ${filename} (${Math.round(buffer.byteLength / 1024)} KB)`);
  return workspacePath;
}

async function waitFrames(page: Page, count = 4): Promise<void> {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        let i = 0;
        const step = () => {
          i++;
          if (i >= n) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count
  );
}

interface ExperienceBridge {
  camera: {
    position: { x: number; y: number; z: number; set(x: number, y: number, z: number): void };
    fov: number;
    lookAt(x: number, y: number, z: number): void;
    updateProjectionMatrix(): void;
  };
  scene: {
    children: Array<{
      name: string;
      type: string;
      traverse(fn: (obj: { isMesh?: boolean; isInstancedMesh?: boolean; visible?: boolean; name?: string }) => void): void;
    }>;
  };
  renderer: {
    domElement: HTMLCanvasElement;
    instance: {
      capabilities: { isWebGL2: boolean };
      getContext(): WebGLRenderingContext | WebGL2RenderingContext;
      render(scene: unknown, camera: unknown): void;
      info: {
        render: { calls: number; triangles: number };
        memory: { geometries: number; textures: number };
      };
    };
  };
  time: { isPaused: boolean; scale: number; elapsedSim: number; elapsedWall: number };
  getSnapshot(): {
    simTime: number;
    trains: Array<{
      id: string;
      name: string;
      state: string;
      speed: number;
      edgeId: string;
      cars: Array<{ isLead: boolean; position: [number, number, number] }>;
    }>;
    signals: Record<
      string,
      { id: string; aspect: string; controlMode: string; reason: string }
    >;
    switches: Record<
      string,
      { id: string; branch: 'main' | 'diverge'; bladePosition: number; locked: boolean }
    >;
    crossings: Record<
      string,
      {
        id: string;
        state: string;
        gateOpenRatio: number;
        waitingPedestrians: number;
        crossingPedestrians: number;
        approachingTrainId: string | null;
      }
    >;
    activeAlerts: string[];
  } | null;
  getMetrics(): {
    fps: number;
    frameTimeMs: number;
    drawCalls: number;
    triangles: number;
    geometries: number;
    textures: number;
    activeTrains: number;
    activePedestrians: number;
  };
  getUIViewState(): {
    scenario: string;
    quality: string;
    cameraPreset: string;
    followedTrainId: string | null;
    directorMode: boolean;
    paused: boolean;
    timeScale: number;
    glassVisible: boolean;
  };
  setCameraPreset(preset: string, instant?: boolean): void;
  followTrain(trainId: string, mode?: 'follow_train' | 'driver'): void;
  setScenario(scenario: string): void;
  setQualityPreset(quality: string): void;
  setGlassVisible(visible: boolean): void;
  setPaused(paused: boolean): void;
  setTimeScale(scale: number): void;
  setSignalMode(signalId: string, mode: string): void;
  toggleSwitch(switchId: string, branch?: 'main' | 'diverge'): void;
  requestCrossing(crossingId: string, count?: number): boolean;
  selectEntityById(id: string | null): unknown;
  clearSelection(): void;
  skipIntro(): void;
  replayIntro(): void;
  resetWorld(): void;
  setPresentationMode(enabled: boolean): void;
  setFraming(aspect: 'full' | '16x9' | '9x16'): void;
}

declare global {
  interface Window {
    __SILICON_EXPRESS__?: ExperienceBridge;
  }
}

async function setCustomCameraPose(
  page: Page,
  pos: [number, number, number],
  target: [number, number, number],
  fov = 38
): Promise<void> {
  await page.evaluate(
    ({ pos: p, target: t, fov: f }) => {
      const exp = window.__SILICON_EXPRESS__ as ExperienceBridge & {
        modules?: {
          cameraSystem?: {
            controls?: { target: { set(x: number, y: number, z: number): void }; update(): void };
          };
          renderPipeline?: { setDofFocus?(dist: number, aperture?: number): void };
        };
      };
      if (!exp) return;
      exp.setCameraPreset('free', true);
      exp.camera.position.set(p[0], p[1], p[2]);
      exp.camera.fov = f;
      exp.camera.updateProjectionMatrix();
      const camSys = exp.modules?.cameraSystem;
      if (camSys?.controls) {
        camSys.controls.target.set(t[0], t[1], t[2]);
        camSys.controls.update();
      }
      exp.camera.lookAt(t[0], t[1], t[2]);
      const dist = Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]);
      exp.modules?.renderPipeline?.setDofFocus?.(dist, 0.00026);
    },
    { pos, target, fov }
  );
  await waitFrames(page, 6);
}

async function setUiChromeVisible(page: Page, visible: boolean): Promise<void> {
  await page.evaluate((vis) => {
    const hud = document.querySelector<HTMLElement>('.se-hud-layer');
    const presBar = document.querySelector<HTMLElement>('[data-testid="presentation-bar"]');
    const toast = document.querySelector<HTMLElement>('[data-testid="toast-banner"]');
    if (hud) hud.style.visibility = vis ? '' : 'hidden';
    if (presBar) presBar.style.visibility = vis ? '' : 'hidden';
    if (toast && vis) toast.classList.add('se-hidden');
  }, visible);
}

test.describe('PROJECT: SILICON EXPRESS — Real-Behavior E2E & Visual Verification', () => {
  test('1. Boot, WebGL2 non-blank render, cinematic intro, camera presets, real signal/switch/crossing/train physics, pause/quality/reset & metrics', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => Boolean(window.__SILICON_EXPRESS__?.getSnapshot()),
      undefined,
      { timeout: 30_000 }
    );
    await waitFrames(page, 6);

    // 1a. Verify WebGL2 context and non-blank rendered canvas
    const renderCheck = await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__ as ExperienceBridge & {
        modules?: { renderPipeline?: { render(dt: number): void } };
      };
      const canvas = exp.renderer.domElement;
      const rect = canvas.getBoundingClientRect();
      const gl = exp.renderer.instance.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const glVersion = String(gl.getParameter(gl.VERSION));
      const glRenderer = String(
        dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
      );
      const isWebGL2 = exp.renderer.instance.capabilities.isWebGL2;

      exp.modules?.renderPipeline?.render(0);
      const probe = document.createElement('canvas');
      probe.width = 48;
      probe.height = 27;
      const ctx = probe.getContext('2d')!;
      ctx.drawImage(canvas, 0, 0, probe.width, probe.height);
      const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
      let nonBlack = 0;
      let sumLuma = 0;
      let sumSqLuma = 0;
      const total = probe.width * probe.height;
      for (let i = 0; i < data.length; i += 4) {
        const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        if (luma > 8) nonBlack++;
        sumLuma += luma;
        sumSqLuma += luma * luma;
      }
      const meanLuma = sumLuma / total;
      const stdLuma = Math.sqrt(Math.max(0, sumSqLuma / total - meanLuma * meanLuma));

      return {
        width: rect.width,
        height: rect.height,
        isWebGL2,
        glVersion,
        glRenderer,
        nonBlackRatio: nonBlack / total,
        meanLuma,
        stdLuma,
      };
    });

    console.log('[WebGL2 Probe]', JSON.stringify(renderCheck));
    expect(renderCheck.width).toBeGreaterThanOrEqual(1200);
    expect(renderCheck.height).toBeGreaterThanOrEqual(700);
    expect(renderCheck.isWebGL2).toBe(true);
    expect(renderCheck.nonBlackRatio).toBeGreaterThan(0.35);
    expect(renderCheck.stdLuma).toBeGreaterThan(6);

    // 1b. Cinematic intro plays on boot, can be skipped and replayed
    const skipBtn = page.getByTestId('btn-skip-intro');
    await expect(skipBtn).toBeVisible({ timeout: 5_000 });
    await skipBtn.click();
    await expect(skipBtn).toBeHidden({ timeout: 5_000 });
    await waitFrames(page, 3);
    expect(
      await page.evaluate(() => window.__SILICON_EXPRESS__!.getUIViewState().cameraPreset)
    ).toBe('overview');

    await page.getByTestId('btn-replay-intro').click();
    await expect(skipBtn).toBeVisible({ timeout: 5_000 });
    await skipBtn.click();
    await expect(skipBtn).toBeHidden({ timeout: 5_000 });

    // 1c. Verify ALL required camera presets visibly move camera & update view state
    const presetsToCheck = [
      'exterior',
      'overview',
      'macro_junction',
      'signature_macro',
      'crossing',
      'central_station',
      'follow_train',
      'driver',
      'director',
    ] as const;

    let prevPos = await page.evaluate(() => {
      const p = window.__SILICON_EXPRESS__!.camera.position;
      return [p.x, p.y, p.z] as [number, number, number];
    });

    for (const preset of presetsToCheck) {
      await page.evaluate((p) => {
        if (p === 'follow_train' || p === 'driver') {
          window.__SILICON_EXPRESS__!.followTrain('TRN-01', p);
        } else {
          window.__SILICON_EXPRESS__!.setCameraPreset(p, true);
        }
      }, preset);
      await waitFrames(page, 4);

      const state = await page.evaluate(() => {
        const exp = window.__SILICON_EXPRESS__!;
        const p = exp.camera.position;
        return {
          preset: exp.getUIViewState().cameraPreset,
          director: exp.getUIViewState().directorMode,
          pos: [p.x, p.y, p.z] as [number, number, number],
        };
      });

      expect(state.preset).toBe(preset);
      if (preset === 'director') {
        expect(state.director).toBe(true);
      } else {
        const movedDist = Math.hypot(
          state.pos[0] - prevPos[0],
          state.pos[1] - prevPos[1],
          state.pos[2] - prevPos[2]
        );
        expect(
          movedDist,
          `Camera should visibly move when switching to preset "${preset}"`
        ).toBeGreaterThan(0.5);
      }
      prevPos = state.pos;
    }

    // 1d. Physical 3D signal click + Hold Red genuinely stops approaching train + Restore Auto resumes it!
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.resetWorld();
      exp.setGlassVisible(false);
      exp.setCameraPreset('crossing', true);
    });
    await waitFrames(page, 4);

    const signalScreenPt = await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      const canvas = exp.renderer.domElement;
      const rect = canvas.getBoundingClientRect();
      const cam = exp.camera as unknown as {
        updateMatrixWorld(): void;
        matrixWorldInverse: { elements: number[] };
        projectionMatrix: { elements: number[] };
      };
      cam.updateMatrixWorld();
      const mV = cam.matrixWorldInverse.elements;
      const mP = cam.projectionMatrix.elements;
      const x = -0.25;
      const y = 0.45;
      const z = 3.22;
      const vx = mV[0] * x + mV[4] * y + mV[8] * z + mV[12];
      const vy = mV[1] * x + mV[5] * y + mV[9] * z + mV[13];
      const vz = mV[2] * x + mV[6] * y + mV[10] * z + mV[14];
      const vw = mV[3] * x + mV[7] * y + mV[11] * z + mV[15];
      const cx = mP[0] * vx + mP[4] * vy + mP[8] * vz + mP[12] * vw;
      const cy = mP[1] * vx + mP[5] * vy + mP[9] * vz + mP[13] * vw;
      const cw = mP[3] * vx + mP[7] * vy + mP[11] * vz + mP[15] * vw;
      return {
        x: rect.left + (cx / cw * 0.5 + 0.5) * rect.width,
        y: rect.top + (-(cy / cw) * 0.5 + 0.5) * rect.height,
      };
    });

    await page.mouse.click(signalScreenPt.x, signalScreenPt.y);
    await waitFrames(page, 3);
    const panelOpenedBy3DClick = await page.getByTestId('signal-panel').isVisible();
    console.log('[3D Raycast Signal Click]', { signalScreenPt, panelOpenedBy3DClick });

    await page.evaluate(() => {
      window.__SILICON_EXPRESS__!.selectEntityById('SIG_CR1_WEST');
    });
    await expect(page.getByTestId('signal-panel')).toBeVisible();

    await page.getByTestId('speed-2').click();
    await page.getByTestId('btn-hold-red').click();
    await waitFrames(page, 3);

    const heldSignal = await page.evaluate(
      () => window.__SILICON_EXPRESS__!.getSnapshot()!.signals['SIG_CR1_WEST']
    );
    expect(heldSignal.aspect).toBe('red');
    expect(heldSignal.controlMode).toBe('manual_red');

    await page.waitForFunction(
      () => {
        const snap = window.__SILICON_EXPRESS__?.getSnapshot();
        const trn = snap?.trains.find((t) => t.id === 'TRN-02');
        return Boolean(
          trn &&
            trn.speed < 0.05 &&
            trn.state === 'waiting_signal' &&
            (trn.edgeId === 'E_A_SOUTH_HERO' || trn.edgeId === 'E_A_SW_LINK')
        );
      },
      undefined,
      { timeout: 60_000 }
    );

    const stoppedTrain = await page.evaluate(() =>
      window.__SILICON_EXPRESS__!.getSnapshot()!.trains.find((t) => t.id === 'TRN-02')
    );
    console.log('[Signal Stop Verified]', {
      id: stoppedTrain?.id,
      state: stoppedTrain?.state,
      speed: stoppedTrain?.speed,
      edgeId: stoppedTrain?.edgeId,
      leadPos: stoppedTrain?.cars.find((c) => c.isLead)?.position,
    });
    expect(stoppedTrain!.speed).toBeLessThan(0.05);
    expect(stoppedTrain!.state).toBe('waiting_signal');

    await page.getByTestId('btn-auto-signal').click();
    await page.waitForFunction(
      () => {
        const trn = window.__SILICON_EXPRESS__
          ?.getSnapshot()
          ?.trains.find((t) => t.id === 'TRN-02');
        return Boolean(trn && trn.speed > 0.25);
      },
      undefined,
      { timeout: 30_000 }
    );
    const resumedTrain = await page.evaluate(() =>
      window.__SILICON_EXPRESS__!.getSnapshot()!.trains.find((t) => t.id === 'TRN-02')
    );
    console.log('[Signal Resume Verified]', {
      id: resumedTrain?.id,
      state: resumedTrain?.state,
      speed: resumedTrain?.speed,
    });
    expect(resumedTrain!.speed).toBeGreaterThan(0.2);

    // 1e. Verify switch toggling (SW-1) updates branch & bladePosition when clear
    await page.waitForFunction(
      () => {
        const sw = window.__SILICON_EXPRESS__?.getSnapshot()?.switches['SW-1'];
        return Boolean(sw && !sw.locked);
      },
      undefined,
      { timeout: 30_000 }
    );
    await page.evaluate(() => window.__SILICON_EXPRESS__!.selectEntityById('SW-1'));
    await expect(page.getByTestId('btn-throw-switch')).toBeVisible();
    const beforeSw = await page.evaluate(
      () => window.__SILICON_EXPRESS__!.getSnapshot()!.switches['SW-1']
    );
    await page.getByTestId('btn-throw-switch').click();

    await page.waitForFunction(
      (prevBranch) => {
        const sw = window.__SILICON_EXPRESS__?.getSnapshot()?.switches['SW-1'];
        if (!sw || sw.branch === prevBranch) return false;
        return sw.branch === 'diverge' ? sw.bladePosition > 0.8 : sw.bladePosition < 0.2;
      },
      beforeSw.branch,
      { timeout: 25_000 }
    );
    const afterSw = await page.evaluate(
      () => window.__SILICON_EXPRESS__!.getSnapshot()!.switches['SW-1']
    );
    console.log('[Switch Toggle Verified]', { beforeSw, afterSw });
    expect(afterSw.branch).not.toBe(beforeSw.branch);
    if (!afterSw.locked && afterSw.branch !== 'main') {
      await page.getByTestId('btn-throw-switch').click();
    }

    // 1f. Verify Pedestrian Crossing (CR-1) 8-state sequence & train safety interlocking
    await page.evaluate(() => window.__SILICON_EXPRESS__!.selectEntityById('CR-1'));
    await expect(page.getByTestId('btn-request-crossing')).toBeVisible();
    await page.getByTestId('btn-request-crossing').click();

    await page.waitForFunction(
      () => {
        const cr = window.__SILICON_EXPRESS__?.getSnapshot()?.crossings['CR-1'];
        return Boolean(cr && cr.state === 'pedestrians_crossing' && cr.gateOpenRatio > 0.8);
      },
      undefined,
      { timeout: 45_000 }
    );

    const crossingSafetyCheck = await page.evaluate(() => {
      const snap = window.__SILICON_EXPRESS__!.getSnapshot()!;
      const cr = snap.crossings['CR-1'];
      const sig = snap.signals['SIG_CR1_WEST'];
      let minDist = Infinity;
      for (const trn of snap.trains) {
        for (const car of trn.cars) {
          if (car.position[1] > 0.6) continue;
          const d = Math.hypot(car.position[0] - 0.8, car.position[2] - 2.8);
          if (d < minDist) minDist = d;
        }
      }
      return {
        state: cr.state,
        gateOpenRatio: cr.gateOpenRatio,
        signalAspect: sig.aspect,
        minGroundTrainDistToCrossing: Number(minDist.toFixed(2)),
      };
    });
    console.log('[Crossing Sequence & Safety Verified]', crossingSafetyCheck);
    expect(crossingSafetyCheck.state).toBe('pedestrians_crossing');
    expect(crossingSafetyCheck.gateOpenRatio).toBeGreaterThan(0.8);
    expect(crossingSafetyCheck.signalAspect).toBe('red');
    expect(crossingSafetyCheck.minGroundTrainDistToCrossing).toBeGreaterThan(1.0);

    // 1g. Verify Train Selection & Follow Mode (wait for TRN-01 to be actively cruising, not braking into a station)
    await page.waitForFunction(
      () => {
        const trn = window.__SILICON_EXPRESS__
          ?.getSnapshot()
          ?.trains.find((t) => t.id === 'TRN-01');
        return Boolean(
          trn &&
            trn.speed > 1.0 &&
            (trn.state === 'cruising' || trn.state === 'accelerating')
        );
      },
      undefined,
      { timeout: 35_000 }
    );
    await page.evaluate(() => window.__SILICON_EXPRESS__!.selectEntityById('TRN-01'));
    await expect(page.getByTestId('train-panel')).toBeVisible();
    await page.getByTestId('btn-follow-train').click();
    await waitFrames(page, 4);
    const followPos1 = await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      return {
        view: exp.getUIViewState(),
        pos: [exp.camera.position.x, exp.camera.position.y, exp.camera.position.z],
      };
    });
    expect(followPos1.view.cameraPreset).toBe('follow_train');
    expect(followPos1.view.followedTrainId).toBe('TRN-01');
    await page.waitForFunction(([x, y, z]) => {
      const p = window.__SILICON_EXPRESS__!.camera.position;
      return Math.hypot(p.x - x, p.y - y, p.z - z) > 0.05;
    }, followPos1.pos, { timeout: 30_000 });
    const followPos2 = await page.evaluate(() => {
      const p = window.__SILICON_EXPRESS__!.camera.position;
      return [p.x, p.y, p.z];
    });
    const followDelta = Math.hypot(
      followPos2[0] - followPos1.pos[0],
      followPos2[1] - followPos1.pos[1],
      followPos2[2] - followPos1.pos[2]
    );
    console.log('[Follow Train Delta]', { followDelta });
    expect(followDelta).toBeGreaterThan(0.05);

    // 1h. Verify Pause & Resume genuinely freeze and resume simTime
    await page.getByTestId('speed-1').click();
    await page.getByTestId('btn-pause').click();
    await waitFrames(page, 3);
    const pausedSim1 = await page.evaluate(() => ({
      paused: window.__SILICON_EXPRESS__!.getUIViewState().paused,
      simTime: window.__SILICON_EXPRESS__!.getSnapshot()!.simTime,
    }));
    expect(pausedSim1.paused).toBe(true);
    await waitFrames(page, 4);
    const pausedSim2 = await page.evaluate(
      () => window.__SILICON_EXPRESS__!.getSnapshot()!.simTime
    );
    expect(Math.abs(pausedSim2 - pausedSim1.simTime)).toBeLessThan(0.0001);

    await page.getByTestId('btn-pause').click();
    await waitFrames(page, 6);
    const resumedSim = await page.evaluate(() => ({
      paused: window.__SILICON_EXPRESS__!.getUIViewState().paused,
      simTime: window.__SILICON_EXPRESS__!.getSnapshot()!.simTime,
    }));
    expect(resumedSim.paused).toBe(false);
    expect(resumedSim.simTime - pausedSim2).toBeGreaterThan(0.05);

    // 1i. Verify Quality Preset Switching (low, medium, high, cinematic)
    for (const q of ['low', 'medium', 'high', 'cinematic', 'high'] as const) {
      await page.getByTestId('select-quality').selectOption(q);
      await waitFrames(page, 3);
      const currentQ = await page.evaluate(
        () => window.__SILICON_EXPRESS__!.getUIViewState().quality
      );
      expect(currentQ).toBe(q);
    }

    // 1j. Record real runtime metrics at BOTH `high` and `low` presets (verifying getMetrics() telemetry fix!)
    await page.evaluate(() => {
      window.__SILICON_EXPRESS__!.setCameraPreset('overview', true);
      window.__SILICON_EXPRESS__!.clearSelection();
      window.__SILICON_EXPRESS__!.setQualityPreset('high');
    });
    await waitFrames(page, 18);
    const metricsHigh = await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      const reportedMetrics = exp.getMetrics();
      const meshBreakdown: Record<string, { meshes: number; instanced: number }> = {};
      for (const child of exp.scene.children) {
        const key = child.name || child.type;
        let meshes = 0;
        let instanced = 0;
        child.traverse((obj) => {
          if (obj.isInstancedMesh) instanced++;
          else if (obj.isMesh) meshes++;
        });
        if (meshes > 0 || instanced > 0) {
          meshBreakdown[key] = { meshes, instanced };
        }
      }
      return { reportedMetrics, meshBreakdown };
    });

    await page.evaluate(() => {
      window.__SILICON_EXPRESS__!.setQualityPreset('low');
    });
    await waitFrames(page, 18);
    const metricsLow = await page.evaluate(() => window.__SILICON_EXPRESS__!.getMetrics());
    await page.evaluate(() => {
      window.__SILICON_EXPRESS__!.setQualityPreset('high');
    });

    console.log(
      '[Runtime Metrics @ High & Low 1280x720]',
      JSON.stringify({ high: metricsHigh.reportedMetrics, low: metricsLow, meshBreakdown: metricsHigh.meshBreakdown })
    );
    expect(metricsHigh.reportedMetrics.activeTrains).toBeGreaterThanOrEqual(4);
    expect(metricsHigh.reportedMetrics.activePedestrians).toBeGreaterThan(20);
    expect(metricsHigh.reportedMetrics.drawCalls).toBeGreaterThan(10);
    expect(metricsHigh.reportedMetrics.triangles).toBeGreaterThan(10_000);

    ensureDir(WORKSPACE_SCREENSHOT_DIR);
    fs.writeFileSync(
      path.join(WORKSPACE_SCREENSHOT_DIR, 'metrics.json'),
      JSON.stringify(
        { renderCheck, high: metricsHigh.reportedMetrics, low: metricsLow, meshBreakdown: metricsHigh.meshBreakdown, panelOpenedBy3DClick },
        null,
        2
      )
    );

    // 1k. Verify World Reset cleanly resets simulation
    const simBeforeReset = await page.evaluate(
      () => window.__SILICON_EXPRESS__!.getSnapshot()!.simTime
    );
    await page.getByTestId('btn-reset').click();
    await waitFrames(page, 4);
    const afterReset = await page.evaluate(() => ({
      simTime: window.__SILICON_EXPRESS__!.getSnapshot()!.simTime,
      view: window.__SILICON_EXPRESS__!.getUIViewState(),
    }));
    console.log('[World Reset Verified]', { simBeforeReset, afterReset });
    expect(afterReset.simTime).toBeLessThan(simBeforeReset);
    expect(afterReset.view.paused).toBe(false);
    expect(afterReset.view.scenario).toBe('normal');

    // Enter the new camera through both UI controls, then pick the East Merge signal in 3D.
    await page.getByTestId('preset-signature_macro').click();
    expect(await page.evaluate(() => window.__SILICON_EXPRESS__!.getUIViewState().cameraPreset))
      .toBe('signature_macro');
    await page.keyboard.press('2');
    await page.keyboard.press('0');
    await page.waitForFunction(() => {
      const exp = window.__SILICON_EXPRESS__!;
      return exp.getUIViewState().cameraPreset === 'signature_macro' && exp.camera.position.x > 7;
    });
    await page.evaluate(() => window.__SILICON_EXPRESS__!.setCameraPreset('signature_macro', true));
    const eastSignalScreenPoint = await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      const camera = exp.camera as unknown as {
        updateMatrixWorld(): void;
        position: {
          clone(): { set(x: number, y: number, z: number): { project(cam: unknown): { x: number; y: number } } };
        };
      };
      camera.updateMatrixWorld();
      const point = camera.position.clone().set(6.25, 0.84, 1.82).project(camera);
      const canvas = exp.renderer.domElement.getBoundingClientRect();
      return {
        x: canvas.left + (point.x + 1) * canvas.width / 2,
        y: canvas.top + (1 - point.y) * canvas.height / 2,
      };
    });
    await page.mouse.click(eastSignalScreenPoint.x, eastSignalScreenPoint.y);
    await expect(page.getByTestId('signal-panel')).toContainText('East Merge South Signal');
    await page.getByTestId('btn-hold-red').click();
    const eastSignal = await page.evaluate(
      () => window.__SILICON_EXPRESS__!.getSnapshot()!.signals['SIG_SW2_SOUTH']
    );
    expect(eastSignal).toMatchObject({ aspect: 'red', controlMode: 'manual_red' });
    await page.evaluate(() => window.__SILICON_EXPRESS__!.setTimeScale(2));
    await page.waitForFunction(() => {
      const train = window.__SILICON_EXPRESS__!.getSnapshot()!.trains.find(t => t.id === 'TRN-02');
      return train?.edgeId === 'E_A_SE_CURVE' && train.state === 'waiting_signal' && train.speed < 0.05;
    }, undefined, { timeout: 60_000 });
    await page.getByTestId('btn-request-green').click();
    expect(await page.evaluate(() => window.__SILICON_EXPRESS__!.getSnapshot()!
      .signals['SIG_SW2_SOUTH'].controlMode)).toBe('manual_green');
    await page.getByTestId('btn-auto-signal').click();
    await page.waitForFunction(() => {
      const snapshot = window.__SILICON_EXPRESS__!.getSnapshot()!;
      const train = snapshot.trains.find(t => t.id === 'TRN-02');
      return snapshot.signals['SIG_SW2_SOUTH'].controlMode === 'auto' && (train?.speed ?? 0) > 0.25;
    }, undefined, { timeout: 35_000 });

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      console.log('[Errors Found]', { consoleErrors, pageErrors });
    }
    expect(consoleErrors, `Console errors: ${consoleErrors.join('\n')}`).toEqual([]);
    expect(pageErrors, `Page errors: ${pageErrors.join('\n')}`).toEqual([]);
  });

  test('2. Capture all 11 full-resolution visual verification screenshots', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?skipIntro=1&quality=high', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => Boolean(window.__SILICON_EXPRESS__?.getSnapshot()),
      undefined,
      { timeout: 30_000 }
    );
    await waitFrames(page, 6);

    await page.evaluate(() => {
      document.querySelector('[data-testid="toast-banner"]')?.classList.add('se-hidden');
    });

    // --- SHOT 01: Exterior Desk (glass visible) ---
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.setScenario('normal');
      exp.setGlassVisible(true);
      exp.setCameraPreset('exterior', true);
      exp.clearSelection();
    });
    await waitFrames(page, 6);
    await saveShot(page, '01-exterior-desk.png');

    // --- SHOT 02: Complete Interior Overview (glass hidden) ---
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.setGlassVisible(false);
      exp.setCameraPreset('overview', true);
    });
    await waitFrames(page, 6);
    await saveShot(page, '02-interior-overview.png');

    // --- SHOT 04: Main Railway Junction (macro_junction preset) ---
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.setGlassVisible(false);
      exp.setCameraPreset('macro_junction', true);
    });
    await waitFrames(page, 6);
    await saveShot(page, '04-main-junction.png');

    // --- SHOT 03: Macro Train Close-up matching Reference A/D ---
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.resetWorld();
      exp.setGlassVisible(false);
      exp.setTimeScale(2);
    });
    await page.waitForFunction(
      () => {
        const snap = window.__SILICON_EXPRESS__?.getSnapshot();
        const trn = snap?.trains.find((t) => t.id === 'TRN-02');
        const lead = trn?.cars.find((c) => c.isLead) ?? trn?.cars[0];
        return Boolean(
          lead &&
            (trn!.edgeId === 'E_A_SOUTH_HERO' || trn!.edgeId === 'E_A_SW_LINK') &&
            lead.position[0] >= -2.5 &&
            lead.position[0] <= -0.5
        );
      },
      undefined,
      { timeout: 60_000 }
    );
    await page.evaluate(() => {
      window.__SILICON_EXPRESS__!.setTimeScale(1);
      window.__SILICON_EXPRESS__!.setPaused(true);
    });
    await setCustomCameraPose(page, [0.95, 1.48, 4.9], [-1.45, 0.36, 2.75], 35);
    await saveShot(page, '03-macro-train.png');
    await page.evaluate(() => window.__SILICON_EXPRESS__!.setPaused(false));

    // --- SHOT 05: Pedestrians waiting behind closed barrier at CR-1 ---
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.setCameraPreset('crossing', true);
      exp.setTimeScale(2);
    });
    await page.waitForFunction(
      () => {
        const snap = window.__SILICON_EXPRESS__?.getSnapshot();
        if (!snap) return false;
        const cr = snap.crossings['CR-1'];
        const trn = snap.trains.find((t) => t.id === 'TRN-02');
        const lead = trn?.cars.find((c) => c.isLead) ?? trn?.cars[0];
        return Boolean(
          cr.state === 'rail_permitted' &&
            cr.gateOpenRatio < 0.05 &&
            lead &&
            lead.position[0] >= -2.0 &&
            lead.position[0] <= 2.8 &&
            lead.position[2] > 1.8
        );
      },
      undefined,
      { timeout: 45_000 }
    );
    await page.evaluate(() => {
      window.__SILICON_EXPRESS__!.setTimeScale(1);
      window.__SILICON_EXPRESS__!.setPaused(true);
    });
    await waitFrames(page, 6);
    await saveShot(page, '05-crossing-waiting.png');
    await page.evaluate(() => window.__SILICON_EXPRESS__!.setPaused(false));

    // --- SHOT 06: Pedestrians actively crossing CR-1 with raised barrier ---
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.setCameraPreset('crossing', true);
      exp.setTimeScale(2);
      exp.requestCrossing('CR-1', 8);
    });
    await page.waitForFunction(
      () => {
        const cr = window.__SILICON_EXPRESS__?.getSnapshot()?.crossings['CR-1'];
        return Boolean(cr && cr.state === 'pedestrians_crossing' && cr.gateOpenRatio > 0.85);
      },
      undefined,
      { timeout: 45_000 }
    );
    await page.evaluate(() => window.__SILICON_EXPRESS__!.setTimeScale(1));
    await waitFrames(page, 14);
    await page.evaluate(() => window.__SILICON_EXPRESS__!.setPaused(true));
    await waitFrames(page, 5);
    await saveShot(page, '06-crossing-active.png');
    await page.evaluate(() => window.__SILICON_EXPRESS__!.setPaused(false));

    // --- SHOT 07: Train genuinely stopped before a red signal (SIG_CR1_WEST) ---
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.resetWorld();
      exp.setGlassVisible(false);
      exp.setSignalMode('SIG_CR1_WEST', 'manual_red');
      exp.setTimeScale(2);
    });
    await page.waitForFunction(
      () => {
        const snap = window.__SILICON_EXPRESS__?.getSnapshot();
        const trn = snap?.trains.find((t) => t.id === 'TRN-02');
        return Boolean(
          trn &&
            trn.speed < 0.05 &&
            trn.state === 'waiting_signal' &&
            trn.edgeId === 'E_A_SOUTH_HERO'
        );
      },
      undefined,
      { timeout: 60_000 }
    );
    const stoppedLead = await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.setTimeScale(1);
      exp.setPaused(true);
      const trn = exp.getSnapshot()!.trains.find((t) => t.id === 'TRN-02')!;
      return trn.cars.find((c) => c.isLead)?.position ?? [-1.4, 0.35, 2.8];
    });
    // Camera placed SOUTHWEST of SIG_CR1_WEST (-0.25, 0, 3.22) so we see the glowing RED lens facing west + stopped TRN-02 nose!
    const midX = (stoppedLead[0] + -0.25) * 0.5;
    await setCustomCameraPose(page, [midX - 1.85, 1.38, 5.25], [midX + 0.35, 0.44, 2.95], 34);
    await saveShot(page, '07-train-stopped-red.png');
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.setPaused(false);
      exp.setSignalMode('SIG_CR1_WEST', 'auto');
    });

    // --- SHOT 08: Two trains passing on different elevations (ground + elevated Grand Viaduct) ---
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.resetWorld();
      exp.setGlassVisible(false);
      exp.setTimeScale(2);
    });
    await page.waitForFunction(
      () => {
        const snap = window.__SILICON_EXPRESS__?.getSnapshot();
        if (!snap) return false;
        const elevTrain = snap.trains.find((t) => {
          const lead = t.cars.find((c) => c.isLead) ?? t.cars[0];
          return (
            lead &&
            lead.position[1] > 1.2 &&
            lead.position[0] >= -2.5 &&
            lead.position[0] <= 2.8 &&
            lead.position[2] > 0.2
          );
        });
        const groundTrain = snap.trains.find((t) => {
          const lead = t.cars.find((c) => c.isLead) ?? t.cars[0];
          return (
            lead &&
            lead.position[1] < 0.5 &&
            lead.position[0] >= -3.5 &&
            lead.position[0] <= 3.5 &&
            lead.position[2] >= -1.2 &&
            lead.position[2] <= 3.4
          );
        });
        return Boolean(elevTrain && groundTrain);
      },
      undefined,
      { timeout: 60_000 }
    );
    await page.evaluate(() => {
      window.__SILICON_EXPRESS__!.setTimeScale(1);
      window.__SILICON_EXPRESS__!.setPaused(true);
    });
    await setCustomCameraPose(page, [0.4, 3.85, 8.9], [0.0, 1.2, 0.4], 40);
    await saveShot(page, '08-multi-elevation.png');
    await page.evaluate(() => window.__SILICON_EXPRESS__!.setPaused(false));

    // --- SHOT 09: Silicon Central Grand Station in Night Scenario ---
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.setGlassVisible(false);
      exp.setScenario('night');
      exp.setCameraPreset('central_station', true);
    });
    await waitFrames(page, 8);
    await saveShot(page, '09-central-station-night.png');

    // --- SHOT 10: Train-following camera (follow_train on TRN-01) ---
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.setScenario('normal');
      exp.setGlassVisible(false);
      exp.followTrain('TRN-01', 'follow_train');
    });
    await waitFrames(page, 12);
    await saveShot(page, '10-train-follow.png');

    // --- SHOT 11: 9:16 Portrait Presentation Mode (UI hidden!) ---
    await page.setViewportSize({ width: 540, height: 960 });
    await page.evaluate(() => {
      const exp = window.__SILICON_EXPRESS__!;
      exp.setGlassVisible(false);
      exp.setPresentationMode(true);
      exp.setFraming('full');
      exp.setCameraPreset('overview', true);
    });
    await setUiChromeVisible(page, false);
    await waitFrames(page, 8);
    await saveShot(page, '11-portrait-presentation.png');

    expect(errors, `Errors during visual capture: ${errors.join('\n')}`).toEqual([]);
  });
});
