---
"sarif-to-comment": minor
---

Add three commands. `merge` joins the SARIF of several tools into one document, and records a source that produced nothing instead of hiding it. `preview` shows the planned review, body and inline comments, from a local checkout, with no token and no network. `assess` reports whether the findings pass, warn or fail, optionally with the acknowledgments and bypasses in a pull request's comments. It posts nothing, and its defaults are provisional.
