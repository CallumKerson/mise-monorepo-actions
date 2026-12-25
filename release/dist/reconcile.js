import { checkReleaseCommit, connect, createTag, draftRelease, findMergedRelease, forPackage, getInput, info, readPackages, readWorkspace, setFailed, setOutput } from "./core-347663be.js";
import { checkMise } from "./mise-a9397445.js";
// release/reconcile/main.ts
/**
* The release/reconcile action: reconciles releases with merged release pull
* requests. It tags and drafts each pending release, and lists them.
*/
/**
* Tags the merge commit of the merged release, unless the tag is there. Fails
* when the tag exists at another commit.
*/
const tagMergeCommit = async (github, merged) => {
	const sha = merged.pullRequest.mergeCommitSha;
	const tagged = await createTag(github, {
		sha,
		tag: merged.tag
	});
	if (tagged !== sha) throw new Error(`Tag ${merged.tag} is at ${tagged}, not at ${sha}, the merge commit of release pull request #${merged.pullRequest.number}. Delete the tag or point it at the merge commit.`);
};
/** Drafts the merged release's release */
const draftMerged = async (github, pkg, merged) => {
	const release = await draftRelease(github, pkg, merged);
	info(`${pkg.name}: drafted ${merged.tag} at ${merged.pullRequest.mergeCommitSha}`);
	return release;
};
/**
* The package's draft release, made now or before, or none when its latest
* release is published or it has never had a release pull request merged.
* Checks the release commit and tag of a draft made before too.
*/
const draftPackage = async (github, pkg) => {
	const merged = await findMergedRelease(github, pkg);
	if (merged === null || merged.release?.draft === false) return [];
	await checkReleaseCommit(github, pkg, merged);
	await tagMergeCommit(github, merged);
	const release = merged.release ?? await draftMerged(github, pkg, merged);
	return [{
		package: pkg.name,
		root: pkg.root,
		sha: merged.pullRequest.mergeCommitSha,
		tag: merged.tag,
		url: release.url,
		version: merged.version
	}];
};
/**
* Tags and drafts the pending releases of the monorepo at `dir`, and sets
* the outputs
*/
const reconcile = async (dir) => {
	await checkMise(dir);
	const github = connect(getInput("token", { required: true }));
	const packages = readPackages(await readWorkspace(dir), {
		nextVersionTask: getInput("next-version-task", { required: true }),
		prepareReleaseTask: getInput("prepare-release-task", { required: true }),
		repositoryName: github.repository.name
	});
	const drafted = [];
	for (const pkg of packages) drafted.push(...await forPackage(pkg, async () => draftPackage(github, pkg)));
	setOutput("releases", drafted);
};
const run = async () => {
	try {
		await reconcile(process.env.GITHUB_WORKSPACE ?? process.cwd());
	} catch (error) {
		setFailed(error instanceof Error ? error : String(error));
	}
};
// release/reconcile/index.ts
/**
* The release/reconcile action's entry point, which only runs it
*/
await run();
export {};
