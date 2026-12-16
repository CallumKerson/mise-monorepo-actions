import { n as getInput, p as capture } from "./core-8827c92f.js";
import { f as formatPaths, g as releaseTagPattern, h as releaseTag, p as parsePathsFormat } from "./release-pull-requests-c018d579.js";
import path from "node:path";
// release/release-tasks.ts
/**
* Release tasks: runs a package's `next-version` or `prepare-release` task
* through mise, in the package's folder, with the `RELEASE_*` environment
*/
/**
* The `RELEASE_*` environment for the package's release of `version`. Before
* the version is known, it has no `RELEASE_VERSION`, `RELEASE_TAG` or
* `RELEASE_URL`.
*/
const releaseEnvironment = (pkg, settings, version) => {
	const environment = {
		RELEASE_NAME: pkg.name,
		RELEASE_PATHS: formatPaths(pkg, settings.pathsFormat),
		RELEASE_TAG_PATTERN: releaseTagPattern(pkg)
	};
	if (version === "") return environment;
	const tag = releaseTag(pkg, version);
	return {
		...environment,
		RELEASE_TAG: tag,
		RELEASE_URL: `${settings.repositoryUrl}/releases/tag/${tag}`,
		RELEASE_VERSION: version
	};
};
/**
* Runs the package's `task` with the `RELEASE_*` environment, adding
* `RELEASE_VERSION`, `RELEASE_TAG` and `RELEASE_URL` when `version` is given,
* and returns its trimmed stdout
*/
const runReleaseTask = async (pkg, settings, { task, version = "" }) => {
	const name = `//${pkg.isRoot ? "" : pkg.root}:${task}`;
	return (await capture("mise", ["run", name], {
		cwd: path.join(settings.dir, pkg.root),
		env: releaseEnvironment(pkg, settings, version)
	})).trim();
};
// release/settings.ts
/**
* The inputs every release action that runs a package's tasks shares
*/
/** Reads the shared release inputs, failing on a bad `paths-format` */
const readReleaseInputs = () => ({
	nextVersionTask: getInput("next-version-task", { required: true }),
	pathsFormat: parsePathsFormat(getInput("paths-format")),
	prepareReleaseTask: getInput("prepare-release-task", { required: true }),
	token: getInput("token", { required: true })
});
export { runReleaseTask as n, readReleaseInputs as t };
