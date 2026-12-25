# Troubleshooting releases

Errors name the package, and the task if one failed. Fix the cause and rerun the
workflow: every release action is safe to rerun.

## One package's error stops the others

`release/plan` and `release/reconcile` check every package in one job, and stop
at the first failure. The jobs that need their output are then skipped for every
package. A rerun checks them all again, and keeps drafts it already made.

`release/propose` and `release/publish` take one package each, so with
`fail-fast: false` a failure affects only that package.

## A package gets no new release pull request

Look for a draft release. Until a package's last release is published,
`release/plan` leaves it out and `release/propose` does nothing, so that a newer
release can't overtake it.

Fix the job that failed and rerun the workflow, or publish the draft by hand.
Deleting the draft doesn't help, as `release/reconcile` makes it again.

If there is no draft, check that the package has
[commits that release](next-version.md#how-it-picks-a-version).

## `release/plan` lists a package whose draft is waiting

Its token can't see the draft. GitHub shows drafts only to
tokens with write access to contents, so give the job `contents: write`.

## `release/propose` says the checkout isn't clean

Something changed files before `prepare-release` ran: a setup step, a mise deps
provider or `next-version` itself. Make Git ignore the files, or
[skip the provider](release-tasks.md#skip-tools-and-dependencies).

## `release/propose` finds a pull request for another base

An open pull request from `release/<name>` targets a branch other than the
default one. Close or retarget it.

## The title and the release commit name different versions

GitHub failed while `release/propose` was updating the pull request, and it was
merged before the next run could repair it. `release/reconcile` stops before it
tags anything.

1. Change the merged pull request's title to the version in the error.
1. Correct its description, which becomes the release notes.
1. Rerun the workflow.

## The tag is at another commit

`release/reconcile` never moves a tag. Delete it, or point it at the merge commit
in the error, then rerun the workflow.

## A release pull request is no longer needed

Reverting the only releasable change leaves its release pull request open, as
the actions never close one. Check that `next-version` prints nothing on the
default branch, then close the pull request yourself.
