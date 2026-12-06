# syntax=docker/dockerfile:1
# Build context: the repository root.
# The service config is mounted from a secret at run time.
FROM --platform=$BUILDPLATFORM node:26.12.1-bookworm-slim AS ws
WORKDIR /ws
RUN npm pack ws@8.23.1 --silent && tar -xzf ws-8.23.1.tgz

FROM journeyapps/powersync-service:1.28.3
# The base image can lag behind the Alpine security fixes.
USER root
RUN apk upgrade --no-cache \
    && rm -rf /app/node_modules/.pnpm/ws@8.22.0/node_modules/ws
# The bundled ws 8.22.0 has CVE-2026-140009. ws has no dependencies, so a drop-in copy is safe.
COPY --from=ws /ws/package/ /app/node_modules/.pnpm/ws@8.22.0/node_modules/ws/
USER 901
COPY sync/sync-rules.yaml /config/sync-rules.yaml
