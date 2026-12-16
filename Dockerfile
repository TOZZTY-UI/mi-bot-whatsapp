FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update && apt-get install -y \
    git \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./

RUN npm install --omit=dev

COPY bot.js ./

ENV NODE_ENV=production
ENV TZ=America/Santiago

RUN mkdir -p /app/auth_info_baileys

CMD ["npm", "start"]