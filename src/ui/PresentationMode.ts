export type FramingAspect = 'full' | '16x9' | '9x16';

export interface PresentationModeCallbacks {
  onExit: () => void;
  onStartShowcase?: () => void;
  onCaptureScreenshot?: () => void;
  onAspectChange?: (aspect: FramingAspect) => void;
  onNotify?: (message: string, tone?: 'info' | 'warning' | 'success') => void;
}

function getSupportedRecorderMime(): string | null {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    return null;
  }
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return null;
}

/**
 * Presentation / Cinema Mode overlay controller.
 * Hides standard HUD chrome, supports 16:9 Landscape & 9:16 Portrait framing,
 * PNG screenshot download, deterministic showcase trigger, and optional WebM recording.
 */
export class PresentationMode {
  readonly element: HTMLElement;
  private readonly callbacks: PresentationModeCallbacks;

  private active = false;
  private aspect: FramingAspect = 'full';

  private readonly btnFull: HTMLButtonElement;
  private readonly btnLandscape: HTMLButtonElement;
  private readonly btnPortrait: HTMLButtonElement;
  private readonly btnShowcase: HTMLButtonElement;
  private readonly btnScreenshot: HTMLButtonElement;
  private readonly btnRecord: HTMLButtonElement;
  private readonly btnExit: HTMLButtonElement;
  private readonly recBadge: HTMLElement;

  private recorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private recordStartMs = 0;
  private recordTimerId: number | null = null;
  private readonly recorderMime: string | null;

  constructor(callbacks: PresentationModeCallbacks) {
    this.callbacks = callbacks;
    this.recorderMime = getSupportedRecorderMime();

    this.element = document.createElement('div');
    this.element.className = 'se-presentation-bar se-hidden';
    this.element.setAttribute('data-testid', 'presentation-bar');
    this.element.setAttribute('data-interactive', 'true');
    this.element.setAttribute('role', 'toolbar');
    this.element.setAttribute('aria-label', 'Presentation Mode Controls');

    // Framing group
    const frameGroup = document.createElement('div');
    frameGroup.className = 'se-pres-group';

    this.btnFull = this.createBtn('Full', 'btn-full-frame', 'Fill entire viewport');
    this.btnFull.classList.add('se-active');
    this.btnFull.addEventListener('click', () => this.setAspect('full'));

    this.btnLandscape = this.createBtn('16:9', 'btn-landscape-mode', '16:9 Landscape cinema frame');
    this.btnLandscape.addEventListener('click', () => this.setAspect('16x9'));

    this.btnPortrait = this.createBtn('9:16', 'btn-portrait-mode', '9:16 Portrait social frame');
    this.btnPortrait.addEventListener('click', () => this.setAspect('9x16'));

    frameGroup.append(this.btnFull, this.btnLandscape, this.btnPortrait);

    // Capture & Showcase group
    const captureGroup = document.createElement('div');
    captureGroup.className = 'se-pres-group';

    this.btnShowcase = this.createBtn('Showcase', 'btn-showcase', 'Run deterministic cinematic showcase');
    this.btnShowcase.addEventListener('click', () => {
      this.callbacks.onStartShowcase?.();
      this.callbacks.onNotify?.('Deterministic showcase sequence started.', 'info');
    });

    this.btnScreenshot = this.createBtn('PNG', 'btn-screenshot', 'Download PNG screenshot');
    this.btnScreenshot.addEventListener('click', () => this.captureScreenshot());

    this.btnRecord = this.createBtn('Rec WebM', 'btn-record-webm', 'Record 30fps WebM video');
    this.recBadge = document.createElement('span');
    this.recBadge.className = 'se-rec-badge se-hidden';
    this.recBadge.textContent = '00:00';

    if (!this.isRecordingSupported()) {
      this.btnRecord.disabled = true;
      this.btnRecord.title = 'WebM canvas recording is not supported in this browser';
    } else {
      this.btnRecord.addEventListener('click', () => this.toggleRecording());
    }

    captureGroup.append(this.btnShowcase, this.btnScreenshot, this.btnRecord, this.recBadge);

    // Exit button
    this.btnExit = this.createBtn('Exit', 'btn-exit-presentation', 'Exit presentation mode (Esc)');
    this.btnExit.classList.add('se-btn-brass');
    this.btnExit.addEventListener('click', () => this.setActive(false));

    this.element.append(frameGroup, captureGroup, this.btnExit);
  }

  isActive(): boolean {
    return this.active;
  }

  getAspect(): FramingAspect {
    return this.aspect;
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;

    const appEl = document.getElementById('app');
    appEl?.classList.toggle('se-presentation-active', active);
    this.element.classList.toggle('se-hidden', !active);

    if (!active) {
      this.stopRecording();
      this.setAspect('full');
      this.callbacks.onExit();
    } else {
      this.applyFramingClasses();
      this.triggerResize();
    }
  }

