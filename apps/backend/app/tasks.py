from __future__ import annotations

import importlib.util
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from datetime import timedelta
from pathlib import Path

from rq import get_current_job

from .config import settings
from .database import SessionLocal
from .media import resolve_media_path
from .models import GlobalOverlayLayout, KartingSession, MediaYoutubeUpload
from .overlay_layout import overlay_layout_xml
from .queueing import redis_connection, youtube_queue
from .youtube import upload_media_video, upload_video
from .youtube import download_cookies, youtube_video_id
from .timeutils import format_gpx_datetime, parse_gpx_datetime


def _apply_gpx_offset(path: Path, offset_seconds: float) -> None:
    if not offset_seconds:
        return
    tree = ET.parse(path)
    for element in tree.iter():
        if element.tag.endswith("time") and element.text:
            try:
                value = parse_gpx_datetime(element.text)
                element.text = format_gpx_datetime(value + timedelta(seconds=offset_seconds))
            except ValueError:
                continue
    tree.write(path, encoding="utf-8", xml_declaration=True)


def _set_render(session_id: str, status: str, progress: int, message: str | None = None, output: str | None = None):
    with SessionLocal() as db:
        session = db.get(KartingSession, session_id)
        if session:
            session.render_status = status
            session.render_progress = progress
            session.render_message = message
            if output is not None:
                session.output_path = output
            db.commit()


def render_overlay(session_id: str) -> str:
    cancel_key = f"karting:cancel-render:{session_id}"
    try:
        return _render_overlay(session_id)
    except InterruptedError as exc:
        _set_render(session_id, "cancelled", 0, str(exc))
        with SessionLocal() as db:
            session = db.get(KartingSession, session_id)
            if session and session.publish_after_render:
                session.publish_after_render = False
                session.youtube_status = "cancelled"
                session.youtube_error = None
                db.commit()
        raise
    except Exception as exc:
        _set_render(session_id, "failed", 0, str(exc)[:500])
        with SessionLocal() as db:
            session = db.get(KartingSession, session_id)
            if session and session.publish_after_render:
                session.publish_after_render = False
                session.youtube_status = "failed"
                session.youtube_error = f"Échec de l’export avant publication : {str(exc)}"[:1000]
                db.commit()
        raise
    finally:
        redis_connection().delete(cancel_key)
        for source_file in (settings.output_root / session_id).glob("youtube-source.*"):
            source_file.unlink(missing_ok=True)
        (settings.output_root / session_id / f"layout-{session_id}.xml").unlink(missing_ok=True)


