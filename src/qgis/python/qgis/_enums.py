"""Enumerations readable both ways: `Qt.AlignLeft` (Qt 5) and `Qt.AlignmentFlag.AlignLeft` (Qt 6)."""
from enum import IntEnum, IntFlag


def scoped(cls, name, members=None, flag=False, alias=None, **more):
    members = {**(members or {}), **more}
    if isinstance(members.get('_'), str):
        names = members.pop('_').split()
        members = {**{n: i for i, n in enumerate(names)}, **members}
    made = (IntFlag if flag else IntEnum)(name, members)
    setattr(cls, name, made)
    if alias:
        setattr(cls, alias, made)
    for key, value in made.__members__.items():
        if key != 'None' and key not in cls.__dict__:
            setattr(cls, key, value)
    return made
