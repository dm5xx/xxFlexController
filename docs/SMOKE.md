# Release smoke checklist

Run before shipping `rh.zip` / tagging a release.

## Build

- [ ] `npm test` passes (unit/API, no hardware)
- [ ] `npm run test:hw` — MIDI listed + Flex TCP (also runs automatically as `prebuild`)
- [ ] `npm run test:flex` — optional live VFO/mode/filter/volume/RIT/XIT/RXANT/panBW/PTT vs Flex status (manual; needs GUI)
- [ ] `npm run build` succeeds (bumps OverlayText Build `yyyymmddxx`, packs `rh.zip`, copies root `xxHercules.exe`)
- [ ] `rh.zip` contains `xxHercules.exe` and `public/` (configs, `hercules.xlsx`, assets)
- [ ] Project root also has `xxHercules.exe` after build
- [ ] Overlay / `public/global.json` shows new Build id; Version only changes with `npm run build -- --version=x.y`

## App start / browser UI

From `dist/` (or project root with `npm start`):

- [ ] Console window stays visible (foreground)
- [ ] Without Starlight/Flex: app still starts, warns, opens browser Configs (no fatal hold)
- [ ] Browser opens on `JsonEditorPort` (default 5555)
- [ ] Overlay shows `OverlayText`, dismisses after `OverlayTime` seconds (or click); empty `OverlayText` = no overlay
- [ ] **Terminal** tab shows live log lines (connect / GUI bind messages)
- [ ] **Configs** tab: edit `config1.json` (e.g. Flex IP), **Save**, confirm file on disk; **Reload** restores disk values
- [ ] Edit `global.json` / `defaults.json` fields; Save works
- [ ] **Import…** an old `config1.json`: existing fields take the old values, removed fields are not created, new fields stay; summary toast lists them; Save writes
- [ ] **Import…** a renamed file (e.g. `config1_alt.json`): dialog asks for the target config, `config1.json` preselected; Cancel changes nothing
- [ ] Close browser tab → console / Hercules process **keeps running**

## Radio / MIDI (manual)

With Starlight connected and SmartSDR or AetherSDR on this PC:

- [ ] App connects to Flex (`FlexIP` in active config)
- [ ] Local GUI bind / slices sync (MultiFlex if enabled)
- [ ] PTT works
- [ ] VFO / jog changes frequency
- [ ] At least one mapped button/fader (mode, volume, or filter) acts on the radio
- [ ] Config-mode switch between configs (if you use multiple `configN.json`) behaves as expected
- [ ] Another CAT/API client (VARAC, WSJT-X) changes band → next jog step continues from the NEW frequency
- [ ] Jog button (`center`) centres the panadapter on the slice
- [ ] Pull the radio's LAN cable ~30 s, plug back: log shows `Flex connection lost — …` then `Reconnected …`; jog works again without restart
- [ ] Unplug/replug the Starlight USB: log shows `disappeared` / `back`; buttons work again without restart
- [ ] `hercules.log` exists next to the EXE with timestamps

## Simulator (no hardware)

- [ ] Start `xxHercules.exe` **without** the Starlight: log `No Starlight found … simulator active`; browser UI shows the **Simulator** tab within ~3 s
- [ ] Simulator tab: pads/jog produce `console → Hercules` lines, LEDs light up, radio reacts
- [ ] **Unplug console** (simulator) → log `Simulator: console unplugged`; **Plug console in** → `back`
- [ ] Plug in the real Starlight while the simulator runs → log `Starlight connected … simulator off`; Simulator tab disappears, real console works
- [ ] Unplug the real Starlight → after ~3 s simulator active again, tab reappears
- [ ] `npm run sim` with the Starlight plugged in → Simulator tab shown anyway (forced)

## Restart App (browser)

- [ ] **Restart App** relaunches with a visible console; browser comes back

## Sign-off

| Item | Value |
|------|--------|
| Date | |
| Version / commit | |
| Tester | |
| Notes | |
