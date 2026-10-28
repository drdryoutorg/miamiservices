# Local development (docker-compose.dev.yml): Vite dev server with hot reload.
# Listed first so the production image below stays the default build target.
FROM node:22-alpine AS dev
WORKDIR /web
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "5173"]

# 1) Build the React app
FROM node:22-alpine AS build
WORKDIR /web
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# 2) Serve it with Caddy (also proxies /api and handles HTTPS)
FROM caddy:2.8-alpine
COPY --from=build /web/dist /srv
