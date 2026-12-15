FROM node:24-bookworm-slim AS frontend
WORKDIR /build
COPY frontend/package*.json ./
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc \
    npm ci --include=dev --no-audit --no-fund
COPY frontend/index.html frontend/vite.config.js ./
COPY frontend/src/ ./src/
RUN npm run build

FROM node:24-bookworm-slim AS dependencies
WORKDIR /build
COPY backend/package*.json ./
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=5000 SQLITE_DB_PATH=/var/data/ecosystem.db
RUN install -d -m 0700 -o node -g node /var/data
COPY --from=dependencies /build/node_modules ./backend/node_modules
COPY --from=frontend /build/dist ./frontend/dist
COPY --chown=node:node backend/ ./backend/
USER node
EXPOSE 5000
HEALTHCHECK --interval=20s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "backend/src/server.js"]
