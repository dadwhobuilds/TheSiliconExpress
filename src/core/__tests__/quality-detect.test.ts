import { describe, expect, it } from 'vitest';
import { recommendQualityFromGpu } from '@/core/Config';

describe('recommendQualityFromGpu', () => {
  it('starts capable discrete GPUs at Medium', () => {
    expect(
      recommendQualityFromGpu({
        renderer: 'NVIDIA GeForce RTX 4070',
        vendor: 'NVIDIA Corporation',
        maxTextureSize: 16384,
        hasWebgl2: true,
      })
    ).toBe('medium');
    expect(
      recommendQualityFromGpu({
        renderer: 'Apple M3 Pro',
        vendor: 'Apple Inc.',
        maxTextureSize: 16384,
        hasWebgl2: true,
      })
    ).toBe('medium');
  });

  it('drops weak or integrated GPUs to Low', () => {
    expect(
      recommendQualityFromGpu({
        renderer: 'Intel(R) UHD Graphics 630',
        vendor: 'Intel',
        maxTextureSize: 16384,
        hasWebgl2: true,
      })
    ).toBe('low');
    expect(
      recommendQualityFromGpu({
        renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader))',
        vendor: 'Google Inc.',
        maxTextureSize: 8192,
        hasWebgl2: true,
      })
    ).toBe('low');
    expect(
      recommendQualityFromGpu({
        renderer: 'Mali-G78',
        vendor: 'ARM',
        maxTextureSize: 8192,
        hasWebgl2: true,
      })
    ).toBe('low');
  });
});
