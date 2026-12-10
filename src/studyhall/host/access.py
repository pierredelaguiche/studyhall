from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

PRIVACY = {"darwin": " (System Settings › Privacy & Security › Files and Folders)"}


def folder(path):
    p = Path(path)
    if not p.exists():
        return False, "does not exist"
    if not p.is_dir():
        return False, "is not a folder"
    try:
        with os.scandir(p) as it:
            next(it, None)
    except PermissionError:
        return False, "cannot read it" + PRIVACY.get(sys.platform, "")
    except OSError as e:
        return False, e.strerror or str(e)
    try:
        fd, tmp = tempfile.mkstemp(prefix=".studyhall-check-", dir=p)
        os.close(fd)
        os.unlink(tmp)
    except PermissionError:
        return False, "cannot write to it" + PRIVACY.get(sys.platform, "")
    except OSError as e:
        return False, e.strerror or str(e)
    return True, "read and write"
