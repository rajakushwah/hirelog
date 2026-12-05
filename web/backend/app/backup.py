import sqlite3
import tarfile
from datetime import datetime, timezone
from pathlib import Path

from .config import get_settings


def make_backup(dest: Path) -> tuple[Path, Path]:
    """Consistent copy of a running SQLite database (sqlite backup API) plus a tarball of uploads."""
    s = get_settings()
    if not s.is_sqlite:
        raise ValueError("backup only supports SQLite; use pg_dump for PostgreSQL.")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    dest.mkdir(parents=True, exist_ok=True, mode=0o700)
    src_path = s.database_url.split("///", 1)[-1]
    db_out = dest / f"hirelog-{stamp}.db"
    src, dst = sqlite3.connect(src_path), sqlite3.connect(db_out)
    try:
        with dst:
            src.backup(dst)
    finally:
        src.close()
        dst.close()
    db_out.chmod(0o600)
    up_out = dest / f"uploads-{stamp}.tar.gz"
    with tarfile.open(up_out, "w:gz") as tar:
        if s.storage_dir.is_dir():
            tar.add(s.storage_dir, arcname="uploads")
    up_out.chmod(0o600)
    return db_out, up_out
