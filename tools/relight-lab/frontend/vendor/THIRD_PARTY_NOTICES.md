# Third-party notices

Virtual Light is a customized standalone derivative of third-party open-source
work. The project-level MIT license in [`LICENSE`](./LICENSE) covers the
original modifications made for this repository; the notices below preserve
the licenses and attribution of incorporated work.

## TypeGPU — Monocular Light Injection

- Project: https://github.com/software-mansion/TypeGPU
- Example: `apps/typegpu-docs/src/examples/image-processing/monocular-light-injection`
- License: MIT
- Copyright: Copyright (c) 2025 Software Mansion <swmansion.com>

This repository retains and modifies substantial portions of the TypeGPU
Monocular Light Injection example, including its browser-side depth inference,
WebGPU rendering pipeline, shaders, camera integration and demo asset.

MIT License

Copyright (c) 2025 Software Mansion <swmansion.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## clay-blog theme transition

- Project: https://github.com/laogou717/clay-blog
- License: MIT
- Copyright: Copyright (c) 2026 laogou717

The light/dark theme control in this repository is an adapted implementation
inspired by clay-blog's View Transitions API circular reveal interaction.

MIT License

Copyright (c) 2026 laogou717

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## DepthART relative-depth model bundles

- Upstream project: https://github.com/xuefeng-cvr/DepthART
- Original model host: https://huggingface.co/Fengxue93/DepthART
- Converted bundles: https://huggingface.co/reczkok/depthart-typegpu
- Pinned bundle revision: `913a7c13ddfbd48549279555d1db98172e8e5e0d`
- License: Apache License 2.0

The `.depthart` model bundles are **not committed to this Git repository**.
`npm run models` downloads a revision-pinned copy into `public/models/` and
verifies its SHA-256 checksum. Redistribution of those model assets must
preserve the Apache 2.0 license and notice in
[`public/assets/depthart/LICENSE`](./public/assets/depthart/LICENSE) and
[`public/assets/depthart/NOTICE`](./public/assets/depthart/NOTICE).
