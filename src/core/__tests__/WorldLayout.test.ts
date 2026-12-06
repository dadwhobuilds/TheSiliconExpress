import { describe, expect, it } from 'vitest';
import {
  CAMERA_PRESETS,
  CASE_BOUNDS,
  CROSSINGS,
  INITIAL_SIGNAL_BLOCKS,
  INITIAL_TRAINS,
  LANDMARKS,
  SIGNALS,
  STATIONS,
  SWITCHES,
  TRACK_EDGES,
  TRACK_NODES,
  WORLD_SCALE,
} from '@/core/WorldLayout';

describe('WorldLayout canonical spatial contracts', () => {
  const nodeMap = new Map(TRACK_NODES.map((n) => [n.id, n]));
  const edgeMap = new Map(TRACK_EDGES.map((e) => [e.id, e]));
  const blockMap = new Map(INITIAL_SIGNAL_BLOCKS.map((b) => [b.id, b]));

  it('connects every track edge cleanly to its start and end nodes', () => {
    for (const edge of TRACK_EDGES) {
      const from = nodeMap.get(edge.fromNodeId);
      const to = nodeMap.get(edge.toNodeId);
      expect(from, `Missing fromNode ${edge.fromNodeId} on ${edge.id}`).toBeDefined();
      expect(to, `Missing toNode ${edge.toNodeId} on ${edge.id}`).toBeDefined();
      expect(edge.waypoints.length).toBeGreaterThanOrEqual(2);
      expect(edge.waypoints[0]).toEqual(from!.position);
      expect(edge.waypoints[edge.waypoints.length - 1]).toEqual(to!.position);
    }
  });

  it('keeps all track waypoints inside case interior bounds with proper level heights', () => {
    for (const edge of TRACK_EDGES) {
      const expectedY =
        edge.level === 'elevated' ? WORLD_SCALE.ELEVATED_DECK_Y : WORLD_SCALE.GROUND_DECK_Y;
      for (const [x, y, z] of edge.waypoints) {
        expect(x).toBeGreaterThan(CASE_BOUNDS.interiorMinX + 0.5);
        expect(x).toBeLessThan(CASE_BOUNDS.interiorMaxX - 0.5);
        expect(z).toBeGreaterThan(CASE_BOUNDS.interiorMinZ + 0.5);
        expect(z).toBeLessThan(CASE_BOUNDS.interiorMaxZ - 0.5);
        expect(y).toBeCloseTo(expectedY, 5);
      }
    }
  });

  it('maintains clear vertical clearance between elevated viaduct and ground trains', () => {
    const clearance = WORLD_SCALE.ELEVATED_DECK_Y - WORLD_SCALE.TRAIN_CAR_HEIGHT;
    expect(clearance).toBeGreaterThan(0.75);
  });

  it('references valid edges, nodes, and blocks across switches, signals, crossings, stations, and trains', () => {
    for (const sw of SWITCHES) {
      expect(nodeMap.has(sw.nodeId)).toBe(true);
      expect(edgeMap.has(sw.entryEdgeId)).toBe(true);
      expect(edgeMap.has(sw.mainEdgeId)).toBe(true);
      expect(edgeMap.has(sw.divergeEdgeId)).toBe(true);
    }

    for (const sig of SIGNALS) {
      expect(edgeMap.has(sig.edgeId)).toBe(true);
      expect(blockMap.has(sig.protectedBlockId)).toBe(true);
      expect(sig.distanceFraction).toBeGreaterThan(0);
      expect(sig.distanceFraction).toBeLessThan(1);
    }

    for (const cr of CROSSINGS) {
      expect(edgeMap.has(cr.edgeId)).toBe(true);
      expect(cr.distanceFraction).toBeGreaterThan(0);
      expect(cr.distanceFraction).toBeLessThan(1);
    }

    for (const stn of STATIONS) {
      expect(edgeMap.has(stn.edgeId)).toBe(true);
      expect(stn.stopFraction).toBeGreaterThan(0);
      expect(stn.stopFraction).toBeLessThan(1);
    }

    for (const trn of INITIAL_TRAINS) {
      expect(edgeMap.has(trn.initialEdgeId)).toBe(true);
      expect(trn.carCount).toBeGreaterThanOrEqual(2);
    }
  });

  it('defines all 10 canonical camera presets and preserves Silicon Central viaduct arch span', () => {
    expect(Object.keys(CAMERA_PRESETS).length).toBe(10);
    expect(CAMERA_PRESETS.signature_macro.label).toBe('Signature Macro Shot');
    expect(CAMERA_PRESETS.signature_macro.shortcutKey).toBe('0');
    expect(LANDMARKS.grandViaductCentralArch.clearSpanMinX).toBeLessThanOrEqual(-2.4);
    expect(LANDMARKS.grandViaductCentralArch.clearSpanMaxX).toBeGreaterThanOrEqual(2.4);
  });
});
