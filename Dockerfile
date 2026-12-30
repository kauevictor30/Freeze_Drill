# Página do Freeze Drill com o motor já compilado.
#   docker build -t freeze-drill .
#   docker run --rm -p 4173:4173 freeze-drill
# As duas imagens usam a mesma versão do Debian, para o binário achar a glibc que espera.
FROM rust:1-slim-bookworm AS engine
WORKDIR /app/engine
COPY engine/Cargo.toml engine/Cargo.lock ./
COPY engine/src ./src
RUN cargo build --release --locked

FROM node:24-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0
WORKDIR /app
COPY reader/package.json reader/package-lock.json ./reader/
RUN npm ci --prefix reader
COPY reader/src ./reader/src
COPY web/package.json web/server.ts ./web/
COPY web/public ./web/public
COPY engine/configs ./engine/configs
COPY testnet/deployments ./testnet/deployments
COPY --from=engine /app/engine/target/release/simulado ./engine/target/release/simulado
USER node
EXPOSE 4173
CMD ["node", "web/server.ts"]
