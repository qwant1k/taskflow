FROM node:22-slim AS web
WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server/ ./
COPY --from=web /app/web/dist /app/web/dist
ENV WEB_DIST=/app/web/dist SQLITE_FILE=/data/taskflow.sqlite UPLOAD_DIR=/data/uploads
VOLUME /data
EXPOSE 3000
CMD ["node", "src/index.js"]
