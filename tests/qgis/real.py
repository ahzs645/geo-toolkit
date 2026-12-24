"""Writes down what real QGIS and GDAL answer: `python real.py` inside a QGIS 3.44 installation."""

import json
import os
import sys
import tempfile

sys.dont_write_bytecode = True
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)

from qgis.core import QgsApplication  # noqa: E402

app = QgsApplication([], False)
app.initQgis()
from processing.core.Processing import Processing  # noqa: E402

Processing.initialize()
import core_cases  # noqa: E402
import ogr_cases  # noqa: E402
import processing_cases  # noqa: E402

with tempfile.TemporaryDirectory() as folder:
    answers = {'core': core_cases.main(), 'processing': processing_cases.main(), 'ogr': list(ogr_cases.main(folder).items())}
for name, rows in answers.items():
    with open(os.path.join(here, f'{name}.json'), 'w', encoding='utf-8') as f:
        f.write('[\n' + ',\n'.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) for r in rows) + '\n]\n')
os._exit(0)
