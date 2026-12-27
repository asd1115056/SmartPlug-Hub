"""Per-device command queue with deduplication, rate limiting, and session timeout."""

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from .core import (
    DeviceBackend, DeviceConfig, DeviceNotFoundError, DeviceOfflineError, DeviceRejectedError,
    DeviceState,
)

logger = logging.getLogger(__name__)

Action = Callable[[DeviceBackend, DeviceConfig], Awaitable[Any]]


@dataclass
class Command:
    action: Action
    future: asyncio.Future[Any]
    dedup_key: tuple[str | None, bool] | None


class DeviceQueue:
    """Serializes commands for one device; manages the backend TCP session lifecycle."""

    def __init__(
        self,
        device_id: str,
        backend: DeviceBackend,
        get_config: Callable[[], Awaitable[DeviceConfig]],
        *,
        on_state: Callable[[DeviceState], None] | None = None,
        on_offline: Callable[[], None] | None = None,
    ) -> None:
        self._on_state = on_state
        self._on_offline = on_offline
        self._device_id = device_id
        self._backend = backend
        # Awaited per command, inside the serialized run: config edits apply without a rebuild,
        # and the owner can resolve a missing IP before the backend sees the config
        self._get_config = get_config
        self._queue: asyncio.Queue[Command] = asyncio.Queue()
        self._pending: list[Command] = []
        self._processor: asyncio.Task[None] | None = None
        self._executing: bool = False
        self._last_cmd_time: float = 0.0
        self._is_closed: bool = False

    def submit(self, outlet_id: str | None, on: bool) -> asyncio.Future[DeviceState]:
        """Enqueue a power command and return a future. Merges into an identical pending one."""
        dedup_key = (outlet_id, on)
        # Only the latest pending command for this outlet may absorb the new one: merging past
        # an opposite command (on, off, on) would run on→off and leave the outlet off
        latest = next(
            (c for c in reversed(self._pending) if c.dedup_key and c.dedup_key[0] == outlet_id),
            None,
        )
        if latest is not None and latest.dedup_key == dedup_key:
            return latest.future

        async def action(backend: DeviceBackend, config: DeviceConfig) -> DeviceState:
            await backend.set_power(config, outlet_id, on)
            return await backend.probe(config)

        logger.debug("[%s] command queued outlet=%s on=%s", self._device_id, outlet_id, on)
        return self._enqueue(action, dedup_key)

    def run(self, action: Action) -> asyncio.Future[Any]:
        """Enqueue an arbitrary backend operation, serialized against power commands and polling."""
        logger.debug("[%s] operation queued", self._device_id)
        return self._enqueue(action, dedup_key=None)

    def _enqueue(
        self, action: Action, dedup_key: tuple[str | None, bool] | None,
    ) -> asyncio.Future[Any]:
        if self._is_closed:
            raise DeviceNotFoundError(self._device_id)
        future: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        cmd = Command(action=action, future=future, dedup_key=dedup_key)
        self._pending.append(cmd)
        self._queue.put_nowait(cmd)

        if self._processor is None or self._processor.done():
            self._processor = asyncio.create_task(self._run())
            logger.debug("[%s] processor started", self._device_id)

        return future

    def is_active(self) -> bool:
        """True while a command is actively executing (not just idle session hold)."""
        return self._executing

    async def close(self) -> None:
        """Close for good (device removed or app stopping): fail every pending command."""
        self._is_closed = True
        # Drain before cancelling so the processor's teardown finds nothing to restart for
        while not self._queue.empty():
            future = self._queue.get_nowait().future
            if not future.done():
                future.set_exception(DeviceNotFoundError(self._device_id))
        self._pending.clear()
        if self._processor and not self._processor.done():
            self._processor.cancel()
            try:
                await self._processor
            except asyncio.CancelledError:
                pass

    # ── Processor ─────────────────────────────────────────────────────────────

    async def _run(self) -> None:
        logger.debug(
            "[%s] processor running (session_timeout=%.0fs)",
            self._device_id, self._backend.session_timeout,
        )
        try:
            while True:
                cmd = await self._next_command()
                if cmd is None:
                    break   # session idle timeout or empty stateless queue

                try:
                    self._pending.remove(cmd)
                except ValueError:
                    pass

                await self._execute(cmd)

        finally:
            await self._backend.close()
            logger.debug("[%s] processor exited", self._device_id)

            # Restart if commands arrived during an idle-timeout teardown
            if not self._queue.empty() and not self._is_closed:
                logger.debug("[%s] commands pending — restarting processor", self._device_id)
                self._processor = asyncio.create_task(self._run())

    async def _next_command(self) -> Command | None:
        timeout = self._backend.session_timeout
        if timeout > 0:
            # Stateful (Kasa): hold session open waiting for next command
            try:
                return await asyncio.wait_for(self._queue.get(), timeout=timeout)
            except asyncio.TimeoutError:
                logger.debug(
                    "[%s] session idle after %.0fs — closing",
                    self._device_id, self._backend.session_timeout,
                )
                return None
        else:
            # Stateless (MiIO, Tuya): drain queue immediately then exit
            try:
                return self._queue.get_nowait()
            except asyncio.QueueEmpty:
                return None

    async def _execute(self, cmd: Command) -> None:
        try:
            # Once dequeued, close() relies on this cancellation handler even while waiting.
            await self._rate_limit()
            logger.debug("[%s] executing command", self._device_id)
            self._executing = True
            # Publish once in execution order, even if all callers disconnected.
            try:
                result = await cmd.action(self._backend, await self._get_config())
            except DeviceOfflineError:
                if self._on_offline:
                    self._on_offline()
                raise
            if self._on_state and isinstance(result, DeviceState):
                self._on_state(result)
            if not cmd.future.done():
                cmd.future.set_result(result)
            logger.debug("[%s] command completed", self._device_id)
        except asyncio.CancelledError:
            # Only close() cancels the processor. Fail the caller with a real error rather than
            # cancelling its future: CancelledError must mean "you were cancelled", or awaiting
            # callers like the poll loop's gather() tear themselves down.
            logger.info("[%s] command aborted — queue closed", self._device_id)
            if not cmd.future.done():
                cmd.future.set_exception(DeviceNotFoundError(self._device_id))
            raise
        except DeviceOfflineError as e:
            logger.info("[%s] device offline: %s", self._device_id, e)
            if not cmd.future.done():
                cmd.future.set_exception(e)
        except DeviceRejectedError as e:
            logger.info("[%s] device rejected command: %s", self._device_id, e)
            if not cmd.future.done():
                cmd.future.set_exception(e)
        except ValueError as e:
            if not cmd.future.done():
                cmd.future.set_exception(e)
        except Exception as e:
            logger.exception("[%s] unexpected error executing command", self._device_id)
            if not cmd.future.done():
                cmd.future.set_exception(e)
        finally:
            self._executing = False

    async def _rate_limit(self) -> None:
        interval = self._backend.command_interval
        if not interval:
            return
        wait = interval - (time.monotonic() - self._last_cmd_time)
        if wait > 0:
            await asyncio.sleep(wait)
        self._last_cmd_time = time.monotonic()
