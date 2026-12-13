#!/usr/bin/env python3
"""Private inter-process exclusion and atomic commit for the verified ledger."""

from __future__ import annotations

import contextlib
import hashlib
import os
from pathlib import Path
import secrets
import stat
import threading
from typing import Iterator


class LedgerLockError(OSError):
    """The shared ledger cannot be locked or committed safely."""


class LedgerBusyError(LedgerLockError):
    """Another supported ledger writer owns the transaction lock."""


class LedgerSession:
    """A ledger handle valid only inside its owning exclusion context."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._active = True
        self._snapshot: bytes | None | object = _UNREAD

    def read_bytes(self) -> bytes | None:
        self._require_active()
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            raw = None
        self._snapshot = raw
        return raw

    def assert_unchanged(self) -> None:
        self._require_active()
        if self._snapshot is _UNREAD:
            raise LedgerLockError("ledger must be read before its unchanged check")
        try:
            current = self.path.read_bytes()
        except FileNotFoundError:
            current = None
        if current != self._snapshot:
            raise LedgerLockError("ledger changed while preparing review or refresh; retry after checking it")

    def commit_bytes(self, content: bytes) -> None:
        self._require_active()
        if self._snapshot is _UNREAD:
            raise LedgerLockError("ledger must be read before commit")
        self.assert_unchanged()
        if content == self._snapshot:
            return
        _commit_ledger(self.path, content)
        self._snapshot = content

    def _require_active(self) -> None:
        if not self._active:
            raise LedgerLockError("ledger session is no longer active")


_UNREAD = object()
_HELD: dict[str, object] = {}
_HELD_GUARD = threading.Lock()


def _canonical(path: Path) -> Path:
    return path.resolve(strict=False)


@contextlib.contextmanager
def locked_ledger(path: Path) -> Iterator[LedgerSession]:
    """Exclusively guard a complete ledger read/modify/commit transaction.

    POSIX uses a non-blocking advisory flock on the existing parent directory;
    Windows uses a named kernel mutex keyed by the canonical ledger path. Both
    are released by the OS when the owning process exits. No marker lock file
    is created, and contention is reported instead of waiting or overwriting.
    Callers must do every ledger read and write inside this context.
    """
    ledger = _canonical(Path(path))
    parent = ledger.parent
    if not parent.is_dir():
        raise LedgerLockError(f"ledger parent directory does not exist: {parent}")

    # Windows mutexes are recursive for their owning thread. Reject nested
    # transactions locally too, so a callback cannot commit over its caller.
    identity = os.path.normcase(str(ledger))
    owner = object()
    try:
        with _HELD_GUARD:
            if identity in _HELD:
                raise LedgerBusyError(f"ledger is busy: {ledger}")
            _HELD[identity] = owner
        if os.name == "nt":
            exclusion = _windows_mutex(ledger)
        elif os.name == "posix":
            exclusion = _posix_directory_lock(parent)
        else:
            raise LedgerLockError(f"unsupported platform for ledger locking: {os.name}")
        with exclusion:
            session = LedgerSession(ledger)
            try:
                yield session
            finally:
                session._active = False
    finally:
        with _HELD_GUARD:
            if _HELD.get(identity) is owner:
                del _HELD[identity]


@contextlib.contextmanager
def _posix_directory_lock(parent: Path) -> Iterator[None]:
    import errno
    import fcntl

    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
    try:
        descriptor = os.open(parent, flags)
    except OSError as error:
        raise LedgerLockError(f"cannot open ledger lock directory {parent}: {error}") from error
    acquired = False
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            acquired = True
        except OSError as error:
            if error.errno in {errno.EACCES, errno.EAGAIN, getattr(errno, "EWOULDBLOCK", errno.EAGAIN)}:
                raise LedgerBusyError(f"ledger is busy: {parent}") from error
            raise LedgerLockError(f"cannot lock ledger directory {parent}: {error}") from error
        yield
    finally:
        try:
            if acquired:
                fcntl.flock(descriptor, fcntl.LOCK_UN)
        finally:
            os.close(descriptor)


@contextlib.contextmanager
def _windows_mutex(ledger: Path) -> Iterator[None]:
    import ctypes
    from ctypes import wintypes

    identity = os.path.normcase(os.path.normpath(str(ledger)))
    suffix = hashlib.sha256(identity.encode("utf-8")).hexdigest()
    name = f"Global\\zroutery-docs-verified-{suffix}"
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    create_mutex = kernel32.CreateMutexW
    create_mutex.argtypes = (wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR)
    create_mutex.restype = wintypes.HANDLE
    wait_for = kernel32.WaitForSingleObject
    wait_for.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    wait_for.restype = wintypes.DWORD
    release = kernel32.ReleaseMutex
    release.argtypes = (wintypes.HANDLE,)
    release.restype = wintypes.BOOL
    close = kernel32.CloseHandle
    close.argtypes = (wintypes.HANDLE,)
    close.restype = wintypes.BOOL

    handle = create_mutex(None, False, name)
    if not handle:
        error = ctypes.get_last_error()
        raise LedgerLockError(f"cannot create ledger mutex: {ctypes.WinError(error)}")

    acquired = False
    try:
        result = wait_for(handle, 0)
        if result == 0x00000102:  # WAIT_TIMEOUT
            raise LedgerBusyError(f"ledger is busy: {ledger}")
        if result in (0x00000000, 0x00000080):  # WAIT_OBJECT_0 / WAIT_ABANDONED
            acquired = True
        elif result == 0xFFFFFFFF:  # WAIT_FAILED
            error = ctypes.get_last_error()
            raise LedgerLockError(f"cannot wait for ledger mutex: {ctypes.WinError(error)}")
        else:
            raise LedgerLockError(f"unexpected ledger mutex wait result: 0x{result:08x}")
        yield
    finally:
        try:
            if acquired and not release(handle):
                error = ctypes.get_last_error()
                raise LedgerLockError(f"cannot release ledger mutex: {ctypes.WinError(error)}")
        finally:
            close(handle)


def _create_temporary(path: Path) -> tuple[int, Path]:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
    for _ in range(20):
        candidate = path.parent / f".{path.name}.{secrets.token_hex(12)}.tmp"
        try:
            # The mode is filtered by the process umask, matching normal file creation.
            return os.open(candidate, flags, 0o666), candidate
        except FileExistsError:
            continue
    raise LedgerLockError(f"cannot allocate a temporary ledger beside {path}")


def _commit_ledger(path: Path, content: bytes) -> None:
    """Atomically replace bytes while the caller owns ``locked_ledger``.

    The temporary is created beside the ledger so replacement stays on one
    filesystem. Exceptions remove it; a process crash can leave only an
    unreferenced randomly named temporary, never a lock marker.
    """
    path = _canonical(Path(path))
    try:
        current = path.stat()
    except FileNotFoundError:
        current = None
    if current is not None and not stat.S_ISREG(current.st_mode):
        raise LedgerLockError(f"verified ledger is not a regular file: {path}")

    descriptor, temporary = _create_temporary(path)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        if current is not None:
            os.chmod(temporary, stat.S_IMODE(current.st_mode))
        _replace(temporary, path, current is not None)
        temporary = None
        if os.name == "posix":
            directory = None
            try:
                directory = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
                os.fsync(directory)
            except OSError as error:
                raise LedgerLockError(f"cannot durably commit verified ledger: {error}") from error
            finally:
                if directory is not None:
                    os.close(directory)
    finally:
        if temporary is not None:
            with contextlib.suppress(FileNotFoundError):
                temporary.unlink()


def _replace(temporary: Path, path: Path, exists: bool) -> None:
    if os.name != "nt":
        os.replace(temporary, path)
        return

    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    if exists:
        replace_file = kernel32.ReplaceFileW
        replace_file.argtypes = (
            wintypes.LPCWSTR,
            wintypes.LPCWSTR,
            wintypes.LPCWSTR,
            wintypes.DWORD,
            wintypes.LPVOID,
            wintypes.LPVOID,
        )
        replace_file.restype = wintypes.BOOL
        if not replace_file(str(path), str(temporary), None, 0, None, None):
            error = ctypes.get_last_error()
            raise LedgerLockError(f"cannot atomically replace verified ledger: {ctypes.WinError(error)}")
        return

    move_file = kernel32.MoveFileExW
    move_file.argtypes = (wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD)
    move_file.restype = wintypes.BOOL
    # MOVEFILE_WRITE_THROUGH; the destination is not expected to exist here.
    if not move_file(str(temporary), str(path), 0x00000008):
        error = ctypes.get_last_error()
        raise LedgerLockError(f"cannot atomically create verified ledger: {ctypes.WinError(error)}")
