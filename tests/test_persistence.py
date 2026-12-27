import asyncio

import pytest

from app.core import DeviceState
from app.db import Database, Device
from app.device_service import DeviceService


@pytest.mark.asyncio
@pytest.mark.parametrize("hardware", [False, True])
async def test_delayed_write_cannot_overwrite_newer_value(tmp_path, monkeypatch, hardware):
    db = Database(tmp_path / "hub.db")
    await db.initialize()
    svc = DeviceService(db)
    row = await db.add_device(Device(
        id="test", mac="001122334455", type="kasa", broadcast="192.0.2.255",
    ))
    entry = svc._make_entry(row, {})
    svc._devices[row.id] = entry
    method = "update_device_hw" if hardware else "update_device"
    original = getattr(db, method)
    started, release = asyncio.Event(), asyncio.Event()
    calls = []

    async def delayed(*args, **kwargs):
        calls.append(args)
        if len(calls) == 1:
            started.set()
            await release.wait()
        return await original(*args, **kwargs)

    def update(value):
        if hardware:
            svc._update_state(row.id, entry, DeviceState(value, None, False, False))
        else:
            svc._set_ip(entry, value)

    monkeypatch.setattr(db, method, delayed)
    try:
        update("192.0.2.10")
        await asyncio.wait_for(started.wait(), 1)
        update("192.0.2.11")
        await asyncio.sleep(0)
        assert len(calls) == 1
        release.set()
        await svc.stop()
        saved = await db.get_device(row.id)
        assert (saved.hw_alias if hardware else saved.last_known_ip) == "192.0.2.11"
    finally:
        release.set()
        await asyncio.gather(*svc._background_tasks)
        await db.close()
