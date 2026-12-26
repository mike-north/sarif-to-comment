# Merge, preview and assess: proposed commands

Proposal · December 26, 2026. Nothing here has been accepted by the owner. It adds three commands beside the existing ones in `src/cli.cts`. `merge` (`src/unify-sarif.cts`), `preview` (`src/preview-sarif-review.cts`) and `assess` (`src/assess-review.cts`) are implemented in the CLI, and the library does not export them. The defaults of `assess` are provisional.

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
sarif-to-comment assess --sarif FILE --commit FULLSHA [--repo OWNER/REPO --pull N]
                        [--updated-findings as-new|as-unchanged]
                        [--silent-findings ignore|assess]
                        [--pull-request-bypass published-before|includes-later]
                        [--source-root ABSOLUTE_FILE_URI]
```

An error fails, a warning warns, and a finding of kind `review` fails until it is acknowledged. A finding's level is its own, else its rule's default, else `warning`. The rules are those of `src/assess-findings.cts`.

Without a pull request, the outcome comes from the document alone and needs no token. With one, it also reads the acknowledgments and bypasses in the pull request's comments, from accounts GitHub says may write to the repository. The pull request's head must be `--commit`. It prints the outcome, and posts no comment and no status.

Each finding that affects the outcome is listed with a key. `/inspected KEY`, as a comment on the pull request, acknowledges a `review` finding. A key marked "until the next push" belongs to this commit only.

These defaults are provisional. They were chosen to write a first draft, not by the owner:

| Option | Default | Effect |
| --- | --- | --- |
| `--silent-findings` | `ignore` | unchanged findings and accepted suppressions don't affect the outcome |
| `--pull-request-bypass` | `published-before` | a bypass of the whole pull request doesn't cover findings that appear in later pushes |
| `--updated-findings` | none | a document with an `updated` finding is refused until the caller chooses |

Nothing is cleared by a guess:

- A run whose tool did not complete never gives a pass. The status is `incomplete`, unless the findings already fail.
- A run about another commit is refused. So is a finding whose suppressions the design doesn't cover, such as one suppressed both in the source and externally. A suppression that is under review or rejected suppresses nothing (provisional), so that finding counts like any other.
- Published comments don't record their findings yet (pull request 71 has the marker). Until they do, a reply to an inline comment and a `published-before` bypass reach nothing, so the findings stay failing. The output says so.
- Whether a grouped fix was applied only in part is not checked. The output says so when the document has groups.

| Exit | Meaning |
| --- | --- |
| 0 | pass, or pass with warnings |
| 4 | fail |
| 3 | no failure found, but a tool did not complete its analysis |
| 2 | refused |
| 1 | usage or operational error |

## Open questions for the owner

1. **An incomplete merge can't be shown.** Preparation refuses a document in which a run has `executionSuccessful: false`, and that is exactly how `merge` records a missing source. So `preview` and `publish` block the whole review, although the review design says to show what was found and mark it as incomplete. Which should win?
2. **One unsupported finding blocks everything.** Multiple locations, related locations, code flows and suppressions are refused today, and refusal is for the whole document. That rule was made for one tool's file; merging makes it much more likely to trigger.
3. **Credential in GitHub Actions.** Publishing needs a personal access token. Is that acceptable for a single developer adopting this alone, or should the Actions token be supported?
4. **A run that names no commit.** The design calls this an error. `merge` provisionally lets `--commit` fill it in, because common formatters, ESLint's included, don't record it. Is that acceptable?
5. **Results marked `updated`.** The design has the caller choose whether they count as new or unchanged, with no default. `assess` has `--updated-findings` for that. `preview`, `validate` and `publish` need the same option.
6. **Exit status of `assess`.** 2 means "content refused" in every command, so "the findings fail" is provisionally 4. Is a separate status wanted?
