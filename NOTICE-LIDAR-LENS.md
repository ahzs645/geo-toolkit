# LiDAR Lens

These modules adapt formulas, constants and methods from LiDAR Lens
(https://github.com/TimDaw37/lidar-lens), which is MIT licensed:

- `src/terrain/relief.ts`: the relief views and their settings
- `src/terrain/landform.ts`, `src/terrain/water-level.ts`: measuring a mound, hollow or bank; ground below a level
- `src/terrain/skyline.ts`: the ground skyline and the sight test for summits
- `src/terrain/anaglyph.ts`: the parallax of the red-cyan picture
- `src/terrain/ground-block.ts`: the block of ground
- `src/calculations/ancient-sky.ts`: the Sun and Moon at ancient dates, and their arcs

> MIT License
>
> Copyright (c) 2026 Tim Daw
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction,
> including without limitation the rights to use, copy, modify, merge, publish, distribute,
> sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
> NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
> OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

`src/calculations/bright-stars.ts` holds no LiDAR Lens data: its positions, motions and magnitudes come
from the Yale Bright Star Catalogue, 5th revised edition (Hoffleit and Warren 1991, CDS V/50), which is
distributed freely by the catalogue's data centres.
