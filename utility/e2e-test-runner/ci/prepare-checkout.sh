#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# prepare-checkout.sh — make a MapStore2 checkout runnable by the E2E runner.
#
# The scheduled workflow tests a MapStore2 branch (master, a stable branch) that does
# not contain the E2E runner yet. This script copies the runner, and the few repository
# files it needs that the branch lacks, from a checkout of the runner source into the
# MapStore2 checkout, then installs the packages of the runner from its lock file.
#
# Usage: prepare-checkout.sh <mapstore2-checkout> <runner-source-checkout>
#
# Copied from the runner source:
#   utility/e2e-test-runner/   the runner, its suites and its profiles
#   docker/postgres/Dockerfile the PostGIS image of the stacks, whose build on the
#                              MapStore2 branches still installs packages from a
#                              repository that is gone
# ---------------------------------------------------------------------------

set -euo pipefail

TARGET="${1:?MapStore2 checkout}"
SOURCE="${2:?runner source checkout}"

rm -rf "${TARGET}/utility/e2e-test-runner"
mkdir -p "${TARGET}/utility"
cp -R "${SOURCE}/utility/e2e-test-runner" "${TARGET}/utility/"
rm -rf "${TARGET}/utility/e2e-test-runner/node_modules" "${TARGET}/utility/e2e-test-runner/.tmp"
cp "${SOURCE}/docker/postgres/Dockerfile" "${TARGET}/docker/postgres/Dockerfile"

# The runner is a package of its own: Playwright and the reporters of E2E_REPORTERS come
# from its package.json, at the versions of its lock file, and nothing from the
# MapStore2 package.json is needed.
npm ci --prefix "${TARGET}/utility/e2e-test-runner"

echo "Runner from $(git -C "${SOURCE}" rev-parse --short HEAD) copied into MapStore2 $(git -C "${TARGET}" rev-parse --short HEAD)"
