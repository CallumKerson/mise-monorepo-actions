import { SkipReleaseError, capture, connect, enableAutoMerge, findPendingRelease, forPackage, getInput, holdsRelease, info, isInMergeQueue, mergeMethods, openPullRequest, openReleasePullRequest, readPackages, readWorkspace, releaseBaseHead, setFailed, setOutput, updateReleasePullRequest, warning } from "./core-347663be.js";
import { readNextVersion, readReleaseInputs, runReleaseTask } from "./settings-06e9d2be.js";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { checkMise } from "./mise-a9397445.js";
// shared/git.ts
/** The paths git prints with `-z`, NUL-separated and unquoted */
const paths = async (dir, ...args) => (await capture("git", [
	"-c",
	"core.quotePath=false",
	...args,
	"-z"
], { cwd: dir })).split("\0").filter((file) => file !== "");
/**
* The SHA of the commit `revision` names in the clone, or empty when there is
* none. `revision` is never read as an option, even when it starts with `-`.
*/
const commitOf = async (dir, revision) => {
	try {
		return (await capture("git", [
			"rev-parse",
			"--verify",
			"--quiet",
			"--end-of-options",
			`${revision}^{commit}`
		], { cwd: dir })).trim();
	} catch {
		return "";
	}
};
// release/working-tree.ts
/** Check the index and working tree even if git normally hides untracked files */
const isClean = async (dir) => (await paths(dir, "status", "--porcelain", "--untracked-files=normal")).length === 0;
/** The mode in HEAD and the resulting mode for each changed tracked path. */
const trackedChanges = async (dir) => {
	const entries = (await paths(dir, "-c", "core.filemode=true", "diff", "--raw", "--no-ext-diff", "--no-renames", "HEAD")).values();
	const changes = /* @__PURE__ */ new Map();
	for (const header of entries) {
		const file = entries.next();
		const [before, after] = header.slice(1).split(" ");
		if (file.done === true || !before || !after) throw new Error("Git returned an incomplete working tree change");
		changes.set(file.value, {
			after,
			before
		});
	}
	return changes;
};
const absentMode = "000000";
const normalFileMode = "100644";
const submoduleMode = "160000";
const executableBits = 73;
const changedPath = async (fullPath) => lstat(fullPath).catch((error) => {
	const { code } = error;
	if (code === "ENOENT" || code === "ENOTDIR") return null;
	throw error;
});
const unsupportedChange = (file, reason) => {
	throw new Error(`Cannot commit release change to ${file}: ${reason}. The signed commit API only accepts regular, non-executable file contents.`);
};
const executable = (mode) => (mode & executableBits) !== 0;
const unsupportedReason = async (fullPath, stat, change) => {
	if (stat.isSymbolicLink() || await realpath(fullPath) !== fullPath) return "symbolic links are unsupported";
	if (!stat.isFile() || change?.after === submoduleMode) return "the path is not a regular file";
	if (executable(stat.mode) || change && ![absentMode, normalFileMode].includes(change.before)) return "the file mode cannot be preserved";
	return null;
};
const readChangedFile = async (dir, file, change) => {
	const fullPath = path.join(dir, file);
	const stat = await changedPath(fullPath);
	if (stat === null || stat.isDirectory() && change?.after === absentMode) return null;
	const reason = await unsupportedReason(fullPath, stat, change);
	if (reason !== null) return unsupportedChange(file, reason);
	return readFile(fullPath);
};
/**
* The files in `dir`'s working tree that differ from HEAD, staged or not,
* plus untracked files git doesn't ignore, sorted by path. A rename is a
* deletion and an addition. Reject modes the signed commit API can't write.
*/
const workingTreeChanges = async (dir) => {
	const [changed, untracked, root] = await Promise.all([
		trackedChanges(dir),
		paths(dir, "ls-files", "--others", "--exclude-standard", "--full-name"),
		realpath(dir)
	]);
	const files = [.../* @__PURE__ */ new Set([...changed.keys(), ...untracked])].toSorted();
	const read = await Promise.all(files.map(async (file) => ({
		contents: await readChangedFile(root, file, changed.get(file)),
		path: file
	})));
	return {
		additions: read.flatMap(({ contents, path: file }) => contents === null ? [] : [{
			contents,
			path: file
		}]),
		deletions: read.filter(({ contents }) => contents === null).map((file) => file.path)
	};
};
// release/propose/main.ts
/**
* The release/propose action: opens or updates one package's release pull
* request
*/
const autoMerges = ["auto", ...mergeMethods];
const nothing = {
	operation: "unchanged",
	pullRequest: null,
	version: ""
};
/** The `auto-merge` input, or null when it is empty. Fails on a bad one. */
const readAutoMerge = () => {
	const input = getInput("auto-merge");
	const method = autoMerges.find((known) => known === input) ?? null;
	if (input !== "" && method === null) throw new Error(`auto-merge is ${input}, but must be empty or one of ${autoMerges.join(", ")}`);
	return method;
};
/** The package named `name`. Fails, naming the packages, when there is none */
const findPackage = (packages, name) => {
	const found = packages.find((pkg) => pkg.name === name);
	if (!found) throw new Error(`There is no package named ${name}; the packages are ${packages.map((pkg) => pkg.name).join(", ") || "none"}`);
	return found;
};
/** Protect local edits before each task and keep next-version output out of the release */
const requireCleanCheckout = async ({ settings, nextVersionTask }) => {
	if (!await isClean(settings.dir)) throw new Error(`Run release/propose in a clean checkout. Ensure setup and ${nextVersionTask} leave no staged, unstaged or untracked changes.`);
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
* Turns on auto-merge for the new release pull request, if asked to. Only
* warns when GitHub refuses, as the pull request can still be merged by hand.
*/
const autoMergeRelease = async ({ autoMerge, github }, pkg, created) => {
	if (autoMerge === null) return;
	try {
		const method = await enableAutoMerge(github, created, autoMerge);
		info(method === null ? `${pkg.name}: pull request #${created.number} joins the merge queue once it is ready` : `${pkg.name}: turned on auto-merge for pull request #${created.number}, with the ${method} method`);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		warning(`${pkg.name}: could not turn on auto-merge for pull request #${created.number}, so turn it on or merge it by hand: ${reason}`);
	}
};
/**
* Opens the package's release pull request for `release`. Skips it when
* GitHub refuses to reset a release branch left from an earlier release.
*/
const openRelease = async (proposer, pkg, release) => {
	const { version } = release;
	try {
		const created = await openReleasePullRequest(proposer.github, pkg, release);
		info(`${pkg.name}: opened pull request #${created.number} for ${version}`);
		await autoMergeRelease(proposer, pkg, created);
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
* proposes the release instead.
*/
const proposeRelease = async (proposer, pkg, version) => {
	const { github } = proposer;
	const base = await releaseBaseHead(github);
	if (await commitOf(proposer.settings.dir, "HEAD") !== base.sha) {
		warning(`${pkg.name}: skipped, as the checkout isn't ${base.branch}'s head, ${base.sha}; the run for that push proposes the release`);
		return {
			operation: "skipped",
			pullRequest: null,
			version
		};
	}
	await requireCleanCheckout(proposer);
	const release = await writeRelease(proposer, pkg, {
		base,
		version
	});
	const open = await openPullRequest(github, pkg, release.base.branch);
	return open === null ? openRelease(proposer, pkg, release) : revisitRelease(github, pkg, {
		open,
		release
	});
};
/**
* Proposes the package's release, unless it has a pending release or its
* `next-version` prints no version
*/
const proposePackage = async (proposer, pkg) => {
	const pending = await findPendingRelease(proposer.github, pkg);
	if (pending !== null) {
		info(`${pkg.name}: skipped, as ${pending.tag} from pull request #${pending.pullRequest.number} has no published release yet`);
		return nothing;
	}
	await requireCleanCheckout(proposer);
	const version = await readNextVersion(pkg, proposer.settings, proposer.nextVersionTask);
	if (version === "") {
		info(`${pkg.name}: nothing to release`);
		return nothing;
	}
	return proposeRelease(proposer, pkg, version);
};
const setOutputs = ({ operation, pullRequest, version }) => {
	setOutput("version", version);
	setOutput("pull-request-number", pullRequest?.number.toString() ?? "");
	setOutput("pull-request-url", pullRequest?.url ?? "");
	setOutput("operation", operation);
};
/** Proposes the release of the input package in the monorepo at `dir` */
const propose = async (dir) => {
	await checkMise(dir);
	const inputs = readReleaseInputs();
	const autoMerge = readAutoMerge();
	const name = getInput("package", { required: true });
	const github = connect(inputs.token);
	const packages = readPackages(await readWorkspace(dir), {
		nextVersionTask: inputs.nextVersionTask,
		prepareReleaseTask: inputs.prepareReleaseTask,
		repositoryName: github.repository.name
	});
	const proposer = {
		autoMerge,
		github,
		nextVersionTask: inputs.nextVersionTask,
		prepareReleaseTask: inputs.prepareReleaseTask,
		settings: {
			dir,
			pathsFormat: inputs.pathsFormat,
			repositoryUrl: github.repository.url
		}
	};
	const pkg = findPackage(packages, name);
	setOutputs(await forPackage(pkg, async () => proposePackage(proposer, pkg)));
};
const run = async () => {
	try {
		await propose(process.env.GITHUB_WORKSPACE ?? process.cwd());
	} catch (error) {
		setFailed(error instanceof Error ? error : String(error));
	}
};
// release/propose/index.ts
/**
* The release/propose action's entry point, which only runs it
*/
await run();
export {};
