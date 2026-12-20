#!/usr/bin/env bash
# Creates the dev user in the auth service of the local stack if it does not exist.
# The user has no TOTP, so it can log in only when the stack runs with DISABLE_TOTP=true.
set -euo pipefail

email="dev@example.com"
password="devpassword"
compose=(docker compose -f "$(cd "$(dirname "$0")/.." && pwd)/deploy/compose/docker-compose.yml")

exists="$("${compose[@]}" exec -T postgres psql -U auth -d auth -tAc \
  "SELECT 1 FROM users WHERE email = '$email'")"
if [ "$exists" = "1" ]; then
  echo "Dev user $email exists."
  exit 0
fi

"${compose[@]}" exec -T auth /auth-server admin create-user --email "$email" --password "$password" >/dev/null

echo "Created dev user $email with password $password."
