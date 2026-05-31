# ── Build stage ───────────────────────────────────────────────────────────────
# Build context: lgtm-exporter/  (see docker-compose.test.yml)
FROM node:20-alpine AS build
WORKDIR /app

# Install all deps (including devDeps for tsc).
# Layer is cached while package.json is unchanged.
COPY package.json ./
RUN npm install

COPY tsconfig.json ./
COPY src ./src
RUN node_modules/.bin/tsc --project tsconfig.json

# ── Runtime stage ──────────────────────────────────────────────────────────────
FROM node:20-alpine
WORKDIR /app

# Production deps only — no TypeScript in the final image.
COPY package.json ./
RUN npm install --omit=dev --no-package-lock

COPY --from=build /app/dist ./

USER node

ENV PLAYWRIGHT_JSON_REPORT=results.json \
    LGTM_ENDPOINT=http://localhost:4318 \
    LABELS={}

CMD ["node", "main.js"]
