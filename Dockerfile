FROM oven/bun:1-slim AS builder
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY web ./web
RUN bun run build

FROM oven/bun:1-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=10412 \
    TOPAZ_DB=/data/topaz.sqlite
COPY --chown=bun:bun --from=builder /app/package.json /app/bun.lock ./
RUN bun install --frozen-lockfile --production
COPY --chown=bun:bun --from=builder /app/src ./src
COPY --chown=bun:bun drizzle ./drizzle
COPY --chown=bun:bun bin ./bin
COPY --chown=bun:bun scripts/migrate-ezbk.ts ./scripts/migrate-ezbk.ts
COPY --chown=bun:bun --from=builder /app/web/dist ./web/dist
RUN mkdir -p /data && chown -R bun:bun /data
USER bun
VOLUME ["/data"]
EXPOSE 10412
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e 'fetch("http://127.0.0.1:" + (process.env.PORT || 10412) + "/healthz").then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))'
CMD ["bun", "src/index.ts"]
