from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    database_url: str = os.getenv("DATABASE_URL", "sqlite:///./data/karting.db")
    media_root: Path = Path(os.getenv("KARTING_MEDIA_ROOT", "/media/karting"))
    import_root: Path = Path(os.getenv("KARTING_IMPORT_ROOT", "./data/imports"))
    output_root: Path = Path(os.getenv("KARTING_OUTPUT_ROOT", "/outputs"))
    redis_url: str = os.getenv("REDIS_URL", "redis://parapente-redis:6379/0")
    render_queue: str = os.getenv("KARTING_RENDER_QUEUE", "karting_video_exports")
    youtube_queue: str = os.getenv("KARTING_YOUTUBE_QUEUE", "karting_youtube_uploads")
    admin_email: str = os.getenv("KARTING_ADMIN_EMAIL", "admin@localhost")
    admin_password: str = os.getenv("KARTING_ADMIN_PASSWORD", "karting-local")
    jwt_secret: str = os.getenv("KARTING_JWT_SECRET", "local-only-change-me")
    youtube_client_id: str = os.getenv("YOUTUBE_CLIENT_ID", "")
    youtube_client_secret: str = os.getenv("YOUTUBE_CLIENT_SECRET", "")
    youtube_redirect_uri: str = os.getenv(
        "YOUTUBE_REDIRECT_URI", "http://localhost:8002/api/youtube/callback"
    )
    overlay_root: Path = Path(os.getenv("GOPRO_OVERLAY_ROOT", "/opt/gopro-overlay"))
    frontend_origin: str = os.getenv("FRONTEND_ORIGIN", "http://localhost:8002")


settings = Settings()
