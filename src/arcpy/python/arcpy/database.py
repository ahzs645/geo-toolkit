"""Layers a script opens through a database connection.

Scripts build a path such as "<any connection>.sde/WHSE_X.Y". No database is reached. A table the app read from one before
the run comes first. Otherwise a layer of the project with the table's name takes its place, whatever the connection is called
and whatever feature dataset stands between, and for a few tables the open BC layer that holds the same things."""
import re

from .app import APP
from .state import state

# A table that is not published: (its open counterpart, {field a script expects: field there}, what differs).
OPEN = {
    "WHSE_FOREST_VEGETATION.VEG_COMP_LYR_L1_POLY": ("WHSE_FOREST_VEGETATION.VEG_COMP_LYR_R1_POLY", {}, "the public inventory holds the rank 1 layer of each stand, not the tallest one. They are the same where a stand has one layer"),
    "WHSE_CADASTRE.PMBC_PARCEL_FABRIC_POLY_FA_SVW": ("WHSE_CADASTRE.PMBC_PARCEL_FABRIC_POLY_SVW", {}, "the public parcels have no owner names"),
    "WHSE_CADASTRE.CBM_INTGD_CADASTRAL_FABRIC_SVW": ("WHSE_CADASTRE.PMBC_PARCEL_FABRIC_POLY_SVW", {"OWNERSHIP_CLASS": "OWNER_TYPE"}, "owner classes are written in capitals to match, and the public parcels come from another source"),
    "WHSE_WATER_MANAGEMENT.WLS_WATER_RIGHTS_LICENCES_SV": ("WHSE_WATER_MANAGEMENT.WLS_WATER_RIGHTS_LICENCES_SP", {}, "the same licence points under a newer name"),
}


def plain(name):
    return re.sub(r"\W+", "_", str(name), flags=re.A).strip("_").lower()


def table(path):
    """The table a database path ends in, or None."""
    text = str(path).replace("\\", "/").strip("'\"").rstrip("/")
    last = text.split("/")[-1]
    return last if ".sde/" in text.lower() and not re.search(r"(?i)\.(shp|dbf|gdb|lyrx?|sde)$", last) else None


def look(path):
    """What this run has in the place of a database table."""
    name = table(path)
    if not name:
        return None
    if plain(name) in state.tables:
        return state.tables[plain(name)]
    layers = {plain(l.name): l.data for l in state.layers.values() if l.listed}
    # A layer added by its short name counts too: the part after the schema.
    for want in (plain(name), plain(name.split(".")[-1])):
        if want in layers:
            return layers[want]
    other, fields, note = OPEN.get(name.upper(), (None, {}, ""))
    d = next((layers[want] for want in (plain(other), plain(other.split(".")[-1])) if want in layers), None) if other else None
    if d is not None:
        for want, have in fields.items():
            if not d.has(want) and d.has(have):
                have = d.field(have).name
                d.fields.append(d.field(have).copy(want))
                for row in d.rows.values():
                    row[want] = row[have].upper() if isinstance(row[have], str) else row[have]
        text = "The layer %s takes the place of the database table %s: %s." % (other.split(".")[-1], name, note)
        if all(text != said for _, said in state.messages):
            state.say(1, text)
    return d


def hint(path):
    """What to do about a table that is not there."""
    name = table(path)
    other = name and OPEN.get(name.upper(), (name,))[0]
    if not name and elsewhere(path):
        return ". " + FAR
    return ". %s reaches no database: add the layer %s to the project and it takes this table's place" % (APP, other) if name else ""


FAR = "This path is on someone's own computer or network, which cannot be reached from here. Use a layer of the project instead; where the script itself names the path, that line would have to take a parameter"


def elsewhere(path):
    """Whether a path starts at a drive or a server of a Windows network."""
    return bool(re.match(r"\s*['\"]?([A-Za-z]:[\\/]|\\\\\w|//\w)", str(path)))


def connected():
    return bool(state.tables) or any(l.listed for l in state.layers.values())
