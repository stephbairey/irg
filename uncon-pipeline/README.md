# UnCon video pipeline

Videos gaggles send for the 2027 UnConvention: upload form, processing, archive, YouTube.

## Pieces

| Piece | Where | What it does |
| --- | --- | --- |
| Upload form | `src/pages/uncon/upload.astro` | Password-gated form; sends the video in 8 MiB chunks |
| Intake API | `functions/api/uncon/*.ts` | Pages Functions; checks password and Turnstile, writes to the private R2 bucket |
| Worker | `uncon-pipeline/worker/` | Python + ffmpeg: probe, normalize, title card, join, Drive archive, status sheet |

The video never passes through WordPress. A finished upload leaves
`incoming/<id>/{original,meta.json,ready.json}` in R2.

## Pages settings the intake needs (Production and Preview)

- R2 bucket binding `UNCON_BUCKET`
- Secrets `SUBMIT_PASSWORD` and `TURNSTILE_SECRET` (already set for the site)
- Optional secret `UNCON_UPLOAD_SECRET`: signs upload tokens. Without it the key is derived from the two secrets above.

## Local testing

```bash
# worker steps on sample clips
bash uncon-pipeline/tests/make_samples.sh /tmp/uncon-samples
UNCON_SAMPLES=/tmp/uncon-samples python3 uncon-pipeline/tests/test_probe.py
UNCON_SAMPLES=/tmp/uncon-samples UNCON_OUT=/tmp/uncon-out python3 uncon-pipeline/tests/test_normalize.py

# one video end to end (no network)
cd uncon-pipeline/worker
uv run --with-requirements requirements.txt python process.py clip.mov out/ \
  --kind show_and_tell --gaggle "Santa Fe" --title "Song Title" --tune "Tune"

# intake API against a simulated R2 bucket (Node 22)
SUBMIT_PASSWORD=testpw PUBLIC_TURNSTILE_SITEKEY=1x00000000000000000000AA npx astro build
npx wrangler pages dev dist --port 8788 --r2 UNCON_BUCKET \
  --binding SUBMIT_PASSWORD=testpw \
  --binding TURNSTILE_SECRET=1x0000000000000000000000000000000AA \
  --binding UNCON_UPLOAD_SECRET=local-test-secret
python3 uncon-pipeline/tests/test_intake.py http://localhost:8788 /tmp/uncon-samples/too_long_320s.mp4
```

## Planning Hub (D093)

`/uncon/planning/` is the committee's planning page. It shares nothing with the video pipeline except the folder: page in `src/pages/uncon/planning.astro`, browser code in `src/scripts/uncon-hub/`, API in `functions/api/uncon/hub/`.

Pages settings it needs (Production and Preview):

- D1 database binding `UNCON_DB`. The tables are created on first use; there is no install step.
- Secret `UNCON_COMMITTEE_PASSWORD`. Not the gaggle password. Changing it signs everyone out.
- `TURNSTILE_SECRET` and `PUBLIC_TURNSTILE_SITEKEY` (already set for the site) guard the sign-in.
- Optional secret `UNCON_HUB_KEY` (32+ characters): lets the Web Granny's tools write without the browser spam check, sent as `Authorization: Key <key>`. Such writes may carry `via` (shown in the change log) and `ref` (applied once).

Local testing (Node 22):

```bash
PUBLIC_TURNSTILE_SITEKEY=1x00000000000000000000AA npx astro build
npx wrangler pages dev dist --port 8791 --compatibility-date=2026-05-01 \
  --d1 UNCON_DB --persist-to /tmp/uncon-hub-db \
  --binding UNCON_COMMITTEE_PASSWORD=committeepw \
  --binding TURNSTILE_SECRET=1x0000000000000000000000000000000AA \
  --binding SUBMIT_PASSWORD=testpw
# API tests want an EMPTY database (a fresh --persist-to folder)
python3 uncon-pipeline/tests/test_hub.py http://localhost:8791
```

Tools and the worker:

- `uncon-pipeline/hub/apply_packet.py packet.md --via "from the Dec 29 meeting notes"` applies a HUB PACKET and prints the receipt (`--dry-run` to check first).
- `uncon-pipeline/worker/hub.py` is the client. The worker uses it each poll to report the video list to the Trackers tab (no submitter details) and, once a day, to save the hub's whole database as JSON in "Planning hub backups" in the Drive folder. Both need `~/.irg-uncon-hub-key`; without it the worker skips them.
