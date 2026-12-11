from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class LoginRequest(BaseModel):
    email: str
    password: str


class SourceUpdate(BaseModel):
    video_path: str | None = None
    osv_paths: list[str] = Field(default_factory=list)
    csv_path: str | None = None


class SessionDetailsUpdate(BaseModel):
    run_at: str | None = None
    track: str | None = Field(default=None, max_length=255)


class VideoOverlayUpdate(BaseModel):
    youtube_source_url: str | None = Field(default=None, max_length=512)
    main_video_source: Literal["auto", "session", "youtube"] | None = None
    layout_id: str | None = Field(default=None, min_length=1, max_length=255)
    overlay_layout: list[dict] | None = Field(default=None, max_length=16)
    gpx_offset_seconds: float = Field(default=0.0, ge=-86400, le=86400)


class GlobalOverlayLayoutUpdate(BaseModel):
    main_video_source: Literal["auto", "session", "youtube"] = "auto"
    layout_id: str = Field(default="layout_karting_1080.xml", min_length=1, max_length=255)
    overlay_layout: list[dict] = Field(min_length=1, max_length=16)


class YouTubeUploadRequest(BaseModel):
    title: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=5000)
    privacy: str = Field(default="unlisted", pattern="^(private|unlisted|public)$")


class MediaYouTubeUploadRequest(YouTubeUploadRequest):
    path: str = Field(min_length=1, max_length=2048)


class MediaVideoDeleteRequest(BaseModel):
    path: str = Field(min_length=1, max_length=2048)


class RenderRequest(BaseModel):
    publish_to_youtube: bool = False
    title: str | None = Field(default=None, max_length=100)
    description: str = Field(default="", max_length=5000)
    privacy: str = Field(default="unlisted", pattern="^(private|unlisted|public)$")
