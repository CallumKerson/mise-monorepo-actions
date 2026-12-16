import { a as draftRelease, g as readPackages, n as connect, o as findMergedRelease, r as createTag } from "./release-pull-requests-8e377e85.js";
import { a as setOutput, d as readWorkspace, i as setFailed, n as getInput, r as info } from "./core-f6e0f9fe.js";
// release/draft/main.ts
/**
* The release/draft action: tags each merged release pull request and drafts
* its release
*/
/**
* Tags the merge commit of the merged release and drafts its release. Fails
* when the tag exists at another commit.
*/
const tagAndDraft = async (github, pkg, merged) => {
	const sha = merged.pullRequest.mergeCommitSha;
	const tagged = await createTag(github, {
		sha,
		tag: merged.tag
	});
	if (tagged !== sha) throw new Error(`Tag ${merged.tag} is at ${tagged}, not at ${sha}, the merge commit of release pull request #${merged.pullRequest.number}. Delete the tag or point it at the merge commit.`);
	const release = await draftRelease(github, pkg, merged);
	info(`${pkg.name}: drafted ${merged.tag} at ${sha}`);
	return release;
};
/**
* The package's draft release, made now or before, or none when its latest
* release is published or it has never had a release pull request merged
*/
const draftPackage = async (github, pkg) => {
	const merged = await findMergedRelease(github, pkg);
	if (merged === null || merged.release?.draft === false) return [];
	const sha = merged.pullRequest.mergeCommitSha;
	const release = merged.release ?? await tagAndDraft(github, pkg, merged);
	return [{
		package: pkg.name,
		sha,
		tag: merged.tag,
		url: release.url,
		version: merged.version
	}];
};
/** Drafts the releases of the monorepo at `dir` and sets the outputs */
const draft = async (dir) => {
	const github = connect(getInput("token", { required: true }));
	const packages = readPackages(await readWorkspace(dir), {
		nextVersionTask: getInput("next-version-task", { required: true }),
		prepareReleaseTask: getInput("prepare-release-task", { required: true }),
		repositoryName: github.repository.name
	});
	const drafted = [];
	for (const pkg of packages) drafted.push(...await draftPackage(github, pkg));
	setOutput("releases", drafted);
};
const run = async () => {
	try {
		await draft(process.env.GITHUB_WORKSPACE ?? process.cwd());
	} catch (error) {
		setFailed(error instanceof Error ? error : String(error));
	}
};
// release/draft/index.ts
/**
* The release/draft action's entry point, which only runs it
*/
await run();
export {};
