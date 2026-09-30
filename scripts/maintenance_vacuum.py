import os
import sqlite3
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "joco_fleet.db")


def size_mb():
    return os.path.getsize(DB) / 1e6


def main():
    print(f"DB before: {size_mb():.0f} MB")
    print("Enabling auto_vacuum=INCREMENTAL and running VACUUM.")
    print("This locks the DB and needs roughly 2x free disk. Stop the server first.")
    con = sqlite3.connect(DB, timeout=300)
    try:
        con.execute("PRAGMA auto_vacuum=INCREMENTAL")
        started = time.time()
        con.execute("VACUUM")
        con.commit()
        print(f"VACUUM done in {time.time() - started:.0f}s")
    finally:
        con.close()
    print(f"DB after: {size_mb():.0f} MB")
    print("auto_vacuum is now INCREMENTAL; the app reclaims free pages periodically.")


if __name__ == "__main__":
    main()
