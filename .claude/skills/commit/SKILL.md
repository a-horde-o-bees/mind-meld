---
name: commit
description: Verify, review and commit the current changes. Use when asked to commit. Never pushes.
disable-model-invocation: true
allowed-tools: Bash(git status *) Bash(git diff *) Bash(git log *) Bash(git add *) Bash(git commit *)
---

1. Run the `verify` skill. Stop if any check fails.
2. Review the full diff (`git diff HEAD`) against CLAUDE.md. Look for:
   - a bug fix without a test that failed before it
   - a comment that restates code, tells history or holds a placeholder
   - a configuration, secret or pipeline change without the matching README recipe change
   - a wrangler command without `--env`
   - personal data in any file
   - changes unrelated to the task
3. If the review finds anything, list it and stop without committing.
4. Stage the files that belong to the change by name, then commit. The message is a title of at most 72 characters in the imperative, a blank line, and one to three sentences saying why the change was made. The diff already says what changed.
5. Do not push, and do not open a pull request.
