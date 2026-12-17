import { A as releaseBranch, O as connect, S as readPackages, T as readWorkspace, d as findPreviousTag, g as findRelease, i as setOutput, n as info, r as setFailed, t as getInput, v as releaseName, y as findTaggedPackage } from "./core-75dc522b.js";
import { t as checkMise } from "./mise-a9397445.js";
// release/github/comments.ts
/**
* Comments `body` on pull request `number` unless a comment there already
* holds `marker`. Returns whether it commented.
*/
const commentOnce = async ({ octokit, repository }, number, { body, marker }) => {
	const repo = {
		owner: repository.owner,
		repo: repository.name
	};
	if ((await octokit.paginate(octokit.rest.issues.listComments, {
		...repo,
		issue_number: number,
		per_page: 100
	})).some((comment) => comment.body?.includes(marker) === true)) return false;
	await octokit.rest.issues.createComment({
		...repo,
		body: `${body}\n\n${marker}`,
		issue_number: number
	});
	return true;
};
// release/github/included.ts
/** The most nodes GitHub's GraphQL API gives in one page */
const pageSize = 100;
/** A day, in milliseconds, to allow for skewed commit clocks */
const day = 864e5;
const rangeQuery = `
query ReleaseCommits($owner: String!, $name: String!, $previous: String!, $tag: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $previous) {
      compare(headRef: $tag) {
        commits(first: ${pageSize}, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            oid
            committedDate
            associatedPullRequests(first: 5) {
              nodes { number merged headRefName }
            }
          }
        }
      }
    }
  }
}`;
/** The page of range commits after `after`. Fails when `previous` is no tag. */
const rangePage = async ({ octokit, repository }, { after, previous, tag }) => {
	const { ref } = (await octokit.graphql(rangeQuery, {
		after,
		name: repository.name,
		owner: repository.owner,
		previous: `refs/tags/${previous}`,
		tag: `refs/tags/${tag}`
	})).repository;
	if (ref === null) throw new Error(`Tag ${previous}, the release before ${tag}, is missing`);
	return ref.compare.commits;
};
/**
* The commits reachable from `tag` but not from `previous`, as
* `git rev-list <previous>..<tag>` lists them. Fails when `previous` is no
* tag.
*/
const rangeCommits = async (github, previous, tag) => {
	const commits = [];
	let after = null;
	do {
		const page = await rangePage(github, {
			after,
			previous,
			tag
		});
		commits.push(...page.nodes);
		after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
	} while (after !== null);
	return commits;
};
/**
* The path history query for `pages`: one `history` field per path, aliased
* `p<n>`, with its path and cursor in the variables `path<n>` and `after<n>`
*/
const historyQuery = (pages) => {
	return `
query ReleasePathHistory($owner: String!, $name: String!, $tag: String!, $since: GitTimestamp!${pages.map((_page, index) => `, $path${index}: String!, $after${index}: String`).join("")}) {
  repository(owner: $owner, name: $name) {
    object(expression: $tag) {
      ... on Commit {
        ${pages.map((_page, index) => `p${index}: history(path: $path${index}, since: $since, after: $after${index}, first: ${pageSize}) { pageInfo { hasNextPage endCursor } nodes { oid } }`).join("\n        ")}
      }
    }
  }
}`;
};
/** The next page of each path in `pages`, in the same order */
const historyPages = async ({ octokit, repository }, pages, { since, tag }) => {
	const { object } = (await octokit.graphql(historyQuery(pages), {
		name: repository.name,
		owner: repository.owner,
		since,
		tag: `refs/tags/${tag}`,
		...Object.fromEntries(pages.flatMap((page, index) => [[`path${index}`, page.path], [`after${index}`, page.after]]))
	})).repository;
	return pages.map((_page, index) => object[`p${index}`] ?? {
		nodes: [],
		pageInfo: {
			endCursor: null,
			hasNextPage: false
		}
	});
};
/**
* The commits from `tag` back to `since` that touch any of `paths`, as
* `git log --since <since> <tag> -- <paths>` lists them. Reads every path in
* one query, then again only those with more pages.
*/
const touchingCommits = async (github, { paths, since, tag }) => {
	const touched = /* @__PURE__ */ new Set();
	let pages = paths.map((path) => ({
		after: null,
		path
	}));
	while (pages.length > 0) {
		const histories = await historyPages(github, pages, {
			since,
			tag
		});
		for (const oid of histories.flatMap((history) => history.nodes)) touched.add(oid.oid);
		pages = pages.flatMap((page, index) => {
			const info = histories[index]?.pageInfo;
			return info?.hasNextPage === true ? [{
				after: info.endCursor,
				path: page.path
			}] : [];
		});
	}
	return touched;
};
/**
* The time to read path histories from: a day before the oldest commit in
* the range. No range commit that touches a path is older, so this only stops
* each walk early.
*/
const historyStart = (commits) => {
	const oldest = Math.min(...commits.map((commit) => Date.parse(commit.committedDate)));
	return (/* @__PURE__ */ new Date(oldest - day)).toISOString();
};
/**
* The numbers of the pull requests the package's release `tag` includes,
* since its release `previous`: each merged pull request that introduced a
* commit between the two tags that touches the package's paths, except
* release pull requests, from `releaseBranches`, in the order they merged
*/
const includedPullRequests = async (github, pkg, { previous, releaseBranches, tag }) => {
	const commits = await rangeCommits(github, previous, tag);
	if (commits.length === 0) return [];
	const touched = pkg.paths.includes(".") ? null : await touchingCommits(github, {
		paths: pkg.paths,
		since: historyStart(commits),
		tag
	});
	const numbers = commits.filter((commit) => touched === null || touched.has(commit.oid)).flatMap((commit) => commit.associatedPullRequests.nodes).filter((pullRequest) => pullRequest.merged && !releaseBranches.has(pullRequest.headRefName)).map((pullRequest) => pullRequest.number);
	return [...new Set(numbers)];
};
// release/comment/main.ts
/**
* The release/comment action: comments on each pull request a published
* release includes
*/
/** The hidden marker that shows a pull request has the comment for `tag` */
const marker = (tag) => `<!-- mise-monorepo-actions:released:${tag} -->`;
/**
* Comments on each pull request the release for `tag` includes, one at a
* time, as GitHub limits how fast content is made
*/
const commentOnPullRequests = async (github, numbers, { body, tag }) => {
	const commented = [];
	for (const number of numbers) if (await commentOnce(github, number, {
		body,
		marker: marker(tag)
	})) {
		commented.push(number);
		info(`#${number}: commented`);
	} else info(`#${number}: has the comment already`);
	return commented;
};
/** Reads the inputs and finds the package the tag is for */
const readTagged = async (dir) => {
	await checkMise(dir);
	const github = connect(getInput("token", { required: true }));
	const tag = getInput("tag", { required: true });
	const packages = readPackages(await readWorkspace(dir), {
		nextVersionTask: getInput("next-version-task", { required: true }),
		prepareReleaseTask: getInput("prepare-release-task", { required: true }),
		repositoryName: github.repository.name
	});
	const tagged = findTaggedPackage(packages, tag);
	if (tagged === null) throw new Error(`Tag ${tag} is no package's release tag`);
	return {
		github,
		packages,
		tag,
		...tagged
	};
};
/** The URL of the published release for `tag`. Fails when there is none. */
const publishedUrl = async (github, tag) => {
	const release = await findRelease(github, tag);
	if (release === null || release.draft) throw new Error(`Tag ${tag} has no published release to announce`);
	return release.url;
};
/**
* Comments on the pull requests the release for the input tag includes.
* Comments on none for a package's first release, as that would be every
* pull request in its history.
*/
const comment = async (dir) => {
	const { github, packages, pkg, tag, version } = await readTagged(dir);
	const url = await publishedUrl(github, tag);
	const previous = await findPreviousTag(github, pkg, version);
	if (previous === null) {
		info(`${tag} is ${pkg.name}'s first release, so no pull requests get a comment`);
		return {
			commented: [],
			pullRequests: []
		};
	}
	const pullRequests = await includedPullRequests(github, pkg, {
		previous,
		releaseBranches: new Set(packages.map(releaseBranch)),
		tag
	});
	info(`${tag} includes ${pullRequests.length} pull requests since ${previous}`);
	return {
		commented: await commentOnPullRequests(github, pullRequests, {
			body: `Released in [${releaseName(pkg, version)}](${url}).`,
			tag
		}),
		pullRequests
	};
};
const run = async () => {
	try {
		const { commented, pullRequests } = await comment(process.env.GITHUB_WORKSPACE ?? process.cwd());
		setOutput("pull-requests", pullRequests);
		setOutput("commented", commented);
	} catch (error) {
		setFailed(error instanceof Error ? error : String(error));
	}
};
// release/comment/index.ts
/**
* The release/comment action's entry point, which only runs it
*/
await run();
export {};
