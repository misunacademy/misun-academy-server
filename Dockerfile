# Self-contained build: the build context is THIS repository and npm installs
# exactly what package-lock.json pins (the same tree CI tests).
#   docker build -t ma-server .
#   docker build --target dev -t ma-server:dev .
FROM node:22-alpine AS base
RUN apk add --no-cache tini
WORKDIR /app
COPY package.json package-lock.json ./

# All dependencies (dev included) for building and local development.
FROM base AS deps
RUN npm ci --no-audit --no-fund

FROM deps AS dev
ENV NODE_ENV=development
COPY . .
EXPOSE 5000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["npm", "run", "dev"]

FROM deps AS builder
COPY . .
RUN npm run build

# Production image: runtime dependencies + compiled output only.
FROM node:22-alpine AS production
RUN apk add --no-cache tini wget && addgroup -S app && adduser -S app -G app
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/openapi.json ./openapi.json
USER app
EXPOSE 5000
# Generous start period: the first boot waits out the DB connect retry backoff.
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD wget -qO- http://127.0.0.1:5000/ready || exit 1
# tini forwards SIGTERM so server.ts can shut down gracefully.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server.js"]
