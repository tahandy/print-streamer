FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json ./
COPY src/ ./src/
COPY public/ ./public/
COPY branding/crown-hydra/visor/visor.svg ./branding/crown-hydra/visor/
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PRINT_STREAMER_DATA_DIR=/data
RUN install -d -o node -g node /data
COPY --from=build /app/dist ./dist
COPY server/ ./server/
COPY model/ ./model/
COPY src/layerProgress.mjs src/telemetryMessage.mjs ./src/
USER node
EXPOSE 4173 4174
CMD ["node", "server/index.mjs"]
