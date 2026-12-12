# Cut a release

## Set up the registries

In JSR, create `@posaune0423/gta` if needed and link it to `posaune0423/graph-context-analyzer`.
[JSR publishing setup](https://jsr.io/docs/publishing-packages#publishing-from-github-actions)

If `@posaune0423/gta` does not exist on npm, sign in to npm with `npm login` and create it by staging a prerelease.
Leave the prerelease pending so `0.1.0` can be the first published version. The version update below only affects the
generated package in `dist/npm`.
[npm staged package creation](https://blog.github.com/changelog/2026-10-02-npm-staged-publishing-now-supports-creating-new-packages/)

```sh
deno task npm:build
(cd dist/npm && npm pkg set version=0.1.0-bootstrap)
npm stage publish ./dist/npm --tag bootstrap --access public
```

In the npm package settings, add a GitHub Actions trusted publisher for owner `posaune0423`, repository
`graph-context-analyzer`, and workflow `publish.yml`. Leave the environment blank and allow `npm publish`. Push the
release tag within two days of adding the publisher. After `0.1.0` publishes, discard the bootstrap stage if you created
one. [npm trusted publishing setup](https://docs.npmjs.com/trusted-publishers/#configuring-trusted-publishing)

## Set up changelog pull requests

In **Settings → Actions → General → Workflow permissions**, enable **Allow GitHub Actions to create and approve pull
requests**. The release workflow uses its GitHub token to open a changelog pull request. It runs CI on the pull request's
head commit and reports the required `check` status automatically.

## Tag main

For a new version, update `version` in `deno.json` and merge the change into `main`. The npm build reads the same field.
For `v0.1.0`, `deno.json` already has the matching version.

After the release workflow is on `main`, update your checkout, check it, and push the release tag.

```sh
git switch main
git pull --ff-only origin main
deno task check
git tag -a v0.1.0 -m "v0.1.0"
git push origin refs/tags/v0.1.0
```

The `publish` workflow compares the tag with `deno.json` and the built npm manifest before running `deno task check` and
the package checks. It generates release notes from Conventional Commits since the previous stable tag on the branch.
For the first release, the history starts at the commit that introduced the standalone gta CLI.

`deno task jsr:check` builds the board template into `dist/jsr`, runs the staged CLI, and checks the JSR package with
`deno publish --dry-run`. Users receive the bundled board with its styles and images already embedded.

After GitHub creates the release, the existing OIDC jobs publish to JSR and npm. A separate job opens a pull request
that updates `CHANGELOG.md` through the tag. Review and merge that pull request after its checks pass.

If a release job fails, fix the cause and use **Re-run failed jobs** on the tag workflow. The changelog pull request's
`check` status links to that workflow run.
