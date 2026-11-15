FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src

RUN mkdir -p /app/data && chown -R node:node /app

USER node
EXPOSE 8080

CMD ["node", "src/server/main.ts"]
