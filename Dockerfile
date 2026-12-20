FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app
# Chromium prints the live company-profile PDF in small batches (see PROFILE_BATCH_SIZE).
# mongodb-tools provides mongodump for the worker's midnight backup.
RUN apk add --no-cache chromium nss freetype harfbuzz ca-certificates ttf-freefont mongodb-tools
ENV CHROME_PATH=/usr/bin/chromium
ENV XDG_CONFIG_HOME=/tmp
ENV XDG_CACHE_HOME=/tmp
ENV PROFILE_BATCH_SIZE=3
RUN addgroup -S app && adduser -S app -G app
RUN mkdir -p /app/backups && chown app:app /app/backups
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Seed data is read from <cwd>/src/seed at runtime (`npm run seed:prod`).
COPY --from=build /app/src/seed/erp-snapshot.json ./src/seed/erp-snapshot.json
COPY package.json ./
COPY profile/build-company-profile.mjs ./profile/build-company-profile.mjs
COPY profile/public/logo.webp ./profile/public/logo.webp
COPY profile/public/awardimages ./profile/public/awardimages
USER app
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://localhost:4000/health || exit 1
CMD ["node", "dist/server.js"]
