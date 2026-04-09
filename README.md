# Share LAN (FastAPI + WebSocket)

A modern, ShareIt-like LAN file transfer app for phone <-> PC sharing with:

- FastAPI backend relay server
- WebSocket real-time communication
- Chunk-based binary streaming
- Zero permanent file storage
- Responsive, polished UI inspired by shadcn design language

## Project Structure

```text
share-pc-phone/
  backend/
    main.py
    requirements.txt
  frontend/
    index.html
    app.js
  README.md
```

## Setup

### 1) Create and activate virtual environment

On Windows PowerShell:

```powershell
cd E:\personal_project\share-pc-phone
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

### 2) Install backend dependencies

```powershell
pip install -r .\backend\requirements.txt
```

### 3) Run the app

```powershell
uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
```

### One-click Windows start (auto open browser)

You can also just double-click:

- `start-lan.bat`

It will:

- start the FastAPI server
- open `http://localhost:8000` in your browser automatically
- keep a terminal window running for logs

Then open on PC:

- `http://localhost:8000`

Phone (same Wi-Fi/LAN):

- Scan the QR shown on the landing screen
- Or manually open `http://<your-local-ip>:8000`

## How It Works

### Architecture

1. Each device opens the same web app and connects to `/ws`.
2. Server tracks connected clients in memory (ID, name, type).
3. Sender shares a file offer (`file_offer`) to a target device.
4. Receiver accepts/rejects (`file_response`).
5. On accept, sender streams file in fixed-size chunks:
   - each chunk is sent as binary WebSocket frame
   - packet includes a compact JSON header + raw bytes
6. Receiver reassembles chunks into a `Blob` and triggers download.

### LAN-Only Safety Check (Important)

This project now enforces **LAN-only transfer** at backend relay level:

- Sender and receiver must both have **private IPv4** addresses.
- They must be in the **same `/24` subnet** (for example `192.168.0.x`).
- If not, transfer is blocked and sender receives a clear error.

This guarantees file data is only transferred when devices are truly on the same local network segment.

### No Permanent Storage

- Server acts only as a real-time relay.
- No file is written to server disk.
- Receiver buffers in browser memory until transfer completes.

## Features Included

- QR connection onboarding (`/api/qrcode`)
- Local IP endpoint (`/api/info`)
- Device presence list (online/offline in real time)
- Drag & drop file selection
- Chunked transfer for large files
- Animated progress bar + percentage + live speed
- Incoming file acceptance flow + auto-accept toggle
- Auto-reconnect on WebSocket disconnect
- Dark, minimal UI with glass/soft-shadow styling

## Notes

- Works fully on local network (no internet dependency after dependencies are installed).
- For very large files, browser memory usage grows until download is triggered.
- You can tune chunking/turbo behavior in `frontend/app.js` for your network/device profile.

## Hosting Recommendation

For true same-LAN transfer, host this app on a local machine in your network (PC, mini PC, Raspberry Pi).

- Recommended run command:

```powershell
uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
```

- Or use one-click launcher:
  - `start-lan.bat`

Cloud hosting (Render/Railway/etc.) is not recommended for strict LAN-only sharing because traffic goes through the public internet path.

## Server Upload Checklist

- [ ] `backend/main.py`
- [ ] `backend/requirements.txt`
- [ ] `frontend/index.html`
- [ ] `frontend/app.js`
- [ ] `README.md`
- [ ] Start command set to uvicorn (shown above)

## Release Notes Template

Use this template for each release:

```md
## Release <version>

### Highlights
- <Main feature or improvement>
- <Performance or reliability improvement>

### Fixes
- <Bug fix 1>
- <Bug fix 2>

### Notes
- LAN-only mode remains enforced for local sharing.
- For best experience, run server on local network host.
```
