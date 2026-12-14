---
"@duraxis/core": patch
---

Fix cursor pagination incorrectly counting lookahead rows and unselected document fields against result budgets. Return an empty page when the requested limit is zero.
