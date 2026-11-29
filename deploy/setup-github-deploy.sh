#!/usr/bin/env bash
# One-time setup of the GitHub side of the Fly.io deploy (.github/workflows/deploy-fly.yml). Run it yourself, from anywhere:
#
#   gh auth login                       # once: GitHub CLI, with a login that may administer dyce-game/dyce-backend
#   fly auth login                      # once: flyctl
#   bash deploy/setup-github-deploy.sh --dry-run   # prints every step and changes nothing
#   bash deploy/setup-github-deploy.sh             # asks, then does it
#
# What it does (each step is skipped if already done):
#   1. creates the two STAGING Fly apps (the production ones were created already)
#   2. creates the GitHub environments `staging` and `production`; `production` gets YOU as a required reviewer
#      and may only be deployed from `main`; `staging` from `staging` or `main`
#   3. creates one Fly deploy token per app and stores each straight into the right environment secret
#      (FLY_API_TOKEN_API / FLY_API_TOKEN_GAME). The tokens are never printed or written to a file.
#   4. sets the repository variable FLY_DEPLOY=true, which turns the deploy jobs on
#
# What it does NOT do: set the apps' own secrets (database URLs, JWT_SECRET, SMS and email keys: deploy/FLY.md section 3)
# or the branch protection rules. Deploying before the Fly secrets exist makes the API refuse to start.
set -euo pipefail

REPO="${REPO:-dyce-game/dyce-backend}"
ORG="${FLY_ORG:-personal}"
DRY=0
YES=0
TURN_ON=1
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --yes) YES=1 ;;
    --leave-deploy-off) TURN_ON=0 ;; # do everything except set FLY_DEPLOY=true
    -h | --help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

say() { printf '\n==> %s\n' "$*"; }
run() { if [ "$DRY" = 1 ]; then printf '   [dry-run] %s\n' "$*"; else "$@"; fi; }

if [ "$DRY" = 0 ]; then
  command -v gh >/dev/null || { echo "Install the GitHub CLI (https://cli.github.com) and run: gh auth login" >&2; exit 1; }
  command -v fly >/dev/null || { echo "Install flyctl and run: fly auth login" >&2; exit 1; }
  gh auth status >/dev/null 2>&1 || { echo "Not logged in to GitHub: run  gh auth login" >&2; exit 1; }
  fly auth whoami >/dev/null 2>&1 || { echo "Not logged in to Fly: run  fly auth login" >&2; exit 1; }
  echo "GitHub: $(gh api user --jq .login)   Fly: $(fly auth whoami)   Repo: $REPO   Fly org: $ORG"
fi

if [ "$DRY" = 0 ] && [ "$YES" = 0 ]; then
  echo
  echo "This will create Fly apps and tokens, GitHub environments and secrets, and (unless --leave-deploy-off) turn deploys on."
  read -r -p "Continue? [y/N] " ok
  [ "$ok" = y ] || [ "$ok" = Y ] || { echo "Nothing changed."; exit 0; }
fi

# ---- 1. staging Fly apps ---------------------------------------------------------------------------------------------
say "Fly apps"
for app in dyce-backend-staging dyce-game-server-staging; do
  if [ "$DRY" = 0 ] && fly status --app "$app" >/dev/null 2>&1; then
    echo "   $app exists"
  else
    run fly apps create "$app" --org "$ORG"
  fi
done

# ---- 2. GitHub environments ------------------------------------------------------------------------------------------
say "GitHub environments"
USER_ID="<your GitHub user id>"
[ "$DRY" = 1 ] || USER_ID="$(gh api user --jq .id)"
run gh api -X PUT "repos/$REPO/environments/staging" --silent -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
# production: you must approve each deploy (self-review stays allowed: with one maintainer, forbidding it would deadlock)
if [ "$DRY" = 1 ]; then
  echo "   [dry-run] gh api -X PUT repos/$REPO/environments/production  (reviewer: you, deployment branches: custom)"
else
  printf '{"reviewers":[{"type":"User","id":%s}],"prevent_self_review":false,"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' "$USER_ID" |
    gh api -X PUT "repos/$REPO/environments/production" --silent --input -
fi
for b in staging main; do run gh api -X POST "repos/$REPO/environments/staging/deployment-branch-policies" --silent -f "name=$b" || true; done
run gh api -X POST "repos/$REPO/environments/production/deployment-branch-policies" --silent -f "name=main" || true

# ---- 3. tokens straight into secrets ---------------------------------------------------------------------------------
say "Fly deploy tokens -> GitHub environment secrets (never shown)"
set_token() { # <fly app> <environment> <secret name> <token label>
  if [ "$DRY" = 1 ]; then
    echo "   [dry-run] fly tokens create deploy --app $1 --name $4  |  gh secret set $3 --env $2"
  else
    fly tokens create deploy --app "$1" --name "$4" | tr -d '\r\n' | gh secret set "$3" --env "$2" --repo "$REPO"
    echo "   $3 set in '$2' (from $1)"
  fi
}
set_token dyce-backend-staging staging FLY_API_TOKEN_API github-staging-api
set_token dyce-game-server-staging staging FLY_API_TOKEN_GAME github-staging-game
set_token dyce-backend production FLY_API_TOKEN_API github-production-api
set_token dyce-game-server production FLY_API_TOKEN_GAME github-production-game

# ---- 4. turn the deploy on ---------------------------------------------------------------------------------------------
say "Repository variable"
if [ "$TURN_ON" = 1 ]; then
  run gh variable set FLY_DEPLOY --body true --repo "$REPO"
else
  echo "   left off (--leave-deploy-off): set FLY_DEPLOY=true when the Fly apps' own secrets are in place"
fi

say "Done. Next: set the Fly apps' own secrets (deploy/FLY.md section 3), then merge to staging."
