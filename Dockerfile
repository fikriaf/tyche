FROM stellar/stellar-cli:30.1.0-rust1.100.1-slim-trixie AS contract
WORKDIR /build
COPY --chown=stellar smart-contract .
RUN --mount=type=cache,target=/stellar/.cargo/registry,uid=1000 stellar contract build

FROM node:26.15.1-trixie-slim AS app
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN --mount=type=cache,target=/root/.npm npm ci --no-fund --no-audit
COPY backend backend
COPY frontend frontend
COPY examples examples
RUN npm run build -w frontend && npm prune --omit=dev --no-fund --no-audit

FROM node:26.15.1-trixie-slim
WORKDIR /app
COPY --from=app /app .
COPY smart-contract/circle smart-contract/circle
COPY --from=contract /build/target/wasm32v1-none/release/*.wasm smart-contract/target/wasm32v1-none/release/
RUN mkdir .local && chown node .local
USER node
CMD ["node", "backend/src/server.ts"]
