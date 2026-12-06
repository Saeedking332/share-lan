import os
import re
import time
import uuid
from pathlib import Path
from typing import Optional

import qrcode
from fastapi import FastAPI, UploadFile, File, Form, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / "static"
DATA_DIR = Path(os.environ.get("SHARELAN_DATA", str(APP_DIR.parent / "received_files")))
DATA_DIR.mkdir(parents=True, exist_ok=True)
PIN = os.environ.get("SHARELAN_PIN", "000000")
MAX_FILE_BYTES = int(os.environ.get("SHARELAN_MAX_FILE_BYTES", str(5 * 1024**3)))
CHUNK_SIZE = 1024 * 1024

app = FastAPI(title="SHARE Lan", docs_url=None, redoc_url=None)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

clients: dict[str, dict] = {}
transfers: dict[str, dict] = {}

def check_pin(value: Optional[str]):
    if not value or value != PIN:
        raise HTTPException(status_code=401, detail="رمز الدخول غير صحيح")

async def notify(client_id: str, payload: dict):
    client = clients.get(client_id)
    if client:
        try:
            await client["ws"].send_json(payload)
        except Exception:
            clients.pop(client_id, None)

async def broadcast_devices():
    payload = {"type": "devices", "devices": [
        {"id": cid, "name": c["name"]} for cid, c in clients.items()
    ]}
    for cid in list(clients):
        await notify(cid, payload)

@app.get("/")
async def home():
    return FileResponse(STATIC_DIR / "index.html")

@app.get("/api/info")
async def info():
    return {"name": "SHARE Lan", "max_file_bytes": MAX_FILE_BYTES}

@app.get("/api/qr-image")
async def qr_image(url: str, pin: str):
    check_pin(pin)
    if not url.startswith(("http://", "https://")) or len(url) > 2048:
        raise HTTPException(status_code=400, detail="رابط غير صالح")
    import io
    img = qrcode.make(url)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    buf.seek(0)
    return StreamingResponse(buf, media_type="image/png")

@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket, pin: str, client_id: str, device_name: str):
    if pin != PIN:
        await ws.close(code=1008)
        return
    await ws.accept()
    clients[client_id] = {"ws": ws, "name": device_name[:40], "last_seen": time.time()}
    await broadcast_devices()
    try:
        while True:
            msg = await ws.receive_text()
            clients[client_id]["last_seen"] = time.time()
            if msg == "ping":
                await ws.send_json({"type": "pong"})
    except WebSocketDisconnect:
        clients.pop(client_id, None)
        await broadcast_devices()
    except Exception:
        clients.pop(client_id, None)
        await broadcast_devices()

@app.get("/api/devices")
async def get_devices(x_share_pin: Optional[str] = Header(default=None)):
    check_pin(x_share_pin)
    return [{"id": cid, "name": c["name"]} for cid, c in clients.items()]

@app.get("/api/transfers")
async def get_transfers(device_id: str, x_share_pin: Optional[str] = Header(default=None)):
    check_pin(x_share_pin)
    items = []
    for item in transfers.values():
        if item["recipient"] in (device_id, "all"):
            items.append({k: item[k] for k in ("id", "name", "size", "sender", "sender_name", "created", "recipient")})
    items.sort(key=lambda x: x["created"], reverse=True)
    return items

@app.post("/api/upload")
async def upload_file(
    recipient: str = Form(...),
    sender: str = Form(...),
    sender_name: str = Form(...),
    file: UploadFile = File(...),
    x_share_pin: Optional[str] = Header(default=None),
):
    check_pin(x_share_pin)
    if recipient != "all" and recipient not in clients:
        raise HTTPException(status_code=404, detail="الجهاز المستقبِل غير متصل")
    safe_name = Path(file.filename or "file").name
    safe_name = re.sub(r'[\x00-\x1f/\\]', "_", safe_name)[:240] or "file"
    transfer_id = uuid.uuid4().hex
    dest = DATA_DIR / f"{transfer_id}.upload"
    size = 0
    try:
        with dest.open("wb") as out:
            while True:
                chunk = await file.read(CHUNK_SIZE)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_FILE_BYTES:
                    raise HTTPException(status_code=413, detail="الملف أكبر من الحد المسموح")
                out.write(chunk)
    except Exception:
        dest.unlink(missing_ok=True)
        raise
    finally:
        await file.close()

    record = {
        "id": transfer_id, "path": str(dest), "name": safe_name, "size": size,
        "sender": sender, "sender_name": sender_name[:40],
        "recipient": recipient, "created": time.time()
    }
    transfers[transfer_id] = record
    payload = {k: record[k] for k in ("id", "name", "size", "sender", "sender_name", "created", "recipient")}
    targets = [cid for cid in clients if cid != sender] if recipient == "all" else [recipient]
    for cid in targets:
        await notify(cid, {"type": "incoming", "transfer": payload})
    return {"ok": True, "transfer": payload}

@app.get("/api/download/{transfer_id}")
async def download_file(transfer_id: str, device_id: str, x_share_pin: Optional[str] = Header(default=None)):
    check_pin(x_share_pin)
    item = transfers.get(transfer_id)
    if not item or item["recipient"] not in (device_id, "all"):
        raise HTTPException(status_code=404, detail="الملف غير موجود أو غير موجّه لهذا الجهاز")
    path = Path(item["path"])
    if not path.exists():
        raise HTTPException(status_code=404, detail="انتهت صلاحية الملف")
    return FileResponse(path, filename=item["name"], media_type="application/octet-stream")

class DeleteBody(BaseModel):
    device_id: str

@app.post("/api/delete/{transfer_id}")
async def delete_transfer(transfer_id: str, body: DeleteBody, x_share_pin: Optional[str] = Header(default=None)):
    check_pin(x_share_pin)
    item = transfers.get(transfer_id)
    if not item or item["recipient"] not in (body.device_id, "all"):
        raise HTTPException(status_code=404, detail="الملف غير موجود")
    Path(item["path"]).unlink(missing_ok=True)
    transfers.pop(transfer_id, None)
    return {"ok": True}

@app.get("/health")
async def health():
    return {"status": "ok"}
