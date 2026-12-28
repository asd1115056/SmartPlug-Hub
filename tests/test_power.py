from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.backends.kasa import KasaBackend
from app.main import set_power
from app.schemas import SetPowerRequest


def test_empty_outlet_is_invalid():
    with pytest.raises(ValidationError):
        SetPowerRequest(on=True, outlet_id="")


@pytest.mark.asyncio
@pytest.mark.parametrize("strip,outlet,token,status", [
    (False, None, None, 403),
    (False, None, "plug", 200),
    (True, None, "plug", 400),
    (True, "1", "plug", 403),
    (True, "1", "child", 200),
    (True, "2", None, 200),
])
async def test_power_permissions(strip, outlet, token, status):
    entry = SimpleNamespace(
        is_hidden=False, hw=SimpleNamespace(is_strip=strip, model=None),
        config=SimpleNamespace(id="dev", type="kasa"), name="Desk", group_name=None, group_color=None,
        device_token=None if strip else "plug", outlet_tokens={"1": "child"},
        state=None, is_online=False, last_updated=None,
    )
    svc = Mock(set_power=AsyncMock())
    svc.find_device.return_value = svc.get_device.return_value = entry
    body = SetPowerRequest(on=True, outlet_id=outlet, token=token)
    if status == 200:
        result = await set_power("dev", body, svc)
        assert result.id == "dev"
        svc.set_power.assert_awaited_once_with("dev", outlet, True)
    else:
        with pytest.raises(HTTPException) as exc:
            await set_power("dev", body, svc)
        assert exc.value.status_code == status
        svc.set_power.assert_not_awaited()


@pytest.mark.asyncio
async def test_kasa_power_targets():
    device = AsyncMock(children=[])
    backend = KasaBackend()
    backend._get_device = AsyncMock(return_value=device)
    cfg = SimpleNamespace(mac="test")
    with pytest.raises(ValueError):
        await backend.set_power(cfg, "", True)
    device.turn_on.assert_not_awaited()
    await backend.set_power(cfg, None, True)
    device.turn_on.assert_awaited_once()

    first, second = AsyncMock(device_id="1"), AsyncMock(device_id="2")
    device.children = [first, second]
    with pytest.raises(ValueError):
        await backend.set_power(cfg, None, False)
    await backend.set_power(cfg, "2", False)
    second.turn_off.assert_awaited_once()
    first.turn_off.assert_not_awaited()
    device.turn_off.assert_not_awaited()
