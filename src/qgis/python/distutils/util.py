def strtobool(text):
    if text.lower() in ('y', 'yes', 't', 'true', 'on', '1'):
        return 1
    if text.lower() in ('n', 'no', 'f', 'false', 'off', '0'):
        return 0
    raise ValueError(f'invalid truth value {text!r}')
