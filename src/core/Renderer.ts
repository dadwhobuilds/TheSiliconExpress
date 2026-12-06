import * as THREE from 'three';
import type { QualitySettings } from '@/types/contracts';

/**
 * Encapsulates WebGLRenderer creation, PBR color management,
 * tone mapping, shadow configuration, and responsive resizing.
 */
export class Renderer {
  readonly instance: THREE.WebGLRenderer;
  private container: HTMLElement;
  private currentQuality: QualitySettings;

  constructor(container: HTMLElement, quality: QualitySettings) {
    this.container = container;
    this.currentQuality = quality;

    this.instance = new THREE.WebGLRenderer({
      antialias: !quality.smaaEnabled,
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false,
    });

    this.instance.outputColorSpace = THREE.SRGBColorSpace;
    this.instance.toneMapping = THREE.ACESFilmicToneMapping;
    this.instance.toneMappingExposure = 1.08;
    this.instance.shadowMap.type = THREE.PCFSoftShadowMap;

    this.applyQuality(quality);

    this.container.innerHTML = '';
    this.container.appendChild(this.instance.domElement);
  }

  get domElement(): HTMLCanvasElement {
    return this.instance.domElement;
  }

  applyQuality(quality: QualitySettings): void {
    this.currentQuality = quality;
    this.instance.shadowMap.enabled = quality.shadowsEnabled;
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.resize(width, height);
  }

  resize(width: number, height: number): { width: number; height: number; pixelRatio: number } {
    const safeWidth = Math.max(1, Math.floor(width));
    const safeHeight = Math.max(1, Math.floor(height));
    const dpr = Math.min(window.devicePixelRatio || 1, this.currentQuality.maxPixelRatio);
    this.instance.setPixelRatio(dpr);
    this.instance.setSize(safeWidth, safeHeight, false);
    return { width: safeWidth, height: safeHeight, pixelRatio: dpr };
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    this.instance.render(scene, camera);
  }

  getRenderStats(): {
    drawCalls: number;
    triangles: number;
    geometries: number;
    textures: number;
  } {
    const { render, memory } = this.instance.info;
    return {
      drawCalls: render.calls,
      triangles: render.triangles,
      geometries: memory.geometries,
      textures: memory.textures,
    };
  }

  dispose(): void {
    this.instance.dispose();
    if (this.instance.domElement.parentElement === this.container) {
      this.container.removeChild(this.instance.domElement);
    }
  }
}
