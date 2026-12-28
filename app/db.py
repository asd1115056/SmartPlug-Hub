"""SQLite persistence — user intent and hardware snapshot cache."""

import asyncio
import logging
from pathlib import Path
from typing import Any

from sqlalchemy import delete, event
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlmodel import Field, SQLModel, select, update
from sqlmodel.ext.asyncio.session import AsyncSession

from .migrate import upgrade

logger = logging.getLogger(__name__)

# Anchored to the repo, not the working directory, so the service starts from anywhere
DB_PATH = Path(__file__).resolve().parent.parent / "data" / "smartplug.db"


# ── Tables ────────────────────────────────────────────────────────────────────

class Device(SQLModel, table=True):
    id: str = Field(primary_key=True)   # 8-char mac hash
    mac: str = Field(unique=True, index=True)
    type: str                           # "kasa" | "miio" | "tuya"
    broadcast: str
    group_name: str | None = None
    group_color: int | None = None

    name: str | None = None             # null = fall back to hw_alias for display

    # Kasa connection credentials
    kasa_username: str | None = None
    kasa_password: str | None = None

    # MiIO connection credentials
    miio_token: str | None = None
    miio_id: str | None = None

    # Tuya connection credentials
    tuya_device_id: str | None = None     # gwId from Tuya IoT Platform
    tuya_local_key: str | None = None     # 16-char local encryption key
    tuya_product_id: str | None = None

    device_token: str | None = None       # optional on/off protection token
    is_hidden: bool = False               # hidden devices don't exist for the public API

    # Hardware snapshot — updated after each successful poll
    hw_alias: str | None = None
    hw_model: str | None = None
    hw_is_strip: bool = False
    last_known_ip: str | None = None    # non-authoritative, speeds up reconnect


class Outlet(SQLModel, table=True):
    device_id: str = Field(foreign_key="device.id", primary_key=True)
    outlet_id: str = Field(primary_key=True)  # Kasa: child.device_id / MiIO: str(index)
    name: str                           # only exists when user has explicitly renamed this outlet


class OutletToken(SQLModel, table=True):
    __tablename__ = "outlet_token"
    device_id: str = Field(foreign_key="device.id", primary_key=True)
    outlet_id: str = Field(primary_key=True)
    token: str


# ── Database ──────────────────────────────────────────────────────────────────

async def _group_color(session: AsyncSession, name: str | None, device_id: str) -> int | None:
    """Called after a write acquires SQLite's writer lock. Count groups, not devices."""
    if not name:
        return None
    usage = [0] * 12
    groups = await session.exec(
        select(Device.group_name, Device.group_color).where(Device.id != device_id).distinct()
    )
    for group, slot in groups:
        if slot is not None:
            if group == name:
                return slot
            usage[slot] += 1
    return usage.index(min(usage))


