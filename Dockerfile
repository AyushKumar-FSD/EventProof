FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY server server
COPY shared shared
COPY web web
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json eventproof.config.json benchmark-results.json ./
COPY web/index.html web/logo.svg ./web/
RUN mkdir /app/data && chown node:node /app/data
USER node
EXPOSE 3000
CMD ["node","dist/server/main.js"]
