# Print Streamer

A local scene editor and OBS Browser Source for a Creator 5 Pro. The starter scene combines the printer’s live camera, a rotating 3D view of the print, and simulated print telemetry. The server reads the printer and camera streams over the LAN.

## Run on Exodia with WSL 2 and Docker Desktop

Start Docker Desktop in Linux container mode with the WSL 2 backend. If you run Compose inside a WSL distribution, enable that distribution under **Settings → Resources → WSL Integration**. The same Compose command works from PowerShell with Docker Desktop running. [Docker Desktop WSL 2 setup](https://docs.docker.com/desktop/features/wsl/)

From the project directory on Exodia, run:

```sh
docker compose up -d --build --wait
docker compose ps
```

Open [Editor](http://127.0.0.1:4174/editor) or [Preview](http://127.0.0.1:4174/preview) on Exodia. For OBS, use `http://127.0.0.1:4173/live` on Exodia or `http://exodia:4173/live` from another machine on the LAN, with a browser source sized **1920 × 1080**. Use Exodia’s LAN IP if the name does not resolve. Set `PRINT_STREAMER_LIVE_PORT` or `PRINT_STREAMER_EDITOR_PORT` in `.env` to change the host ports. For scene CLI commands, set `PORT` to the editor port.

The editor defaults to localhost. To allow edits from a trusted LAN, add a local `compose.override.yaml` next to `compose.yaml`. Replace the example IP in both places with Exodia’s LAN IP.

```yaml
services:
  print-streamer:
    environment:
      PRINT_STREAMER_EDITOR_LAN_HOST: "192.168.1.42:4174"
    ports:
      - "192.168.1.42:4174:4174"
```

Run `docker compose up -d --build --wait` again, then open `http://192.168.1.42:4174/editor` using the configured IP. Devices that can reach this HTTP port can edit and publish scenes.

In **Connections**, enter the Moonraker and camera URLs reachable from the container and test each before saving. Use LAN addresses for services on the printer, or `host.docker.internal` for services running on Exodia. You can also seed `MOONRAKER_URL` and `CAMERA_STREAM_URL` in `.env` before the first start. Saved settings take precedence. The `app-data` volume stores connections, scenes, recordings, and generated models across container replacements. To update, refresh the checkout and rerun `docker compose up -d --build --wait`.

## Run on Windows

With Node.js 20.16 or later installed, run:

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd start
```

After the first build, use `npm.cmd start` to restart the app. Keep the server running while using OBS.

Open the editor and choose **Connections** in the top bar. Enter the **Moonraker base URL** (for example, `http://printer.local:7125/`) and the **Camera stream URL** (for example, `http://camera.local:8080/?action=stream`). Choose **Test connection** beside either address. The Moonraker test shows its version and Klipper state. The camera test opens a live MJPEG preview in the dialog. Choose **Save connections** to apply the addresses to the editor, preview, and live OBS output. Changing the Moonraker address starts a separate Layer-lapse recording for that printer.

The addresses are saved on this PC under `.print-streamer/connections.json` and are excluded from scene exports. An existing `.env` file or the environment variables `MOONRAKER_URL` and `CAMERA_STREAM_URL` supply the initial values. Saved editor settings take precedence on restart.

| Open | Purpose |
| --- | --- |
| [Editor](http://localhost:4173/editor) | Move, resize, rotate, reorder, and style widgets. Drafts save on this PC. |
| [Preview](http://localhost:4173/preview) | Inspect the saved draft at broadcast size. |
| [Live scene](http://localhost:4173/live) | Display the last published composition. A fresh installation starts with the built-in dragon scene. |

In OBS, add a **Browser** source with URL `http://localhost:4173/live`, width **1920**, and height **1080**. Choose **Publish** in the editor to update the live source. For another machine on the same network, use the LAN output URL printed at startup. Editor access is local to the host PC.

## Etched Hinge theme

To use the **Etched Hinge** broadcast frame, click the canvas dimensions to open **Scene settings**, then choose **Theme → Etched Hinge**. Select a text widget under **Printer header** for the Visor hydra crest. **Apply camera-left layout** places the header in the right column with a gutter beside the camera and arranges the X-ray, model, tool rack and progress widgets in the same undoable edit. It uses your saved camera crop, adds missing widgets and sets print progress to Moonraker. The frame follows each widget as you resize it. **Preview** shows the draft and **Publish** sends it to OBS.

## Save and restore scene files

In the editor, open **Scene files → Export scene…** to download the current canvas as a `.scene.zip`. **Import scene…** opens a ZIP as an undoable draft edit. Choose **Publish** when the imported layout is ready for OBS.

For PowerShell, run these commands from the project directory while Print Streamer is running:

```powershell
npm.cmd run scene -- export .\scenes\dragon.scene.zip
npm.cmd run scene -- export .\scenes\dragon --published
npm.cmd run scene -- import .\scenes\dragon
npm.cmd run scene -- import .\scenes\dragon.scene.zip
```

Export reads the saved draft by default. Use `--published` to capture the live layout. A path ending in `.zip` selects the archive format. A folder gives you a readable `scene.json` and any referenced artwork under `assets/`. You can edit widget properties in the JSON, replace a logo at its relative path, or keep the folder in Git. To create a ZIP yourself in PowerShell, use `Compress-Archive -Path .\scenes\dragon\* -DestinationPath .\dragon.scene.zip` so that `scene.json` sits at the archive root.

Widget images travel with the scene. Each installation supplies its own printer, camera, Layer-lapse recordings, and 3D model assets. The imported draft, including embedded artwork, must fit the editor’s 16 MiB scene limit. After a CLI import, reopen the editor to load the new draft. The CLI connects to the local server on port 4173 or the port specified in `$env:PORT`.

## Camera and scene data

The server relays the configured MJPEG feed and shares one upstream connection across viewers. Select a camera widget and choose **Crop camera** in the inspector. Drag a rectangle on the original feed or enter its bounds as percentages. **Apply crop** saves that widget’s selection in the draft. When the region and widget have different proportions, the player fits the whole selection and leaves bars around it. **Reset crop** restores the original framing after you apply it.

**Add widget → Layer status** shows the current and total layer counts reported by Moonraker. **Tool change** shows the mounted tool, active exchange or destination when available, and AFC change counts. The server shares Moonraker requests across viewers. On the Creator 5 Pro it reads physical tool presence from the toolchanger, which can report an empty carriage while Klipper still has an extruder selected. Missing fields appear as unavailable, and the widgets mark a lost connection. Existing text and progress widgets keep their demo data until you choose **Moonraker** under **Data source**. Live text bindings include current layer, total layers, active tool, change phase, nozzle temperature, and bed temperature.

Select **Layer-lapse** in the widget library or under **Camera mode** on an existing camera. Once a visible Layer-lapse is saved in the draft or published scene, the Windows server captures one JPEG for each observed print layer and one final image at completion. Keep the server running to capture layers while OBS is closed. Camera or telemetry interruptions leave gaps in the recording. Frames are stored under `.print-streamer/layer-lapse/` and retained until the next print.

In the camera inspector, **Live between replays** sets how many seconds the camera stays live after each replay. **Replay duration** includes the crossfades from live to the first frame and from the last frame back to live. Each fade takes 350 ms, or 250 ms for a one-second replay. The defaults are 60 seconds live and 5 seconds of replay. Once two frames are available, the player spreads up to 20 frames across the selected duration. **Whole-print recap** spans the first available frame to the latest. Choose **Latest 20 layers** for recent changes. The same crop applies to both.

Turn off **Show live camera label** to hide the corner caption, including **CAM 01** on a regular camera. Recorded footage still carries its **REPLAY** and layer label.

Choose **Tool rack** from the library or switch a Tool change widget’s **Layout** to **Tool rack**. The four slots show the spool colors and materials configured in AFC. The rack identifies the mounted tool and the destination during a swap when Moonraker reports them. A verified matching G-code file supplies fallback colors for tools missing an AFC color.

The local data directory `.print-streamer/` also holds the draft and published scenes, including uploaded images.

## Automatic print models

Print Streamer checks Moonraker every five seconds while the server is running, including when OBS is closed. When a print starts or the server joins a print in progress, it downloads the active G-code and builds the model, layer slices, filament interiors, and fallback images in the background. The editor, preview and OBS switch together as soon as the assets are ready. A status message appears during preparation or if the G-code cannot be converted. The 3D view shows **Waiting for a print** after cancellation and while idle. A paused job keeps its model, and a completed job shows the full model while Moonraker reports it as complete. The bundled dragon is available for preview in the Layer X-ray inspector while idle.

The server verifies the file contents and reuses an existing model for an identical reprint, including a renamed file. It keeps the four most recently used generated models under `.print-streamer/models/` and removes the temporary G-code after processing. Automatic conversion accepts files up to 256 MiB. The converter supports linear, planar extrusion in millimeters. OrcaSlicer object labels enable individual object filtering. Without labels, the model is one plate. Files without an embedded color use neutral gray until a spool color is available.

### Bundled dragon

The starter model is prepared from the OrcaSlicer G-code. The browser rotates both named dragons in their original plate positions and hides the purge tower by default. In the model inspector, **Hide duplicate objects** keeps a representative of each recognized design. **Show purge tower** controls the tower independently. The assets in `public/model/` are ready to use without access to Downloads.

To regenerate them from the original file, run:

```powershell
node model/convert.mjs "$env:USERPROFILE\Downloads\flexi magma dragon.stl_PLA_1h47m.gcode"
npm.cmd run build
```

The conversion report includes the objects, filament colors and layer heights. Matching still images cover startup and WebGL fallback for each combination of object filters.

When the active G-code matches the prepared model, the 3D model and 3D X-ray automatically use the AFC tool assignments and spool colors selected in Fluidd. For example, routing the file’s T0 to physical T3 colors the T0 deposits with T3’s spool and labels their X-ray pass **T3**. The model inspector shows the same swatches. Ghosting and the optional purge tower use the print palette too. Multiple file tools assigned to one lane share an X-ray pass.

A missing spool color falls back to the sliced color for that tool. A completed print keeps its last observed palette when Moonraker confirms the same print session.

### 3D X-ray

Select the **3D model**, turn on **Auto-rotate**, and enable **3D X-ray**. Set **Normal rotations between X-rays** to choose how often the model reveals its filaments. The default is three full-color turns followed by one X-ray turn. On the dragon, gray T0 gets the first half of that turn and white T1 gets the second. A swatch labels the active tool. Each pass shows only that filament’s planned deposits, including buried material, from the first layer through the last.

The model keeps rotating during a one-second crossfade into X-ray, between filaments, and back to the normal view. The normal rotation resumes with your live layer ghosting and opacity settings. Both views use the same framing and object filters. The cycle uses only filaments deposited on visible objects and automatically pauses when fewer than two qualify. The viewer loads the additional interior geometry when 3D X-ray is enabled. The toggle and interval are saved with the scene.

### Ghost unprinted layers

Select the 3D model in the editor. **Ghost unprinted layers** is enabled by default. **Unprinted opacity** starts at 25%. Set it to 0% to show only completed layers or to 100% for a solid model. Publish your draft to apply the setting in OBS.

As each reported layer begins, the layers below it become solid in their filament colors. The current and upcoming layers share the selected opacity. Pausing holds the rendering at the reported layer. A completed print shows the full model. Files without an unambiguous layer map also display in full.

The dragon’s G-code declares 153 layers and contains 152 distinct object heights. The viewer uses the layer numbers and physical heights recorded in the file. A tracked preview requires WebGL in the browser or OBS Browser Source.

### Layer X-ray

Choose **Add widget → Layer X-ray** for a fixed, top-down view of the whole planned slice. Moonraker selects the current layer when the G-code provides a matching layer map. Ivory lines trace walls, teal lines show infill, slate lines show surfaces, and orange lines highlight bridges. The inset includes the plate’s objects and omits the purge tower and travel moves.

In the inspector, scrub **Preview slice** to explore layers even while the printer is idle. Click a joint on the overview to center it, then adjust **Zoom** up to 12×. The arrow keys adjust the focal point. **Fit objects** restores the full plate framing. The scene saves the framing. Scrubbing affects only the editor canvas, and **Follow Moonraker** returns it to the current layer.

The converter builds the slice data alongside each 3D model. Live output shows a status message while the job is idle, the source is unverified, or Moonraker reports a layer with no matching slice.

Run `npm.cmd test` to check scene persistence, publication, LAN access boundaries, the camera relay, Moonraker file and layer tracking, and object deduplication.
