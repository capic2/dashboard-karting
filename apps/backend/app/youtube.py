from __future__ import annotations

import base64
import hashlib
import json
import secrets
from urllib.parse import parse_qs, urlparse
from pathlib import Path

from cryptography.fernet import Fernet
from fastapi import HTTPException
from google.auth.transport.requests import Request as GoogleRequest
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import Flow
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload
from redis import Redis
from sqlalchemy import select

from .config import settings
from .database import SessionLocal
from .models import AppSetting, KartingSession
from .queueing import redis_connection

SCOPES = ["https://www.googleapis.com/auth/youtube"]
TOKEN_SETTING = "youtube_credentials"
DOWNLOAD_COOKIES_SETTING = "youtube_download_cookies"
OAUTH_STATE_KEY = "karting:youtube:oauth-state"
OAUTH_CODE_VERIFIER_KEY = "karting:youtube:oauth-code-verifier"
OAUTH_STATE_TTL_SECONDS = 900


def youtube_video_id(value: str | None) -> str | None:
    if not value:
        return None
    raw = value.strip()
    parsed = urlparse(raw if "://" in raw else f"https://{raw}")
    host = parsed.hostname.lower() if parsed.hostname else ""
    if host in {"youtu.be", "www.youtu.be"}:
        candidate = parsed.path.strip("/").split("/")[0]
    elif host in {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}:
        candidate = parse_qs(parsed.query).get("v", [None])[0]
        if candidate is None:
            path = parsed.path.strip("/").split("/")
            candidate = path[1] if len(path) > 1 and path[0] in {"shorts", "live", "embed"} else None
    else:
        return None
    return candidate if candidate and len(candidate) == 11 and all(char.isalnum() or char in "_-" for char in candidate) else None


def _cipher() -> Fernet:
    key = base64.urlsafe_b64encode(hashlib.sha256(settings.jwt_secret.encode()).digest())
    return Fernet(key)


def _flow(state: str | None = None, code_verifier: str | None = None) -> Flow:
    if not settings.youtube_client_id or not settings.youtube_client_secret:
        raise HTTPException(status_code=503, detail="Configure YOUTUBE_CLIENT_ID et YOUTUBE_CLIENT_SECRET")
    flow = Flow.from_client_config(
        {
            "web": {
                "client_id": settings.youtube_client_id,
                "client_secret": settings.youtube_client_secret,
                "auth_uri": "https://accounts.google.com/o/oauth2/auth",
                "token_uri": "https://oauth2.googleapis.com/token",
                "redirect_uris": [settings.youtube_redirect_uri],
            }
        },
        scopes=SCOPES,
        state=state,
        redirect_uri=settings.youtube_redirect_uri,
        code_verifier=code_verifier,
    )
    return flow


def start_authorization() -> str:
    flow = _flow()
    url, state = flow.authorization_url(access_type="offline", prompt="consent")
    redis = redis_connection()
    redis.setex(OAUTH_STATE_KEY, OAUTH_STATE_TTL_SECONDS, state)
    if not flow.code_verifier:
        raise RuntimeError("Google OAuth PKCE code verifier was not generated")
    redis.setex(OAUTH_CODE_VERIFIER_KEY, OAUTH_STATE_TTL_SECONDS, flow.code_verifier)
    return url


def finish_authorization(callback_url: str, returned_state: str) -> None:
    redis: Redis = redis_connection()
    expected_state = redis.get(OAUTH_STATE_KEY)
    if not expected_state or not secrets.compare_digest(expected_state.decode(), returned_state):
        raise HTTPException(status_code=400, detail="État OAuth invalide ou expiré")
    code_verifier = redis.get(OAUTH_CODE_VERIFIER_KEY)
    if not code_verifier:
        raise HTTPException(status_code=400, detail="Vérificateur OAuth PKCE manquant ou expiré")
    flow = _flow(state=returned_state, code_verifier=code_verifier.decode())
    flow.fetch_token(authorization_response=callback_url)
    token = _cipher().encrypt(flow.credentials.to_json().encode()).decode()
    with SessionLocal() as db:
        row = db.get(AppSetting, TOKEN_SETTING)
        if row:
            row.value = token
        else:
            db.add(AppSetting(key=TOKEN_SETTING, value=token))
        db.commit()
    redis.delete(OAUTH_STATE_KEY, OAUTH_CODE_VERIFIER_KEY)


def get_credentials() -> Credentials:
    with SessionLocal() as db:
        row = db.get(AppSetting, TOKEN_SETTING)
        encrypted = row.value if row else None
    if not encrypted:
        raise RuntimeError("YouTube n’est pas connecté")
    info = json.loads(_cipher().decrypt(encrypted.encode()))
    credentials = Credentials.from_authorized_user_info(info, SCOPES)
    if credentials.expired and credentials.refresh_token:
        credentials.refresh(GoogleRequest())
        with SessionLocal() as db:
            row = db.get(AppSetting, TOKEN_SETTING)
            row.value = _cipher().encrypt(credentials.to_json().encode()).decode()
            db.commit()
    return credentials


