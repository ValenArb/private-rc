FROM node:22-alpine AS build
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund --fetch-retries=8 --fetch-timeout=120000
COPY web/ ./
RUN npm run build

FROM python:3.12-slim AS agent
WORKDIR /src
COPY agent/pyproject.toml ./
COPY agent/prc_agent ./prc_agent
RUN pip wheel --no-deps --no-cache-dir --retries 10 --timeout 60 -w /out .

FROM nginx:1.29-alpine
COPY deploy/nginx/nginx.conf /etc/nginx/nginx.conf
COPY deploy/nginx/headers.conf /etc/nginx/headers.conf
COPY --chmod=755 deploy/nginx/start.sh /start.sh
COPY --from=agent /out /usr/share/nginx/html/agent
COPY --from=build /web/dist /usr/share/nginx/html
CMD ["/start.sh"]
