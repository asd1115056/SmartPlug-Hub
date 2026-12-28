import asyncio
from unittest.mock import Mock

import pytest
import pytest_asyncio
from pydantic import ValidationError

from app.admin import service
from app.admin.router import set_outlet_token
from app.db import Database, Device
from app.device_service import DeviceService
from app.schemas import AddDeviceRequest, SetOutletTokenRequest, build_admin_device_out

MAC = "001122334455"
BROADCAST = "192.168.0.255"


@pytest_asyncio.fixture
async def db(tmp_path):
    database = Database(tmp_path / "devices.db")
    await database.initialize()
    try:
        yield database
    finally:
        await database.close()


@pytest.mark.asyncio
async def test_unknown_backend_never_persisted(db):
    with pytest.raises(ValueError):
        await service.add_device(MAC, "unknown", BROADCAST, db, DeviceService(db))
    assert await db.get_devices() == []


@pytest.mark.parametrize("fields", [
    {"type": "unknown"}, {"broadcast": "bad"}, {"ip": "invalid"},
])
def test_bad_registration(fields):
    data = dict(mac=MAC, type="kasa", broadcast=BROADCAST)
    with pytest.raises(ValidationError):
        AddDeviceRequest(**(data | fields))


@pytest.mark.asyncio
async def test_parallel_registration_and_outlet_edits(db):
    svc = Mock()
    results = await asyncio.gather(*(
        service.add_device(MAC, "miio", BROADCAST, db, svc) for _ in range(3)
    ), return_exceptions=True)
    assert sum(isinstance(r, Device) for r in results) == 1
    assert sum(isinstance(r, ValueError) for r in results) == 2
    svc.add_entry.assert_called_once()
    row, = await db.get_devices()
    for setter, getter in [(db.set_outlet_name, db.get_all_outlet_names),
                           (db.set_outlet_token, db.get_all_outlet_tokens)]:
        await asyncio.gather(*(setter(row.id, "1", v) for v in ("a", "b", "c")))
        assert (await getter())[row.id]["1"] in {"a", "b", "c"}
    await service.remove_device(row.id, db, DeviceService(db))
    assert await db.get_all_outlet_names() == await db.get_all_outlet_tokens() == {}


@pytest.mark.asyncio
async def test_outlet_token_clear_survives_restart(db):
    svc = DeviceService(db)
    row = await service.add_device(MAC, "miio", BROADCAST, db, svc)
    try:
        for value, expected in [("  test  ", "test"), ("  ", None)]:
            body = SetOutletTokenRequest(token=value)
            await set_outlet_token(row.id, "1", body, db, svc)
            assert svc.get_device(row.id).outlet_tokens.get("1") == expected
            assert await db.get_outlet_token(row.id, "1") == expected
    finally:
        await svc.stop()
    restarted = DeviceService(db)
    await restarted.start()
    try:
        assert restarted.get_device(row.id).outlet_tokens == {}
    finally:
        await restarted.stop()


def test_scan_without_ip_keeps_discovery_enabled():
    body = AddDeviceRequest(mac=MAC, type="kasa", broadcast=BROADCAST, ip="")
    assert body.ip is None


@pytest.mark.asyncio
async def test_group_colors_survive_moves_and_reuse_free_slots(db):
    async def add(i, group):
        return await db.add_device(Device(
            id=str(i), mac=f"{i:012x}", type="kasa", broadcast=BROADCAST, group_name=group,
        ))

    first, second = await asyncio.gather(add(0, "Office"), add(1, "Office"))
    assert first.group_color == second.group_color == 0
    assert build_admin_device_out(first, None).group_color == 0
    for i in range(1, 12):
        assert (await add(i + 1, str(i))).group_color == i
    assert (await add(13, "Overflow")).group_color == 0
    assert (await db.update_device("2", {"group_name": "Office"})).group_color == 0
    assert (await add(14, "New room")).group_color == 1
    assert (await db.update_device("2", {"group_name": None})).group_color is None
    assert (await db.get_device("3")).group_color == 2
