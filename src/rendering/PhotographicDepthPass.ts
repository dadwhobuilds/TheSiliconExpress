import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';

const fullscreenVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position, 1.0);
  }
`;

const sceneDepth = /* glsl */ `
  uniform sampler2D tDepth;
  uniform vec2 clip;
  float distanceAt(vec2 uv) {
    float depth = texture2D(tDepth, uv).r;
    return (clip.x * clip.y) / (clip.y - depth * (clip.y - clip.x));
  }
`;

const lens = /* glsl */ `
  uniform float focus;
  uniform float lensStrength;
  uniform float lensLimit;

  // Signed thin-lens approximation in sensor-height units. Near values are
  // negative and the exact camera-axis focus distance gives a zero radius.
  float circleOfConfusion(float distance) {
    float defocus = 1.0 - focus / distance;
    float focusBand = max(0.020, 0.085 / focus);
    return sign(defocus) * min(lensLimit, lensStrength * max(0.0, abs(defocus) - focusBand));
  }
`;

const downsampleFragment = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D tColor;
  uniform vec2 sourcePixel;
  ${sceneDepth}

  void main() {
    vec2 delta = sourcePixel * 0.5;
    vec2 a = vUv + vec2(-delta.x, -delta.y);
    vec2 b = vUv + vec2( delta.x, -delta.y);
    vec2 c = vUv + vec2(-delta.x,  delta.y);
    vec2 d = vUv + vec2( delta.x,  delta.y);
    vec4 distances = vec4(distanceAt(a), distanceAt(b), distanceAt(c), distanceAt(d));
    float nearest = min(min(distances.x, distances.y), min(distances.z, distances.w));
    // Keep the closest layer and reject distant surfaces at subpixel silhouettes.
    vec4 weights = 1.0 - smoothstep(0.015, 0.065, (distances - nearest) / nearest);
    vec3 color = texture2D(tColor, a).rgb * weights.x
               + texture2D(tColor, b).rgb * weights.y
               + texture2D(tColor, c).rgb * weights.z
               + texture2D(tColor, d).rgb * weights.w;
    gl_FragColor = vec4(color / dot(weights, vec4(1.0)), nearest);
  }
`;

const blurFragment = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D tSource;
  uniform vec2 stepUV;
  uniform float halfHeight;
  uniform float tapLimit;
  ${lens}

  void main() {
    vec4 center = texture2D(tSource, vUv);
    float radius = min(tapLimit, abs(circleOfConfusion(center.a)) * halfHeight);
    if (radius < 0.7) {
      gl_FragColor = center;
      return;
    }

    // Every texel within the radius contributes. Sparse ring taps replayed
    // high-contrast rail edges at their sample offsets in the old filter.
    vec3 sum = center.rgb;
    float total = 1.0;
    for (int i = -14; i <= 14; ++i) {
      float offset = float(i);
      if (i == 0 || abs(offset) > radius + 0.5) continue;

      vec4 sampleColor = texture2D(tSource, vUv + stepUV * offset);
      float relativeDepth = (sampleColor.a - center.a) / center.a;
      // Foreground pixels may take light from behind an edge. Far blur cannot
      // drag a nearer railing or figure into the background.
      float visibility = smoothstep(-0.11, -0.022, relativeDepth);
      float normalizedOffset = offset / max(radius, 1.0);
      float bell = exp(-1.65 * normalizedOffset * normalizedOffset);
      float weight = visibility * bell * clamp(radius + 0.5 - abs(offset), 0.0, 1.0);
      sum += sampleColor.rgb * weight;
      total += weight;
    }
    gl_FragColor = vec4(sum / total, center.a);
  }
`;

const composeFragment = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D tColor;
  uniform sampler2D tBlur;
  uniform vec2 blurPixel;
  uniform float frameHeight;
  uniform bool showDepth;
  ${sceneDepth}
  ${lens}

  void addLayer(vec2 uv, float distance, float bilinear, inout vec3 light, inout float weight) {
    vec4 sampleColor = texture2D(tBlur, uv);
    float depthMismatch = abs(sampleColor.a - distance) / distance;
    float coverage = bilinear * (1.0 - smoothstep(0.018, 0.085, depthMismatch));
    light += sampleColor.rgb * coverage;
    weight += coverage;
  }

  void main() {
    float distance = distanceAt(vUv);
    if (showDepth) {
      float gray = clamp(0.5 + 0.32 * log2(distance / focus), 0.0, 1.0);
      float plane = 1.0 - smoothstep(0.01, 0.03, abs(distance - focus) / focus);
      gl_FragColor = vec4(mix(vec3(gray), vec3(0.15, 0.79, 0.60), plane * 0.85), 1.0);
      return;
    }

    vec4 sharp = texture2D(tColor, vUv);
    float radiusPixels = abs(circleOfConfusion(distance)) * frameHeight;
    if (radiusPixels < 0.8) {
      gl_FragColor = sharp;
      return;
    }

    // Reconstruct at the native pixel's depth, since a half-resolution guide
    // can straddle rail heads or figures only a few pixels wide.
    vec2 pixel = vUv / blurPixel - 0.5;
    vec2 base = (floor(pixel) + 0.5) * blurPixel;
    vec2 frac = fract(pixel);
    vec3 light = vec3(0.0);
    float weight = 0.0;
    addLayer(base, distance, (1.0 - frac.x) * (1.0 - frac.y), light, weight);
    addLayer(base + vec2(blurPixel.x, 0.0), distance, frac.x * (1.0 - frac.y), light, weight);
    addLayer(base + vec2(0.0, blurPixel.y), distance, (1.0 - frac.x) * frac.y, light, weight);
    addLayer(base + blurPixel, distance, frac.x * frac.y, light, weight);
    float blurMix = smoothstep(0.8, 2.8, radiusPixels) * smoothstep(0.05, 0.6, weight);
    gl_FragColor = vec4(mix(sharp.rgb, light / max(weight, 0.001), blurMix), sharp.a);
  }
`;

