import { _ as SkipReleaseError, a as findPendingRelease, m as readPackages, n as openReleasePullRequest, o as isInMergeQueue, r as updateReleasePullRequest, s as openPullRequest, t as holdsRelease, v as connect, y as releaseBaseHead } from "./release-pull-requests-c018d579.js";
import { n as runReleaseTask, t as readReleaseInputs } from "./settings-06e9d2be.js";
import { a as isClean, c as workingTreeChanges, n as commitOf } from "./git-72aaa437.js";
import { a as setOutput, d as readWorkspace, i as setFailed, n as getInput, o as warning, r as info } from "./core-8827c92f.js";
import { t as checkMise } from "./mise-a9397445.js";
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
	const found = packages.find((pkg) => pkg.name === name);
	if (!found) throw new Error(`There is no package named ${name}; the packages are ${packages.map((pkg) => pkg.name).join(", ") || "none"}`);
	return found;
};
/** Protect local edits before each task and keep next-version output out of the release */
const requireCleanCheckout = async ({ settings, nextVersionTask }, pkg) => {
	if (!await isClean(settings.dir)) throw new Error(`${pkg.name}: run release/prepare in a clean checkout. Ensure setup and ${nextVersionTask} leave no staged, unstaged or untracked changes.`);
};
/**
* Runs `prepare-release` for `version`, and returns what it printed and the
* files it changed
*/
const writeRelease = async ({ prepareReleaseTask, settings }, pkg, { base, version }) => ({
	base,
	body: await runReleaseTask(pkg, settings, {
		task: prepareReleaseTask,
		version
	}),
	changes: await workingTreeChanges(settings.dir),
	version
});
/** Warns when a release write was skipped. Rethrows any other error. */
const skipWrite = (pkg, error, outcome) => {
	if (!(error instanceof SkipReleaseError)) throw error;
	warning(`${pkg.name}: skipped, as ${error.message}`);
	return {
		...outcome,
		operation: "skipped"
	};
};
/**
* Opens the package's release pull request for `release`. Skips it when
* GitHub refuses to reset a release branch left from an earlier release.
*/
const openRelease = async (github, pkg, release) => {
	const { version } = release;
	try {
		const created = await openReleasePullRequest(github, pkg, release);
		info(`${pkg.name}: opened pull request #${created.number} for ${version}`);
		return {
			operation: "created",
			pullRequest: created,
			version
		};
	} catch (error) {
		return skipWrite(pkg, error, {
			pullRequest: null,
			version
		});
	}
};
/**
* Updates the open release pull request to hold `release`. Skips it when
* GitHub refuses to reset its branch, so the next push retries it.
*/
const updateRelease = async (github, pkg, { open, release }) => {
	const { version } = release;
	try {
		const updated = await updateReleasePullRequest(github, pkg, {
			pullRequest: open,
			release
		});
		info(`${pkg.name}: updated pull request #${open.number} for ${version}`);
		return {
			operation: "updated",
			pullRequest: updated,
			version
		};
	} catch (error) {
		return skipWrite(pkg, error, {
			pullRequest: open,
			version
		});
	}
};
/**
* Updates the open release pull request to hold `release`, unless it already
* does, has been retargeted to a new default branch or is in a merge queue
*/
const revisitRelease = async (github, pkg, { open, release }) => {
	const { version } = release;
	const skip = (reason) => {
		warning(`${pkg.name}: skipped, as ${reason}`);
		return {
			operation: "skipped",
			pullRequest: open,
			version
		};
	};
	if (open.base !== release.base.branch) return skip("the default branch changed during preparation");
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
	if (await isInMergeQueue(github, open)) return skip(`pull request #${open.number} is in a merge queue`);
	return updateRelease(github, pkg, {
		open,
		release
	});
};
/**
* Writes the release of `version` and opens its pull request, or revisits
* the open one. Skips it when the checkout isn't the default branch's head,
* so stale files never reach the pull request: the run for the newer push
* prepares the release instead.
*/
const proposeRelease = async (preparer, pkg, version) => {
	const { github } = preparer;
	const base = await releaseBaseHead(github);
	if (await commitOf(preparer.settings.dir, "HEAD") !== base.sha) {
		warning(`${pkg.name}: skipped, as the checkout isn't ${base.branch}'s head, ${base.sha}; the run for that push prepares the release`);
		return {
			operation: "skipped",
			pullRequest: null,
			version
		};
	}
	await requireCleanCheckout(preparer, pkg);
	const release = await writeRelease(preparer, pkg, {
		base,
		version
	});
	const open = await openPullRequest(github, pkg, release.base.branch);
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
		info(`${pkg.name}: skipped, as ${pending.tag} from pull request #${pending.pullRequest.number} has no release yet`);
		return nothing;
	}
	await requireCleanCheckout(preparer, pkg);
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
	await checkMise(dir);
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
