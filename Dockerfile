# Node 22 + Debian Bookworm (Python 3.11) for the StykAnimate codec service.
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    MCP_TRANSPORT=http \
    STYK_PYTHON=python3 \
    STYK_OUTPUT_DIR=/data/outputs \
    STYK_CACHE_DIR=/data/cache \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 ffmpeg ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
RUN npx playwright install --with-deps chromium

COPY . .
RUN mkdir -p /data/outputs /data/cache \
    && useradd --create-home --uid 10001 app \
    && chown -R app:app /app /data \
    && chmod -R a+rX /ms-playwright

USER app
EXPOSE 8080
CMD ["npm", "start"]
