from __future__ import annotations

import json
import os
from pathlib import Path
from .config import settings
from .models import KartingSession

VIDEO_SUFFIXES = {".mp4", ".mov", ".m4v"}
OSV_SUFFIX = ".osv"
CSV_SUFFIX = ".csv"


def relative_path(path: Path) -> str:
    return path.resolve().relative_to(settings.media_root.resolve()).as_posix()


def resolve_media_path(relative: str | None) -> Path | None:
    if not relative:
        return None
    if relative.startswith("imports/"):
        root = settings.import_root.resolve()
        relative = relative.removeprefix("imports/")
    else:
        root = settings.media_root.resolve()
    path = (root / relative).resolve()
    if path != root and root not in path.parents:
        raise ValueError("Le fichier doit rester dans le dossier média configuré")
    if not path.is_file():
        raise ValueError("Fichier introuvable")
    return path


def list_files(folder: Path) -> tuple[list[Path], list[Path], list[Path]]:
    videos, osvs, csvs = [], [], []
    for entry in folder.iterdir():
        if not entry.is_file() or entry.name.startswith("."):
            continue
        suffix = entry.suffix.lower()
        if suffix in VIDEO_SUFFIXES:
            videos.append(entry)
        elif suffix == OSV_SUFFIX:
            osvs.append(entry)
        elif suffix == CSV_SUFFIX:
            csvs.append(entry)
    return sorted(videos), sorted(osvs), sorted(csvs)


def scan_media() -> dict[str, int]:
    root = settings.media_root.resolve()
    if not root.is_dir():
        raise FileNotFoundError(f"Dossier média inaccessible: {root}")
    scanned = 0
    for folder, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        current = Path(folder)
        for filename in files:
            path = current / filename
            if not filename.startswith(".") and not path.is_symlink() and path.suffix.lower() in VIDEO_SUFFIXES:
                scanned += 1
    return {"videos_scanned": scanned}


def serialize_session(session: KartingSession) -> dict:
    return {
        "id": session.id,
        "title": session.title,
        "folder": session.folder,
        "run_at": session.run_at or (session.created_at.isoformat() if session.created_at else None),
        "track": session.track,
        "video_path": session.video_path,
        "osv_paths": json.loads(session.osv_paths or "[]"),
        "csv_path": session.csv_path,
        "video_url": f"/api/sessions/{session.id}/video" if session.video_path else None,
        "output_url": f"/api/sessions/{session.id}/output" if session.output_path else None,
        "render_status": session.render_status,
        "render_progress": session.render_progress,
        "render_message": session.render_message,
        "youtube_status": session.youtube_status,
        "youtube_video_id": session.youtube_video_id,
        "youtube_progress": session.youtube_progress,
        "youtube_title": session.youtube_title,
        "youtube_error": session.youtube_error,
        "created_at": session.created_at.isoformat() if session.created_at else None,
        "ready_to_render": bool(session.video_path and session.csv_path and session.osv_paths),
    }
