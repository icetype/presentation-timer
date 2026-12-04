# Third-party notices

## Recorded desk bell

The bell recording is distributed in `dist/bell-sample.js` and plays locally without an external audio request, including when the downloaded app is opened with `file://`.

- Source: **“desk bell center.mp3”** by **tonmayster** — <https://freesound.org/people/tonmayster/sounds/685111/>
- License: **CC0 1.0 Universal** — <https://creativecommons.org/publicdomain/zero/1.0/>
- Downloaded source: official high-quality 192 kbps MP3 preview — <https://cdn.freesound.org/previews/685/685111_13673198-hq.mp3>
- Source file: 65,330 bytes; SHA-256 `20a6ee14012a194a53107e5d07e233dd986d87b146474a782dce2f1b6869716e`
- Processing: decoded to 44,100 Hz mono using an equal stereo mix; applied a second-order 80 Hz high-pass filter; removed 35,456 leading frames (0.803990930 seconds) before the bell attack; applied a 22-frame linear fade-in (about 0.5 ms) and a 3,528-frame fade-out (80 ms); peak-normalized to −1 dBFS and quantized to signed little-endian PCM16. Pitch and playback speed are unchanged.
- Bundled audio: 82,932 mono frames at 44,100 Hz (1.880544218 seconds), embedded as base64 PCM16 in JavaScript.
- PCM SHA-256: `8c4a2b632a9c8844317b609b7ee8dbc42d0cdfdf91af77cfd497875b700af132`
- Bundled JavaScript: 221,809 bytes; SHA-256 `645d71164106df4ccc19727ed840c69d4c62d0a198faf2d18600b254b22ce88b`

The source and processing information are retained for provenance. The app's MIT license does not replace the recording's CC0 dedication.

## PeerJS 1.5.5

This project vendors the official standalone browser distribution of **PeerJS 1.5.5** in `dist/peerjs.min.js`.

- Upstream project: <https://github.com/peers/peerjs>
- Official npm metadata: <https://registry.npmjs.org/peerjs/1.5.5>
- Package archive: <https://registry.npmjs.org/peerjs/-/peerjs-1.5.5.tgz>
- Archive integrity verified against npm's SHA-512 value: `sha512-viMUCPDL6CSfOu0ZqVcFqbWRXNHIbv2lPqNbrBIjbFYrflebOjItJ4hPfhjnuUCstqciHVu9vVJ7jFqqKi/EuQ==`
- Archive SHA-1, also verified: `71095595151961566688b9b79eafcb0ab93bcfc2`
- Original bundle: 86,948 bytes; SHA-256 `7604d8c31bec4f134b0d15c2d80b1d095ea18af005354f439f14291fcd7b4168`
- Vendored bundle: 86,909 bytes; SHA-256 `95f57b9e94e1b96c829145b3f3ef0d04b332c9bda0567e144bed70d13712e3d0`

The only modification is removal of the `//# sourceMappingURL=peerjs.min.js.map` comment, because the source map is not shipped. All executable JavaScript is unchanged. The package was downloaded and inspected without running npm installation scripts or package code.

### PeerJS license

```text
Copyright (c) 2015 Michelle Bu and Eric Zhang, http://peerjs.com

(The MIT License)

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Included components

The published PeerJS source map identifies the following components inside its browser bundle. Their license texts are preserved below. Each license was obtained from an official npm archive and verified against that archive's registry SHA-512 integrity. The corresponding source file in each referenced release was also compared with the source embedded in PeerJS's published source map and matched exactly. These release numbers identify the license sources; they do not claim to reconstruct a complete upstream dependency lockfile.


### peerjs-js-binarypack

- License: MIT
- License source: `peerjs-js-binarypack@2.1.0` — <https://registry.npmjs.org/peerjs-js-binarypack/-/peerjs-js-binarypack-2.1.0.tgz>
- Verified archive integrity: `sha512-YIwCC+pTzp3Bi8jPI9UFKO0t0SLo6xALnHkiNt/iUFmUUZG0fEEmEyFKvjsDKweiFitzHRyhuh6NvyJZ4nNxMg==`

```text
Copyright (c) 2012 Eric Zhang, http://binaryjs.com

(The MIT License)

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```


### eventemitter3

- License: MIT
- License source: `eventemitter3@4.0.7` — <https://registry.npmjs.org/eventemitter3/-/eventemitter3-4.0.7.tgz>
- Verified archive integrity: `sha512-8guHBZCwKnFhYdHr2ysuRWErTwhoN2X8XELRlrRwpmfeY2jjuUN4taQMsULKUVo1K4DvZl+0pgfyoysHxvmvEw==`

```text
The MIT License (MIT)

Copyright (c) 2014 Arnout Kazemier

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
```


### webrtc-adapter

- License: BSD-3-Clause
- License source: `webrtc-adapter@9.0.0` — <https://registry.npmjs.org/webrtc-adapter/-/webrtc-adapter-9.0.0.tgz>
- Verified archive integrity: `sha512-014MHB84akgUv4ZvFfLoD9xAqMDWsdwuVPhJ+kEj1JLdTSGzF4Av2m8ga9ZY5ncut8/AzRpZurQN+ILkor1x0Q==`

```text
Copyright (c) 2014, The WebRTC project authors. All rights reserved.
Copyright (c) 2018, The adapter.js project authors. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

  * Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in
    the documentation and/or other materials provided with the
    distribution.

  * Neither the name of Google nor the names of its contributors may
    be used to endorse or promote products derived from this software
    without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```


### sdp

- License: MIT
- License source: `sdp@3.2.0` — <https://registry.npmjs.org/sdp/-/sdp-3.2.0.tgz>
- Verified archive integrity: `sha512-d7wDPgDV3DDiqulJjKiV2865wKsJ34YI+NDREbm+FySq6WuKOikwyNQcm+doLAZ1O6ltdO0SeKle2xMpN3Brgw==`

```text
Copyright (c) 2017 Philipp Hancke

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
```


The bundled WebRTC adapter source also carries these copyright statements, preserved from the verified PeerJS source map:

```text
Copyright (c) 2016 The WebRTC project authors. All Rights Reserved.
Copyright (c) 2017 The WebRTC project authors. All Rights Reserved.
Copyright (c) 2018 The adapter.js project authors. All Rights Reserved.
```

## QR Code Generator for JavaScript

Vendored from https://github.com/kazuhikoarase/qrcode-generator/tree/83b7e8fe3fddd3b0368dbafd6ce56995bd25e3c8.

MIT License

Copyright (c) 2009 Kazuhiko Arase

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
