# Dashboard image (Next.js standalone). Build context = repository root:
#   docker build -f apps/dashboard/Dockerfile -t wrm-dashboard .
# In production Caddy serves the dashboard and sends /v1/* straight to the API on the same host name,
# so the browser talks to one origin (session cookie works) and no API URL is baked into the image.

FROM node:22-bookworm-slim AS build
WORKDIR /repo
RUN npm install -g pnpm@12.8.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY packages ./packages
COPY apps/dashboard ./apps/dashboard
RUN pnpm install --frozen-lockfile --filter "@wrm/dashboard..."
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @wrm/dashboard build

FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3001 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/dashboard/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/dashboard/.next/static ./apps/dashboard/.next/static
USER node
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3001/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/dashboard/server.js"]