class Database:
    """Async SQLite database. One instance per application lifetime."""

    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self._path = path
        self._engine: AsyncEngine = create_async_engine(
            f"sqlite+aiosqlite:///{path}", echo=False
        )

        @event.listens_for(self._engine.sync_engine, "connect")
        def _set_pragma(dbapi_conn, _record) -> None:
            cursor = dbapi_conn.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA journal_mode=WAL")   # concurrent reads during writes
            cursor.execute("PRAGMA busy_timeout=5000")  # retry for 5s before raising
            cursor.close()

    async def initialize(self) -> None:
        """Create or migrate the schema (app/migrations) before any other access."""
        await asyncio.to_thread(upgrade, self._path)

    async def close(self) -> None:
        await self._engine.dispose()

    # ── Device ────────────────────────────────────────────────────────────────

    async def get_devices(self) -> list[Device]:
        async with AsyncSession(self._engine) as session:
            return list((await session.exec(select(Device))).all())

    async def get_device(self, device_id: str) -> Device | None:
        async with AsyncSession(self._engine) as session:
            return await session.get(Device, device_id)

    async def add_device(self, device: Device) -> Device:
        async with AsyncSession(self._engine) as session:
            stmt = insert(Device).values(**device.model_dump(exclude={"group_color"})).on_conflict_do_nothing()
            result = await session.exec(stmt)
            if not result.rowcount:
                raise ValueError(f"Device with MAC '{device.mac}' or ID '{device.id}' already exists")
            device.group_color = await _group_color(session, device.group_name, device.id)
            if device.group_color is not None:
                await session.exec(
                    update(Device).where(Device.id == device.id).values(group_color=device.group_color)
                )
            await session.commit()
            return device

    async def remove_device(self, device_id: str) -> None:
        async with AsyncSession(self._engine) as session:
            for outlet in (await session.exec(select(Outlet).where(Outlet.device_id == device_id))).all():
                await session.delete(outlet)
            for ot in (await session.exec(select(OutletToken).where(OutletToken.device_id == device_id))).all():
                await session.delete(ot)
            device = await session.get(Device, device_id)
            if device:
                await session.delete(device)
            await session.commit()

    async def update_device(self, device_id: str, fields: dict[str, Any]) -> Device | None:
        """Set the given columns on one device row; returns the updated row."""
        async with AsyncSession(self._engine) as session:
            device = await session.get(Device, device_id)
            if device is None:
                return None
            regroup = "group_name" in fields and fields["group_name"] != device.group_name
            for column, value in fields.items():
                setattr(device, column, value)
            if regroup:
                await session.flush()
                device.group_color = await _group_color(session, device.group_name, device.id)
            await session.commit()
            await session.refresh(device)
            return device

    async def update_device_hw(
        self,
        device_id: str,
        *,
        hw_alias: str | None,
        hw_model: str | None,
        hw_is_strip: bool,
    ) -> None:
        """Update the hardware snapshot after a successful poll."""
        async with AsyncSession(self._engine) as session:
            device = await session.get(Device, device_id)
            if device:
                device.hw_alias = hw_alias
                device.hw_model = hw_model
                device.hw_is_strip = hw_is_strip
                session.add(device)
                await session.commit()

    # ── Outlet ────────────────────────────────────────────────────────────────

    async def get_all_outlet_names(self) -> dict[str, dict[str, str]]:
        """Return {device_id: {outlet_id: name}} for all user-set outlet names."""
        async with AsyncSession(self._engine) as session:
            rows = (await session.exec(select(Outlet))).all()
            names: dict[str, dict[str, str]] = {}
            for row in rows:
                names.setdefault(row.device_id, {})[row.outlet_id] = row.name
            return names

    async def set_outlet_name(self, device_id: str, outlet_id: str, name: str) -> None:
        async with AsyncSession(self._engine) as session:
            stmt = insert(Outlet).values(device_id=device_id, outlet_id=outlet_id, name=name)
            await session.exec(stmt.on_conflict_do_update(
                index_elements=["device_id", "outlet_id"], set_={"name": name},
            ))
            await session.commit()

    async def get_outlet_token(self, device_id: str, outlet_id: str) -> str | None:
        async with AsyncSession(self._engine) as session:
            row = await session.get(OutletToken, (device_id, outlet_id))
            return row.token if row else None

    async def get_all_outlet_tokens(self) -> dict[str, dict[str, str]]:
        """Return {device_id: {outlet_id: token}} for all outlet tokens."""
        async with AsyncSession(self._engine) as session:
            rows = (await session.exec(select(OutletToken))).all()
            result: dict[str, dict[str, str]] = {}
            for row in rows:
                result.setdefault(row.device_id, {})[row.outlet_id] = row.token
            return result

    async def set_outlet_token(self, device_id: str, outlet_id: str, token: str | None) -> None:
        async with AsyncSession(self._engine) as session:
            if token is None:
                await session.exec(delete(OutletToken).where(
                    OutletToken.device_id == device_id, OutletToken.outlet_id == outlet_id,
                ))
            else:
                stmt = insert(OutletToken).values(device_id=device_id, outlet_id=outlet_id, token=token)
                await session.exec(stmt.on_conflict_do_update(
                    index_elements=["device_id", "outlet_id"], set_={"token": token},
                ))
            await session.commit()
