# Build from the repository root so the profile script and logos are in the image:
#   docker build -f backend/Dockerfile -t paramount-api .
FROM node:20-alpine AS build
WORKDIR /app
COPY backend/package*.json ./
RUN npm ci
COPY backend/tsconfig*.json ./
COPY backend/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app
# Headless Chrome for the company-profile PDF. The app user cannot write /app, so the PDF is saved under /tmp.
RUN apk add --no-cache chromium nss freetype harfbuzz ca-certificates ttf-freefont
ENV CHROME_PATH=/usr/bin/chromium
ENV XDG_CONFIG_HOME=/tmp
ENV XDG_CACHE_HOME=/tmp
RUN addgroup -S app && adduser -S app -G app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Seed data is read from <cwd>/src/seed at runtime (`npm run seed:prod`).
COPY --from=build /app/src/seed/erp-snapshot.json ./src/seed/erp-snapshot.json
COPY backend/package.json ./
COPY website/scripts/build-company-profile.mjs ./profile/build-company-profile.mjs
COPY website/public/logo.webp ./profile/public/logo.webp
COPY website/public/awardimages ./profile/public/awardimages
USER app
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://localhost:4000/health || exit 1
CMD ["node", "dist/server.js"]
