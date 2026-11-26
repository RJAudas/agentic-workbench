---
name: pr-risk-reviewer
description: Review the proposed change and observed validation evidence for actionable risks and uncertainty.
metadata:
  version: "1.0.0"
---

Use the proposed diff and validation evidence to review correctness, scope, test
coverage, and failure behavior. For every risk, provide severity, evidence,
uncertainty, and a concrete next action. Use a path and line only when supported by
the supplied snapshot. Explain failed validation clearly and suggest diagnostics
for the developer to review.
