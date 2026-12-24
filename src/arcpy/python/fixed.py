"""Finds the geodatabases a script names by a fixed path on its author's computer or server."""
import ast
import re


def folded(node, held):
    """The text an expression stands for, as far as it can be told without running it."""
    if isinstance(node, ast.Constant):
        return node.value if isinstance(node.value, str) else None
    if isinstance(node, ast.Name):
        return held.get(node.id)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        both = folded(node.left, held), folded(node.right, held)
        return None if None in both else "".join(both)
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "join" and len(node.args) > 1:
        parts = [folded(a, held) for a in node.args]
        return None if None in parts else "/".join([parts[0].rstrip("\\/"), *parts[1:]])
    return None


def geodatabases(text):
    """{geodatabase: [what the script opens in it by a fixed name]}, of those with a full path."""
    try:
        tree = ast.parse(text.lstrip("\ufeff"))
    except (SyntaxError, ValueError):
        return {}
    held = {}
    for node in sorted((n for n in ast.walk(tree) if isinstance(n, ast.Assign)), key=lambda n: n.lineno):
        for target in node.targets:
            if isinstance(target, ast.Name):
                # A name with two values stands for neither.
                held[target.id] = folded(node.value, held) if target.id not in held else None
    out = {}
    for node in ast.walk(tree):
        path = folded(node, held) if isinstance(node, (ast.Constant, ast.BinOp, ast.Call)) else None
        found = path and "\n" not in path and re.fullmatch(r"((?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]).*?\.gdb)(?:[\\/]+(.+))?", path, re.I)
        if found:
            inside = out.setdefault(next((g for g in out if g.lower() == found[1].lower()), found[1]), [])
            if found[2] and found[2] not in inside:
                inside.append(found[2])
    return out
