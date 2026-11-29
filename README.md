# Print Streamer

A local scene editor and OBS Browser Source for a Creator 5 Pro. The starter scene combines the printer’s live camera, a rotating two-color model of the Flexi Magma Dragon, and simulated print telemetry. It runs on the Windows PC and reads the existing camera stream over the LAN.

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

In the camera inspector, **Live between replays** sets how many seconds the camera stays live after each replay. **Replay duration** sets how long the captured frames play before returning to live. The defaults are 60 seconds live and 5 seconds of replay. Once two frames are available, the player spreads up to 20 frames across the selected duration. **Whole-print recap** spans the first available frame to the latest. Choose **Latest 20 layers** for recent changes. The same crop applies to both.

Turn off **Show live camera label** to hide the corner caption, including **CAM 01** on a regular camera. Recorded footage still carries its **REPLAY** and layer label.

Choose **Tool rack** from the library or switch a Tool change widget’s **Layout** to **Tool rack**. The four slots show the spool colors and materials configured in AFC. The rack identifies the mounted tool and the destination during a swap when Moonraker reports them. A verified matching G-code file supplies fallback colors for tools missing an AFC color.

The local data directory `.print-streamer/` also holds the draft and published scenes, including uploaded images.

## Dragon asset

The starter model is prepared from the OrcaSlicer G-code. The browser rotates both named dragons in their original plate positions and hides the purge tower by default. In the model inspector, **Hide duplicate objects** keeps a representative of each recognized design. **Show purge tower** controls the tower independently. The assets in `public/model/` are ready to use without access to Downloads.

To regenerate them from the original file, run:

```powershell
node model/convert.mjs "$env:USERPROFILE\Downloads\flexi magma dragon.stl_PLA_1h47m.gcode"
npm.cmd run build
```

The converter accepts object-labeled OrcaSlicer files with linear, planar extrusion moves in millimeters. The conversion report includes the objects, filament colors and layer heights. Matching still images cover startup and WebGL fallback for each combination of object filters.

### Ghost unprinted layers

Select the 3D model in the editor. **Ghost unprinted layers** is enabled by default. **Unprinted opacity** starts at 25%. Set it to 0% to show only completed layers or to 100% for a solid model. Publish your draft to apply the setting in OBS.

The server verifies the active Moonraker file against the model’s SHA-256, so renaming the same G-code works. As each reported layer begins, the layers below it become solid in their filament colors. The current and upcoming layers share the selected opacity. Pausing holds the rendering at the reported layer. A completed print, an idle printer, a different G-code file, or unavailable telemetry displays the full model.

The dragon’s G-code declares 153 layers and contains 152 distinct object heights. The viewer uses the layer numbers and physical heights recorded in the file. A tracked preview requires WebGL in the browser or OBS Browser Source.

Run `npm.cmd test` to check scene persistence, publication, LAN access boundaries, the camera relay, Moonraker file and layer tracking, and object deduplication.
