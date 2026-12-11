from __future__ import annotations

import json
import importlib.util
import logging
import mimetypes
import os
import secrets
import shutil
import tempfile
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from googleapiclient.errors import HttpError
from redis.exceptions import RedisError
from rq.job import Job
from sqlalchemy import inspect, select
from sqlalchemy.orm import Session

from .config import settings
from .database import Base, SessionLocal, engine, get_db
from .media import VIDEO_SUFFIXES, mychron_metadata, relative_path, resolve_media_path, serialize_session
from .models import GlobalOverlayLayout, KartingSession, MediaYoutubeUpload
from .queueing import redis_connection, render_queue, youtube_queue
from .schemas import GlobalOverlayLayoutUpdate, LoginRequest, MediaVideoDeleteRequest, MediaYouTubeUploadRequest, RenderRequest, SessionDetailsUpdate, SourceUpdate, VideoOverlayUpdate, YouTubeUploadRequest
from .security import AuthUser, issue_token, verify_password
from .youtube import delete_video as delete_youtube_video, finish_authorization, is_connected, save_download_cookies, start_authorization
from .timeutils import format_gpx_datetime, parse_gpx_datetime

app = FastAPI(title="Dashboard Karting", version="0.1.0")
logger = logging.getLogger(__name__)
Base.metadata.create_all(bind=engine)
# `create_all` does not add columns to an existing SQLite/Postgres table.
with engine.begin() as connection:
    columns = {column["name"] for column in inspect(connection).get_columns("karting_sessions")}
    for column, sql_type in (
        ("run_at", "VARCHAR(40)"),
        ("track", "VARCHAR(255)"),
        ("youtube_source_url", "VARCHAR(512)"),
        ("main_video_source", "VARCHAR(16)"),
        ("layout_id", "VARCHAR(255) NOT NULL DEFAULT 'layout_karting_1080.xml'"),
        ("overlay_layout_json", "TEXT"),
        ("gpx_offset_seconds", "FLOAT NOT NULL DEFAULT 0"),
        ("publish_after_render", "BOOLEAN NOT NULL DEFAULT 0"),
    ):
        if column not in columns:
            connection.exec_driver_sql(f"ALTER TABLE karting_sessions ADD COLUMN {column} {sql_type}")
settings.output_root.mkdir(parents=True, exist_ok=True)
settings.import_root.mkdir(parents=True, exist_ok=True)


def get_app_version():
    version = os.getenv("KARTING_DEPLOY_VERSION", "0.1.0").strip() or "0.1.0"
    parts = version.split(".")
    build_date = ".".join(parts[:3]) if len(parts) >= 4 else "local"
    build_number = int(parts[-1]) if parts and parts[-1].isdigit() else 0
    return {
        "version": version,
        "build_date": build_date,
        "build_number": build_number,
        "release_notes_url": os.getenv("KARTING_RELEASE_NOTES_URL") or None,
    }


