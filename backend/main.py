import io
import ipaddress
import json
import logging
import os
import socket
import struct
import uuid
from pathlib import Path
from typing import Any

import qrcode
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles


BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"
APP_PORT = 8000
LAN_SUBNET_PREFIX = int(os.getenv("LAN_SUBNET_PREFIX", "24"))

app = FastAPI(title="Share LAN", version="1.0.0")
app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")
# Reuse uvicorn logger so logs always appear in terminal output.
logger = logging.getLogger("uvicorn.error")


def get_local_ip() -> str:
    """
    Best-effort local IP detection for LAN sharing.
    Falls back to localhost if detection fails.
    """
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("10.255.255.255", 1))
        ip = probe.getsockname()[0]
    except Exception:
        ip = "127.0.0.1"
    finally:
        probe.close()
    return ip


class ConnectionManager:
    def __init__(self) -> None:
        self.clients: dict[str, dict[str, Any]] = {}

    async def connect(self, websocket: WebSocket) -> str:
        await websocket.accept()
        client_id = str(uuid.uuid4())
        client_ip = resolve_client_ip_from_ws(websocket)
        self.clients[client_id] = {
            "ws": websocket,
            "name": "Unknown device",
            "kind": "unknown",
            "ip": client_ip,
        }
        logger.info("client_connected id=%s ip=%s", client_id, client_ip)
        await self.broadcast_device_list()
        return client_id

    async def disconnect(self, client_id: str) -> None:
        if client_id in self.clients:
            del self.clients[client_id]
        logger.info("client_disconnected id=%s", client_id)
        await self.broadcast_device_list()

    async def send_json(self, client_id: str, payload: dict[str, Any]) -> None:
        client = self.clients.get(client_id)
        if not client:
            return
        try:
            await client["ws"].send_text(json.dumps(payload))
        except Exception:
            pass

    async def send_bytes(self, client_id: str, payload: bytes) -> None:
        client = self.clients.get(client_id)
        if not client:
            return
        try:
            await client["ws"].send_bytes(payload)
        except Exception:
            pass

    async def relay_json(self, sender_id: str, payload: dict[str, Any]) -> None:
        target_id = payload.get("to")
        if not target_id:
            await self.send_json(
                sender_id,
                {
                    "type": "send_error",
                    "fileId": payload.get("fileId") or payload.get("file", {}).get("id"),
                    "reason": "Missing target device",
                },
            )
            logger.warning("relay_json_missing_target sender=%s type=%s", sender_id, payload.get("type"))
            return
        if target_id not in self.clients:
            await self.send_json(
                sender_id,
                {
                    "type": "send_error",
                    "fileId": payload.get("fileId") or payload.get("file", {}).get("id"),
                    "reason": "Target device is offline",
                },
            )
            logger.warning(
                "relay_json_target_offline sender=%s target=%s type=%s",
                sender_id,
                target_id,
                payload.get("type"),
            )
            return
        sender_ip = self.clients[sender_id].get("ip", "")
        target_ip = self.clients[target_id].get("ip", "")
        if not in_same_local_network(sender_ip, target_ip):
            await self.send_json(
                sender_id,
                {
                    "type": "send_error",
                    "fileId": payload.get("fileId") or payload.get("file", {}).get("id"),
                    "reason": f"LAN only mode: sender {sender_ip} and target {target_ip} are not on same local subnet",
                },
            )
            logger.warning(
                "relay_json_lan_block sender=%s(%s) target=%s(%s) type=%s",
                sender_id,
                sender_ip,
                target_id,
                target_ip,
                payload.get("type"),
            )
            return
        payload["from"] = sender_id
        payload["fromName"] = self.clients[sender_id]["name"]
        logger.info(
            "relay_json sender=%s target=%s type=%s file_id=%s",
            sender_id,
            target_id,
            payload.get("type"),
            payload.get("fileId") or payload.get("file", {}).get("id"),
        )
        await self.send_json(target_id, payload)
        if payload.get("type") == "file_offer":
            await self.send_json(
                sender_id,
                {
                    "type": "offer_relayed",
                    "fileId": payload.get("file", {}).get("id"),
                    "targetId": target_id,
                    "targetName": self.clients[target_id]["name"],
                },
            )

    async def relay_binary(self, sender_id: str, packet: bytes) -> None:
        header = extract_packet_header(packet)
        if not header:
            await self.send_json(
                sender_id,
                {
                    "type": "send_error",
                    "reason": "Malformed binary packet",
                },
            )
            logger.warning("relay_binary_malformed sender=%s bytes=%s", sender_id, len(packet))
            return
        target_id = header.get("to")
        file_id = header.get("fileId")
        if not target_id:
            await self.send_json(
                sender_id,
                {
                    "type": "send_error",
                    "fileId": file_id,
                    "reason": "Missing target device in chunk packet",
                },
            )
            logger.warning("relay_binary_missing_target sender=%s file_id=%s", sender_id, file_id)
            return
        if target_id not in self.clients:
            await self.send_json(
                sender_id,
                {
                    "type": "send_error",
                    "fileId": file_id,
                    "reason": "Target disconnected during transfer",
                },
            )
            logger.warning(
                "relay_binary_target_offline sender=%s target=%s file_id=%s",
                sender_id,
                target_id,
                file_id,
            )
            return
        sender_ip = self.clients[sender_id].get("ip", "")
        target_ip = self.clients[target_id].get("ip", "")
        if not in_same_local_network(sender_ip, target_ip):
            await self.send_json(
                sender_id,
                {
                    "type": "send_error",
                    "fileId": file_id,
                    "reason": f"LAN only mode: sender {sender_ip} and target {target_ip} are not on same local subnet",
                },
            )
            logger.warning(
                "relay_binary_lan_block sender=%s(%s) target=%s(%s) file_id=%s",
                sender_id,
                sender_ip,
                target_id,
                target_ip,
                file_id,
            )
            return
        # Raw chunk relay keeps transfer in memory only, no disk writes.
        logger.info(
            "relay_binary sender=%s target=%s file_id=%s packet_bytes=%s",
            sender_id,
            target_id,
            file_id,
            len(packet),
        )
        await self.send_bytes(target_id, packet)

    async def update_client_meta(self, client_id: str, name: str, kind: str) -> None:
        if client_id not in self.clients:
            return
        self.clients[client_id]["name"] = name or "Unknown device"
        self.clients[client_id]["kind"] = kind or "unknown"
        await self.broadcast_device_list()

    async def broadcast_device_list(self) -> None:
        devices = [
            {
                "id": device_id,
                "name": data["name"],
                "kind": data["kind"],
                "ip": data.get("ip", ""),
            }
            for device_id, data in self.clients.items()
        ]
        payload = {"type": "device_list", "devices": devices}
        for device_id in list(self.clients.keys()):
            await self.send_json(device_id, payload)


