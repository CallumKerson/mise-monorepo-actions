import { d as publishRelease, u as findRelease, v as connect } from "./release-pull-requests-c018d579.js";
import { a as setOutput, i as setFailed, n as getInput, r as info } from "./core-8827c92f.js";
// release/publish/main.ts
/**
* The release/publish action: publishes the draft release for one tag
*/
/**
* Publishes the draft release for `tag`, or leaves it when it is published
* already. Fails when the tag has no release.
*/
const publishTag = async (github, tag) => {
	const release = await findRelease(github, tag);
	if (release === null) throw new Error(`Tag ${tag} has no release to publish. Pass a tag from release/draft's releases output.`);
	if (!release.draft) {
		info(`${tag} is published already: ${release.url}`);
		return "unchanged";
	}
	await publishRelease(github, release);
	info(`Published ${tag}: ${release.url}`);
	return "published";
};
const run = async () => {
	try {
		const github = connect(getInput("token", { required: true }));
		const tag = getInput("tag", { required: true });
		setOutput("operation", await publishTag(github, tag));
	} catch (error) {
		setFailed(error instanceof Error ? error : String(error));
	}
};
// release/publish/index.ts
/**
* The release/publish action's entry point, which only runs it
*/
await run();
export {};
