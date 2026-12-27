from unittest.mock import Mock

import pytest

from app.backends import miio, tuya
from app.core import DeviceOfflineError, DeviceRejectedError


@pytest.mark.parametrize("code", [0, -4004])
def test_miio_power_reply(monkeypatch, code):
    device = Mock()
    device.send.return_value = [{"siid": 3, "piid": 1, "code": code}]
    monkeypatch.setattr(miio, "MiotDevice", Mock(return_value=device))
    args = ("192.0.2.1", Mock(), True, "1", miio.SUPPORTED_DEVICES["cuco.plug.wp12"])
    if code:
        with pytest.raises(DeviceRejectedError):
            miio._set_power_sync(*args)
    else:
        miio._set_power_sync(*args)


def test_miio_no_switch_data(monkeypatch):
    device = Mock()
    device.send.return_value = [{"siid": 11, "piid": 4, "code": 0, "value": 10}]
    monkeypatch.setattr(miio, "MiotDevice", Mock(return_value=device))
    with pytest.raises(DeviceRejectedError):
        miio._get_status_sync("192.0.2.1", Mock(), miio.SUPPORTED_DEVICES["cuco.plug.wp12"])


@pytest.mark.parametrize("data", [None, {"dps": {"6": "other"}}, {"dps": {"16": False}}])
def test_tuya_unknown_is_not_off(monkeypatch, data):
    device = Mock()
    device.status.return_value = data
    monkeypatch.setattr(tuya, "_make_device", Mock(return_value=device))
    args = (Mock(), "192.0.2.1", tuya.DpsProfile("test", "16"))
    if data and "16" in data["dps"]:
        assert tuya._sync_probe(*args).is_on is False
    else:
        with pytest.raises(DeviceOfflineError):
            tuya._sync_probe(*args)
    device.close.assert_called_once()


def test_miio_partial_status_keeps_physical_positions(monkeypatch):
    device = Mock()
    device.send.return_value = [
        {"siid": 3, "piid": 1, "code": 0, "value": False},
        {"siid": 4, "piid": 1, "code": -4004},
        {"siid": 5, "piid": 1, "code": 0, "value": False},
    ]
    monkeypatch.setattr(miio, "MiotDevice", Mock(return_value=device))
    state = miio._get_status_sync("192.0.2.1", Mock(), miio.SUPPORTED_DEVICES["cuco.plug.wp12"])
    assert [(c.outlet_id, c.is_on) for c in state.children[:3]] == [
        ("1", False), ("2", None), ("3", False),
    ]
    assert state.is_on is None
