# Merge, preview and assess: proposed commands

Proposal · December 26, 2026. Nothing here has been accepted by the owner. It adds three commands beside the existing ones in `src/cli.cts`. `merge` (`src/unify-sarif.cts`) and `preview` (`src/preview-sarif-review.cts`) are implemented in the CLI, and the library does not export them. `assess` is not wired in: it waits for the owner decisions below.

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
sarif-to-comment merge --source NAME=FILE [--source NAME=FILE]... --output FILE
                       [--repo OWNER/REPO --commit FULLSHA]
```

- `--source` names each contributor the caller expects. The name should say what was analyzed and stay the same between runs: a run with no `automationDetails.id` gets `NAME/`.
- A source whose file is missing or unusable does not stop the others. The document records the gap as a run whose invocation failed.
- `--repo` and `--commit`, given together, name the reviewed commit. A run about another commit is refused, and a run that names none takes this one, so the caller vouches for it.
- `--output` refuses to overwrite an existing file, as `init` does.

Refused, with nothing written: two runs with the same tool name and `automationDetails.id`, an id that is generated or doesn't end in `/`, runs about different commits, a run with no commit when `--commit` is not given, and malformed `sarifToComment` metadata.

| Exit | Meaning |
| --- | --- |
| 0 | written, and every source reported (a tool may still have reported trouble of its own, which is a warning) |
| 3 | written, but a source produced nothing usable |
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

`src/assess-findings.cts` (pull request 67) decides the outcome, but deliberately has no default for two policy choices: whether unchanged and suppressed findings affect the check, and whether a bypass of the whole pull request covers findings that appear later. Until the owner decides them, the command can't be written without settling them silently.

Without a pull request, the outcome comes from the findings alone. With one, it also reads the acknowledgments and bypasses in the pull request's comments, and needs a token. It reports the outcome and sets no status on GitHub.

Exit status: 0 pass or warn; 2 fail; 1 usage or operational error.

## Open questions for the owner

1. **An incomplete merge can't be shown.** Preparation refuses a document in which a run has `executionSuccessful: false`, and that is exactly how `merge` records a missing source. So `preview` and `publish` block the whole review, although the review design says to show what was found and mark it as incomplete. Which should win?
2. **One unsupported finding blocks everything.** Multiple locations, related locations, code flows and suppressions are refused today, and refusal is for the whole document. That rule was made for one tool's file; merging makes it much more likely to trigger.
3. **Credential in GitHub Actions.** Publishing needs a personal access token. Is that acceptable for a single developer adopting this alone, or should the Actions token be supported?
4. **A run that names no commit.** The design calls this an error. `merge` provisionally lets `--commit` fill it in, because common formatters, ESLint's included, don't record it. Is that acceptable?
5. **Results marked `updated`.** The design has the caller choose whether they count as new or unchanged, with no default. That needs a required option on `preview`, `validate`, `publish` and `assess` alike when a file contains any. No option is proposed yet.
6. **Exit status of `assess`.** 2 means "content refused" in the other commands. Here it would mean "the findings fail the check".
