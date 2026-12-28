import asyncio
from unittest.mock import AsyncMock, Mock

import pytest

from app.core import DeviceOfflineError, DeviceRejectedError, DeviceState
from app.db import Device
from app.device_service import DeviceService
from app.main import sse_stream

pytestmark = pytest.mark.asyncio


def make_service():
    svc = DeviceService(AsyncMock())
    row = Device(id="test", mac="001122334455", type="kasa", broadcast="192.0.2.255")
    entry = svc._make_entry(row, {})
    svc._devices[row.id] = entry
    entry.backend.discover = AsyncMock(return_value="192.0.2.10")
    entry.backend.probe = AsyncMock(return_value=DeviceState(None, None, False, True))
    entry.backend.set_power = AsyncMock()
    entry.backend.command_interval = 0
    entry.backend.session_timeout = 0
    return svc, entry


async def test_refresh_without_cached_ip_discovers_once():
    svc, entry = make_service()
    await asyncio.gather(svc.refresh("test"), svc.refresh("test"))
    await svc.stop()
    entry.backend.discover.assert_awaited_once()
    entry.backend.probe.assert_awaited_once()
    assert entry.config.last_known_ip == "192.0.2.10"
    svc._db.update_device.assert_awaited_once_with("test", {"last_known_ip": "192.0.2.10"})


async def test_cancelled_caller_does_not_cancel_shared_power_result():
    svc, entry = make_service()
    first = asyncio.create_task(svc.set_power("test", None, True))
    second = asyncio.create_task(svc.set_power("test", None, True))
    await asyncio.sleep(0)  # both submitted before the queue processor starts
    first.cancel()
    try:
        with pytest.raises(asyncio.CancelledError):
            await first
        assert (await asyncio.wait_for(second, 1)).is_on
        entry.backend.set_power.assert_awaited_once()
    finally:
        await svc.stop()


async def test_sse_subscription_lives_only_while_streaming():
    svc = DeviceService(AsyncMock())
    response = await sse_stream(Mock(), svc)
    assert not svc._subscribers
    stream = response.body_iterator
    assert await anext(stream) == "data: []\n\n"
    assert len(svc._subscribers) == 1
    svc._broadcast()
    svc._broadcast()
    assert await anext(stream) == "data: []\n\n"
    await stream.aclose()
    assert not svc._subscribers


async def test_refresh_replaces_cached_ip_and_preserves_it_on_miss():
    svc, entry = make_service()
    entry.backend.discover.side_effect = ["192.0.2.10", "192.0.2.11", None]
    try:
        await svc.refresh("test")
        await svc.refresh("test")
        assert entry.backend.probe.await_args.args[0].ip == "192.0.2.11"
        with pytest.raises(DeviceOfflineError):
            await svc.refresh("test")
        assert entry.config.last_known_ip == "192.0.2.11"
        assert not entry.is_online
    finally:
        await svc.stop()


async def test_poll_after_power_keeps_latest_result():
    svc, entry = make_service()
    entry.backend.probe.side_effect = [DeviceState(None, None, False, v) for v in (True, False)]
    await asyncio.gather(svc.set_power("test", None, True), svc._probe_one("test", entry))
    await svc.stop()
    assert entry.backend.probe.await_count == 2
    assert entry.state.is_on is False


@pytest.mark.parametrize("offline", [False, True])
async def test_disconnected_caller_still_publishes_result(offline):
    svc, entry = make_service()
    entry.is_online = offline
    events = svc.subscribe()
    started, release = asyncio.Event(), asyncio.Event()

    async def probe(config):
        started.set()
        await release.wait()
        if offline:
            raise DeviceOfflineError("lost connection")
        return DeviceState(None, None, False, True)

    entry.backend.probe.side_effect = probe
    caller = asyncio.create_task(svc.set_power("test", None, True))
    await asyncio.wait_for(started.wait(), 1)
    caller.cancel()
    with pytest.raises(asyncio.CancelledError):
        await caller
    release.set()
    await asyncio.wait_for(entry.queue._processor, 1)
    assert entry.is_online is not offline
    assert not events.empty()
    if not offline:
        assert entry.state.is_on
    await svc.stop()


async def test_rejected_polls_require_consecutive_failures_and_recover():
    svc, entry = make_service()
    ok = DeviceState(None, None, False, True)
    refused = DeviceRejectedError("no switch readings")
    entry.backend.probe.side_effect = [ok, refused, refused, ok, refused, refused, refused, ok]
    for online in [True, True, True, True, True, True, False, True]:
        await svc._probe_one("test", entry)
        assert entry.is_online is online
    await svc.stop()


@pytest.mark.parametrize("failures", [1, 3])
async def test_persistence_retries_are_bounded_and_release_lock(failures):
    svc, entry = make_service()
    write = svc._db.update_device
    write.side_effect = [OSError("busy")] * failures + [None, None]
    svc._set_ip(entry, "192.0.2.10")
    svc._set_ip(entry, "192.0.2.11")
    await svc.stop()
    ips = [call.args[1]["last_known_ip"] for call in write.await_args_list]
    assert ips == ["192.0.2.10"] * min(failures + 1, 3) + ["192.0.2.11"]


async def test_frontend_revalidates_modules_after_upgrade():
    from app.main import FrontendFiles, _STATIC_DIR, admin_page, index

    for endpoint in (index, admin_page):
        assert (await endpoint()).headers["cache-control"] == "no-cache"

    files = FrontendFiles(directory=_STATIC_DIR)
    scope = {"method": "GET", "headers": []}
    response = await files.get_response("js/common.js", scope)
    assert response.headers["cache-control"] == "no-cache"
    scope["headers"] = [(b"if-none-match", response.headers["etag"].encode())]
    cached = await files.get_response("js/common.js", scope)
    assert cached.status_code == 304
    assert cached.headers["cache-control"] == "no-cache"
