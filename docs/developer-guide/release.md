# How to release

To create a new MapStore release, you need to:

- Create an issue of type `Mapstore Release` on GitHub by clicking [here](https://github.com/geosolutions-it/MapStore2/issues/new?assignees=&labels=internal&template=release_steps.md&title=) with the title of the release.
- Follow the checklist in the issue created.

Here below some details about changelog generation and naming conventions.

## Naming conventions

A release is named after the version of its Maven modules and `package.json`, `MAJOR.MINOR.PATCH`. All the modules, GeoStore and the HTTP proxy included, share this version.

### release and tag

- **vMAJOR.MINOR.PATCH** name of the release and tag (e.g. `v3.1.0`)
- **MINOR** increases with every major release, the one that creates a new stable branch from `master` (e.g. `3.0.0`, `3.1.0`, `3.2.0`); the **Cut Release Branch** workflow increments it on `master`
- **PATCH** increases with every minor release, the fix releases of a stable branch (e.g. `3.1.1`, `3.1.2`)
- **MAJOR** changes only by an explicit decision, for exceptional changes (e.g. `4.0.0`): set it by hand on `master` before cutting the branch

Between two releases the modules have the next version with `-SNAPSHOT` (e.g. `3.2.0-SNAPSHOT` on `master`, `3.1.2-SNAPSHOT` on the `3.1.x` branch).

### stable branch

- **MAJOR.MINOR.x** name of stable branch (e.g. `3.1.x`), where `x` is the fixed text `x`

!!! note
    Up to the 2026.03.xx series, releases were named `vYYYY.XX.mm` (year, number of the release in the year, minor release, e.g. `v2026.03.01`) and stable branches `YYYY.XX.xx` (e.g. `2026.03.xx`). The first release named after the version is `3.0.0`.

## Release procedure details

### Github actions

The github actions are configured to automate the release process.

In particular the process is composed by 4 steps:

- **Cut Release Branch** creates a new branch from master with the name of the stable branch
- **Prepare Release** updates the version of the packages and creates the changelog
- **Create Release** creates the github draft release
- **Post Release** restores the snapshots

In this process the user has to manually finalize the release by adding the release description and the binaries to the release.
Everything is listed in the checklist of the issue created at the beginning.

Here a flow chart that describes the process:

```mermaid
flowchart TD
    Issue[Create MapStore Release Issue] --> X[...]
    X --> Cut
    Cut[[GH Action: Cut Release Branch]] -->|
    create branch
    PR to master with packages versions update
    | Update[[GH Action: Update dependencies versions]] -->|
        fix the version of the print lib
        excluding snapshots
    | Fixes
    Fixes[Fixes...] --> Tests[Tests...]
    Tests --> start(((start release)))
    start --> PrepareRelease
    PrepareRelease[[GH Action: Prepare Release]] --> |
    Fix versions
    Changelog
    Tag
    PR to master with changelog updates
    | CreateRelease
    CreateRelease[[GH Action: Create Release]] --> |
        Create github Release
        generate binaries to attach to the release
    |release
    release((release
    created)) -->PostRelease[[Post Release]]
    PostRelease[[GH Action: Post Release]]  --> |
        restores snapshots
    | finish(((end)))
    release --> FinalizeRelease[Finalize release manually]
    FinalizeRelease -->|
        refine release description with features
        docker
        jenkins
        communication...
    | Publish
    finish -- next minor release --> Fixes
```

### Git graph structure

The procedure produces the following git graph structure:

```mermaid
gitGraph TB:
    commit
    branch 3.1.x
    checkout 3.1.x
    commit id: "3.1 initial commit"
    checkout main
    commit id: "bump-3.2.0-SNAPSHOT"
    commit id: "feature-1"
    commit id: "fix-1"
    checkout 3.1.x
    cherry-pick id:"fix-1"
    commit id: "fix-versions-1+changelog"
    commit id: "3.1.0-release" tag: "v3.1.0"
    commit id: "restore-snaphots-3.1.1-SNAPSHOT"
    checkout main
    commit id: "Changelog for version v3.1.0"
    commit id: "fix-2"
    commit id: "feature-2"
    commit id: "feature-3"
    checkout 3.1.x
    cherry-pick id:"fix-2"
    commit id: "fix-versions-2+changelog"
    commit id: "3.1.1-release" tag: "v3.1.1"
    commit id: "restore-snaphots-3.1.2-SNAPSHOT"
    checkout main
    commit id: "Changelog for version v3.1.1"
    commit
    commit
    branch 3.2.x
    checkout 3.2.x
    commit id: "3.2 initial commit"
    checkout main
    commit id: "fix-3"
    checkout 3.2.x
    cherry-pick id:"fix-3"
```

### Changelog generation

The changelog generation is now automated. Anyway it is possible to generate the changelog manually by running the following command:

```sh
npm run generate:changelog <oldReleaseNumber>  <newReleaseNumber>

# usage
# e.g. npm run generate:changelog 3.1.0 3.2.0
```

This produces some text that can be used to update the changelog file.

### Handling errors

If in a certain point we notice some errors, the separation of the tasks allows to restart the process from the point where the error occurred.

For instance if after tag creation we notice some problem or we have some failures, we can fix the problem, delete and recreate the tag manually and recreate the release by running the `Create Release` action.

### Testing and fixing release procedure

For testing and fixing the release procedure it is possible to run the release procedure on your fork.
anyway "Create, Prepare and Post Release" actions are configured to run only on the main repository. This is done to avoid that the release procedure is triggered automatically by forks in some cases.
So on your fork you will need to manually edit the workflow files to enable the actions to run on your fork.

In particular you will need to edit some lines like this:

```yaml
if:  ${{ github.event_name == 'push' && github.repository == 'geosolutions-it/MapStore2' }}
```

Removing the condition or changing the repository name.