def is_connected() -> bool:
    with SessionLocal() as db:
        row = db.get(AppSetting, TOKEN_SETTING)
        encrypted = row.value if row else None
    if not encrypted:
        return False
    try:
        info = json.loads(_cipher().decrypt(encrypted.encode()))
        raw_scopes = info.get("scopes", [])
        granted_scopes = set(raw_scopes.split() if isinstance(raw_scopes, str) else raw_scopes if isinstance(raw_scopes, list) else [])
        return SCOPES[0] in granted_scopes
    except Exception:
        return False


def save_download_cookies(content: bytes) -> None:
    encrypted = _cipher().encrypt(content).decode()
    with SessionLocal() as db:
        row = db.get(AppSetting, DOWNLOAD_COOKIES_SETTING)
        if row:
            row.value = encrypted
        else:
            db.add(AppSetting(key=DOWNLOAD_COOKIES_SETTING, value=encrypted))
        db.commit()


def download_cookies() -> bytes | None:
    with SessionLocal() as db:
        row = db.get(AppSetting, DOWNLOAD_COOKIES_SETTING)
        encrypted = row.value if row else None
    return _cipher().decrypt(encrypted.encode()) if encrypted else None


def upload_video(session_id: str) -> None:
    redis = redis_connection()
    cancel_key = f"karting:cancel-upload:{session_id}"
    with SessionLocal() as db:
        session = db.get(KartingSession, session_id)
        if not session or not session.output_path:
            raise RuntimeError("Aucune vidéo rendue pour cette session")
        source = settings.output_root / session.output_path
        title = session.youtube_title or session.title
        description = session.youtube_description or ""
        privacy = session.youtube_privacy or "unlisted"
        session.youtube_status = "uploading"
        session.youtube_error = None
        db.commit()

    if not source.is_file():
        raise RuntimeError("Le fichier vidéo rendu est introuvable")

    service = build("youtube", "v3", credentials=get_credentials(), cache_discovery=False)
    request = service.videos().insert(
        part="snippet,status",
        body={
            "snippet": {"title": title, "description": description, "categoryId": "17"},
            "status": {"privacyStatus": privacy, "selfDeclaredMadeForKids": False},
        },
        media_body=MediaFileUpload(str(source), chunksize=8 * 1024 * 1024, resumable=True),
    )
    response = None
    while response is None:
        if redis.exists(cancel_key):
            raise RuntimeError("Téléversement annulé")
        status_value, response = request.next_chunk()
        if status_value:
            with SessionLocal() as db:
                session = db.get(KartingSession, session_id)
                if session:
                    session.youtube_progress = int(status_value.progress() * 100)
                    db.commit()
    with SessionLocal() as db:
        session = db.get(KartingSession, session_id)
        if session:
            session.youtube_status = "uploaded"
            session.youtube_video_id = response["id"]
            session.youtube_progress = 100
            session.youtube_error = None
            db.commit()
    redis.delete(cancel_key)


def _add_to_karting_playlist(service, video_id: str) -> None:
    """Create or reuse the shared playlist, then add a video once."""
    playlist_id = None
    playlists = service.playlists()
    page_token = None
    while True:
        result = playlists.list(part="snippet", mine=True, maxResults=50, pageToken=page_token).execute()
        playlist_id = next((item["id"] for item in result.get("items", []) if item.get("snippet", {}).get("title") == "Karting"), None)
        if playlist_id or not result.get("nextPageToken"):
            break
        page_token = result["nextPageToken"]
    if not playlist_id:
        playlist = playlists.insert(part="snippet,status", body={
            "snippet": {"title": "Karting", "description": "Vidéos karting"},
            "status": {"privacyStatus": "private"},
        }).execute()
        playlist_id = playlist["id"]
    page_token = None
    while True:
        result = service.playlistItems().list(part="snippet", playlistId=playlist_id, maxResults=50, pageToken=page_token).execute()
        if any(item.get("snippet", {}).get("resourceId", {}).get("videoId") == video_id for item in result.get("items", [])):
            return
        page_token = result.get("nextPageToken")
        if not page_token:
            service.playlistItems().insert(part="snippet", body={
                "snippet": {"playlistId": playlist_id, "resourceId": {"kind": "youtube#video", "videoId": video_id}},
            }).execute()
            return


def upload_media_video(source: Path, title: str, description: str, privacy: str, progress, on_uploaded, existing_video_id: str | None = None) -> str:
    """Upload a source MP4 and organize it in the shared Karting playlist."""
    service = build("youtube", "v3", credentials=get_credentials(), cache_discovery=False)
    video_id = existing_video_id
    if not video_id:
        if not source.is_file() or source.suffix.lower() != ".mp4":
            raise RuntimeError("Le fichier MP4 source est introuvable")
        request = service.videos().insert(
            part="snippet,status",
            body={
                "snippet": {"title": title, "description": description, "categoryId": "17"},
                "status": {"privacyStatus": privacy, "selfDeclaredMadeForKids": False},
            },
            media_body=MediaFileUpload(str(source), chunksize=8 * 1024 * 1024, resumable=True),
        )
        response = None
        while response is None:
            status_value, response = request.next_chunk()
            if status_value:
                progress(int(status_value.progress() * 95))
        video_id = response["id"]
        on_uploaded(video_id)
    _add_to_karting_playlist(service, video_id)
    return video_id


def delete_video(video_id: str) -> None:
    service = build("youtube", "v3", credentials=get_credentials(), cache_discovery=False)
    service.videos().delete(id=video_id).execute()
