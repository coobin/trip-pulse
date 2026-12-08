FROM node:24-slim

ENV TZ=Asia/Shanghai \
    NODE_ENV=production \
    PORT=8787 \
    DATA_DIR=/app/data

RUN apt-get update && apt-get install -y --no-install-recommends tzdata ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY src ./src
COPY public ./public

RUN mkdir -p /app/data

EXPOSE 8787

CMD ["node", "src/server.js"]
