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

# The current stable line of nginx (an even minor version). Docker Hub rebuilds this tag for new nginx
# releases and new Alpine base images only while it is the current stable line. After the next stable
# line comes out, Dependabot (.github/dependabot.yml) proposes the change to it.
FROM nginx:1.30-alpine
# Add the Alpine package fixes that came out after Docker Hub built the base image. The nginx
# packages do not change: the base image pins their versions in /etc/apk/world.
RUN apk upgrade --no-cache
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
# Remove the default pages of the base image (index.html, 50x.html).
RUN rm -rf /usr/share/nginx/html/*
COPY --from=build /app/out /usr/share/nginx/html
EXPOSE 80
