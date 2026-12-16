import { p as capture } from "./core-f6e0f9fe.js";
// src/mise.ts
/**
* The mise every action that runs mise needs: on PATH, and at least
* `minimumMiseVersion`
*/
/**
* The oldest mise the actions support. mise 2026.12.8's `--affected` selects
* tasks by their `sources` and `depends`, and in folders that are no project;
* older mise selects fewer tasks without failing.
*/
const minimumMiseVersion = "2026.12.8";
/** The numbers of a version such as `2026.12.8` */
const fieldsOf = (text) => text.split(".").map(Number);
/**
* The version `output` starts with, such as `2026.12.8` in
* `2026.12.8 macos-arm64 (2026-12-14)`, or null when it starts with none
*/
const parseVersion = (output) => {
	const [text = ""] = /^\d+\.\d+\.\d+(?=\s|$)/u.exec(output) ?? [];
	return text === "" ? null : {
		fields: fieldsOf(text),
		text
	};
};
/**
* Whether the version with `fields` comes before the one with `other`,
* comparing the numbers field by field
*/
const isOlder = (fields, other) => {
	const index = fields.findIndex((field, at) => field !== other[at]);
	return index !== -1 && (fields[index] ?? 0) < (other[index] ?? 0);
};
/** Whether the error is from running a command that isn't on PATH */
const isMissingCommand = (error) => error instanceof Error && error.cause instanceof Error && "code" in error.cause && error.cause.code === "ENOENT";
/** What `mise --version` prints, trimmed */
const miseVersionOutput = async (dir) => {
	return (await capture("mise", ["--version"], { cwd: dir }).catch((error) => {
		if (isMissingCommand(error)) throw new Error("mise is not on PATH: install it in an earlier step, such as with jdx/mise-action", { cause: error });
		throw error;
	})).trim();
};
/** Fails, naming the fix, unless mise is on PATH and new enough */
const checkMise = async (dir) => {
	const output = await miseVersionOutput(dir);
	const found = parseVersion(output);
	if (found === null) throw new Error(`mise --version printed ${JSON.stringify(output)}, which starts with no version that these actions can read`);
	if (isOlder(found.fields, fieldsOf(minimumMiseVersion))) throw new Error(`mise ${found.text} is older than ${minimumMiseVersion}, the oldest these actions support: pin a newer version on jdx/mise-action, or upgrade mise`);
};
export { checkMise as t };
