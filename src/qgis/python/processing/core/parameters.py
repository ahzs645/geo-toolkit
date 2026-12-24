def getParameterFromString(s, context=''):
    """A parameter from `ClassName|argument|argument...`."""
    import qgis.core as core

    name, *args = s.split('|')
    if not hasattr(core, name):
        raise ValueError(f'Unknown parameter type {name}')

    def read(t):
        t = t.strip()
        low = t.lower()
        if low in ('true', 'false', 'none'):
            return {'true': True, 'false': False, 'none': None}[low]
        for kind in (int, float):
            try:
                return kind(t)
            except ValueError:
                pass
        if t.startswith('QgsProcessing') and '.' in t:
            at = core
            for part in t.split('.'):
                at = getattr(at, part)
            return at
        return [x for x in t.split(';')] if name == 'QgsProcessingParameterEnum' and ';' in t else t

    return getattr(core, name)(*map(read, args))
