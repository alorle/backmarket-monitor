FROM node:26.10.0-trixie-slim

LABEL org.opencontainers.image.title="backmarket-monitor" \
      org.opencontainers.image.description="Watches Back Market for a refurbished phone deal and alerts on Telegram." \
      org.opencontainers.image.source="https://github.com/alorle/backmarket-monitor" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
 && npx playwright install --with-deps chrome \
 && apt-get install -y --no-install-recommends xvfb xauth \
 && rm -rf /var/lib/apt/lists/*

COPY monitor.mjs ./
COPY web/ web/

ENV DATA_DIR=/data HOME=/tmp NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
VOLUME /data

# Back Market blocks headless Chrome, so Chrome runs headed on a virtual display.
ENTRYPOINT ["xvfb-run", "-a", "--server-args=-screen 0 1280x900x24", "node", "monitor.mjs"]
