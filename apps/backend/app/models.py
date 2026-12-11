from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import DateTime, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .database import Base


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


class KartingSession(Base):
    __tablename__ = "karting_sessions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    folder: Mapped[str] = mapped_column(String(1024), nullable=False)
    run_at: Mapped[str | None] = mapped_column(String(40))
    track: Mapped[str | None] = mapped_column(String(255))
    video_path: Mapped[str | None] = mapped_column(String(2048))
    youtube_source_url: Mapped[str | None] = mapped_column(String(512))
    main_video_source: Mapped[str | None] = mapped_column(String(16))
    layout_id: Mapped[str] = mapped_column(String(255), nullable=False, default="layout_karting_1080.xml")
    overlay_layout_json: Mapped[str | None] = mapped_column(Text)
    gpx_offset_seconds: Mapped[float] = mapped_column(default=0.0, nullable=False)
    publish_after_render: Mapped[bool] = mapped_column(default=False, nullable=False)
    osv_paths: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    csv_path: Mapped[str | None] = mapped_column(String(2048))
    output_path: Mapped[str | None] = mapped_column(String(2048))
    render_status: Mapped[str] = mapped_column(String(32), nullable=False, default="ready")
    render_progress: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    render_message: Mapped[str | None] = mapped_column(String(500))
    render_job_id: Mapped[str | None] = mapped_column(String(128))
    youtube_status: Mapped[str] = mapped_column(String(32), nullable=False, default="not_uploaded")
    youtube_job_id: Mapped[str | None] = mapped_column(String(128))
    youtube_video_id: Mapped[str | None] = mapped_column(String(64))
    youtube_progress: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    youtube_error: Mapped[str | None] = mapped_column(String(1000))
    youtube_title: Mapped[str | None] = mapped_column(String(255))
    youtube_description: Mapped[str | None] = mapped_column(Text)
    youtube_privacy: Mapped[str] = mapped_column(String(16), nullable=False, default="unlisted")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=now_utc, onupdate=now_utc, nullable=False
    )


class AppSetting(Base):
    __tablename__ = "karting_settings"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[str] = mapped_column(Text, nullable=False)


class GlobalOverlayLayout(Base):
    __tablename__ = "global_overlay_layouts"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default="default")
    layout_id: Mapped[str] = mapped_column(String(255), nullable=False, default="layout_karting_1080.xml")
    overlay_layout_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    main_video_source: Mapped[str] = mapped_column(String(16), nullable=False, default="auto")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc, onupdate=now_utc, nullable=False)


class MediaYoutubeUpload(Base):
    __tablename__ = "media_youtube_uploads"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    source_path: Mapped[str] = mapped_column(String(2048), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    privacy: Mapped[str] = mapped_column(String(16), nullable=False, default="unlisted")
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="queued")
    progress: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    youtube_video_id: Mapped[str | None] = mapped_column(String(64))
    error: Mapped[str | None] = mapped_column(String(1000))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc, nullable=False)
