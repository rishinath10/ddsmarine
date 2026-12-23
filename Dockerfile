# Stage 1: build the stylesheet (needs the dev dependencies)
FROM node:22-alpine AS css

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build:css

# Stage 2: the site itself
FROM node:22-alpine

WORKDIR /app

# Install dependencies first (better layer caching)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Copy the rest of the app
COPY . .
COPY --from=css /app/assets/site.css ./assets/site.css

ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "server.js"]