/** A single beauty/depth render followed by depth-guided, separable sensor blur. */
export class PhotographicDepthPass extends Pass {
  private readonly downsampleTarget = this.makeTarget('SiliconExpress.DepthPrefilter');
  private readonly blurTarget = this.makeTarget('SiliconExpress.DepthHorizontal');
  private readonly quad = new FullScreenQuad();
  private readonly clip = { value: new THREE.Vector2() };
  private readonly focus = { value: 4 };
  private readonly lensStrength = { value: 0 };
  private readonly lensLimit = { value: 0 };

  private readonly downsample = this.makeMaterial('SensorDepthPrefilter', downsampleFragment, {
    tColor: { value: null }, tDepth: { value: null }, clip: this.clip,
    sourcePixel: { value: new THREE.Vector2() },
  });
  private readonly blur = this.makeMaterial('SensorDepthBlur', blurFragment, {
    tSource: { value: null }, stepUV: { value: new THREE.Vector2() },
    halfHeight: { value: 1 }, tapLimit: { value: 5 },
    focus: this.focus, lensStrength: this.lensStrength, lensLimit: this.lensLimit,
  });
  private readonly compose = this.makeMaterial('SensorDepthUpsample', composeFragment, {
    tColor: { value: null }, tDepth: { value: null }, clip: this.clip,
    tBlur: { value: this.downsampleTarget.texture }, blurPixel: { value: new THREE.Vector2() },
    frameHeight: { value: 1 }, showDepth: { value: false },
    focus: this.focus, lensStrength: this.lensStrength, lensLimit: this.lensLimit,
  });

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    super();
    this.enabled = false;
  }

  setLens(focus: number, aperture: number, cinematic: boolean, showDepth: boolean): void {
    this.focus.value = focus;
    this.lensStrength.value = aperture * (cinematic ? 34 : 19);
    this.lensLimit.value = cinematic ? 0.031 : 0.012;
    this.blur.uniforms['tapLimit'].value = cinematic ? 14 : 5;
    this.compose.uniforms['showDepth'].value = showDepth;
  }

  override setSize(width: number, height: number): void {
    const halfWidth = Math.max(1, Math.ceil(width / 2));
    const halfHeight = Math.max(1, Math.ceil(height / 2));
    this.downsampleTarget.setSize(halfWidth, halfHeight);
    this.blurTarget.setSize(halfWidth, halfHeight);
    this.downsample.uniforms['sourcePixel'].value.set(1 / width, 1 / height);
    this.blur.uniforms['halfHeight'].value = halfHeight;
    this.compose.uniforms['blurPixel'].value.set(1 / halfWidth, 1 / halfHeight);
    this.compose.uniforms['frameHeight'].value = height;
  }

  override render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget): void {
    this.clip.value.set(this.camera.near, this.camera.far);
    this.compose.uniforms['tColor'].value = read.texture;
    this.compose.uniforms['tDepth'].value = read.depthTexture;

    if (!this.compose.uniforms['showDepth'].value) {
      this.downsample.uniforms['tColor'].value = read.texture;
      this.downsample.uniforms['tDepth'].value = read.depthTexture;
      this.draw(renderer, this.downsampleTarget, this.downsample);

      this.blur.uniforms['tSource'].value = this.downsampleTarget.texture;
      this.blur.uniforms['stepUV'].value.set(1 / this.blurTarget.width, 0);
      this.draw(renderer, this.blurTarget, this.blur);
      this.blur.uniforms['tSource'].value = this.blurTarget.texture;
      this.blur.uniforms['stepUV'].value.set(0, 1 / this.blurTarget.height);
      this.draw(renderer, this.downsampleTarget, this.blur);
    }

    this.draw(renderer, this.renderToScreen ? null : write, this.compose);
  }

  override dispose(): void {
    this.downsampleTarget.dispose();
    this.blurTarget.dispose();
    this.downsample.dispose();
    this.blur.dispose();
    this.compose.dispose();
    this.quad.dispose();
  }

  private makeTarget(name: string): THREE.WebGLRenderTarget {
    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, depthBuffer: false,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    });
    target.texture.name = name;
    return target;
  }

  private makeMaterial(name: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      name, uniforms, vertexShader: fullscreenVertex, fragmentShader,
      depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending,
    });
  }

  private draw(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null, material: THREE.Material): void {
    renderer.setRenderTarget(target);
    this.quad.material = material;
    this.quad.render(renderer);
  }
}
