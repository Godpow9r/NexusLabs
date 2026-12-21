# Icons

`tauri.conf.json` lists these files, and all four exist:

| File | Size | Use |
| --- | --- | --- |
| `32x32.png` | 32 × 32 | Window and taskbar icon |
| `128x128.png` | 128 × 128 | App list |
| `128x128@2x.png` | 256 × 256 | High-density screens |
| `icon.ico` | 16, 24, 32, 48, 64, 128, 256 | Windows executable and MSI installer |

They come from `brand/icon-tile-blue.svg`: the Nexus Labs mark, white, on the
brand blue rounded tile. The tile keeps the mark visible on light and dark
taskbars.

If the brand changes, regenerate the set from `nexus-link/`:

```bash
npx @tauri-apps/cli icon ../brand/icon-tile-blue.svg
```

That command writes extra sizes that this config does not use. Keep the four
files above and delete the rest.
