"""Enumerations readable both ways: `Qt.AlignLeft` (Qt 5) and `Qt.AlignmentFlag.AlignLeft` (Qt 6).

`_constants.txt` lists every name and number QGIS and Qt give to theirs. A line `E Class.Name[*] A=1 B C` is one enumeration (`*`
for flags, a number left out is one more than the last), and `C Class ...` the names a class only borrows from
elsewhere (`^Base`: all of that class's).
"""
import os
from enum import IntEnum, IntFlag

_listed, _borrowed, _made = {}, {}, {}
with open(os.path.join(os.path.dirname(__file__), '_constants.txt'), encoding='utf-8') as _file:
    for _line in _file:
        _kind, _name, _rest = (*_line.rstrip('\n').split(' ', 2), '')[:3]
        if _kind == 'E':
            _listed[_name.rstrip('*')] = (_name.endswith('*'), _rest)
        elif _kind == 'C':
            _borrowed[_name] = _rest.split(' ')


def _members(text):
    out, last = {}, -1
    for word in text.split(' '):
        key, _, number = word.partition('=')
        last = int(number) if number else last + 1
        out[key] = last
    return out


def scoped(cls, name, members=None, flag=False, alias=None, owner=None, **more):
    members = {**(members or {}), **more}
    if isinstance(members.get('_'), str):
        names = members.pop('_').split()
        members = {**{n: i for i, n in enumerate(names)}, **members}
    known = _listed.get(f'{owner or cls.__name__}.{name}')
    if known:
        flag = flag or known[0]
        members.update(_members(known[1]))
    made = (IntFlag if flag else IntEnum)(name, members)
    _made[f'{owner or cls.__name__}.{name}'] = made
    setattr(cls, name, made)
    if alias:
        setattr(cls, alias, made)
    if flag and not name.endswith('s') and name + 's' not in cls.__dict__:
        setattr(cls, name + 's', made)
    for key, value in made.__members__.items():
        if key != 'None' and isinstance(cls.__dict__.get(key, 0), int) and not isinstance(cls.__dict__.get(key), (IntEnum, IntFlag)):
            setattr(cls, key, value)
    return made


def _enumeration(full):
    made = _made.get(full)
    if made is None and full in _listed:
        flag, words = _listed[full]
        made = _made[full] = (IntFlag if flag else IntEnum)(full.rpartition('.')[2], _members(words))
    return made


def complete(names):
    """Gives the classes in `names` (a module's `globals()`) every enumeration of theirs that the code didn't spell out."""
    ours = {k: v for k, v in names.items() if isinstance(v, type) and v.__name__ == k and v.__module__ == names['__name__']}
    for full in _listed:
        owner, _, name = full.partition('.')
        if owner in ours and '.' not in name and full not in _made:
            scoped(ours[owner], name)
    for owner, words in _borrowed.items():
        cls = ours.get(owner)
        for word in words if cls else ():
            if word[0] == '^':  # a real base class that isn't one here
                for full in _listed:
                    if full.startswith(word[1:] + '.'):
                        made = _enumeration(full)
                        for key, value in ((full.rpartition('.')[2], made), *made.__members__.items()):
                            if not hasattr(cls, key) and key != 'None':
                                setattr(cls, key, value)
                continue
            source, more, keys = word.partition('>')
            if more:
                made = _enumeration(source)
                if made is None:
                    continue
                for key, value in made.__members__.items() if keys == '*' else (k.partition(':')[::2] for k in keys.split(',')):
                    value = value if keys == '*' else made(int(value)) if value else made[key]
                    if isinstance(cls.__dict__.get(key, 0), int):
                        setattr(cls, key, value)
                    if key not in made.__members__:  # QGIS gives the old names to the enumeration as well
                        setattr(made, key, value)
                continue
            key, _, source = word.partition('=')
            value = int(source) if source.lstrip('-').isdigit() else _enumeration(source)
            if value is not None and (isinstance(value, type) or isinstance(cls.__dict__.get(key, 0), int)):
                if isinstance(cls.__dict__.get(key), type) and not issubclass(cls.__dict__[key], int):
                    continue
                setattr(cls, key, value)
                if isinstance(value, type) and issubclass(value, IntFlag) and not key.endswith('s'):
                    setattr(cls, key + 's', value)
