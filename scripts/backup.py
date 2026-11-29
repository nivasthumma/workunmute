"""Create and verify a consistent snapshot of the WorkUnmute SQLite database."""

import argparse
import sqlite3
from contextlib import closing
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    source = args.source.resolve(strict=True)
    destination = args.destination.resolve()
    if not source.is_file():
        parser.error("The source must be a SQLite database file.")
    with destination.open("xb"):
        pass
    try:
        with (
            closing(sqlite3.connect(f"{source.as_uri()}?mode=ro", uri=True)) as original,
            closing(sqlite3.connect(destination)) as copy,
        ):
            original.backup(copy)
            if copy.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise RuntimeError("SQLite rejected the backup integrity check.")
    except BaseException:
        destination.unlink(missing_ok=True)
        raise
    print(f"Verified SQLite snapshot: {destination}")


if __name__ == "__main__":
    main()
