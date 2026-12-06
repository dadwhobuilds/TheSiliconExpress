import * as THREE from 'three';
import type {
  CrossingDefinition,
  StationDefinition,
  SwitchDefinition,
  SwitchState,
  TrackEdge,
  TrackNode,
  TrackSample,
} from '@/types/contracts';
import {
  CROSSINGS,
  STATIONS,
  SWITCHES,
  TRACK_EDGES,
  TRACK_NODES,
} from '@/core/WorldLayout';

const WORLD_UP = new THREE.Vector3(0, 1, 0);

export interface CompiledTrackEdge {
  readonly def: TrackEdge;
  readonly curve: THREE.CatmullRomCurve3;
  readonly length: number;
}

/**
 * Canonical track graph and curve sampler for PROJECT: SILICON EXPRESS.
 *
 * Uses `THREE.CatmullRomCurve3(waypoints, false, 'centripetal', 0.5)` with
 * arc-length methods (`getLength`, `getPointAt`, `getTangentAt`) so simulation
 * physics and procedural 3D rails match bit-for-bit.
 */
export class TrackGraph {
  private readonly nodes = new Map<string, TrackNode>();
  private readonly edges = new Map<string, CompiledTrackEdge>();
  private readonly outgoingByNode = new Map<string, string[]>();
  private readonly incomingByNode = new Map<string, string[]>();
  private readonly switchByNode = new Map<string, SwitchDefinition>();
  private readonly switchById = new Map<string, SwitchDefinition>();
  private readonly stationByEdge = new Map<string, StationDefinition>();
  private readonly stationById = new Map<string, StationDefinition>();
  private readonly crossingsByEdge = new Map<string, CrossingDefinition[]>();

  constructor() {
    for (const node of TRACK_NODES) {
      this.nodes.set(node.id, node);
      this.outgoingByNode.set(node.id, []);
      this.incomingByNode.set(node.id, []);
    }

    for (const edge of TRACK_EDGES) {
      const points = edge.waypoints.map(([x, y, z]) => new THREE.Vector3(x, y, z));
      const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.5);
      const length = curve.getLength();

      this.edges.set(edge.id, { def: edge, curve, length });

      const out = this.outgoingByNode.get(edge.fromNodeId);
      if (out) out.push(edge.id);

      const inc = this.incomingByNode.get(edge.toNodeId);
      if (inc) inc.push(edge.id);
    }

    for (const sw of SWITCHES) {
      this.switchByNode.set(sw.nodeId, sw);
      this.switchById.set(sw.id, sw);
    }

    for (const stn of STATIONS) {
      this.stationByEdge.set(stn.edgeId, stn);
      this.stationById.set(stn.id, stn);
    }

