import { connect, findPendingRelease, forPackage, info, readPackages, readWorkspace, setFailed, setOutput } from "./core-347663be.js";
import { readNextVersion, readReleaseInputs } from "./settings-06e9d2be.js";
import { checkMise } from "./mise-a9397445.js";
// release/plan/main.ts
/**
* The release/plan action: lists the packages with something to release
*/
/**
* The package's planned release, or none when it has a pending release or
* its task prints no version
*/
const planPackage = async ({ github, settings, task }, pkg) => {
	const pending = await findPendingRelease(github, pkg);
	if (pending !== null) {
		info(`${pkg.name}: skipped, as ${pending.tag} from pull request #${pending.pullRequest.number} has no published release yet`);
		return [];
	}
	const version = await readNextVersion(pkg, settings, task);
	if (version === "") {
		info(`${pkg.name}: nothing to release`);
		return [];
	}
	info(`${pkg.name}: ${version}`);
	return [{
		package: pkg.name,
		root: pkg.root,
		version
	}];
};
/** Plans the releases of the monorepo at `dir` and sets the outputs */
const plan = async (dir) => {
	await checkMise(dir);
	const inputs = readReleaseInputs();
	const github = connect(inputs.token);
	const packages = readPackages(await readWorkspace(dir), {
		nextVersionTask: inputs.nextVersionTask,
		prepareReleaseTask: inputs.prepareReleaseTask,
		repositoryName: github.repository.name
	});
	const planner = {
		github,
		settings: {
			dir,
			pathsFormat: inputs.pathsFormat,
			repositoryUrl: github.repository.url
		},
		task: inputs.nextVersionTask
	};
	const planned = [];
	for (const pkg of packages) planned.push(...await forPackage(pkg, async () => planPackage(planner, pkg)));
	setOutput("releases", planned);
};
const run = async () => {
	try {
		await plan(process.env.GITHUB_WORKSPACE ?? process.cwd());
	} catch (error) {
		setFailed(error instanceof Error ? error : String(error));
	}
};
// release/plan/index.ts
/**
* The release/plan action's entry point, which only runs it
*/
await run();
export {};
