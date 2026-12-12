// A weighted, DIRECTED road graph.
//
// Directed matters for real roads: a one-way street is an edge that exists
// in one direction only, so A→B can be routable while B→A is not. Every
// edge carries both its length (metres) and an estimated travel time
// (seconds); the router can optimise for either.
//
// For now the graph is held in memory and built by hand or from a simple
// edge list. In Module 1's later steps it's populated from the
// OpenStreetMap Sri Lanka extract, and nearestNode() is backed by a PostGIS
// spatial index instead of the linear scan used here.

export type NodeId = number;

export type GeoPoint = {
  lat: number;
  lng: number;
};

export type Edge = {
  to: NodeId;
  distanceMeters: number;
  timeSeconds: number;
};

// Mean Earth radius in metres, used by the haversine great-circle distance.
const EARTH_RADIUS_M = 6_371_000;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

// Great-circle distance between two lat/lng points, in metres. This is the
// straight-line ("as the crow flies") distance; it's used both to weight
// synthetic edges and, later, as the A* heuristic — it never overestimates
// real road distance, which is exactly what A* needs to stay correct.
export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);

  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);

  const h =
    sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;

  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export class RoadGraph {
  private readonly nodes = new Map<NodeId, GeoPoint>();
  private readonly adjacency = new Map<NodeId, Edge[]>();

  addNode(id: NodeId, lat: number, lng: number): void {
    this.nodes.set(id, { lat, lng });
    if (!this.adjacency.has(id)) {
      this.adjacency.set(id, []);
    }
  }

  // Adds a directed edge from -> to. Pass bidirectional: true for a normal
  // two-way street (adds the reverse edge with the same cost); leave it off
  // for a one-way street.
  addEdge(
    from: NodeId,
    to: NodeId,
    options: {
      distanceMeters?: number;
      timeSeconds?: number;
      bidirectional?: boolean;
      // Metres per second used to derive a time when none is given.
      // ~11 m/s ≈ 40 km/h, a reasonable urban default.
      speedMetersPerSecond?: number;
    } = {},
  ): void {
    const fromPoint = this.nodes.get(from);
    const toPoint = this.nodes.get(to);

    if (!fromPoint || !toPoint) {
      throw new Error(
        `Cannot add edge ${from}->${to}: both nodes must be added first.`,
      );
    }

    const speed = options.speedMetersPerSecond ?? 11;
    const distanceMeters =
      options.distanceMeters ?? haversineMeters(fromPoint, toPoint);
    const timeSeconds = options.timeSeconds ?? distanceMeters / speed;

    this.adjacency.get(from)!.push({ to, distanceMeters, timeSeconds });

    if (options.bidirectional) {
      this.adjacency.get(to)!.push({ to: from, distanceMeters, timeSeconds });
    }
  }

  neighbors(id: NodeId): readonly Edge[] {
    return this.adjacency.get(id) ?? [];
  }

  getPoint(id: NodeId): GeoPoint | undefined {
    return this.nodes.get(id);
  }

  hasNode(id: NodeId): boolean {
    return this.nodes.has(id);
  }

  get nodeCount(): number {
    return this.nodes.size;
  }

  get edgeCount(): number {
    let total = 0;
    for (const edges of this.adjacency.values()) {
      total += edges.length;
    }
    return total;
  }

  // Finds the graph node closest to a given lat/lng — the entry point for a
  // real request, which arrives as GPS coordinates, not a node id. This is a
  // linear scan (O(n)); it's replaced by a PostGIS spatial-index lookup once
  // the graph is loaded from OpenStreetMap.
  nearestNode(point: GeoPoint): NodeId | null {
    let best: NodeId | null = null;
    let bestDistance = Infinity;

    for (const [id, nodePoint] of this.nodes) {
      const distance = haversineMeters(point, nodePoint);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = id;
      }
    }

    return best;
  }
}