manager = ConnectionManager()


def in_same_local_network(ip_a: str, ip_b: str) -> bool:
    """
    LAN-only check:
    - both addresses must be private IPv4
    - both must share same subnet prefix (default /24, configurable by LAN_SUBNET_PREFIX)
    """
    try:
        a = normalize_ip_for_lan_check(ip_a)
        b = normalize_ip_for_lan_check(ip_b)
    except ValueError:
        return False
    if a.version != 4 or b.version != 4:
        return False
    if not a.is_private or not b.is_private:
        return False
    try:
        prefix = max(8, min(30, LAN_SUBNET_PREFIX))
    except Exception:
        prefix = 24
    return ipaddress.ip_network(f"{a}/{prefix}", strict=False) == ipaddress.ip_network(f"{b}/{prefix}", strict=False)


def normalize_ip_for_lan_check(raw_ip: str) -> ipaddress._BaseAddress:
    """
    Normalize loopback to host LAN IP so localhost browser sessions
    can transfer with LAN devices while LAN-only policy remains enforced.
    """
    ip = ipaddress.ip_address(raw_ip)
    if ip.version == 4 and ip.is_loopback:
        local_ip = ipaddress.ip_address(get_local_ip())
        if local_ip.version == 4 and local_ip.is_private:
            return local_ip
    return ip


def resolve_client_ip_from_ws(websocket: WebSocket) -> str:
    # If behind reverse proxy, prefer first X-Forwarded-For entry.
    xff = websocket.headers.get("x-forwarded-for")
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first
    return websocket.client.host if websocket.client else "0.0.0.0"


def resolve_public_base_url(request: Request) -> str:
    forwarded_proto = request.headers.get("x-forwarded-proto")
    proto = forwarded_proto or request.url.scheme or "http"
    host = request.headers.get("x-forwarded-host") or request.headers.get("host")
    if host:
        return f"{proto}://{host}"
    # Local fallback when host header is unavailable.
    return f"http://{get_local_ip()}:{APP_PORT}"