  setAspect(aspect: FramingAspect): void {
    this.aspect = aspect;
    this.btnFull.classList.toggle('se-active', aspect === 'full');
    this.btnLandscape.classList.toggle('se-active', aspect === '16x9');
    this.btnPortrait.classList.toggle('se-active', aspect === '9x16');

    this.applyFramingClasses();
    this.callbacks.onAspectChange?.(aspect);
    this.triggerResize();
  }

  captureScreenshot(): void {
    if (this.callbacks.onCaptureScreenshot) {
      this.callbacks.onCaptureScreenshot();
      return;
    }
    this.downloadCanvasPng();
  }

  downloadCanvasPng(): void {
    const canvas = this.findWebGLCanvas();
    if (!canvas) {
      this.callbacks.onNotify?.('No 3D viewport available to capture.', 'warning');
      return;
    }

    try {
      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      link.download = `silicon-express-${stamp}.png`;
      link.href = dataUrl;
      link.click();
      this.callbacks.onNotify?.('Screenshot saved as PNG.', 'success');
    } catch {
      this.callbacks.onNotify?.('Unable to export PNG from WebGL canvas.', 'warning');
    }
  }

  dispose(): void {
    this.stopRecording();
    const appEl = document.getElementById('app');
    appEl?.classList.remove('se-presentation-active');
    const host = document.getElementById('canvas-host');
    host?.classList.remove('se-frame-16x9', 'se-frame-9x16');
    this.element.remove();
  }

  // -------------------------------------------------------------------------
  // Framing & Recording Helpers
  // -------------------------------------------------------------------------

  private applyFramingClasses(): void {
    const host = document.getElementById('canvas-host');
    if (!host) return;
    host.classList.toggle('se-frame-16x9', this.active && this.aspect === '16x9');
    host.classList.toggle('se-frame-9x16', this.active && this.aspect === '9x16');
  }

  private triggerResize(): void {
    // Dispatch on next microtask + animation frame so CSS layout updates before renderer measures
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
    });
  }

  private findWebGLCanvas(): HTMLCanvasElement | null {
    const host = document.getElementById('canvas-host');
    return host?.querySelector('canvas') ?? null;
  }

  private isRecordingSupported(): boolean {
    if (!this.recorderMime) return false;
    return typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype;
  }

  private toggleRecording(): void {
    if (this.recorder && this.recorder.state === 'recording') {
      this.stopRecording();
    } else {
      this.startRecording();
    }
  }

  private startRecording(): void {
    const canvas = this.findWebGLCanvas();
    if (!canvas || !this.recorderMime || typeof canvas.captureStream !== 'function') {
      this.callbacks.onNotify?.('Canvas recording is unavailable in this browser.', 'warning');
      return;
    }

    try {
      const stream = canvas.captureStream(30);
      this.recordedChunks = [];
      const recorder = new MediaRecorder(stream, {
        mimeType: this.recorderMime,
        videoBitsPerSecond: 6_000_000,
      });

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          this.recordedChunks.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const blob = new Blob(this.recordedChunks, { type: this.recorderMime ?? 'video/webm' });
        this.recordedChunks = [];
        if (blob.size > 0) {
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          link.download = `silicon-express-${stamp}.webm`;
          link.href = url;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          this.callbacks.onNotify?.('WebM recording downloaded.', 'success');
        }
        stream.getTracks().forEach((t) => t.stop());
      };

      recorder.start(250);
      this.recorder = recorder;
      this.recordStartMs = performance.now();
      this.btnRecord.textContent = 'Stop Rec';
      this.btnRecord.classList.add('se-btn-danger', 'se-active');
      this.recBadge.classList.remove('se-hidden');
      this.recBadge.textContent = 'REC 00:00';

      this.recordTimerId = window.setInterval(() => {
        const sec = Math.floor((performance.now() - this.recordStartMs) / 1000);
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        this.recBadge.textContent = `REC ${mm}:${ss}`;
      }, 250);
    } catch {
      this.callbacks.onNotify?.('Failed to start WebM recording.', 'warning');
      this.stopRecording();
    }
  }

  private stopRecording(): void {
    if (this.recordTimerId !== null) {
      window.clearInterval(this.recordTimerId);
      this.recordTimerId = null;
    }
    if (this.recorder) {
      if (this.recorder.state !== 'inactive') {
        try {
          this.recorder.stop();
        } catch {
          // Ignore stop errors
        }
      }
      this.recorder = null;
    }
    this.btnRecord.textContent = 'Rec WebM';
    this.btnRecord.classList.remove('se-btn-danger', 'se-active');
    this.recBadge.classList.add('se-hidden');
  }

  private createBtn(label: string, testId: string, title: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'se-dock-btn';
    btn.setAttribute('data-testid', testId);
    btn.title = title;
    btn.textContent = label;
    return btn;
  }
}
