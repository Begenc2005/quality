# Models

The model files are not stored in git. `python3 scripts/fetch_components.py engine`
downloads the official Real-ESRGAN release, checks its SHA-256 and puts these files here:

| Mode in the app | Files | Size | Made for |
| --- | --- | --- | --- |
| Photo | `realesrgan-x4plus.param/.bin` | 33 MB | real photographs |
| Illustration | `realesrgan-x4plus-anime.param/.bin` | 9 MB | drawings and anime |
| Fast | `realesr-animevideov3-x4.param/.bin` | 1.2 MB | speed; trained on animation |

Both apps ship exactly these files. The x2 and x3 versions of `realesr-animevideov3`
are left out on purpose: Safelight always enlarges 4x and then scales down with a
Lanczos filter, so they would never be used.