    for (const cr of CROSSINGS) {
      const list = this.crossingsByEdge.get(cr.edgeId) ?? [];
      list.push(cr);
      this.crossingsByEdge.set(cr.edgeId, list);
    }
  }

  getNode(nodeId: string): TrackNode | undefined {
    return this.nodes.get(nodeId);
  }

  getEdge(edgeId: string): CompiledTrackEdge | undefined {
    return this.edges.get(edgeId);
  }

  getAllEdges(): readonly CompiledTrackEdge[] {
    return Array.from(this.edges.values());
  }

  getEdgeLength(edgeId: string): number {
    return this.edges.get(edgeId)?.length ?? 0;
  }

  getOutgoingEdges(nodeId: string): readonly string[] {
    return this.outgoingByNode.get(nodeId) ?? [];
  }

  getIncomingEdges(nodeId: string): readonly string[] {
    return this.incomingByNode.get(nodeId) ?? [];
  }

  getSwitchAtNode(nodeId: string): SwitchDefinition | undefined {
    return this.switchByNode.get(nodeId);
  }

  getSwitchById(switchId: string): SwitchDefinition | undefined {
    return this.switchById.get(switchId);
  }

  getStationOnEdge(edgeId: string): StationDefinition | undefined {
    return this.stationByEdge.get(edgeId);
  }

  getStationById(stationId: string): StationDefinition | undefined {
    return this.stationById.get(stationId);
  }

  getCrossingsOnEdge(edgeId: string): readonly CrossingDefinition[] {
    return this.crossingsByEdge.get(edgeId) ?? [];
  }

  /**
   * Exact arc-length sample along a track edge, including smooth tapered
   * superelevation (cant) banking on curved sections.
   */
  sampleEdge(edgeId: string, distance: number): TrackSample | null {
    const compiled = this.edges.get(edgeId);
    if (!compiled || compiled.length <= 0) return null;

    const clamped = Math.max(0, Math.min(distance, compiled.length));
    const u = clamped / compiled.length;

    const position = compiled.curve.getPointAt(u);
    const tangent = compiled.curve.getTangentAt(u).normalize();
    const up = this.computeCantedUp(compiled, u, tangent);

    return {
      position,
      tangent,
      up,
      distance: clamped,
      edgeId,
    };
  }

  /**
   * Computes smoothly tapered superelevation up vector on canted curves.
   * Positive cant banks inward toward the center of curvature.
   */
  private computeCantedUp(
    compiled: CompiledTrackEdge,
    u: number,
    tangent: THREE.Vector3
  ): THREE.Vector3 {
    const cant = compiled.def.cant ?? 0;
    if (Math.abs(cant) < 1e-6) {
      return WORLD_UP.clone();
    }

    // Smooth entry/exit taper over the first and last 15% of the edge
    const edgeFade =
      Math.sin(Math.min(1, u / 0.15) * (Math.PI * 0.5)) *
      Math.sin(Math.min(1, (1 - u) / 0.15) * (Math.PI * 0.5));
    const effectiveCant = cant * edgeFade;
    if (Math.abs(effectiveCant) < 1e-6) {
      return WORLD_UP.clone();
    }

    const du = 0.025;
    const tPrev = compiled.curve.getTangentAt(Math.max(0, u - du));
    const tNext = compiled.curve.getTangentAt(Math.min(1, u + du));
    const curvature = tNext.sub(tPrev);
    curvature.y = 0;

    // Right vector in world XZ when facing along +tangent
    const right = new THREE.Vector3().crossVectors(tangent, WORLD_UP);
    if (right.lengthSq() < 1e-8) {
      return WORLD_UP.clone();
    }
    right.normalize();

    const turnDot = curvature.dot(right);
    if (Math.abs(turnDot) < 1e-5) {
      return WORLD_UP.clone();
    }
    const inwardSign = Math.sign(turnDot);

    const up = WORLD_UP.clone()
      .multiplyScalar(Math.cos(effectiveCant))
      .addScaledVector(right, Math.sin(effectiveCant) * inwardSign);
    // Re-orthogonalize against tangent for exact orthonormal basis
    up.addScaledVector(tangent, -up.dot(tangent)).normalize();
    return up;
  }

  /**
   * Determines the next forward edge after leaving `edgeId`'s `toNodeId`,
   * consulting active switch state for diverging turnouts.
   */
  getNextEdge(
    edgeId: string,
    switchStates: Readonly<Record<string, SwitchState>>
  ): string | null {
    const edge = this.edges.get(edgeId);
    if (!edge) return null;

    const toNodeId = edge.def.toNodeId;
    const sw = this.switchByNode.get(toNodeId);

    if (sw && !sw.isConverging && sw.entryEdgeId === edgeId) {
      const state = switchStates[sw.id];
      const branch = state ? state.branch : sw.defaultBranch;
      return branch === 'diverge' ? sw.divergeEdgeId : sw.mainEdgeId;
    }

    if (sw && sw.isConverging) {
      // Converging switch (e.g. SW-2): both mainEdgeId and divergeEdgeId merge into entryEdgeId
      if (edgeId === sw.mainEdgeId || edgeId === sw.divergeEdgeId) {
        return sw.entryEdgeId;
      }
    }

    const outgoing = this.outgoingByNode.get(toNodeId) ?? [];
    if (outgoing.length === 0) return null;
    if (outgoing.length === 1) return outgoing[0];

    // Prefer same loop if multiple edges leave a non-switch node
    const sameLoop = outgoing.find(
      (candidateId) => this.edges.get(candidateId)?.def.loopId === edge.def.loopId
    );
    return sameLoop ?? outgoing[0];
  }

  /**
   * Determines the preceding edge entering `edgeId`'s `fromNodeId`.
   * Uses `preferredPriorEdgeId` (from a train's traversed history) when valid,
   * otherwise selects a deterministic topological predecessor.
   */
  getPreviousEdge(edgeId: string, preferredPriorEdgeId?: string): string | null {
    const edge = this.edges.get(edgeId);
    if (!edge) return null;

    const fromNodeId = edge.def.fromNodeId;
    const incoming = this.incomingByNode.get(fromNodeId) ?? [];
    if (incoming.length === 0) return null;

    if (preferredPriorEdgeId && incoming.includes(preferredPriorEdgeId)) {
      return preferredPriorEdgeId;
    }

    const sw = this.switchByNode.get(fromNodeId);
    if (sw && sw.isConverging && sw.entryEdgeId === edgeId) {
      return sw.mainEdgeId;
    }

    const sameLoop = incoming.find(
      (candidateId) => this.edges.get(candidateId)?.def.loopId === edge.def.loopId
    );
    return sameLoop ?? incoming[0];
  }

  /**
   * Walks backward or forward from `(edgeId, distance)` by `signedOffset` along the
   * connected edge chain, wrapping seamlessly across edge transitions using the train's
   * traversed `edgeHistory` (oldest -> newest, ending with `edgeId` or prior edges).
   */
  sampleAlongChain(
    edgeId: string,
    distance: number,
    signedOffset: number,
    edgeHistory: readonly string[],
    switchStates?: Readonly<Record<string, SwitchState>>
  ): TrackSample | null {
    let curEdgeId = edgeId;
    let curDist = distance + signedOffset;

    // Track index inside edgeHistory for backward traversal
    let histIdx = edgeHistory.lastIndexOf(edgeId);
    let safetySteps = 0;

    while (safetySteps < 12) {
      safetySteps++;
      const curEdge = this.edges.get(curEdgeId);
      if (!curEdge) return null;

      if (curDist >= 0 && curDist <= curEdge.length) {
        return this.sampleEdge(curEdgeId, curDist);
      }

      if (curDist < 0) {
        // Walk backward onto predecessor edge
        let preferredPrev: string | undefined;
        if (histIdx > 0) {
          histIdx--;
          preferredPrev = edgeHistory[histIdx];
        }
        const prevEdgeId = this.getPreviousEdge(curEdgeId, preferredPrev);
        if (!prevEdgeId) {
          // Dead-end start; clamp at 0
          return this.sampleEdge(curEdgeId, 0);
        }
        const prevEdge = this.edges.get(prevEdgeId);
        if (!prevEdge) return this.sampleEdge(curEdgeId, 0);
        curEdgeId = prevEdgeId;
        curDist = prevEdge.length + curDist;
      } else {
        // curDist > curEdge.length: walk forward onto successor edge
        const nextEdgeId = switchStates
          ? this.getNextEdge(curEdgeId, switchStates)
          : this.getDefaultNextEdge(curEdgeId);
        if (!nextEdgeId) {
          // Buffer stop; clamp at edge end
          return this.sampleEdge(curEdgeId, curEdge.length);
        }
        curDist -= curEdge.length;
        curEdgeId = nextEdgeId;
      }
    }

    return this.sampleEdge(curEdgeId, Math.max(0, Math.min(curDist, this.getEdgeLength(curEdgeId))));
  }

  private getDefaultNextEdge(edgeId: string): string | null {
    const edge = this.edges.get(edgeId);
    if (!edge) return null;
    const sw = this.switchByNode.get(edge.def.toNodeId);
    if (sw && !sw.isConverging && sw.entryEdgeId === edgeId) {
      return sw.defaultBranch === 'diverge' ? sw.divergeEdgeId : sw.mainEdgeId;
    }
    if (sw && sw.isConverging && (edgeId === sw.mainEdgeId || edgeId === sw.divergeEdgeId)) {
      return sw.entryEdgeId;
    }
    const outgoing = this.outgoingByNode.get(edge.def.toNodeId) ?? [];
    return outgoing[0] ?? null;
  }

  /**
   * Returns all edge IDs covered by a train from its front nose (`headEdgeId`, `headDistance`)
   * back by `trainLength` along its traversed `edgeHistory`.
   * Always includes `headEdgeId`.
   */
  getEdgesSpannedByTrain(
    headEdgeId: string,
    headDistance: number,
    trainLength: number,
    edgeHistory: readonly string[]
  ): string[] {
    const spanned: string[] = [headEdgeId];
    let remaining = trainLength - headDistance;
    let curEdgeId = headEdgeId;
    let histIdx = edgeHistory.lastIndexOf(headEdgeId);
    let safety = 0;

    while (remaining > 1e-4 && safety < 10) {
      safety++;
      let preferredPrev: string | undefined;
      if (histIdx > 0) {
        histIdx--;
        preferredPrev = edgeHistory[histIdx];
      }
      const prevEdgeId = this.getPreviousEdge(curEdgeId, preferredPrev);
      if (!prevEdgeId) break;
      if (!spanned.includes(prevEdgeId)) {
        spanned.push(prevEdgeId);
      }
      const prevLen = this.getEdgeLength(prevEdgeId);
      remaining -= prevLen;
      curEdgeId = prevEdgeId;
    }

    return spanned;
  }

  /**
   * Computes the forward distance along the active path from `(edgeId, distance)` to a
   * target `(targetEdgeId, targetDistance)` up to `maxLookahead` world units.
   * Returns `null` if the target is not encountered within `maxLookahead`.
   */
  distanceAheadTo(
    edgeId: string,
    distance: number,
    targetEdgeId: string,
    targetDistance: number,
    maxLookahead: number,
    switchStates: Readonly<Record<string, SwitchState>>
  ): number | null {
    if (edgeId === targetEdgeId) {
      const diff = targetDistance - distance;
      if (diff >= -0.05 && diff <= maxLookahead) {
        return Math.max(0, diff);
      }
    }

    let accumulated = this.getEdgeLength(edgeId) - distance;
    let curEdgeId = edgeId;
    let hops = 0;

    while (accumulated <= maxLookahead && hops < 8) {
      hops++;
      const nextId = this.getNextEdge(curEdgeId, switchStates);
      if (!nextId) return null;

      if (nextId === targetEdgeId) {
        const total = accumulated + targetDistance;
        return total <= maxLookahead ? total : null;
      }

      accumulated += this.getEdgeLength(nextId);
      curEdgeId = nextId;
    }

    return null;
  }

  /**
   * Returns the ordered list of edges reachable ahead of `(edgeId, distance)` within
   * `maxLookahead` world units, along with the start distance of each edge relative
   * to the query point.
   */
  getEdgesAhead(
    edgeId: string,
    distance: number,
    maxLookahead: number,
    switchStates: Readonly<Record<string, SwitchState>>
  ): Array<{ edgeId: string; startDist: number; length: number }> {
    const result: Array<{ edgeId: string; startDist: number; length: number }> = [];
    const curLen = this.getEdgeLength(edgeId);
    result.push({ edgeId, startDist: -distance, length: curLen });

    let accumulated = curLen - distance;
    let curEdgeId = edgeId;
    let hops = 0;

    while (accumulated < maxLookahead && hops < 8) {
      hops++;
      const nextId = this.getNextEdge(curEdgeId, switchStates);
      if (!nextId) break;
      const nextLen = this.getEdgeLength(nextId);
      result.push({ edgeId: nextId, startDist: accumulated, length: nextLen });
      accumulated += nextLen;
      curEdgeId = nextId;
    }

    return result;
  }
}
