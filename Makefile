COMPOSE_FILE := deploy/compose/docker-compose.yml
DEV_ENV := deploy/compose/dev.env
E2E_COMPOSE := docker compose -f $(COMPOSE_FILE) -f deploy/compose/docker-compose.e2e.yml
# The iOS suites install a Release build. Other simulators than the dev ones keep the dev build.
IOS_PHONE_SIMULATOR ?= iPhone 17e
IOS_TABLET_SIMULATOR ?= iPad (A16)
# The URLs for ios-device. The defaults are the production URLs from app/eas.json.
IOS_API_URL ?= https://money.kyosifov.com
IOS_POWERSYNC_URL ?= https://money-sync.kyosifov.com
IOS_AUTH_ISSUER ?= https://auth.kyosifov.com
# The LibreOffice profile that gets the import macro.
LIBREOFFICE_USER ?= $(HOME)/Library/Application Support/LibreOffice/4/user

.PHONY: vulncheck gosec npm-audit security setup generate check-generated test-api test-app test-libreoffice test e2e-libreoffice libreoffice-macro stack-up stack-up-no-otp stack-down invite import ios-device e2e-stack-up e2e-stack-down e2e-web e2e-ios e2e-cross

setup:
	./scripts/setup-macos.sh

generate:
	npm --prefix schema/scripts ci --no-audit --no-fund --silent
	node schema/scripts/generate.mjs

check-generated: generate
	git diff --exit-code app/src/generated api/internal/schema/types_gen.go api/internal/schema/json

test-api:
	go -C api test ./...

test-app:
	npm --workspace app test

test-libreoffice:
	python3 -m unittest discover -s libreoffice

test: test-api test-app test-libreoffice

# Needs LibreOffice. Set SOFFICE if it is not in /Applications.
e2e-libreoffice:
	./libreoffice/e2e_test.sh

libreoffice-macro:
	mkdir -p "$(LIBREOFFICE_USER)/Scripts/python"
	cp libreoffice/money_tracker_import.py "$(LIBREOFFICE_USER)/Scripts/python/"

GOVULNCHECK_VERSION := v1.10.0
GOSEC_VERSION := v2.30.0
GO_MODULES := api ai

vulncheck:
	$(foreach m,$(GO_MODULES),go -C $(m) run golang.org/x/vuln/cmd/govulncheck@$(GOVULNCHECK_VERSION) ./... &&) true

gosec:
	$(foreach m,$(GO_MODULES),go -C $(m) run github.com/securego/gosec/v2/cmd/gosec@$(GOSEC_VERSION) ./... &&) true

# No patched release exists for these. braces is a DoS on glob patterns in the
# metro and jest tooling. node-forge is used only for expo-updates code signing,
# which the app does not use.
npm-audit:
	npx --yes audit-ci@7.1.0 --high --allowlist GHSA-vfj7-8cjw-p6xm GHSA-86w9-cpqp-85rv

security: vulncheck gosec npm-audit

# The compose files load dev.env. A fresh checkout gets it from the example.
$(DEV_ENV):
	cp $(DEV_ENV).example $(DEV_ENV)

stack-up: $(DEV_ENV)
	docker compose -f $(COMPOSE_FILE) up -d --build --wait

# auth.env passes DISABLE_TOTP to the auth service.
stack-up-no-otp: $(DEV_ENV)
	DISABLE_TOTP=true docker compose -f $(COMPOSE_FILE) up -d --build --wait
	./scripts/seed-dev-user.sh

stack-down: $(DEV_ENV)
	docker compose -f $(COMPOSE_FILE) down -v

invite:
	@test -n "$(EMAIL)" || { echo "Usage: make invite EMAIL=<email>" >&2; exit 1; }
	docker compose -f $(COMPOSE_FILE) exec -T auth /auth-server admin invite --email "$(EMAIL)"

# BACKUP is optional. Without it, the script asks for the path.
import:
	@node scripts/import-spending-tracker.ts $(BACKUP)

# IOS_DEVICE is optional. Without it, Expo asks which device to use.
ios-device:
	cd app && EXPO_PUBLIC_API_URL="$(IOS_API_URL)" EXPO_PUBLIC_POWERSYNC_URL="$(IOS_POWERSYNC_URL)" EXPO_PUBLIC_AUTH_ISSUER="$(IOS_AUTH_ISSUER)" \
		npx expo run:ios --configuration Release --device $(if $(IOS_DEVICE),"$(IOS_DEVICE)")

# The e2e stack has its own database. The suites delete its data, never the dev data.
e2e-stack-up: $(DEV_ENV)
	$(E2E_COMPOSE) up -d --build --wait

e2e-stack-down: $(DEV_ENV)
	$(E2E_COMPOSE) down -v

e2e-web:
	npm --workspace e2e run test:web

e2e-ios:
	IOS_PHONE_SIMULATOR="$(IOS_PHONE_SIMULATOR)" IOS_TABLET_SIMULATOR="$(IOS_TABLET_SIMULATOR)" npm --workspace e2e run test:ios

e2e-cross:
	IOS_PHONE_SIMULATOR="$(IOS_PHONE_SIMULATOR)" npm --workspace e2e run test:cross
