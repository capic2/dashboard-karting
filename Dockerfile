FROM node:26-alpine AS frontend-build
ARG KARTING_DEPLOY_VERSION=0.1.0
ARG KARTING_CESIUM_TOKEN_CACHE_KEY=local
ENV VITE_APP_VERSION=${KARTING_DEPLOY_VERSION}
WORKDIR /src
RUN npm install --global pnpm@12.26.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/frontend/package.json apps/frontend/package.json
RUN pnpm install --frozen-lockfile
COPY apps/frontend/ apps/frontend/
RUN --mount=type=secret,id=VITE_CESIUM_ION_TOKEN,env=VITE_CESIUM_ION_TOKEN,required=false \
    test -n "$KARTING_CESIUM_TOKEN_CACHE_KEY" && pnpm --dir apps/frontend build

FROM python:3.14-slim AS app
ARG KARTING_DEPLOY_VERSION=0.1.0
ARG KARTING_RELEASE_NOTES_URL=
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/backend \
    KARTING_DEPLOY_VERSION=${KARTING_DEPLOY_VERSION} \
    KARTING_RELEASE_NOTES_URL=${KARTING_RELEASE_NOTES_URL} \
    GOPRO_OVERLAY_ROOT=/opt/gopro-overlay

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential git ffmpeg libimage-exiftool-perl fonts-liberation \
      libcairo2 libcairo2-dev pkg-config python3-dev libraqm0 sqlite3 rclone \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY apps/backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

ARG GOPRO_OVERLAY_REF=b4f0775c6e7e63b7ae2911ea08d8cd74b8dad268
RUN git clone --filter=blob:none https://github.com/capic2/gopro-dashboard-overlay.git /opt/gopro-overlay \
    && git -C /opt/gopro-overlay checkout "${GOPRO_OVERLAY_REF}" \
    && pip install --no-cache-dir -e '/opt/gopro-overlay[cairo]'

COPY apps/backend/ /app/backend/
COPY database_backup.sh /app/database_backup.sh
COPY --from=frontend-build /src/apps/frontend/dist/ /app/backend/app/static/
RUN mkdir -p /data /outputs

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
