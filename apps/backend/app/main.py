from __future__ import annotations

import json
import mimetypes
import os
import secrets
import shutil
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from redis.exceptions import RedisError
from rq.job import Job
from sqlalchemy import inspect, select
from sqlalchemy.orm import Session

from .config import settings
from .database import Base, SessionLocal, engine, get_db
from .media import VIDEO_SUFFIXES, relative_path, resolve_media_path, scan_media, serialize_session
from .models import KartingSession
from .queueing import redis_connection, render_queue, youtube_queue
from .schemas import LoginRequest, SessionDetailsUpdate, SourceUpdate, YouTubeUploadRequest
from .security import AuthUser, issue_token, verify_password
from .youtube import finish_authorization, is_connected, start_authorization

app = FastAPI(title="Dashboard Karting", version="0.1.0")
Base.metadata.create_all(bind=engine)
# `create_all` does not add columns to an existing SQLite/Postgres table.
with engine.begin() as connection:
    columns = {column["name"] for column in inspect(connection).get_columns("karting_sessions")}
    for column, sql_type in (("run_at", "VARCHAR(40)"), ("track", "VARCHAR(255)")):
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


@app.post("/api/scan")
def scan(_user: str = AuthUser):
    try:
        return scan_media()
    except FileNotFoundError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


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
    session = KartingSession(
        id=session_id,
        title=title[:255],
        folder="",
        run_at=datetime.now(timezone.utc).isoformat(),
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


@app.post("/api/sessions/{session_id}/render")
def queue_render(session_id: str, _user: str = AuthUser, db: Session = Depends(get_db)):
    session = get_session(db, session_id)
    if not (session.video_path and session.csv_path and json.loads(session.osv_paths or "[]")):
        raise HTTPException(status_code=400, detail="Associez une vidéo, un CSV MyChron et un OSV")
    if session.render_status in {"queued", "processing"}:
        raise HTTPException(status_code=409, detail="Un rendu est déjà en cours")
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


@app.get("/api/youtube/callback")
def youtube_callback(request: Request, state: str = Query(...), error: str | None = None):
    if error:
        return RedirectResponse(f"{settings.frontend_origin}/?youtube=error")
    try:
        finish_authorization(str(request.url), state)
    except Exception:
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
    if session.youtube_status == "queued" and session.youtube_job_id:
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
