import { n as connect, s as findPendingRelease, v as readPackages } from "./release-pull-requests-8e377e85.js";
import { n as runReleaseTask, t as readReleaseInputs } from "./settings-086bf509.js";
import { a as setOutput, d as readWorkspace, i as setFailed, r as info } from "./core-f6e0f9fe.js";
import { t as checkMise } from "./mise-5dc9aaa8.js";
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
		info(`${pkg.name}: skipped, as ${pending.tag} from pull request #${pending.pullRequest.number} has no release yet`);
		return [];
	}
	const version = await runReleaseTask(pkg, settings, { task });
	if (version === "") {
		info(`${pkg.name}: nothing to release`);
		return [];
	}
	info(`${pkg.name}: ${version}`);
	return [{
		package: pkg.name,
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
	for (const pkg of packages) planned.push(...await planPackage(planner, pkg));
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
