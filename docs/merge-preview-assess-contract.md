# Merge, preview and assess: proposed commands

Proposal · December 26, 2026. Nothing here has been accepted by the owner. It proposes three commands beside the existing ones in `src/cli.cts`. `preview` is implemented as a private module (`src/preview-sarif-review.cts`), exported by neither the CLI nor the library. `merge` and `assess` depend on modules being written separately (`src/unify-sarif.cts`, `src/assess-findings.cts`), so their options may change when those land.

| Command | Question it answers | Network | Writes |
| --- | --- | --- | --- |
| `merge` | What did all the tools find? | none | the merged SARIF file |
| `preview` | What would the review say, and where? | none | nothing |
| `validate` (exists) | Would GitHub accept it now? | reads | nothing |
| `assess` | Do the findings pass, warn or fail? | see below | nothing |
| `publish` (exists) | | writes | the review |

All three take `--format human|json|toon` and `--color` as every command does. No command posts as a side effect: `publish` stays the only one that creates a review, so there is no `--dry-run` or `--post` option.

## `merge`

```text
sarif-to-comment merge --sarif FILE... --output FILE [--expect NAME[:ID]]...
```

- `--sarif` takes one or more files, so that a shell glob works. This is new: every existing command takes one.
- `--expect` names a tool that must have a run in the input, by `tool.driver.name`, optionally with its `automationDetails.id`. The output is written even when one is missing.
- `--output` refuses to overwrite an existing file, as `init` does.

Refused, with nothing written: invalid SARIF, two runs with the same tool and `automationDetails.id`, runs about different commits, and a run that names no commit.

| Exit | Meaning |
| --- | --- |
| 0 | written, and every expected tool is present |
| 3 | written, but an expected tool is missing |
| 2 | refused |
| 1 | usage or operational error |

## `preview`

```text
sarif-to-comment preview --sarif FILE --repo OWNER/REPO --pull N --commit FULLSHA
                         --base REF --worktree DIR
                         [--source-root ABSOLUTE_FILE_URI] [--ignore-approval-hold]
```

Prints the review body and each inline comment as Markdown on stdout. The publisher's own preparation decides the content and placement. The diff and the source come from Git objects in `DIR`, from the merge base of `REF` and the reviewed commit to the reviewed commit, so it needs no token.

It does not check what only GitHub knows: whether the commit belongs to the pull request, patches GitHub leaves out because they are large, the repository's delivery configuration (the default policy is used), and a pending review of the account. `validate` checks those.

Exit status: 0 a review was prepared; 2 blocked, with every problem listed; 1 usage or operational error.

## `assess`

```text
sarif-to-comment assess --sarif FILE [--repo OWNER/REPO --pull N]
```

Without a pull request, the outcome comes from the findings alone. With one, it also reads the acknowledgments and bypasses in the pull request's comments, and needs a token. It reports the outcome and sets no status on GitHub.

Exit status: 0 pass or warn; 2 fail; 1 usage or operational error.

## Open questions for the owner

1. **Failed tools block the whole review.** Preparation refuses a document in which a run has `executionSuccessful: false`. The review design says to show what was found and mark the review as incomplete. After a merge, one failed tool would therefore block every other tool's findings. Which should win?
2. **One unsupported finding blocks everything.** Multiple locations, related locations, code flows and suppressions are refused today, and refusal is for the whole document. That rule was made for one tool's file; merging makes it much more likely to trigger.
3. **Credential in GitHub Actions.** Publishing needs a personal access token. Is that acceptable for a single developer adopting this alone, or should the Actions token be supported?
4. **A run that names no commit.** The design calls this an error, and `merge` follows it. Common formatters, ESLint's included, don't record the commit, so every producer needs an extra step (the example uses `jq`). Should `merge` accept a `--commit` to fill it in?
5. **Results marked `updated`.** The design has the caller choose whether they count as new or unchanged, with no default. That needs a required option on `preview`, `validate`, `publish` and `assess` alike when a file contains any. No option is proposed yet.
6. **Exit status of `assess`.** 2 means "content refused" in the other commands. Here it would mean "the findings fail the check".
