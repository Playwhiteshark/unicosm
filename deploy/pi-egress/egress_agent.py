#!/usr/bin/env python3
"""Outbound home-egress agent for the Unicosm."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import logging
import os
import struct
from typing import Dict, Optional, Tuple
from urllib.parse import urlparse

from websockets.asyncio.client import ClientConnection, connect


OPEN = 1
OPEN_OK = 2
OPEN_FAIL = 3
DATA = 4
CLOSE = 5
MAX_STREAMS = 64
CONNECT_TIMEOUT_SECONDS = 15

# The university's own sites (default: UCL). Set UNICOSM_EGRESS_HOSTS
# to the same comma-separated domains as the connector for another university.
_CONFIGURED = [h.strip().lower().strip(".") for h in (os.environ.get("UNICOSM_EGRESS_HOSTS") or os.environ.get("STUDY_CONNECTOR_EGRESS_HOSTS", "")).split(",") if h.strip()]
INSTITUTION_SUFFIXES = tuple(_CONFIGURED) or ("ucl.ac.uk", "panopto.eu", "studentsunionucl.org")

ALLOWED_SUFFIXES = INSTITUTION_SUFFIXES + (
    "login.microsoftonline.com",
    "login.microsoft.com",
    "login.live.com",
    "msauth.net",
    "msftauth.net",
    "msauthimages.net",
    "microsoftazuread-sso.com",
    "challenges.cloudflare.com",
)
ALLOWED_EXACT_HOSTS = set() if _CONFIGURED else {
    "ucl-eu-west-2-moodle-sitedata.s3.eu-west-2.amazonaws.com",
}

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
LOGGER = logging.getLogger("ucl-egress")


def host_allowed(host: str, port: int) -> bool:
    normalized = host.strip().lower().rstrip(".")
    if port != 443 or not normalized or ":" in normalized:
        return False
    if normalized in ALLOWED_EXACT_HOSTS:
        return True
    return any(normalized == suffix or normalized.endswith(f".{suffix}") for suffix in ALLOWED_SUFFIXES)


def target_allowed(host: str, port: int, mode: str) -> bool:
    if mode == "admin":
        return host == "127.0.0.1" and port in (22, 8765)
    if mode == "egress":
        return host_allowed(host, port)
    return False


def encode_frame(frame_type: int, stream_id: int, payload: bytes = b"") -> bytes:
    return struct.pack("!BI", frame_type, stream_id) + payload


def decode_frame(message: bytes) -> Tuple[int, int, bytes]:
    if len(message) < 5:
        raise ValueError("short frame")
    frame_type, stream_id = struct.unpack("!BI", message[:5])
    if frame_type not in (OPEN, OPEN_OK, OPEN_FAIL, DATA, CLOSE):
        raise ValueError("unknown frame")
    return frame_type, stream_id, message[5:]


def parse_target(payload: bytes, mode: str = "egress") -> Tuple[str, int]:
    target = payload.decode("utf-8")
    if mode == "admin" and target not in ("127.0.0.1:22", "127.0.0.1:8765"):
        raise ValueError("target not allowed")
    host, separator, port_text = target.rpartition(":")
    if not separator or not port_text.isascii() or not port_text.isdigit():
        raise ValueError("invalid target")
    port = int(port_text)
    if not target_allowed(host, port, mode):
        raise ValueError("target not allowed")
    return host.strip().lower().rstrip("."), port


@dataclass
class Stream:
    host: str
    reader: asyncio.StreamReader
    writer: asyncio.StreamWriter
    reader_task: Optional[asyncio.Task] = None
    bytes_to_target: int = 0
    bytes_from_target: int = 0


class AgentSession:
    def __init__(self, websocket: ClientConnection, mode: str = "egress") -> None:
        self.websocket = websocket
        self.mode = mode
        self.streams: Dict[int, Stream] = {}
        self.opening: Dict[int, asyncio.Task] = {}
        self.send_lock = asyncio.Lock()

    async def run(self) -> None:
        try:
            async for message in self.websocket:
                if not isinstance(message, bytes):
                    await self.websocket.close(code=1003, reason="binary frames required")
                    return
                try:
                    frame_type, stream_id, payload = decode_frame(message)
                except ValueError:
                    await self.websocket.close(code=1002, reason="invalid frame")
                    return
                await self.handle_frame(frame_type, stream_id, payload)
        finally:
            await self.close_all()

    async def handle_frame(self, frame_type: int, stream_id: int, payload: bytes) -> None:
        if frame_type == OPEN:
            if stream_id in self.streams or stream_id in self.opening:
                await self.replace_stream(stream_id)
            if len(self.streams) + len(self.opening) >= MAX_STREAMS:
                await self.send(OPEN_FAIL, stream_id, b"stream limit reached")
                return
            task = asyncio.create_task(self.open_stream(stream_id, payload))
            self.opening[stream_id] = task
            return

        if frame_type == DATA:
            stream = self.streams.get(stream_id)
            if stream is None:
                return
            stream.bytes_to_target += len(payload)
            stream.writer.write(payload)
            try:
                await stream.writer.drain()
            except (ConnectionError, OSError):
                await self.close_stream(stream_id, notify=True)
            return

        if frame_type == CLOSE:
            opening = self.opening.pop(stream_id, None)
            if opening is not None:
                opening.cancel()
            await self.close_stream(stream_id, notify=False)

    async def replace_stream(self, stream_id: int) -> None:
        opening = self.opening.pop(stream_id, None)
        if opening is not None:
            opening.cancel()
            await asyncio.gather(opening, return_exceptions=True)
        await self.close_stream(stream_id, notify=False)

    async def open_stream(self, stream_id: int, payload: bytes) -> None:
        try:
            host, port = parse_target(payload, self.mode)
        except (UnicodeDecodeError, ValueError):
            self.opening.pop(stream_id, None)
            await self.send(OPEN_FAIL, stream_id, b"target not allowed")
            return

        try:
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection(host, port),
                timeout=CONNECT_TIMEOUT_SECONDS,
            )
        except (asyncio.TimeoutError, OSError):
            self.opening.pop(stream_id, None)
            await self.send(OPEN_FAIL, stream_id, b"connect failed")
            LOGGER.info("stream connect_failed host=%s", host)
            return

        self.opening.pop(stream_id, None)
        stream = Stream(host=host, reader=reader, writer=writer)
        self.streams[stream_id] = stream
        try:
            await self.send(OPEN_OK, stream_id)
        except Exception:
            await self.close_stream(stream_id, notify=False)
            return
        LOGGER.info("stream open host=%s", host)
        stream.reader_task = asyncio.create_task(self.pipe_from_target(stream_id))

    async def pipe_from_target(self, stream_id: int) -> None:
        stream = self.streams.get(stream_id)
        if stream is None:
            return
        try:
            while chunk := await stream.reader.read(64 * 1024):
                stream.bytes_from_target += len(chunk)
                await self.send(DATA, stream_id, chunk)
        except (ConnectionError, OSError):
            pass
        finally:
            await self.close_stream(stream_id, notify=True)

    async def close_stream(self, stream_id: int, notify: bool) -> None:
        stream = self.streams.pop(stream_id, None)
        if stream is None:
            return
        current = asyncio.current_task()
        if stream.reader_task is not None and stream.reader_task is not current:
            stream.reader_task.cancel()
        stream.writer.close()
        try:
            await stream.writer.wait_closed()
        except (ConnectionError, OSError):
            pass
        if notify:
            try:
                await self.send(CLOSE, stream_id)
            except Exception:
                pass
        LOGGER.info(
            "stream close host=%s bytes_to_target=%d bytes_from_target=%d",
            stream.host,
            stream.bytes_to_target,
            stream.bytes_from_target,
        )

    async def close_all(self) -> None:
        tasks = list(self.opening.values())
        self.opening.clear()
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        for stream_id in list(self.streams):
            await self.close_stream(stream_id, notify=False)

    async def send(self, frame_type: int, stream_id: int, payload: bytes = b"") -> None:
        async with self.send_lock:
            await self.websocket.send(encode_frame(frame_type, stream_id, payload))


async def run_forever(url: str, token: str, mode: str = "egress") -> None:
    delay = 1
    while True:
        try:
            async with connect(
                url,
                additional_headers={"Authorization": f"Bearer {token}"},
                ping_interval=20,
                ping_timeout=20,
                open_timeout=15,
                close_timeout=10,
                max_size=2 * 1024 * 1024,
                proxy=None,
            ) as websocket:
                LOGGER.info("tunnel connected")
                delay = 1
                await AgentSession(websocket, mode).run()
        except asyncio.CancelledError:
            raise
        except Exception:
            LOGGER.warning("tunnel disconnected; reconnect_seconds=%d", delay)
        await asyncio.sleep(delay)
        delay = min(delay * 2, 60)


def main() -> None:
    url = os.environ.get("UCL_EGRESS_AGENT_URL", "").strip()
    token = os.environ.get("UCL_EGRESS_AGENT_TOKEN", "").strip()
    mode = os.environ.get("UCL_EGRESS_MODE", "egress").strip().lower()
    if urlparse(url).scheme != "wss" or not url:
        raise SystemExit("UCL_EGRESS_AGENT_URL must be a wss:// URL")
    if not token:
        raise SystemExit("UCL_EGRESS_AGENT_TOKEN must be set")
    if mode not in ("egress", "admin"):
        raise SystemExit("UCL_EGRESS_MODE must be egress or admin")
    try:
        asyncio.run(run_forever(url, token, mode))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
