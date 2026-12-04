# Nightly E2E outside MapStore2

Files for a public repository of its own that runs the E2E suite every night against
MapStore2 `master` and its latest stable branch, before the runner is part of MapStore2.

| File | Goes to |
| --- | --- |
| `e2e-nightly.yml` | `.github/workflows/e2e-nightly.yml` |
| `prepare-checkout.sh` | the repository root |

How a run works:

1. A job per branch and profile checks out MapStore2 at that branch, and the runner from
   `RUNNER_REPO`/`RUNNER_REF` (the branch where the runner is developed).
2. `prepare-checkout.sh` copies `utility/e2e-test-runner` and `docker/postgres/Dockerfile`
   into the MapStore2 checkout and installs the packages of the runner (Playwright and
   the reporters) from its `package-lock.json`.
3. `e2e-docker.sh --image` runs the profile against the nightly image of the branch
   (`geosolutionsit/mapstore2:master-dev`, `<branch>-qa`, and their `-ldap` variants for
   the ldap profile), so no WAR is built.
4. Each job writes its results in its summary (from the CTRF report) and uploads the
   Playwright, JUnit, CTRF and Allure results with the Docker logs.
5. A last job builds one Allure report per tested branch, with all its profiles
   (`allure-reports` artifact); a failed night opens, or comments, the `e2e-nightly` issue
   of the repository.

The workflow keeps, per tested branch, the known issues (`KNOWN_ISSUES_*`) and the features
only that branch has (`FEATURES_*`).

Run the same thing locally from a MapStore2 checkout:

```bash
bash prepare-checkout.sh <mapstore2-checkout> <runner-checkout>
cd <mapstore2-checkout>
bash utility/e2e-test-runner/e2e-docker.sh --profiles base --image geosolutionsit/mapstore2:master-dev
```
