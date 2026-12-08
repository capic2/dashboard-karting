from __future__ import annotations

import json
import os
from pathlib import Path
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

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


def _match(video: Path, candidates: list[Path]) -> list[Path]:
    exact = [p for p in candidates if p.stem.lower() == video.stem.lower()]
    return exact or (candidates if len(candidates) == 1 else [])


def scan_sessions(db: Session) -> dict[str, int]:
    root = settings.media_root.resolve()
    if not root.is_dir():
        raise FileNotFoundError(f"Dossier média inaccessible: {root}")
    scanned = 0
    created = 0
    for folder, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        current = Path(folder)
        videos, osvs, csvs = [], [], []
        for filename in files:
            path = current / filename
            if filename.startswith(".") or path.is_symlink():
                continue
            suffix = path.suffix.lower()
            if suffix in VIDEO_SUFFIXES:
                videos.append(path)
            elif suffix == OSV_SUFFIX:
                osvs.append(path)
            elif suffix == CSV_SUFFIX:
                csvs.append(path)
        for video in sorted(videos):
            scanned += 1
            rel_video = relative_path(video)
            existing = db.scalar(select(KartingSession).where(KartingSession.video_path == rel_video))
            matched_osvs = _match(video, osvs)
            matched_csv = _match(video, csvs)
            if existing:
                existing.title = video.stem
                if not json.loads(existing.osv_paths or "[]") and matched_osvs:
                    existing.osv_paths = json.dumps([relative_path(p) for p in matched_osvs])
                if not existing.csv_path and matched_csv:
                    existing.csv_path = relative_path(matched_csv[0])
                continue
            session = KartingSession(
                id=str(uuid4()),
                title=video.stem,
                folder=relative_path(current) if current != root else "",
                video_path=rel_video,
                osv_paths=json.dumps([relative_path(p) for p in matched_osvs]),
                csv_path=relative_path(matched_csv[0]) if matched_csv else None,
            )
            db.add(session)
            created += 1
    db.commit()
    return {"videos_scanned": scanned, "sessions_created": created}


def serialize_session(session: KartingSession) -> dict:
    return {
        "id": session.id,
        "title": session.title,
        "folder": session.folder,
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
