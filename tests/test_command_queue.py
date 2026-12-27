import asyncio
from unittest.mock import AsyncMock, call

import pytest

from app.command_queue import DeviceQueue
from app.core import DeviceNotFoundError

pytestmark = pytest.mark.asyncio


async def test_close_during_rate_limit():
    queue = DeviceQueue("dev", AsyncMock(session_timeout=0), AsyncMock())
    waiting = asyncio.Event()

    async def wait_for_slot():
        waiting.set()
        await asyncio.Event().wait()

    queue._rate_limit = wait_for_slot
    action = AsyncMock()
    future = queue.run(action)
    await asyncio.wait_for(waiting.wait(), 1)
    await queue.close()
    action.assert_not_awaited()
    with pytest.raises(DeviceNotFoundError):
        future.result()


async def test_close_drains_past_cancelled_future():
    queue = DeviceQueue("dev", AsyncMock(session_timeout=0), AsyncMock())
    cancelled = queue.run(AsyncMock())
    pending = queue.run(AsyncMock())
    cancelled.cancel()
    await queue.close()
    assert cancelled.cancelled()
    with pytest.raises(DeviceNotFoundError):
        pending.result()


async def test_merge_preserves_opposite_commands():
    backend = AsyncMock(session_timeout=0, command_interval=0)
    queue = DeviceQueue("dev", backend, AsyncMock(return_value="cfg"))
    first = queue.submit("1", True)
    assert queue.submit("1", True) is first
    off = queue.submit("1", False)
    last = queue.submit("1", True)
    await asyncio.wait_for(asyncio.gather(first, off, last), 1)
    await queue.close()
    assert backend.set_power.await_args_list == [
        call("cfg", "1", state) for state in (True, False, True)
    ]
