FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 PIP_RETRIES=10 PIP_TIMEOUT=60 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /srv
COPY server/requirements.lock .
RUN pip install -r requirements.lock
COPY server/alembic.ini ./
COPY server/migrations ./migrations
COPY server/app ./app
RUN useradd --system --uid 10001 --no-create-home prc
USER 10001
EXPOSE 8080
# One process on purpose: it owns every live WebSocket.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers", "--forwarded-allow-ips", "*", "--ws-max-size", "8388608", "--ws-ping-interval", "20", "--ws-ping-timeout", "20", "--no-access-log", "--no-server-header", "--timeout-graceful-shutdown", "10"]
