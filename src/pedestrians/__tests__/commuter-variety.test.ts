import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { generateCommuterVariety } from '../CharacterFactory';
import { CrowdSystem, type CitizenAgent } from '../CrowdSystem';
import { ANATOMY_CANON } from '../CharacterTypes';

const seed = 20261129;

describe('seeded commuter variety', () => {
  it('recreates the live crowd appearance for the same seed', () => {
    function snapshot(seed: number) {
      const crowd = new CrowdSystem(seed);
      try {
        crowd.init(new THREE.Scene());
        const citizens = (crowd as unknown as { citizens: readonly CitizenAgent[] }).citizens;
        const shoes = crowd.group.getObjectByName('CrowdInst_LeftLeg') as THREE.InstancedMesh;
        const hair = crowd.group.getObjectByName('CrowdInst_Hair') as THREE.InstancedMesh;
        const hero = citizens.find(person => person.id === 'hero_overlook_phone')?.rig;
        if (!hero) throw new Error('Missing overlook commuter');
        const variation = generateCommuterVariety(seed, 'hero_overlook_phone');
        expect(hero.appearance.skinColor).toBe(variation.skinColor);
        expect(hero.appearance.coatColor).toBe(variation.topColor);
        expect(hero.appearance.trouserColor).toBe(variation.bottomColor);
        expect(hero.appearance.shoeColor).toBe(variation.shoeColor);
        expect(hero.lod0Group.scale.y * hero.appearance.height).toBeCloseTo(ANATOMY_CANON.heightAvg * variation.heightScale);
        expect(hero.lod0Group.scale.x / hero.lod0Group.scale.y).toBeCloseTo(variation.buildScale);
        expect(hero.lod1Group.scale.toArray()).toEqual(hero.lod0Group.scale.toArray());
        const batches = crowd.group.getObjectByName('InstancedBackgroundCrowd')!.children as THREE.InstancedMesh[];
        expect(batches).toHaveLength(7);
        expect(new Set(batches.map(batch => batch.material)).size).toBe(4);
        return {
          people: citizens.map(({ id, rig }) => ({ id, appearance: rig?.appearance, scale: rig?.lod0Group.scale.toArray() })),
          shoes: Array.from(shoes.geometry.getAttribute('commuterTrim').array),
          hair: Array.from(hair.geometry.getAttribute('commuterStyle').array),
          hairColors: Array.from(hair.instanceColor!.array),
        };
      } finally {
        crowd.dispose();
      }
    }
    const first = snapshot(seed);
    expect(snapshot(seed)).toEqual(first);
    expect(snapshot(seed + 1).hairColors).not.toEqual(first.hairColors);
  });

  it('keeps size variation bounded and accessories near the requested share', () => {
    const crowd = Array.from({ length: 2000 }, (_, index) =>
      generateCommuterVariety(seed, `bg_citizen_${index}`));
    for (const person of crowd) {
      expect(person.heightScale).toBeGreaterThanOrEqual(0.92);
      expect(person.heightScale).toBeLessThanOrEqual(1.08);
      expect(person.buildScale).toBeGreaterThanOrEqual(0.9);
      expect(person.buildScale).toBeLessThanOrEqual(1.1);
    }
    expect(new Set(crowd.map(person => person.skinColor)).size).toBe(9);
    expect(new Set(crowd.map(person => person.hairShape)).size).toBe(4);
    expect(new Set(crowd.map(person => person.accessory))).toEqual(
      new Set(['none', 'backpack', 'shoulder_bag', 'coat', 'hat'])
    );
    const share = crowd.filter(person => person.accessory !== 'none').length / crowd.length;
    expect(share).toBeGreaterThan(0.37);
    expect(share).toBeLessThan(0.43);
  });
});
