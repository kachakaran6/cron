# Stage 1: Build React SPA
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9.1.0 --activate
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @cron-saas/shared build
RUN pnpm --filter @cron-saas/web build

# Stage 2: Serve with Nginx
FROM nginx:alpine AS runner
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
ENV API_UPSTREAM=http://api:4000
EXPOSE 80
CMD ["sh", "-c", "sed -i \"s|http://api:4000|${API_UPSTREAM:-http://api:4000}|g\" /etc/nginx/conf.d/default.conf && exec nginx -g 'daemon off;'"]