def _render_overlay(session_id: str) -> str:
    job = get_current_job()
    job_id = job.id if job else ""
    redis = redis_connection()
    cancel_key = f"karting:cancel-render:{session_id}"
    output_dir = settings.output_root / session_id
    output_dir.mkdir(parents=True, exist_ok=True)
    temp_gpx = output_dir / "mychron-session.gpx"
    custom_layout_path: Path | None = None
    log_path = output_dir / "render.log"

    with SessionLocal() as db:
        session = db.get(KartingSession, session_id)
        if not session:
            raise RuntimeError("Session introuvable")
        global_layout = db.get(GlobalOverlayLayout, "default")
        main_video_source = session.main_video_source or (global_layout.main_video_source if global_layout else "auto")
        local_video = resolve_media_path(session.video_path) if session.video_path else None
        video = local_video if main_video_source in {"auto", "session"} else None
        youtube_source_url = session.youtube_source_url if main_video_source == "youtube" or (main_video_source == "auto" and not video) else None
        has_session_layout = bool(session.overlay_layout_json)
        layout_name = session.layout_id if has_session_layout else (global_layout.layout_id if global_layout else session.layout_id)
        overlay_layout = json.loads(session.overlay_layout_json) if has_session_layout else (json.loads(global_layout.overlay_layout_json) if global_layout else [])
        gpx_offset_seconds = session.gpx_offset_seconds
        csv_file = resolve_media_path(session.csv_path)
        osv_paths = json.loads(session.osv_paths or "[]")
        osv_file = resolve_media_path(osv_paths[0] if osv_paths else None)
        session.render_status = "processing"
        session.render_progress = 5
        session.render_message = "Préparation des données MyChron"
        if job_id:
            session.render_message = f"Job {job_id} · Préparation des données MyChron"
        session.output_path = None
        db.commit()

    downloaded_video = None
    if youtube_source_url:
        video_id = youtube_video_id(youtube_source_url)
        if not video_id:
            raise RuntimeError("L’URL YouTube de la session n’est pas valide")
        download_pattern = output_dir / "youtube-source.%(ext)s"
        _set_render(session_id, "processing", 3, "Téléchargement de la vidéo YouTube")
        cookies = download_cookies()
        cookie_fd, cookie_path_value = tempfile.mkstemp(prefix="karting-youtube-cookies-", suffix=".txt")
        os.close(cookie_fd)
        cookie_path = Path(cookie_path_value)
        if cookies:
            cookie_path.write_bytes(cookies)
        command = ["yt-dlp", "--no-playlist", "--format", "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best", "--merge-output-format", "mp4", "--output", download_pattern]
        if cookies:
            command.extend(["--cookies", str(cookie_path)])
        command.append(f"https://www.youtube.com/watch?v={video_id}")
        download_log = output_dir / "youtube-download.log"
        try:
            with download_log.open("w", encoding="utf-8") as log:
                download_process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
                while download_process.poll() is None:
                    if redis.exists(cancel_key):
                        os.killpg(download_process.pid, signal.SIGTERM)
                        try:
                            download_process.wait(timeout=10)
                        except subprocess.TimeoutExpired:
                            os.killpg(download_process.pid, signal.SIGKILL)
                            download_process.wait()
                        raise InterruptedError("Rendu annulé pendant le téléchargement YouTube")
                    time.sleep(1)
            download_returncode = download_process.returncode
        finally:
            cookie_path.unlink(missing_ok=True)
        matches = sorted(output_dir.glob("youtube-source.*"))
        downloaded_video = next((path for path in matches if path.suffix.lower() == ".mp4"), None)
        if download_returncode != 0 or not downloaded_video:
            detail = download_log.read_text(encoding="utf-8", errors="replace")[-500:]
            raise RuntimeError(f"Impossible de télécharger la vidéo YouTube: {detail}")
        video = downloaded_video
    if not video or video.suffix.lower() not in {".mp4", ".mov", ".m4v"}:
        raise RuntimeError("Associez une vidéo YouTube ou un fichier MP4/MOV")
    if not csv_file or not osv_file:
        raise RuntimeError("Associez un CSV MyChron et au moins un fichier OSV")

    converter_path = settings.overlay_root / "mychron_to_gpx.py"
    layout_path = Path(__file__).parent / "layouts" / layout_name
    if overlay_layout:
        custom_layout_path = output_dir / f"layout-{session_id}.xml"
        custom_layout_path.write_bytes(overlay_layout_xml(overlay_layout))
        layout_path = custom_layout_path
    if not converter_path.is_file() or not layout_path.is_file():
        raise RuntimeError(f"Outil GoPro karting introuvable dans {settings.overlay_root}")
    spec = importlib.util.spec_from_file_location("karting_mychron_converter", converter_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Impossible de charger le convertisseur MyChron")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)

    try:
        _, point_count = module.mychron_to_gpx(str(csv_file), str(temp_gpx), osv_file=str(osv_file))
        if not temp_gpx.is_file() or not point_count:
            raise RuntimeError("Le CSV MyChron n’a pas produit de points GPX")
        _apply_gpx_offset(temp_gpx, gpx_offset_seconds)
        if redis.exists(cancel_key):
            raise InterruptedError("Rendu annulé")

        _set_render(session_id, "processing", 12, "Incrustation des données karting")
        output_file = output_dir / f"{video.stem}-karting.mp4"
        executable = shutil.which("gopro-dashboard.py") or "/opt/gopro-overlay/venv/bin/gopro-dashboard.py"
        command = [
            executable,
            "--use-gpx-only",
            "--overlay-size",
            "1920x1080",
            "--gpx",
            str(temp_gpx),
            "--layout",
            "xml",
            "--layout-xml",
            str(layout_path),
            str(video),
            str(output_file),
        ]
        with log_path.open("w", encoding="utf-8") as log:
            process = subprocess.Popen(
                command,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
                cwd=settings.overlay_root,
            )
            while process.poll() is None:
                if redis.exists(cancel_key):
                    os.killpg(process.pid, signal.SIGTERM)
                    try:
                        process.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait()
                    raise InterruptedError("Rendu annulé")
                time.sleep(1)
        if process.returncode != 0:
            tail = log_path.read_text(encoding="utf-8", errors="replace")[-1200:]
            raise RuntimeError(f"L’incrustation a échoué: {tail}")
        if not output_file.is_file() or output_file.stat().st_size == 0:
            raise RuntimeError("Le rendu n’a pas créé de fichier vidéo")
        relative_output = output_file.relative_to(settings.output_root).as_posix()
        _set_render(session_id, "completed", 100, "Vidéo prête pour YouTube", relative_output)
        with SessionLocal() as db:
            session = db.get(KartingSession, session_id)
            should_publish = bool(session and session.publish_after_render)
            if should_publish and session:
                session.publish_after_render = False
                session.youtube_status = "queued"
                session.youtube_progress = 0
                db.commit()
        if should_publish:
            try:
                upload_job_id = f"karting-youtube-{session_id}-{int(time.time())}"
                with SessionLocal() as db:
                    session = db.get(KartingSession, session_id)
                    if session:
                        session.youtube_job_id = upload_job_id
                        db.commit()
                youtube_queue().enqueue("app.tasks.upload_to_youtube", session_id, job_id=upload_job_id, result_ttl=86400)
            except Exception as exc:
                with SessionLocal() as db:
                    session = db.get(KartingSession, session_id)
                    if session:
                        session.youtube_status = "failed"
                        session.youtube_error = f"Impossible de mettre l’envoi YouTube en file: {exc}"[:1000]
                        session.publish_after_render = False
                        db.commit()
        if downloaded_video:
            downloaded_video.unlink(missing_ok=True)
        if custom_layout_path:
            custom_layout_path.unlink(missing_ok=True)
        return relative_output
    except Exception:
        if custom_layout_path:
            custom_layout_path.unlink(missing_ok=True)
        raise


def upload_to_youtube(session_id: str) -> str:
    try:
        upload_video(session_id)
        with SessionLocal() as db:
            session = db.get(KartingSession, session_id)
            return session.youtube_video_id if session else ""
    except Exception as exc:
        with SessionLocal() as db:
            session = db.get(KartingSession, session_id)
            if session:
                if str(exc) == "Téléversement annulé":
                    session.youtube_status = "cancelled"
                else:
                    session.youtube_status = "failed"
                session.youtube_error = None if session.youtube_status == "cancelled" else str(exc)[:1000]
                db.commit()
        redis_connection().delete(f"karting:cancel-upload:{session_id}")
        raise


def upload_media_video_to_youtube(upload_id: str) -> str:
    with SessionLocal() as db:
        upload = db.get(MediaYoutubeUpload, upload_id)
        if not upload:
            raise RuntimeError("Envoi média introuvable")
        upload.status = "uploading"
        upload.error = None
        db.commit()
        source_path = upload.source_path
        title = upload.title
        description = upload.description
        privacy = upload.privacy
        existing_video_id = upload.youtube_video_id
    try:
        source = resolve_media_path(source_path) if not existing_video_id else None
        if not existing_video_id and (not source or source.suffix.lower() != ".mp4"):
            raise RuntimeError("Le fichier MP4 source est introuvable")

        def update_progress(value: int) -> None:
            with SessionLocal() as db:
                row = db.get(MediaYoutubeUpload, upload_id)
                if row:
                    row.progress = value
                    db.commit()

        def save_uploaded_video(video_id: str) -> None:
            with SessionLocal() as db:
                row = db.get(MediaYoutubeUpload, upload_id)
                if row:
                    row.youtube_video_id = video_id
                    db.commit()

        video_id = upload_media_video(source, title, description, privacy, update_progress, save_uploaded_video, existing_video_id)
        with SessionLocal() as db:
            row = db.get(MediaYoutubeUpload, upload_id)
            if row:
                row.status = "uploaded"
                row.progress = 100
                row.youtube_video_id = video_id
                row.error = None
                db.commit()
        return video_id
    except Exception as exc:
        with SessionLocal() as db:
            row = db.get(MediaYoutubeUpload, upload_id)
            if row:
                row.status = "failed"
                row.error = str(exc)[:1000]
                db.commit()
        raise
