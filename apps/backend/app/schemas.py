from __future__ import annotations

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


class YouTubeUploadRequest(BaseModel):
    title: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=5000)
    privacy: str = Field(default="private", pattern="^(private|unlisted|public)$")
