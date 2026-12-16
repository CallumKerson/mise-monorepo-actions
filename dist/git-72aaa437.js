import { p as capture } from "./core-8827c92f.js";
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
export { paths as n, commitOf as t };
