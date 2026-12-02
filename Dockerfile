# The Northgate FM demo as one image, for colleagues' laptops (see docker-compose.demo.yml and demo-package/).
# The server serves the built screens itself, so the image needs only Node and the code.
FROM node:26-bookworm-slim
WORKDIR /app
ENV TZ=Europe/London
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx vite build --config web/vite.config.ts
EXPOSE 3001
CMD ["npx", "tsx", "server/src/index.ts"]
