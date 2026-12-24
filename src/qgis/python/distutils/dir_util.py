import os
import shutil


def copy_tree(src, dst, **_):
    shutil.copytree(src, dst, dirs_exist_ok=True)
    return [os.path.join(r, f) for r, _, fs in os.walk(dst) for f in fs]


def remove_tree(directory, **_):
    shutil.rmtree(directory)


def mkpath(name, **_):
    os.makedirs(name, exist_ok=True)
    return [name]
