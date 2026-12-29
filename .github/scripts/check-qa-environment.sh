#!/usr/bin/env bash
# Read metadata only. Do not print API responses, environment values, or tokens.
set -euo pipefail

: "${VERCEL_TOKEN:?Missing Vercel token}"
: "${VERCEL_ORG_ID:?Missing Vercel organization ID}"
: "${VERCEL_PROJECT_ID:?Missing Vercel project ID}"
: "${ALLOW_SHARED_PRODUCTION_TOKEN_DATABASE:?Missing DB approval input}"

api() {
  local path="$1"
  local separator='?'
  [[ "$path" == *'?'* ]] && separator='&'
  curl --silent --show-error --fail --retry 2 --max-time 30 \
    --header "Authorization: Bearer $VERCEL_TOKEN" \
    "https://api.vercel.com${path}${separator}teamId=$VERCEL_ORG_ID"
}

fail() {
  echo "::error::$1"
  exit 1
}

project="$(api "/v9/projects/$VERCEL_PROJECT_ID")"
jq -e --arg project "$VERCEL_PROJECT_ID" '
  .id == $project and .name == "good-wallet-v2" and .link.productionBranch == "production"
' <<<"$project" >/dev/null || fail "Unexpected Vercel project or production branch."

environments="$(api "/v9/projects/$VERCEL_PROJECT_ID/custom-environments")"
qa_id="$(jq -er '
  [.environments[] | select(.slug == "qa-and-testing" and .type == "preview"
    and .branchMatcher.type == "equals" and .branchMatcher.pattern == "qa-and-testing")] |
  if length == 1 then .[0].id else error("QA environment is not uniquely matched") end |
  select(type == "string" and startswith("env_"))
' <<<"$environments")" || fail "The QA custom environment is missing or its branch mapping differs."
jq -e --arg id "$qa_id" '
  any(.environments[]; .id == $id and any(.domains[]?;
    .name == "qa.goodwallet.xyz" and .customEnvironmentId == $id
    and .verified != false and .redirect == null))
' <<<"$environments" >/dev/null || fail "The QA domain is not attached to the expected custom environment."

# Vercel metadata can prove separate variable records, not that two separately
# configured URLs point to different physical databases. Never retrieve values.
db_metadata="$(api "/v10/projects/$VERCEL_PROJECT_ID/env?decrypt=false" | jq -ce '
  (if type == "array" then . else .envs end) |
  [.[] | select(.key == "POSTGRES_TOKENS_DATABASE_URL") |
    {id, target, customEnvironmentIds, gitBranch}]
')"
jq -e --arg id "$qa_id" '
  [.[] | select((.customEnvironmentIds // []) | index($id))] | length == 1
' <<<"$db_metadata" >/dev/null || fail "QA must have exactly one explicit token database variable."

if jq -e --arg id "$qa_id" '
  any(.[]; ((.customEnvironmentIds // []) | index($id)) and
    ((.target // []) | index("production")))
' <<<"$db_metadata" >/dev/null; then
  [[ "$ALLOW_SHARED_PRODUCTION_TOKEN_DATABASE" == "true" ]] ||
    fail "QA shares the production token database variable. Configure a separate QA record or explicitly approve sharing for this run."
  echo "::warning::This run explicitly permits the shared production token database."
else
  echo "QA has a separate token database variable record (database values are not inspected)."
fi

echo "Verified good-wallet-v2, production branch, QA target, QA domain and token database metadata."
