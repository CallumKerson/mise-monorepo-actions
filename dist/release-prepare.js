import { a as holdsRelease, c as readPackages, i as findPendingRelease, n as runReleaseTask, o as openPullRequest, r as connect, s as openReleasePullRequest, t as readReleaseInputs } from "./settings-9fe3cd21.js";
import { a as setOutput, i as setFailed, n as getInput, r as info, u as readWorkspace } from "./core-f6e0f9fe.js";
import { s as workingTreeChanges } from "./git-2ea47508.js";
// release/prepare/main.ts
/**
* The release/prepare action: opens or updates one package's release pull
* request
*/
const nothing = {
	operation: "unchanged",
	pullRequest: null,
	version: ""
};
/** The package named `name`. Fails, naming the packages, when there is none */
const findPackage = (packages, name) => {
	const found = packages.find((pkg) => pkg.name === name) ?? null;
	if (found === null) throw new Error(`There is no package named ${name}; the packages are ${packages.map((pkg) => pkg.name).join(", ") || "none"}`);
	return found;
};
/**
* Runs `prepare-release` for `version`, and returns what it printed and the
* files it changed
*/
const writeRelease = async ({ prepareReleaseTask, settings }, pkg, version) => ({
	body: await runReleaseTask(pkg, settings, {
		task: prepareReleaseTask,
		version
	}),
	changes: await workingTreeChanges(settings.dir),
	version
});
/** Opens the package's release pull request for `release` */
const openRelease = async (github, pkg, release) => {
	const created = await openReleasePullRequest(github, pkg, release);
	info(`${pkg.name}: opened pull request #${created.number} for ${release.version}`);
	return {
		operation: "created",
		pullRequest: created,
		version: release.version
	};
};
/** Leaves the open release pull request alone if it already holds `release` */
const revisitRelease = async (github, pkg, { open, release }) => {
	const { version } = release;
	if (await holdsRelease(github, pkg, {
		pullRequest: open,
		release
	})) {
		info(`${pkg.name}: pull request #${open.number} already holds ${version}`);
		return {
			operation: "unchanged",
			pullRequest: open,
			version
		};
	}
	throw new Error(`${pkg.name}: pull request #${open.number} is out of date, and updating it isn't supported yet`);
};
/**
* Writes the release of `version` and opens its pull request, or revisits
* the open one
*/
const proposeRelease = async (preparer, pkg, version) => {
	const { github } = preparer;
	const release = await writeRelease(preparer, pkg, version);
	const open = await openPullRequest(github, pkg);
	return open === null ? openRelease(github, pkg, release) : revisitRelease(github, pkg, {
		open,
		release
	});
};
/**
* Prepares the package's release, unless it has a pending release or its
* `next-version` prints no version
*/
const preparePackage = async (preparer, pkg) => {
	const pending = await findPendingRelease(preparer.github, pkg);
	if (pending !== null) {
		info(`${pkg.name}: nothing to do, as ${pending.tag} from pull request #${pending.pullRequest.number} has no release yet`);
		return nothing;
	}
	const version = await runReleaseTask(pkg, preparer.settings, { task: preparer.nextVersionTask });
	if (version === "") {
		info(`${pkg.name}: nothing to release`);
		return nothing;
	}
	return proposeRelease(preparer, pkg, version);
};
const setOutputs = ({ operation, pullRequest, version }) => {
	setOutput("version", version);
	setOutput("pull-request-number", pullRequest?.number.toString() ?? "");
	setOutput("pull-request-url", pullRequest?.url ?? "");
	setOutput("operation", operation);
};
/** Prepares the release of the input package in the monorepo at `dir` */
const prepare = async (dir) => {
	const inputs = readReleaseInputs();
	const name = getInput("package", { required: true });
	const github = connect(inputs.token);
	const packages = readPackages(await readWorkspace(dir), {
		nextVersionTask: inputs.nextVersionTask,
		prepareReleaseTask: inputs.prepareReleaseTask,
		repositoryName: github.repository.name
	});
	const preparer = {
		github,
		nextVersionTask: inputs.nextVersionTask,
		prepareReleaseTask: inputs.prepareReleaseTask,
		settings: {
			dir,
			pathsFormat: inputs.pathsFormat,
			repositoryUrl: github.repository.url
		}
	};
	setOutputs(await preparePackage(preparer, findPackage(packages, name)));
};
const run = async () => {
	try {
		await prepare(process.env.GITHUB_WORKSPACE ?? process.cwd());
	} catch (error) {
		setFailed(error instanceof Error ? error : String(error));
	}
};
// release/prepare/index.ts
/**
* The release/prepare action's entry point, which only runs it
*/
await run();
export {};
