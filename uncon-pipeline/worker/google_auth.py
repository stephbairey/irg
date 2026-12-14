"""One-time Google sign-in for the UnCon worker.

Run this once on a machine with a browser, sign in as the IRG webgranny
Google account, and it saves a refresh token the worker reuses from then on.

    uv run --with google-auth-oauthlib python google_auth.py            # Drive and Sheets
    uv run --with google-auth-oauthlib python google_auth.py --youtube  # YouTube

These are two separate sign-ins with two saved tokens: Google refuses a
request that mixes YouTube scopes with any other scope.

Files (all outside the repo, never committed):
    client secret:  $UNCON_GOOGLE_CLIENT  (default ~/.irg-uncon-google-client.json)
    Drive token:    $UNCON_GOOGLE_TOKEN   (default ~/.irg-uncon-google-token.json)
    YouTube token:  $UNCON_YOUTUBE_TOKEN  (default ~/.irg-uncon-youtube-token.json)
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow

CLIENT = Path(os.environ.get("UNCON_GOOGLE_CLIENT", "~/.irg-uncon-google-client.json")).expanduser()
TOKEN = Path(os.environ.get("UNCON_GOOGLE_TOKEN", "~/.irg-uncon-google-token.json")).expanduser()
YOUTUBE_TOKEN = Path(os.environ.get("UNCON_YOUTUBE_TOKEN", "~/.irg-uncon-youtube-token.json")).expanduser()

# drive.file: the app sees only files it created itself (the archive folder
# and the status sheet), nothing else in the account's Drive.
SCOPES_DRIVE = ["https://www.googleapis.com/auth/drive.file"]
SCOPES_YOUTUBE = [
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube",  # playlistItems.insert
]
PORT = 8765


def load_credentials(youtube: bool = False) -> Credentials:
    """Saved credentials, refreshed if needed. For the worker to import."""
    path = YOUTUBE_TOKEN if youtube else TOKEN
    creds = Credentials.from_authorized_user_file(str(path))
    if not creds.valid:
        creds.refresh(Request())
        _save(creds, path)
    return creds


def _save(creds: Credentials, path: Path = TOKEN) -> None:
    path.write_text(creds.to_json())
    path.chmod(0o600)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--youtube", action="store_true", help="sign in for YouTube instead of Drive")
    args = ap.parse_args()
    scopes = SCOPES_YOUTUBE if args.youtube else SCOPES_DRIVE
    path = YOUTUBE_TOKEN if args.youtube else TOKEN

    flow = InstalledAppFlow.from_client_secrets_file(str(CLIENT), scopes)
    # open_browser=False: under WSL, paste the printed URL into a browser
    # window that is signed in as the webgranny account.
    creds = flow.run_local_server(
        port=PORT, open_browser=False, access_type="offline", prompt="consent"
    )
    _save(creds, path)
    print(f"Saved token to {path}")
    print("Scopes:", ", ".join(s.rsplit("/", 1)[-1] for s in creds.scopes or scopes))


if __name__ == "__main__":
    main()
