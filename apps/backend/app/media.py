from __future__ import annotations

import csv
import json
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path
from .config import settings
from .models import KartingSession

VIDEO_SUFFIXES = {".mp4", ".mov", ".m4v"}
OSV_SUFFIX = ".osv"
CSV_SUFFIX = ".csv"


@lru_cache(maxsize=256)
def _probe_video_duration(path: str, _modified_ns: int, _size: int) -> int | None:
    executable = shutil.which("ffprobe")
    if not executable:
        return None
    try:
        result = subprocess.run(
            [executable, "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", path],
            check=True,
            capture_output=True,
            text=True,
            timeout=3,
        )
        duration = float(result.stdout.strip())
        return round(duration) if duration >= 0 else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def video_duration_seconds(relative_path_value: str | None) -> int | None:
    try:
        path = resolve_media_path(relative_path_value)
        if not path or path.suffix.lower() not in VIDEO_SUFFIXES:
            return None
        stat = path.stat()
    except (OSError, ValueError):
        return None
    return _probe_video_duration(str(path), stat.st_mtime_ns, stat.st_size)


@lru_cache(maxsize=256)
def _probe_csv_duration(path: str, _modified_ns: int, _size: int) -> int | None:
    try:
        with Path(path).open("r", newline="", encoding="utf-8-sig", errors="replace") as csv_file:
            for row in csv.reader(csv_file):
                if len(row) < 2 or row[0].strip().casefold() != "duration":
                    continue
                duration = float(row[1].strip())
                return round(duration) if duration >= 0 else None
    except (OSError, ValueError, csv.Error):
        return None
    return None


def session_duration_seconds(session: KartingSession) -> int | None:
    try:
        csv_path = resolve_media_path(session.csv_path)
        if csv_path and csv_path.suffix.lower() == CSV_SUFFIX:
            stat = csv_path.stat()
            duration = _probe_csv_duration(str(csv_path), stat.st_mtime_ns, stat.st_size)
            if duration is not None:
                return duration
    except (OSError, ValueError):
        pass
    return video_duration_seconds(session.video_path)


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


def serialize_session(session: KartingSession) -> dict:
    return {
        "id": session.id,
        "title": session.title,
        "folder": session.folder,
        "run_at": session.run_at or (session.created_at.isoformat() if session.created_at else None),
        "track": session.track,
        "video_path": session.video_path,
        "duration_seconds": session_duration_seconds(session),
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
