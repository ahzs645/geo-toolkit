"""Paths written for Windows. A script joins its folder and a file's name with a backslash and hands that to Python itself,
which in a browser takes the backslash for a letter."""
import builtins
import functools
import io
import ntpath
import os


def settled(path):
    """The path with slashes, where that is a file or a new one in a folder that is there. Any other stays one odd name."""
    if not isinstance(path, str) or "\\" not in path or _seen(path):
        return path
    slashed = path.replace("\\", "/")
    return slashed if _seen(slashed) or _seen(os.path.dirname(slashed) or ".") else path


def _seen(path, stat=os.lstat):
    try:
        stat(path)
        return True
    except (OSError, ValueError):
        return False


def _with(f, places=1):
    @functools.wraps(f)
    def call(*args, **more):
        return f(*(settled(a) for a in args[:places]), *args[places:], **more)
    return call


def accept():
    if hasattr(os.stat, "__wrapped__"):
        return
    for name in ("stat", "lstat", "access", "remove", "unlink", "mkdir", "rmdir", "listdir", "scandir", "utime"):
        setattr(os, name, _with(getattr(os, name)))
    for name in ("rename", "replace"):
        setattr(os, name, _with(getattr(os, name), 2))
    into = os.chdir
    # The project's geodatabase is no folder here, so the paths of a script that goes into it stay as they are.
    os.chdir = functools.wraps(into)(lambda path: None if str(path).lower().endswith(".gdb") and not _seen(path) else into(settled(path)))
    make = os.makedirs
    os.makedirs = functools.wraps(make)(lambda name, *args, **more: make(name.replace("\\", "/") if isinstance(name, str) else name, *args, **more))
    builtins.open = io.open = _with(io.open)
    for name in ("split", "basename", "dirname"):
        here, windows = getattr(os.path, name), getattr(ntpath, name)
        setattr(os.path, name, functools.wraps(here)(lambda p, here=here, windows=windows: windows(p) if isinstance(p, str) and "\\" in p else here(p)))
