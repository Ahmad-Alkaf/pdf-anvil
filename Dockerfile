# Self-host PDF Anvil: build the static export, then serve it with nginx.
# The container has no processing server: every tool runs in the browser.
#
#   docker build -t pdf-anvil .
#   docker run -d --name pdf-anvil -p 8080:80 --restart unless-stopped pdf-anvil
#
# Then open http://localhost:8080.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Base URL for canonical links, the sitemap, and Open Graph tags. Optional.
ARG NEXT_PUBLIC_APP_URL=https://pdf-anvil.com
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM nginx:1.28-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
# Remove the default pages of the base image (index.html, 50x.html).
RUN rm -rf /usr/share/nginx/html/*
COPY --from=build /app/out /usr/share/nginx/html
EXPOSE 80
