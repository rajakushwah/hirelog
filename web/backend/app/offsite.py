"""Optional scheduled off-site backup: snapshot the database and uploads, upload both to an S3-compatible bucket.

Enabled only when HIRELOG_BACKUP_S3_BUCKET is set. Keep old copies in check with a lifecycle rule on the bucket.
"""

import asyncio
import logging
import tempfile
from pathlib import Path

from fastapi.concurrency import run_in_threadpool

from .backup import make_backup
from .config import Settings

log = logging.getLogger("hirelog.offsite")


def upload_once(s: Settings) -> None:
    import boto3

    client = boto3.client(
        "s3",
        endpoint_url=s.backup_s3_endpoint or None,
        region_name=s.backup_s3_region or None,
        aws_access_key_id=s.backup_s3_access_key,
        aws_secret_access_key=s.backup_s3_secret_key,
    )
    prefix = s.backup_s3_prefix.strip("/")
    with tempfile.TemporaryDirectory(prefix="hirelog-backup-") as tmp:
        for f in make_backup(Path(tmp)):
            key = f"{prefix}/{f.name}" if prefix else f.name
            client.upload_file(str(f), s.backup_s3_bucket, key)
            log.info("uploaded backup %s to s3://%s/%s", f.name, s.backup_s3_bucket, key)


async def backup_loop(s: Settings) -> None:
    # Short delay so a restart loop doesn't hammer the bucket, then every backup_interval_hours.
    await asyncio.sleep(120)
    while True:
        try:
            await run_in_threadpool(upload_once, s)
        except Exception:
            log.exception("off-site backup failed; will retry next interval")
        await asyncio.sleep(max(1, s.backup_interval_hours) * 3600)
