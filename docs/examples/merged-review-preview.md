# Example: preview one review merged from several analyzer runs

[`merged-review-preview.workflow.yml`](merged-review-preview.workflow.yml) is an **example** GitHub Actions workflow. It has not been run on GitHub, and it can't run yet: it uses the `merge` and `preview` commands proposed in the [contract](../merge-preview-assess-contract.md), and pins `sarif-to-comment@0.4.0` as a placeholder for the first release that has them.

## What it does

1. **Analyze.** One job per slice of the code runs ESLint and uploads a SARIF file. The slice's name goes into `automationDetails.id`, and the reviewed commit into `versionControlProvenance`.
2. **Merge.** `merge` joins the files. If a slice is missing it still writes what it has, then exits 3, so the run is red.
3. **Preview.** `preview` prepares the review from the local checkout and writes it to the run's summary page.

Nothing is posted to the pull request.

## Things to know before copying it

- **Reviewed commit.** Both jobs check out `pull_request.head.sha`. On `pull_request`, the default checkout is GitHub's test merge commit, whose line numbers can differ.
- **Forks.** The workflow uses no secret and only `contents: read`, so it behaves the same for a fork's pull request.
- **Untrusted code.** The analyze job runs the pull request's code: its dependencies and its ESLint configuration. Never add a secret to that job. The preview job only reads the pull request's Git objects.
- **Category names end in "/".** GitHub code scanning reads the part of `automationDetails.id` before the last slash as the category. Without a slash there is no category, and the two ESLint runs would collide if the merged file were also uploaded there.

## Posting the review

The example stops at the preview because two things are undecided.

- **Credential.** `publish` needs a personal access token. It does not support the automatic `GITHUB_TOKEN` of GitHub Actions ([README, "Credentials"](../../README.md#credentials)). A job that publishes needs that token as a secret, must be separate from any job that runs the pull request's code, and gets no secret for a fork's pull request.
- **State.** `publish` needs a state file that survives retries, and a runner's disk does not.

## Acknowledging findings with a comment

The review design lets a person acknowledge a finding with a comment such as `/inspected`. That would be a separate workflow on `issue_comment`, which differs from this one in three ways:

- it runs the workflow from the default branch, not from the pull request;
- it can't restore a cache the pull request's runs saved, so it needs another way to get the merged SARIF;
- its result does not appear on the pull request by itself: it must post a status to the pull request's head commit.
