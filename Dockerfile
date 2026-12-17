FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /data
ENV NODE_ENV=production DB_FILE=/data/koroti.db
EXPOSE 3000
CMD ["node", "server.js"]
