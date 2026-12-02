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
# Do not install Chromium here. Printing the 50-page profile OOMs Render and takes the whole API down (502/CORS).
RUN addgroup -S app && adduser -S app -G app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Seed data is read from <cwd>/src/seed at runtime (`npm run seed:prod`).
COPY --from=build /app/src/seed/erp-snapshot.json ./src/seed/erp-snapshot.json
COPY package.json ./
COPY profile/Paramount_Corporate_Profile.pdf ./profile/Paramount_Corporate_Profile.pdf
USER app
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://localhost:4000/health || exit 1
CMD ["node", "dist/server.js"]
