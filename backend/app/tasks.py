from __future__ import annotations

import importlib.util
import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

from rq import get_current_job

from .config import settings
from .database import SessionLocal
from .media import resolve_media_path
from .models import KartingSession
from .queueing import redis_connection
from .youtube import upload_video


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
        raise
    except Exception as exc:
        _set_render(session_id, "failed", 0, str(exc)[:500])
        raise
    finally:
        redis_connection().delete(cancel_key)


def _render_overlay(session_id: str) -> str:
    job = get_current_job()
    job_id = job.id if job else ""
    redis = redis_connection()
    cancel_key = f"karting:cancel-render:{session_id}"
    output_dir = settings.output_root / session_id
    output_dir.mkdir(parents=True, exist_ok=True)
    temp_gpx = output_dir / "mychron-session.gpx"
    log_path = output_dir / "render.log"

    with SessionLocal() as db:
        session = db.get(KartingSession, session_id)
        if not session:
            raise RuntimeError("Session introuvable")
        video = resolve_media_path(session.video_path)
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

    if not video or video.suffix.lower() not in {".mp4", ".mov", ".m4v"}:
        raise RuntimeError("Le rendu demande une vidéo MP4/MOV préparée à partir de la source 360")
    if not csv_file or not osv_file:
        raise RuntimeError("Associez un CSV MyChron et au moins un fichier OSV")

    converter_path = settings.overlay_root / "mychron_to_gpx.py"
    layout_path = settings.overlay_root / "layout_karting_1080.xml"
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
        return relative_output
    except Exception:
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
