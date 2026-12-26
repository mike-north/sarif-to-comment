---
"sarif-to-comment": minor
---

**A review merged from several tools says what it lacks.** When a SARIF document records its contributors in `properties.sarifToComment.composition`, a tool that failed no longer blocks the other tools' findings. The review body begins with a notice naming each tool that failed or reported trouble, with the reasons it gave, and each failure is a `tool-run-incomplete` warning. A document without a composition is unchanged: a failed run still blocks the review with `tool-invocation-failed`.
