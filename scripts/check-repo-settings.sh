#!/bin/bash
# Warns when the GitHub settings the workflow in CLAUDE.md relies on are not
# as the README's "Repository settings" lists them. Reads only; exits 1 on a
# warning. Takes "owner/name", or reads it from the origin remote.
set -uo pipefail

repo="${1:-$(git remote get-url origin 2>/dev/null | sed -E 's#\.git$##; s#^.*[:/]([^/]+/[^/]+)$#\1#')}"
if ! settings="$(gh api "repos/$repo" 2>/dev/null)" || ! sets="$(gh api "repos/$repo/rulesets" --jq '.[].id' 2>/dev/null)"; then
  echo "check-repo-settings: could not read the settings of ${repo:-the repository}; nothing checked" >&2
  exit 0
fi
rules="$(for id in $sets; do gh api "repos/$repo/rulesets/$id"; done)"

warned=0
warn() { echo "check-repo-settings: $1" >&2; warned=1; }
# $1 is a jq test over the repository, $2 what to say when it does not hold.
repo_has() { [ "$(jq "$1" <<<"$settings")" = true ] || warn "$2"; }
# $1 is a branch, $2 a jq test over one active ruleset that targets it.
branch_has() {
  [ "$(jq -s --arg ref "refs/heads/$1" "any(.[]; .enforcement == \"active\" and (.conditions.ref_name.include | index(\$ref)) and ($2))" <<<"$rules")" = true ] || warn "$3"
}
check='"Typecheck, test and build"'
requires_check="any(.rules[]; .type == \"required_status_checks\" and any(.parameters.required_status_checks[]; .context == $check))"

repo_has '.default_branch == "dev"' 'the default branch is not dev'
repo_has '.allow_auto_merge' '"Allow auto-merge" is off, so a pull request cannot merge itself'
repo_has '.allow_squash_merge' 'squash merging is off'
repo_has '.squash_merge_commit_title == "PR_TITLE" and .squash_merge_commit_message == "PR_BODY"' 'a squash commit does not take the pull request title and description as its message'
repo_has '.delete_branch_on_merge' 'head branches are not deleted on merge'
branch_has dev "$requires_check" "no active ruleset on dev requires the check $check, so auto-merge has nothing to wait for"
branch_has dev 'any(.rules[]; .type == "required_status_checks" and .parameters.strict_required_status_checks_policy)' 'dev does not require a branch to be up to date before merging, so a pull request can merge unchecked against what landed meanwhile'
branch_has main "$requires_check" "no active ruleset on main requires the check $check"
branch_has main 'any(.rules[]; .type == "pull_request" and .parameters.allowed_merge_methods == ["merge"])' 'no active ruleset on main requires a pull request merged with a merge commit'

[ "$warned" = 0 ] || { echo "check-repo-settings: set these in the GitHub dashboard; the README's \"Repository settings\" says where" >&2; exit 1; }
echo "check-repo-settings: $repo is set up as the workflow expects"
