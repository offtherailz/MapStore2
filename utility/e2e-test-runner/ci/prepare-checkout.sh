#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# prepare-checkout.sh — make a MapStore2 checkout runnable by the E2E runner.
#
# The scheduled workflow tests a MapStore2 branch (master, a stable branch) that does
# not contain the E2E runner yet. This script copies the runner, and the few repository
# files it needs that the branch lacks, from a checkout of the runner source into the
# MapStore2 checkout, then installs the Playwright test package of the runner.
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
PLAYWRIGHT_VERSION="${PLAYWRIGHT_VERSION:-1.64.0}"

rm -rf "${TARGET}/utility/e2e-test-runner"
mkdir -p "${TARGET}/utility"
cp -R "${SOURCE}/utility/e2e-test-runner" "${TARGET}/utility/"
rm -rf "${TARGET}/utility/e2e-test-runner/node_modules" "${TARGET}/utility/e2e-test-runner/.tmp"
cp "${SOURCE}/docker/postgres/Dockerfile" "${TARGET}/docker/postgres/Dockerfile"

# The runner resolves @playwright/test from its own folder, so it needs no dependency
# of the MapStore2 package.json.
# REPORTER_PACKAGES: the packages of the reporters of E2E_REPORTERS, installed with it.
# shellcheck disable=SC2086
npm install --prefix "${TARGET}/utility/e2e-test-runner" --no-save --no-package-lock \
    "@playwright/test@${PLAYWRIGHT_VERSION}" ${REPORTER_PACKAGES:-}

echo "Runner from $(git -C "${SOURCE}" rev-parse --short HEAD) copied into MapStore2 $(git -C "${TARGET}" rev-parse --short HEAD)"
