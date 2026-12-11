"""One-time Google sign-in for the UnCon worker.

Run this once on a machine with a browser, sign in as the IRG webgranny
Google account, and it saves a refresh token the worker reuses from then on.

    uv run --with google-auth-oauthlib python google_auth.py            # Drive only
    uv run --with google-auth-oauthlib python google_auth.py --youtube  # Drive + YouTube

Files (both outside the repo, never committed):
    client secret:  $UNCON_GOOGLE_CLIENT  (default ~/.irg-uncon-google-client.json)
    saved token:    $UNCON_GOOGLE_TOKEN   (default ~/.irg-uncon-google-token.json)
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

# drive.file: the app sees only files it created itself (the archive folder
# and the status sheet), nothing else in the account's Drive.
SCOPES_DRIVE = ["https://www.googleapis.com/auth/drive.file"]
SCOPES_YOUTUBE = [
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube",  # playlistItems.insert
]
PORT = 8765


def load_credentials() -> Credentials:
    """Saved credentials, refreshed if needed. For the worker to import."""
    creds = Credentials.from_authorized_user_file(str(TOKEN))
    if not creds.valid:
        creds.refresh(Request())
        _save(creds)
    return creds


def _save(creds: Credentials) -> None:
    TOKEN.write_text(creds.to_json())
    TOKEN.chmod(0o600)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--youtube", action="store_true", help="also request YouTube scopes")
    args = ap.parse_args()
    scopes = SCOPES_DRIVE + (SCOPES_YOUTUBE if args.youtube else [])

    flow = InstalledAppFlow.from_client_secrets_file(str(CLIENT), scopes)
    # open_browser=False: under WSL, paste the printed URL into a browser
    # window that is signed in as the webgranny account.
    creds = flow.run_local_server(
        port=PORT, open_browser=False, access_type="offline", prompt="consent"
    )
    _save(creds)
    print(f"Saved token to {TOKEN}")
    print("Scopes:", ", ".join(s.rsplit("/", 1)[-1] for s in creds.scopes or scopes))


if __name__ == "__main__":
    main()
