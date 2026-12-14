#!/usr/bin/env bash
#
# Copies a geographic subset of the OSM road network between databases.
#
# The full Sri Lanka import is ~1.5 GB across road_nodes and road_edges,
# which exceeds a 1 GB hosted storage tier, and buildGraphFromDb() loads
# every edge into memory, which exceeds a 512 MB instance. Clipping to the
# commute corridor fixes both while keeping real routing where it is used.
#
# Only road_nodes and road_edges are touched. No user, trip or other
# application data is read or written.
#
# Usage:
#   ./scripts/road-subset.sh export                 # local DB -> ./road-subset/
#   ./scripts/road-subset.sh import "$TARGET_URL"   # ./road-subset/ -> target
#
# export reads DATABASE_URL from the environment or .env.
# import takes the target connection string as its argument so a production
# URL is never written into a file.
#
# The bounding box defaults to Colombo metro and can be overridden:
#   BBOX_S=6.75 BBOX_N=7.10 BBOX_W=79.80 BBOX_E=80.05
set -euo pipefail

MODE="${1:-}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$HERE/road-subset"

# Colombo metro: Fort, Rajagiriya, Borella, Kotte, Dehiwala, Moratuwa,
# Kadawatha. Roughly 2.3% of the national network by edge count.
BBOX_S="${BBOX_S:-6.75}"
BBOX_N="${BBOX_N:-7.10}"
BBOX_W="${BBOX_W:-79.80}"
BBOX_E="${BBOX_E:-80.05}"

IN_BBOX="lat BETWEEN $BBOX_S AND $BBOX_N AND lng BETWEEN $BBOX_W AND $BBOX_E"

die() { echo "error: $*" >&2; exit 1; }

case "$MODE" in
  export)
    if [ -z "${DATABASE_URL:-}" ] && [ -f "$HERE/.env" ]; then
      DATABASE_URL="$(grep -E '^DATABASE_URL=' "$HERE/.env" | head -1 | cut -d= -f2-)"
    fi
    [ -n "${DATABASE_URL:-}" ] || die "DATABASE_URL is not set"

    mkdir -p "$OUT"
    echo "Exporting bbox ${BBOX_S},${BBOX_W} .. ${BBOX_N},${BBOX_E}"

    # geog is recomputed on import from lat/lng rather than exported, which
    # keeps the file a few hundred MB smaller than dumping the WKB.
    psql "$DATABASE_URL" --quiet --no-psqlrc <<SQL
\copy (SELECT id, lat, lng FROM road_nodes WHERE $IN_BBOX ORDER BY id) TO '$OUT/road_nodes.csv' CSV
SQL

    # Both endpoints must be inside the box: road_edges.from_node and
    # to_node are foreign keys to road_nodes, so an edge leaving the box
    # would fail to import. This drops a few hundred boundary edges.
    psql "$DATABASE_URL" --quiet --no-psqlrc <<SQL
\copy (SELECT e.from_node, e.to_node, e.distance_meters, e.time_seconds FROM road_edges e WHERE EXISTS (SELECT 1 FROM road_nodes a WHERE a.id = e.from_node AND a.$IN_BBOX) AND EXISTS (SELECT 1 FROM road_nodes b WHERE b.id = e.to_node AND b.$IN_BBOX)) TO '$OUT/road_edges.csv' CSV
SQL

    echo "nodes: $(wc -l < "$OUT/road_nodes.csv" | tr -d ' ') rows, $(du -h "$OUT/road_nodes.csv" | cut -f1)"
    echo "edges: $(wc -l < "$OUT/road_edges.csv" | tr -d ' ') rows, $(du -h "$OUT/road_edges.csv" | cut -f1)"
    echo "Written to $OUT"
    ;;

  import)
    TARGET="${2:-}"
    [ -n "$TARGET" ] || die "usage: $0 import \"postgresql://...\""
    [ -f "$OUT/road_nodes.csv" ] || die "run '$0 export' first"

    echo "Importing into the target database..."

    # Staging tables, then an INSERT that builds geog, because \copy cannot
    # call a function. road_edges.id is GENERATED ALWAYS AS IDENTITY, so the
    # insert omits it and lets the target assign its own.
    psql "$TARGET" --quiet --no-psqlrc --single-transaction <<SQL
\set ON_ERROR_STOP on

CREATE TEMP TABLE node_in (id bigint, lat double precision, lng double precision);
\copy node_in FROM '$OUT/road_nodes.csv' CSV

INSERT INTO road_nodes (id, lat, lng, geog)
SELECT id, lat, lng, ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography
FROM node_in
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE edge_in (
  from_node bigint, to_node bigint,
  distance_meters double precision, time_seconds double precision
);
\copy edge_in FROM '$OUT/road_edges.csv' CSV

INSERT INTO road_edges (from_node, to_node, distance_meters, time_seconds)
SELECT from_node, to_node, distance_meters, time_seconds FROM edge_in;

ANALYZE road_nodes;
ANALYZE road_edges;
SQL

    psql "$TARGET" --quiet --no-psqlrc --tuples-only <<'SQL'
SELECT 'imported nodes: ' || count(*) FROM road_nodes;
SELECT 'imported edges: ' || count(*) FROM road_edges;
SELECT 'road tables on disk: ' || pg_size_pretty(
  pg_total_relation_size('road_nodes') + pg_total_relation_size('road_edges'));
SQL
    ;;

  *)
    die "usage: $0 export | import \"postgresql://...\""
    ;;
esac
