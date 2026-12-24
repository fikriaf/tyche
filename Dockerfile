FROM stellar/stellar-cli:30.1.0-rust1.100.1-slim-trixie@sha256:8e947e8a27276237861b3ab37194d8690549c5d2c7aac0e737c0753ec00550f4 AS contract
WORKDIR /build
COPY --chown=stellar smart-contract .
RUN --mount=type=cache,target=/stellar/.cargo/registry,uid=1000 stellar contract build

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS app
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN --mount=type=cache,target=/root/.npm npm ci --no-fund --no-audit
COPY backend backend
COPY frontend frontend
COPY examples examples
RUN npm run build -w frontend && npm prune --omit=dev --no-fund --no-audit

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
WORKDIR /app
COPY --from=app /app .
COPY smart-contract/circle smart-contract/circle
COPY --from=contract /build/target/wasm32v1-none/release/*.wasm smart-contract/target/wasm32v1-none/release/
# npm is only for building, and brings packages of its own with known flaws.
RUN mkdir .local && chown node .local && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --start-interval=2s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 4000}/robots.txt`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "backend/src/server.ts"]
