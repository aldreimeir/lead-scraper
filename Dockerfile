# One service: the API serves the built dashboard, so the Google sign-in callback, cookies and
# unsubscribe links all live on one address.

# ---- Build the dashboard -------------------------------------------------------------------
FROM node:22-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- Runtime ---------------------------------------------------------------------------------
FROM node:22-slim
ENV NODE_ENV=production \
    FRONTEND_DIST=/app/frontend/dist
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY backend/src ./src
COPY --from=frontend /app/frontend/dist /app/frontend/dist
USER node
EXPOSE 4000
# Creates/updates the database tables, then starts the web app, scraper queue, sender and inbox sync.
CMD ["sh", "-c", "node src/migrate.js && exec node src/index.js"]
