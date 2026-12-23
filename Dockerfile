FROM docker.io/lidofinance/dhi-node:22.23.4-alpine3.24-dev@sha256:8840eb40aa600f407b0fd5f9d9f3cd6de6258498170223f690bf3ec5b80c5155 AS building

WORKDIR /app

COPY package.json yarn.lock build-info.json ./
RUN yarn install --frozen-lockfile --non-interactive

COPY ./tsconfig*.json ./
COPY ./src ./src
# docker/validators is for the sqlite cache when no volume is mounted. It is created here because
# the runtime image has no shell.
RUN yarn build && mkdir -p ./docker/validators

# Its own stage so that editing src does not reinstall production dependencies: this install is
# keyed on the manifests alone, while the build stage's is invalidated by every source change.
FROM docker.io/lidofinance/dhi-node:22.23.4-alpine3.24-dev@sha256:8840eb40aa600f407b0fd5f9d9f3cd6de6258498170223f690bf3ec5b80c5155 AS prod-deps

WORKDIR /app

COPY package.json yarn.lock ./
# yarn 1 --production keeps packages only devDependencies reached (typescript, 23 MB); npm refuses
# the tree yarn accepts without --legacy-peer-deps (@lido-nestjs/registry peers @mikro-orm/migrations,
# which is not installed). npm ignores yarn resolutions, so package.json repeats them as overrides.
RUN yarn install --frozen-lockfile --non-interactive --production \
  && npm prune --omit=dev --legacy-peer-deps \
  && yarn cache clean

# The runtime image has no shell, package manager, yarn or wget: node is started directly and is
# PID 1 (see src/early-exit.ts).
FROM docker.io/lidofinance/dhi-node:22.23.4-alpine3.24@sha256:bf093d36170680e8a6b6efe2f40120f908435042c4d4dbfcc24683ee5854af16

WORKDIR /app

COPY --from=building /app/dist ./dist
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=building --chown=1000:1000 /app/docker/validators ./docker/validators
COPY ./package.json ./
COPY docker/healthcheck.js ./docker/

# By number, so runAsNonRoot can be checked.
USER 1000:1000

HEALTHCHECK --interval=60s --timeout=10s --retries=3 CMD ["node", "docker/healthcheck.js"]

# The same heap limit as start:prod in package.json.
CMD ["node", "--max-old-space-size=8192", "dist/src/main"]
