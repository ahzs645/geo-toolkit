import functools
import re


@functools.total_ordering
class Version:
    def __init__(self, text=None):
        if text is not None:
            self.parse(text)

    def __str__(self):
        return self.vstring

    def __repr__(self):
        return f"{type(self).__name__} ('{self}')"

    def _other(self, v):
        return v if isinstance(v, Version) else type(self)(v)

    def __eq__(self, v):
        return self._key() == self._other(v)._key()

    def __lt__(self, v):
        return self._key() < self._other(v)._key()


class StrictVersion(Version):
    """`1.2`, `1.2.3`, `1.2a1`: two or three numbers, and an alpha or beta number."""

    def parse(self, text):
        m = re.fullmatch(r'(\d+)\.(\d+)(?:\.(\d+))?(?:([ab])(\d+))?', text)
        if not m:
            raise ValueError(f"invalid version number '{text}'")
        self.vstring, self.version = text, (int(m[1]), int(m[2]), int(m[3] or 0))
        self.prerelease = (m[4], int(m[5])) if m[4] else None

    def _key(self):
        return self.version, self.prerelease or ('z', 0)


class LooseVersion(Version):
    """Anything: numbers and words in the order they come."""

    def parse(self, text):
        self.vstring = text
        self.version = [int(p) if p.isdigit() else p for p in re.findall(r'\d+|[a-z]+|[^\d.a-z]+', text)]

    def _key(self):
        return self.version