def _host_without_port(host_value: str) -> str:
    host = (host_value or "").strip()
    if host.startswith("[") and "]" in host:
        return host[1 : host.index("]")]
    if ":" in host and host.count(":") == 1:
        return host.split(":", 1)[0]
    return host


def is_localhost_hostname(hostname: str) -> bool:
    value = (hostname or "").strip().lower()
    return value in {"localhost", "127.0.0.1", "::1"}


def is_private_ipv4_hostname(hostname: str) -> bool:
    try:
        ip = ipaddress.ip_address((hostname or "").strip())
    except ValueError:
        return False
    return ip.version == 4 and ip.is_private


def resolve_lan_base_url(request: Request) -> str:
    proto = request.url.scheme or "http"
    port = request.url.port or APP_PORT
    return f"{proto}://{get_local_ip()}:{port}"


def resolve_best_connect_url(request: Request) -> tuple[str, str]:
    """
    Returns (url, mode):
    - lan: when opened via localhost (so phone can connect)
    - public: when opened via domain/public host
    - request: when opened via private LAN host already
    """
    request_host = request.headers.get("host", "")
    hostname = _host_without_port(request_host)
    if is_localhost_hostname(hostname):
        return resolve_lan_base_url(request), "lan"
    if is_private_ipv4_hostname(hostname):
        return f"{request.url.scheme or 'http'}://{request_host}", "request"
    return resolve_public_base_url(request), "public"


def extract_packet_header(packet: bytes) -> dict[str, Any] | None:
    """
    Packet layout:
    - first 4 bytes: big-endian uint32 header length
    - next N bytes: UTF-8 JSON header
    - remaining bytes: binary chunk data
    """
    if len(packet) < 4:
        return None
    header_len = struct.unpack(">I", packet[:4])[0]
    if header_len <= 0 or len(packet) < 4 + header_len:
        return None
    header_raw = packet[4 : 4 + header_len]
    try:
        header = json.loads(header_raw.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(header, dict):
        return None
    return header


@app.get("/")
async def root() -> FileResponse:
    return FileResponse(FRONTEND_DIR / "index.html")


@app.get("/api/info")
async def connection_info(request: Request) -> JSONResponse:
    ip = get_local_ip()
    public_url = resolve_public_base_url(request)
    lan_url = resolve_lan_base_url(request)
    url, mode = resolve_best_connect_url(request)
    return JSONResponse(
        {
            "ip": ip,
            "port": request.url.port or APP_PORT,
            "url": url,
            "url_mode": mode,
            "public_url": public_url,
            "lan_url": lan_url,
        }
    )


@app.get("/api/qrcode")
async def qrcode_endpoint(request: Request) -> StreamingResponse:
    mode = (request.query_params.get("mode") or "auto").lower()
    if mode == "lan":
        target = resolve_lan_base_url(request)
    elif mode == "public":
        target = resolve_public_base_url(request)
    else:
        target, _ = resolve_best_connect_url(request)
    img = qrcode.make(target)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    buf.seek(0)
    return StreamingResponse(buf, media_type="image/png")


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    client_id = await manager.connect(websocket)
    await manager.send_json(client_id, {"type": "welcome", "clientId": client_id})
    try:
        while True:
            message = await websocket.receive()
            if message.get("type") == "websocket.disconnect":
                break

            if message.get("text"):
                try:
                    payload = json.loads(message["text"])
                except json.JSONDecodeError:
                    await manager.send_json(
                        client_id,
                        {"type": "send_error", "reason": "Invalid JSON payload"},
                    )
                    continue

                message_type = payload.get("type")
                logger.info(
                    "ws_text_received client=%s type=%s keys=%s",
                    client_id,
                    message_type,
                    list(payload.keys()),
                )
                if message_type == "hello":
                    await manager.update_client_meta(
                        client_id=client_id,
                        name=payload.get("name", "Unknown device"),
                        kind=payload.get("kind", "unknown"),
                    )
                    logger.info(
                        "hello client=%s name=%s kind=%s",
                        client_id,
                        payload.get("name", "Unknown device"),
                        payload.get("kind", "unknown"),
                    )
                elif message_type in {
                    "file_offer",
                    "file_response",
                    "progress_update",
                    "transfer_complete",
                    "toast",
                }:
                    await manager.relay_json(client_id, payload)
                elif message_type == "ping":
                    await manager.send_json(client_id, {"type": "pong"})

            elif message.get("bytes"):
                await manager.relay_binary(client_id, message["bytes"])

    except WebSocketDisconnect:
        logger.info("websocket_disconnect client=%s", client_id)
    finally:
        await manager.disconnect(client_id)
