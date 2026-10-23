#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# seed.sh — base rule of the GeoFence integrated in GeoServer.
#
# Without rules GeoFence denies every request that is not of the GeoServer
# administrator. A rule allowing everything, with the lowest priority, keeps the
# layers open as on the geoserver profile: the rules the suites create take
# precedence over it.
#
# Idempotent: the rule is added only when GeoFence has none at that priority.
#
# Usage: seed.sh [GEOSERVER_URL]
#   GEOSERVER_URL defaults to http://localhost:8082/geoserver
# ---------------------------------------------------------------------------

set -euo pipefail

GS_URL="${1:-http://localhost:8082/geoserver}"
GS_USER="${GEOSERVER_ADMIN_USER:-admin}"
GS_PASSWORD="${GEOSERVER_ADMIN_PASSWORD:-geoserver}"
BASE_PRIORITY=9999

rules=$(curl -fsS -u "${GS_USER}:${GS_PASSWORD}" "${GS_URL}/rest/geofence/rules.json")
if grep -q "\"priority\":${BASE_PRIORITY}" <<<"$rules"; then
    echo "  GeoFence base rule present"
    exit 0
fi
curl -fsS -o /dev/null -u "${GS_USER}:${GS_PASSWORD}" -X POST -H "Content-Type: application/json" \
    -d "{\"Rule\":{\"priority\":${BASE_PRIORITY},\"access\":\"ALLOW\"}}" "${GS_URL}/rest/geofence/rules"
echo "  GeoFence base rule added: allow all, priority ${BASE_PRIORITY}"
