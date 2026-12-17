"""Relax os.mkdir's mode so sandboxed temp dirs stay writable on Windows."""
import os

_mkdir = os.mkdir


def _mkdir_relaxed(path, mode=0o777, *, dir_fd=None):
    if dir_fd is None:
        return _mkdir(path)
    return _mkdir(path, dir_fd=dir_fd)


os.mkdir = _mkdir_relaxed
