FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    ffmpeg \
    curl \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public
COPY AnsConvert-Cloud.apk* ./

RUN mkdir -p bin downloads models \
  && curl -L "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux" -o bin/yt-dlp \
  && chmod +x bin/yt-dlp \
  && chmod -R 777 /app

ENV NODE_ENV=production
ENV PORT=3456
EXPOSE 3456

CMD ["node", "src/server.js"]
