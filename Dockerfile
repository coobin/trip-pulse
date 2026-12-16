FROM node:24-slim

ENV TZ=Asia/Shanghai \
    NODE_ENV=production \
    PORT=8787 \
    DATA_DIR=/app/data

RUN apt-get update && apt-get install -y --no-install-recommends tzdata ca-certificates chromium xvfb xauth fonts-wqy-zenhei \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV CTRIP_BROWSER_PATH=/usr/bin/chromium
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY src ./src
COPY public ./public

RUN mkdir -p /app/data

EXPOSE 8787

CMD ["xvfb-run", "-a", "node", "src/server.js"]
