FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .
RUN useradd --create-home app && mkdir -p /data/uploads && chown -R app:app /data

# Local development (docker-compose.dev.yml): adds pytest and reloads on every
# save. The source comes from a bind mount, so this layer rarely rebuilds.
FROM base AS dev
COPY requirements-dev.txt .
RUN pip install --no-cache-dir -r requirements-dev.txt
USER app
EXPOSE 8000
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload"]

# Production: the default target, so `docker compose build` is unchanged.
FROM base AS prod
USER app
EXPOSE 8000
# Apply database migrations, then start the API (one process: the pilot needs no more).
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips='*'"]
