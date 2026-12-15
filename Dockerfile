# One container: the NestJS server plus its own Postgres (Hugging Face Spaces runs a single container).
# See docs/DEPLOY-HF.md. The database is backed up to BACKUP_DIR (the mounted bucket) and restored at start.

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile
COPY . .
# The Prisma config insists on a DATABASE_URL even though generating the client never connects.
RUN DATABASE_URL=postgresql://build@localhost/build npx prisma generate --config prisma7.config.ts \
 && yarn build

FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql postgresql-client bash ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV PATH="/usr/lib/postgresql/15/bin:${PATH}" \
    NODE_ENV=production \
    PORT=7860 \
    HOME=/home/node
# Spaces run the container as user 1000, which is "node" in this image. Postgres refuses to run as root.
USER node
WORKDIR /app
COPY --chown=node:node --from=build /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/dist ./dist
COPY --chown=node:node --from=build /app/prisma ./prisma
COPY --chown=node:node --from=build /app/package.json /app/prisma7.config.ts ./
COPY --chown=node:node docker/entrypoint.sh ./docker/entrypoint.sh
EXPOSE 7860
ENTRYPOINT ["/app/docker/entrypoint.sh"]