def get_session(db: Session, session_id: str) -> KartingSession:
    session = db.get(KartingSession, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session introuvable")
    return session


def _validate_relpath(value: str, suffixes: set[str]) -> str:
    try:
        path = resolve_media_path(value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not path or path.suffix.lower() not in suffixes:
        raise HTTPException(status_code=400, detail="Type de fichier non pris en charge")
    if value.startswith("imports/"):
        return f"imports/{path.relative_to(settings.import_root.resolve()).as_posix()}"
    return relative_path(path)


@app.get("/health")
def health():
    return {"status": "ok", "service": "dashboard-karting"}


@app.get("/api/version")
def version_info():
    return get_app_version()


@app.post("/api/auth/login")
def login(payload: LoginRequest, request: Request, response: Response):
    if not secrets.compare_digest(payload.email.lower(), settings.admin_email.lower()) or not verify_password(
        payload.password
    ):
        raise HTTPException(status_code=401, detail="Identifiants invalides")
    token = issue_token(payload.email)
    response.set_cookie(
        "karting_token",
        token,
        httponly=True,
        secure=request.url.scheme == "https",
        samesite="lax",
        max_age=12 * 60 * 60,
    )
    return {"email": payload.email}


@app.post("/api/auth/logout")
def logout(response: Response, _user: str = AuthUser):
    response.delete_cookie("karting_token", httponly=True, samesite="lax")
    return {"ok": True}


@app.get("/api/auth/me")
def who_am_i(user: str = AuthUser):
    return {"email": user}


@app.post("/api/import/csv")
async def import_csv(file: UploadFile = File(...), _user: str = AuthUser, db: Session = Depends(get_db)):
    filename = Path(file.filename or "").name
    if not filename or Path(filename).suffix.lower() != ".csv":
        raise HTTPException(status_code=400, detail="Sélectionnez un fichier CSV MyChron")
    content = await file.read(50 * 1024 * 1024 + 1)
    if not content:
        raise HTTPException(status_code=400, detail="Le fichier CSV est vide")
    if len(content) > 50 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Le fichier CSV dépasse 50 Mo")

    session_id = str(uuid4())
    stored_path = settings.import_root / f"{session_id}.csv"
    stored_path.write_bytes(content)
    title = Path(filename).stem.strip() or "Run MyChron"
    run_at, track, _ = mychron_metadata(f"imports/{session_id}.csv")
    session = KartingSession(
        id=session_id,
        title=title[:255],
        folder="",
        run_at=run_at or datetime.now(timezone.utc).isoformat(),
        track=track,
        csv_path=f"imports/{session_id}.csv",
    )
    db.add(session)
    db.commit()
    return serialize_session(session)


@app.patch("/api/sessions/{session_id}/details")
def update_session_details(session_id: str, payload: SessionDetailsUpdate, _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    run_at = payload.run_at
    track = payload.track
    if run_at is not None and (not isinstance(run_at, str) or len(run_at) > 40):
        raise HTTPException(status_code=422, detail="Date et heure invalides")
    if track is not None and (not isinstance(track, str) or len(track) > 255):
        raise HTTPException(status_code=422, detail="Nom du circuit trop long")
    session.run_at = run_at or None
    session.track = track.strip() or None if isinstance(track, str) else None
    session.updated_at = datetime.now(timezone.utc)
    db.commit()
    return serialize_session(session)


@app.get("/api/sessions")
def list_sessions(_user: str = AuthUser, db: Session = Depends(get_db)):
    rows = db.scalars(select(KartingSession).order_by(KartingSession.created_at.desc())).all()
    return [serialize_session(row) for row in rows]


@app.get("/api/media/videos")
def list_media_videos(_user: str = AuthUser, db: Session = Depends(get_db)):
    root = settings.media_root.resolve()
    uploads = db.scalars(select(MediaYoutubeUpload).order_by(MediaYoutubeUpload.created_at.desc())).all()
    referenced_video_paths = set(db.scalars(select(KartingSession.video_path).where(KartingSession.video_path.is_not(None))))
    latest_upload = {}
    for upload in uploads:
        latest_upload.setdefault(upload.source_path, upload)
    videos = []
    local_paths = set()
    if root.is_dir():
        for current, dirs, files in os.walk(root, followlinks=False):
            dirs[:] = [name for name in dirs if not name.startswith(".")]
            current_dir = Path(current)
            for name in sorted(files, key=str.casefold):
                path = current_dir / name
                if name.startswith(".") or path.is_symlink() or path.suffix.lower() != ".mp4":
                    continue
                relative = path.relative_to(root).as_posix()
                local_paths.add(relative)
                stat = path.stat()
                upload = latest_upload.get(relative)
                videos.append({
                    "path": relative,
                    "name": relative,
                    "size": stat.st_size,
                    "modified_at": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat(),
                    "local_exists": True,
                    "in_use": relative in referenced_video_paths,
                    "upload": {
                        "id": upload.id,
                        "status": upload.status,
                        "progress": upload.progress,
                        "video_id": upload.youtube_video_id,
                        "error": upload.error,
                    } if upload else None,
                })
    for upload in latest_upload.values():
        if upload.source_path in local_paths or upload.status not in {"uploaded", "failed"} or not upload.youtube_video_id:
            continue
        created_at = upload.created_at
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=timezone.utc)
        videos.append({
            "path": upload.source_path,
            "name": upload.source_path,
            "size": None,
            "modified_at": created_at.isoformat(),
            "local_exists": False,
            "in_use": False,
            "upload": {
                "id": upload.id,
                "status": upload.status,
                "progress": upload.progress,
                "video_id": upload.youtube_video_id,
                "error": upload.error,
            },
        })
    return sorted(videos, key=lambda video: video["modified_at"], reverse=True)


@app.delete("/api/media/videos", status_code=204)
def delete_uploaded_media_video(payload: MediaVideoDeleteRequest, _user: str = AuthUser, db: Session = Depends(get_db)):
    root = settings.media_root.resolve()
    candidate = root / payload.path
    if candidate.is_symlink():
        raise HTTPException(status_code=400, detail="Les liens symboliques ne peuvent pas être supprimés ici")
    try:
        source = resolve_media_path(payload.path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not source or source.suffix.lower() != ".mp4":
        raise HTTPException(status_code=400, detail="Sélectionnez un fichier MP4 du serveur média")

    active_upload = db.scalars(select(MediaYoutubeUpload).where(
        MediaYoutubeUpload.source_path == payload.path,
        MediaYoutubeUpload.status.in_(["queued", "uploading"]),
    )).first()
    if active_upload:
        raise HTTPException(status_code=409, detail="Attendez la fin de l’envoi YouTube avant de supprimer cette vidéo")

    completed_upload = db.scalars(select(MediaYoutubeUpload).where(
        MediaYoutubeUpload.source_path == payload.path,
        MediaYoutubeUpload.status == "uploaded",
        MediaYoutubeUpload.youtube_video_id.is_not(None),
    ).order_by(MediaYoutubeUpload.created_at.desc())).first()
    if not completed_upload:
        raise HTTPException(status_code=409, detail="Cette vidéo doit être publiée sur YouTube avant sa suppression")

    session = db.scalars(select(KartingSession).where(KartingSession.video_path == payload.path).limit(1)).first()
    if session:
        raise HTTPException(status_code=409, detail="Cette vidéo est utilisée par une session. Remplacez sa source avant de la supprimer")

    try:
        source.unlink()
    except OSError as exc:
        logger.exception("Could not delete uploaded media file %s", payload.path)
        raise HTTPException(status_code=500, detail="Impossible de supprimer le fichier local") from exc
    return Response(status_code=204)


@app.delete("/api/media/youtube-uploads/{upload_id}", status_code=204)
def delete_media_youtube_upload(upload_id: str, _user: str = AuthUser, db: Session = Depends(get_db)):
    upload = db.get(MediaYoutubeUpload, upload_id)
    if not upload or upload.status not in {"uploaded", "failed"} or not upload.youtube_video_id:
        raise HTTPException(status_code=409, detail="Cette vidéo n’est pas publiée sur YouTube")
    if not is_connected():
        raise HTTPException(status_code=409, detail="Connectez le compte YouTube avant de supprimer cette vidéo")
    try:
        delete_youtube_video(upload.youtube_video_id)
    except HttpError as exc:
        if exc.resp.status == 404:
            logger.info("YouTube video %s was already deleted", upload.youtube_video_id)
        else:
            logger.exception("Could not delete YouTube video %s", upload.youtube_video_id)
            if exc.resp.status == 403:
                raise HTTPException(status_code=403, detail="YouTube a refusé la suppression de cette vidéo") from exc
            raise HTTPException(status_code=502, detail="Impossible de supprimer la vidéo sur YouTube") from exc
    except Exception as exc:
        logger.exception("Could not delete YouTube video %s", upload.youtube_video_id)
        raise HTTPException(status_code=502, detail="Impossible de contacter YouTube pour supprimer la vidéo") from exc
    upload.status = "deleted"
    upload.youtube_video_id = None
    upload.progress = 0
    upload.error = None
    db.commit()
    return Response(status_code=204)


@app.post("/api/media/youtube-uploads")
def queue_media_youtube_upload(payload: MediaYouTubeUploadRequest, _user: str = AuthUser, db: Session = Depends(get_db)):
    try:
        source = resolve_media_path(payload.path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not source or source.suffix.lower() != ".mp4":
        raise HTTPException(status_code=400, detail="Sélectionnez un fichier MP4 du serveur média")
    if not is_connected():
        raise HTTPException(status_code=409, detail="Connectez le compte YouTube avant l’envoi")
    active = db.scalars(select(MediaYoutubeUpload).where(
        MediaYoutubeUpload.source_path == payload.path,
        MediaYoutubeUpload.status.in_(["queued", "uploading"]),
    )).first()
    if active:
        raise HTTPException(status_code=409, detail="L’envoi de cette vidéo est déjà en cours")
    upload = db.scalars(select(MediaYoutubeUpload).where(
        MediaYoutubeUpload.source_path == payload.path,
        MediaYoutubeUpload.status == "failed",
        MediaYoutubeUpload.youtube_video_id.is_not(None),
    ).order_by(MediaYoutubeUpload.created_at.desc())).first()
    if upload:
        upload.title = payload.title
        upload.description = payload.description
        upload.privacy = payload.privacy
        upload.status = "queued"
        upload.progress = 95
        upload.error = None
    else:
        upload = MediaYoutubeUpload(
            id=str(uuid4()), source_path=payload.path, title=payload.title,
            description=payload.description, privacy=payload.privacy,
        )
        db.add(upload)
    db.commit()
    try:
        youtube_queue().enqueue("app.tasks.upload_media_video_to_youtube", upload.id, job_id=f"karting-media-youtube-{upload.id}", result_ttl=86400)
    except RedisError as exc:
        upload.status = "failed"
        upload.error = "Redis indisponible"
        db.commit()
        raise HTTPException(status_code=503, detail="File d’envoi YouTube indisponible") from exc
    return {"id": upload.id, "status": upload.status}


@app.get("/api/sessions/{session_id}")
def session_detail(session_id: str, _user: str = AuthUser, db: Session = Depends(get_db)):
    return serialize_session(get_session(db, session_id))


@app.delete("/api/sessions/{session_id}", status_code=204)
def delete_session(session_id: str, _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    if session.render_status in {"queued", "processing"} or session.youtube_status in {"queued", "uploading"}:
        raise HTTPException(status_code=409, detail="Annule le rendu ou l’envoi YouTube avant de supprimer ce run")

    output_dir = (settings.output_root / session.id).resolve()
    output_root = settings.output_root.resolve()
    if output_root not in output_dir.parents:
        raise HTTPException(status_code=400, detail="Dossier de rendu invalide")
    imported_csv = None
    if session.csv_path == f"imports/{session.id}.csv":
        imported_csv = (settings.import_root / f"{session.id}.csv").resolve()
        if settings.import_root.resolve() not in imported_csv.parents:
            raise HTTPException(status_code=400, detail="Fichier CSV importé invalide")

    db.delete(session)
    db.commit()
    shutil.rmtree(output_dir, ignore_errors=True)
    if imported_csv:
        imported_csv.unlink(missing_ok=True)
    return Response(status_code=204)


@app.get("/api/sessions/{session_id}/candidates")
def source_candidates(session_id: str, _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    folder = (settings.media_root / session.folder).resolve()
    root = settings.media_root.resolve()
    if folder != root and root not in folder.parents:
        raise HTTPException(status_code=400, detail="Dossier session invalide")
    result: dict[str, list[dict[str, str]]] = {"videos": [], "osvs": [], "csvs": []}
    search_root = root if not session.folder else folder
    if search_root.is_dir():
        for current, dirs, files in os.walk(search_root, followlinks=False):
            dirs[:] = [name for name in dirs if not name.startswith(".")]
            current_dir = Path(current)
            for filename in sorted(files):
                path = current_dir / filename
                if filename.startswith(".") or path.is_symlink():
                    continue
                suffix = path.suffix.lower()
                kind = "videos" if suffix in VIDEO_SUFFIXES else "osvs" if suffix == ".osv" else "csvs" if suffix == ".csv" else None
                if kind:
                    display_name = path.relative_to(search_root).as_posix()
                    result[kind].append({"path": relative_path(path), "name": display_name})
    if session.csv_path and session.csv_path.startswith("imports/"):
        imported_csv = resolve_media_path(session.csv_path)
        if imported_csv:
            result["csvs"].insert(0, {"path": session.csv_path, "name": imported_csv.name})
    return result


@app.patch("/api/sessions/{session_id}/sources")
def update_sources(session_id: str, payload: SourceUpdate, _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    session.video_path = _validate_relpath(payload.video_path, VIDEO_SUFFIXES) if payload.video_path else None
    session.osv_paths = json.dumps([_validate_relpath(path, {".osv"}) for path in payload.osv_paths])
    session.csv_path = _validate_relpath(payload.csv_path, {".csv"}) if payload.csv_path else None
    session.updated_at = datetime.now(timezone.utc)
    db.commit()
    return serialize_session(session)


@app.patch("/api/sessions/{session_id}/video-overlay")
def update_video_overlay(
    session_id: str,
    payload: VideoOverlayUpdate,
    _user: str = AuthUser,
    db: Session = Depends(get_db),
):
    session = get_session(db, session_id)
    if payload.youtube_source_url:
        from .youtube import youtube_video_id

        if not youtube_video_id(payload.youtube_source_url):
            raise HTTPException(status_code=400, detail="Saisissez une URL de vidéo YouTube valide")
    session.youtube_source_url = payload.youtube_source_url or None
    if "main_video_source" in payload.model_fields_set:
        session.main_video_source = payload.main_video_source
    if payload.layout_id is not None:
        if Path(payload.layout_id).name != payload.layout_id or not payload.layout_id.endswith(".xml"):
            raise HTTPException(status_code=400, detail="Layout invalide")
        if not (Path(__file__).parent / "layouts" / payload.layout_id).is_file():
            raise HTTPException(status_code=400, detail="Layout introuvable")
        session.layout_id = payload.layout_id
    from .overlay_layout import validate_overlay_layout

    if payload.overlay_layout is not None:
        try:
            session.overlay_layout_json = json.dumps(validate_overlay_layout(payload.overlay_layout)) if payload.overlay_layout else None
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    session.gpx_offset_seconds = payload.gpx_offset_seconds
    session.updated_at = datetime.now(timezone.utc)
    db.commit()
    return serialize_session(session)


@app.get("/api/overlay/layout/default")
def get_global_overlay_layout(_user: str = AuthUser, db: Session = Depends(get_db)):
    saved = db.get(GlobalOverlayLayout, "default")
    return {
        "layout_id": saved.layout_id if saved else "layout_karting_1080.xml",
        "overlay_layout": json.loads(saved.overlay_layout_json) if saved else [],
        "main_video_source": saved.main_video_source if saved else "auto",
    }


@app.put("/api/overlay/layout/default")
def save_global_overlay_layout(payload: GlobalOverlayLayoutUpdate, _user: str = AuthUser, db: Session = Depends(get_db)):
    if Path(payload.layout_id).name != payload.layout_id or not payload.layout_id.endswith(".xml"):
        raise HTTPException(status_code=400, detail="Layout invalide")
    if not (Path(__file__).parent / "layouts" / payload.layout_id).is_file():
        raise HTTPException(status_code=400, detail="Layout introuvable")
    from .overlay_layout import validate_overlay_layout

    try:
        overlay_layout = validate_overlay_layout(payload.overlay_layout)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    saved = db.get(GlobalOverlayLayout, "default")
    if saved is None:
        saved = GlobalOverlayLayout(id="default")
        db.add(saved)
    saved.layout_id = payload.layout_id
    saved.overlay_layout_json = json.dumps(overlay_layout)
    saved.main_video_source = payload.main_video_source
    saved.updated_at = datetime.now(timezone.utc)
    db.commit()
    return get_global_overlay_layout(_user, db)


@app.get("/api/overlay/layouts")
def overlay_layouts(_user: str = AuthUser):
    layouts = sorted((Path(__file__).parent / "layouts").glob("layout_*.xml"))
    return {"layouts": [{"id": path.name, "name": path.stem.replace("layout_", "").replace("_", " ").title()} for path in layouts]}


@app.get("/api/sessions/{session_id}/telemetry")
def session_telemetry(session_id: str, _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    csv_file = resolve_media_path(session.csv_path)
    if not csv_file:
        raise HTTPException(status_code=409, detail="Associez un CSV MyChron")
    osv_paths = json.loads(session.osv_paths or "[]")
    osv_file = resolve_media_path(osv_paths[0] if osv_paths else None)
    if not osv_file:
        raise HTTPException(status_code=409, detail="Associez un fichier OSV pour charger la télémétrie")
    converter_path = settings.overlay_root / "mychron_to_gpx.py"
    if not converter_path.is_file():
        raise HTTPException(status_code=503, detail="Convertisseur MyChron indisponible")
    spec = importlib.util.spec_from_file_location("karting_preview_converter", converter_path)
    if spec is None or spec.loader is None:
        raise HTTPException(status_code=503, detail="Convertisseur MyChron indisponible")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with tempfile.TemporaryDirectory(prefix="karting-preview-") as temp_dir:
        gpx_path = Path(temp_dir) / "preview.gpx"
        try:
            _, count = module.mychron_to_gpx(
                str(csv_file),
                str(gpx_path),
                osv_file=str(osv_file),
            )
        except Exception as exc:
            raise HTTPException(status_code=422, detail=f"Lecture télémétrie impossible: {exc}") from exc
        if not count or not gpx_path.is_file():
            raise HTTPException(status_code=422, detail="Le CSV MyChron ne contient aucun point")
        root = ET.parse(gpx_path).getroot()
        points = []
        start_time = None
        for point in root.iter():
            if not point.tag.endswith("trkpt"):
                continue
            data = {child.tag.rsplit("}", 1)[-1]: child.text for child in list(point)}
            timestamp = data.get("time")
            if timestamp:
                try:
                    timestamp = format_gpx_datetime(parse_gpx_datetime(timestamp))
                except ValueError:
                    timestamp = None
            if timestamp and start_time is None:
                start_time = timestamp
            values = {}
            extensions = next((child for child in list(point) if child.tag.endswith("extensions")), None)
            if extensions is not None:
                for child in extensions.iter():
                    if child is extensions or child.text is None:
                        continue
                    key = child.tag.rsplit("}", 1)[-1].lower().replace("_", " ")
                    try:
                        values[key] = float(child.text)
                    except ValueError:
                        values[key] = child.text
            points.append({
                "timestamp": timestamp,
                "latitude": float(point.attrib["lat"]) if point.attrib.get("lat") else None,
                "longitude": float(point.attrib["lon"]) if point.attrib.get("lon") else None,
                "elevation": float(data["ele"]) if data.get("ele") else None,
                "values": values,
            })
        return {"start_time": start_time, "points": points, "gpx_offset_seconds": session.gpx_offset_seconds}


@app.post("/api/sessions/{session_id}/render")
def queue_render(session_id: str, payload: RenderRequest = RenderRequest(), _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    global_layout = db.get(GlobalOverlayLayout, "default")
    main_video_source = session.main_video_source or (global_layout.main_video_source if global_layout else "auto")
    has_video = session.video_path if main_video_source == "session" else session.youtube_source_url if main_video_source == "youtube" else session.video_path or session.youtube_source_url
    if not (has_video and session.csv_path and json.loads(session.osv_paths or "[]")):
        raise HTTPException(status_code=400, detail="Associez une vidéo YouTube ou locale, un CSV MyChron et un OSV")
    if session.render_status in {"queued", "processing"}:
        raise HTTPException(status_code=409, detail="Un rendu est déjà en cours")
    if payload.publish_to_youtube and not is_connected():
        raise HTTPException(status_code=409, detail="Connectez le compte YouTube avant l’export publication")
    session.publish_after_render = payload.publish_to_youtube
    if payload.publish_to_youtube:
        session.youtube_title = (payload.title or session.title)[:100]
        session.youtube_description = payload.description
        session.youtube_privacy = payload.privacy
        session.youtube_status = "queued"
        session.youtube_progress = 0
        session.youtube_error = None
    job_id = f"karting-render-{session.id}-{uuid4().hex[:8]}"
    try:
        redis_connection().delete(f"karting:cancel-render:{session.id}")
    except RedisError as exc:
        raise HTTPException(status_code=503, detail="Redis indisponible") from exc
    session.render_job_id = job_id
    session.render_status = "queued"
    session.render_progress = 0
    session.render_message = "En attente de rendu"
    session.output_path = None
    db.commit()
    try:
        render_queue().enqueue("app.tasks.render_overlay", session.id, job_id=job_id, result_ttl=86400)
    except RedisError as exc:
        session.render_status = "failed"
        session.render_message = "Redis indisponible"
        if session.publish_after_render:
            session.publish_after_render = False
            session.youtube_status = "failed"
            session.youtube_error = "Redis indisponible"
        db.commit()
        raise HTTPException(status_code=503, detail="Redis indisponible") from exc
    db.commit()
    return serialize_session(session)


@app.delete("/api/sessions/{session_id}/render")
def cancel_render(session_id: str, _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    if session.render_status == "queued" and session.render_job_id:
        try:
            Job.fetch(session.render_job_id, connection=redis_connection()).cancel()
        except Exception:
            pass
        redis_connection().setex(f"karting:cancel-render:{session.id}", 60 * 60, "1")
        session.render_status = "cancelled"
        session.render_progress = 0
        session.render_message = "Rendu annulé"
        if session.publish_after_render:
            session.publish_after_render = False
            session.youtube_status = "cancelled"
    elif session.render_status == "processing":
        redis_connection().setex(f"karting:cancel-render:{session.id}", 60 * 60, "1")
        session.render_message = "Annulation demandée"
    db.commit()
    return serialize_session(session)


def _stream_file(path: Path, request: Request) -> Response:
    size = path.stat().st_size
    mime = mimetypes.guess_type(path.name)[0] or "video/mp4"
    range_header = request.headers.get("range")
    headers = {"Accept-Ranges": "bytes", "Content-Type": mime}
    if not range_header:
        return FileResponse(path, media_type=mime, headers=headers)
    if not range_header.startswith("bytes=") or "," in range_header:
        return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
    try:
        left, right = range_header.removeprefix("bytes=").split("-", 1)
        if left:
            start = int(left)
            end = min(int(right), size - 1) if right else size - 1
        else:
            length = int(right)
            start = max(0, size - length)
            end = size - 1
        if start < 0 or end < start or start >= size:
            raise ValueError
    except ValueError:
        return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})

    def chunks():
        remaining = end - start + 1
        with path.open("rb") as file:
            file.seek(start)
            while remaining:
                chunk = file.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    headers.update({"Content-Range": f"bytes {start}-{end}/{size}", "Content-Length": str(end - start + 1)})
    return StreamingResponse(chunks(), status_code=206, headers=headers)


@app.get("/api/sessions/{session_id}/video")
def stream_video(session_id: str, request: Request, _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    try:
        path = resolve_media_path(session.video_path)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if not path:
        raise HTTPException(status_code=404, detail="Aucune vidéo associée")
    return _stream_file(path, request)


@app.get("/api/sessions/{session_id}/output")
def download_output(session_id: str, request: Request, _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    if not session.output_path:
        raise HTTPException(status_code=404, detail="Aucun rendu disponible")
    path = (settings.output_root / session.output_path).resolve()
    if settings.output_root.resolve() not in path.parents or not path.is_file():
        raise HTTPException(status_code=404, detail="Fichier rendu introuvable")
    return _stream_file(path, request)


@app.get("/api/youtube/status")
def youtube_status(_user: str = AuthUser):
    return {"connected": is_connected(), "channel": "Compte YouTube autorisé" if is_connected() else None}


@app.get("/api/youtube/authorize")
def youtube_authorize(_user: str = AuthUser):
    return {"url": start_authorization()}


@app.post("/api/youtube/download-cookies")
async def upload_youtube_download_cookies(file: UploadFile = File(...), _user: str = AuthUser):
    content = await file.read(2 * 1024 * 1024 + 1)
    if len(content) > 2 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Le fichier de cookies dépasse 2 Mo")
    if not content or b"# Netscape HTTP Cookie File" not in content[:4096]:
        raise HTTPException(status_code=400, detail="Sélectionnez un export de cookies YouTube au format Netscape")
    save_download_cookies(content)
    return {"saved": True}


@app.get("/api/youtube/callback")
def youtube_callback(request: Request, state: str = Query(...), error: str | None = None):
    if error:
        return RedirectResponse(f"{settings.frontend_origin}/?youtube=error")
    try:
        finish_authorization(str(request.url), state)
    except Exception:
        # The callback URL contains a one-time authorization code, so log only
        # the exception and traceback, never the request URL or query string.
        logger.exception("YouTube OAuth callback failed")
        return RedirectResponse(f"{settings.frontend_origin}/?youtube=error")
    return RedirectResponse(f"{settings.frontend_origin}/?youtube=connected")


@app.post("/api/sessions/{session_id}/youtube")
def queue_youtube_upload(
    session_id: str,
    payload: YouTubeUploadRequest,
    _user: str = AuthUser,
    db: Session = Depends(get_db),
):
    session = get_session(db, session_id)
    if not session.output_path:
        raise HTTPException(status_code=400, detail="Générez d’abord la vidéo avec incrustation")
    if not is_connected():
        raise HTTPException(status_code=409, detail="Connectez le compte YouTube d’abord")
    if session.youtube_status == "uploading":
        raise HTTPException(status_code=409, detail="Un téléversement est déjà en cours")
    session.youtube_title = payload.title
    session.youtube_description = payload.description
    session.youtube_privacy = payload.privacy
    session.youtube_status = "queued"
    session.youtube_progress = 0
    session.youtube_error = None
    job_id = f"karting-youtube-{session.id}-{uuid4().hex[:8]}"
    session.youtube_job_id = job_id
    try:
        redis_connection().delete(f"karting:cancel-upload:{session.id}")
    except RedisError as exc:
        raise HTTPException(status_code=503, detail="Redis indisponible") from exc
    db.commit()
    try:
        youtube_queue().enqueue("app.tasks.upload_to_youtube", session.id, job_id=job_id, result_ttl=86400)
    except RedisError as exc:
        session.youtube_status = "failed"
        session.youtube_error = "Redis indisponible"
        db.commit()
        raise HTTPException(status_code=503, detail="Redis indisponible") from exc
    db.commit()
    return serialize_session(session)


@app.delete("/api/sessions/{session_id}/youtube")
def cancel_youtube_upload(session_id: str, _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    if session.publish_after_render and session.render_status in {"queued", "processing"}:
        if session.render_status == "queued" and session.render_job_id:
            try:
                Job.fetch(session.render_job_id, connection=redis_connection()).cancel()
            except Exception:
                pass
        redis_connection().setex(f"karting:cancel-render:{session.id}", 60 * 60, "1")
        session.publish_after_render = False
        session.youtube_status = "cancelled"
        session.youtube_error = None
        if session.render_status == "queued":
            session.render_status = "cancelled"
            session.render_progress = 0
            session.render_message = "Export annulé"
    elif session.youtube_status == "queued" and session.youtube_job_id:
        try:
            Job.fetch(session.youtube_job_id, connection=redis_connection()).cancel()
        except Exception:
            pass
        redis_connection().setex(f"karting:cancel-upload:{session.id}", 60 * 60, "1")
        session.youtube_status = "cancelled"
    elif session.youtube_status == "uploading":
        redis_connection().setex(f"karting:cancel-upload:{session.id}", 60 * 60, "1")
        session.youtube_error = "Annulation demandée"
    db.commit()
    return serialize_session(session)


static_dir = Path(__file__).parent / "static"
if static_dir.is_dir():
    app.mount("/assets", StaticFiles(directory=static_dir / "assets"), name="assets")
    @app.get("/{full_path:path}")
    def frontend(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        index_file = static_dir / "index.html"
        if index_file.is_file():
            return FileResponse(index_file)
        raise HTTPException(status_code=404, detail="Frontend not built")
