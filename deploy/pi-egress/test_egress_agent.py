import asyncio
import importlib.util
from pathlib import Path
import sys
import unittest
from unittest.mock import patch


AGENT_PATH = Path(__file__).with_name("egress_agent.py")
SPEC = importlib.util.spec_from_file_location("ucl_egress_agent_test", AGENT_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("Could not load egress_agent.py")
agent = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = agent
SPEC.loader.exec_module(agent)


class FakeWebSocket:
    def __init__(self):
        self.sent = []

    async def send(self, message):
        self.sent.append(message)

    def __aiter__(self):
        return self._messages()

    async def _messages(self):
        if False:
            yield b""


class BlockingReader:
    def __init__(self):
        self._closed = asyncio.Event()

    async def read(self, _size):
        await self._closed.wait()
        return b""


class FakeWriter:
    def __init__(self, reader):
        self.reader = reader
        self.closed = False

    def write(self, _payload):
        pass

    async def drain(self):
        pass

    def close(self):
        self.closed = True
        self.reader._closed.set()

    async def wait_closed(self):
        pass


async def wait_until(predicate):
    for _ in range(100):
        if predicate():
            return
        await asyncio.sleep(0)
    raise AssertionError("condition was not reached")


class AgentSessionTests(unittest.IsolatedAsyncioTestCase):
    def test_admin_allowlist_is_unchanged(self):
        self.assertEqual(agent.parse_target(b"127.0.0.1:22", "admin"), ("127.0.0.1", 22))
        self.assertEqual(
            agent.parse_target(b"127.0.0.1:8765", "admin"),
            ("127.0.0.1", 8765),
        )
        for target in (b"localhost:22", b"127.0.0.1:2222", b"moodle.ucl.ac.uk:443"):
            with self.assertRaises(ValueError):
                agent.parse_target(target, "admin")

    async def test_duplicate_open_replaces_stale_stream(self):
        websocket = FakeWebSocket()
        session = agent.AgentSession(websocket, "admin")
        first_reader = BlockingReader()
        second_reader = BlockingReader()
        first_writer = FakeWriter(first_reader)
        second_writer = FakeWriter(second_reader)
        connections = [
            (first_reader, first_writer),
            (second_reader, second_writer),
        ]

        async def open_connection(_host, _port):
            return connections.pop(0)

        with patch.object(agent.asyncio, "open_connection", side_effect=open_connection):
            await session.handle_frame(agent.OPEN, 17, b"127.0.0.1:22")
            await wait_until(lambda: session.streams.get(17) is not None)

            await session.handle_frame(agent.OPEN, 17, b"127.0.0.1:22")
            await wait_until(
                lambda: session.streams.get(17) is not None
                and session.streams[17].writer is second_writer
            )

        frames = [agent.decode_frame(message) for message in websocket.sent]
        self.assertTrue(first_writer.closed)
        self.assertEqual([frame[0] for frame in frames], [agent.OPEN_OK, agent.OPEN_OK])
        self.assertNotIn(agent.OPEN_FAIL, [frame[0] for frame in frames])
        await session.close_all()

    async def test_relay_disconnect_tears_down_session_streams(self):
        websocket = FakeWebSocket()
        session = agent.AgentSession(websocket, "admin")
        reader = BlockingReader()
        writer = FakeWriter(reader)
        session.streams[29] = agent.Stream("127.0.0.1", reader, writer)

        await session.run()

        self.assertTrue(writer.closed)
        self.assertEqual(session.streams, {})


if __name__ == "__main__":
    unittest.main()
