# What real QGIS and GDAL answer

`core.json`, `processing.json` and `ogr.json` hold the answers of QGIS 3.44 and its GDAL to the questions in
`core_cases.py`, `processing_cases.py` and `ogr_cases.py`. `src/qgis/conformance.test.ts` asks this package's own
Python the same questions in Node and compares (`compare.py`); the differences it lets through are listed there with
their reasons.

To add a question, put it in one of the `*_cases.py` files and write the answers down again with a QGIS installation's
own Python:

```sh
QT_QPA_PLATFORM=offscreen python tests/qgis/real.py
```

The layers and numbers in these files are made up. Raster tools aren't asked about here, since they need NumPy.
