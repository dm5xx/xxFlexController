<h1 align="center">xxFlexradioController "Hercules"</h1>
<h4 align="center"> brought to you by I	&#10084; D4C -- a DM5XX Project -- License: GPL-3.0</h4>

![](public/xxHercules.PNG)

<p align="center">
<br>
<h2>You like FlexRadio? You spent your last money on a Flex6xxx/Flex8xxx? Right decision! But now you need to save money for your Maestro? Man, this might take a while… So what to do meanwhile? Grab ~75€ and you are back in the game until you can buy a Maestro :P<br></h2>
</p>

<p><b>NOW SMARTSDR AND AETHERSDR SUPPORTED!</b></p>

<p>
Yes! Use an external DJ MIDI controller to control your FlexRadio. Thanks to FlexRadio and Stephen Houser this was already possible in Node-RED — now it is even easier: <b>no Node-RED</b>, no Raspberry, no update hell.
</p>

<p>
<b>MultiFlex friends?</b> Jump through different Flex radios with your fingertips (config mode on the controller — see the manual).
</p>

---

## Download (Windows 10/11) — use the ZIP

End users should **not** dig through the Git source for daily use. Use the ready-made package:

1. Download **[`rh.zip`](https://github.com/dm5xx/xxFlexController/raw/master/rh.zip)**
2. **Unzip** it to a folder of your choice (e.g. `C:\Hercules\`)
3. You must see **`xxHercules.exe` next to a `public/` folder** (same directory). Do **not** run the EXE alone without `public/`.
4. Double-click **`xxHercules.exe`**
5. Set your Flex IP in the browser **Configs** tab (or edit `public/config1.json`), with **SmartSDR or AetherSDR** running on this PC

Typical unzip layout:

```text
your-folder/
  xxHercules.exe
  public/
    config1.json
    global.json
    defaults.json
    hercules.xlsx
    newmanual.pdf
    …
```

**Manual (read this):**  
📄 **[newmanual.pdf](https://github.com/dm5xx/xxFlexController/raw/master/public/newmanual.pdf)** ·  
[newmanual.md](https://github.com/dm5xx/xxFlexController/raw/master/public/newmanual.md) ·  
older [rh.pdf](https://github.com/dm5xx/xxFlexController/raw/master/public/rh.pdf)

---

## Browser config editor

With `JsonEditor: true` in `public/global.json` (default), Hercules opens a local browser UI:

- Address: **`http://127.0.0.1:5555/`** (only on this PC)
- Tabs: **Terminal** (live log) + **Configs** (edit JSON forms) + **Simulator** (only while no Starlight is connected)
- Change Flex IP, station, defaults, etc. → click **Save** → often **Restart App** so the running instance reloads
- **Import…** loads an older config into the form (you still click Save): fields that still exist take the old value, removed fields are not created, new fields stay. Files named `configN.json` / `global.json` / `defaults.json` go to that file; for any other name (e.g. `config1_old.json`) a dialog asks for the target
- Closing the browser tab does **not** quit Hercules
- Config-only (no MIDI/Flex attempt): `xxHercules.exe --editor`

You can still start without Starlight or Flex online: the editor opens; Flex soft-fails with a warning.

### Starlight simulator (test without the console)

No Starlight plugged in? Hercules starts a simulated console automatically and the browser UI shows a **Simulator** tab: pads, buttons, pots, crossfader and jog wheels send the same MIDI as the real console, LEDs show what Hercules sends back. Plug in the real Starlight and it takes over after ~3 s (tab disappears). No setting needed; `xxHercules.exe --sim` forces the simulator.

### VFO jog speed

The jog step depends on how fast you turn (~256 ticks per turn). `public/global.json`: `VfoSlowTicks` / `VfoMediumTicks` / `VfoFastTicks` (ticks/s, default 20 / 80 / 200) and `VfoStepFactors` (default `[1, 10, 100, 500]` × the slice step → with a 10 Hz step: 10 Hz / 100 Hz / 1 kHz / 5 kHz per tick). Jog ticks are summed per `JogCoolDown` ms — none are dropped.

---

## Hardware & features

Buy a **Hercules DJControl Starlight** USB. Controllers: 3 faders, 2 jog wheels, 6 rotary pots, many buttons — **43 actors**, and in **2 layers** up to **86** mappings. Mapping lives in `public/hercules.xlsx`.

Works with **SmartSDR or AetherSDR** on the same PC (MultiFlex: Hercules auto-binds the local GUI; no client IDs required). Slice A / B mappings; purple = config mode; blue = global — details in the manual and the images below.

![](public/overview.PNG)

![](public/menu.PNG)

![](public/config_flex.PNG)

![](public/layer.PNG)

### It still doesn’t work?

1. Really a **Hercules DJControl Starlight** USB?
2. Correct **Flex IP** in Configs / `config1.json`?
3. **SmartSDR or AetherSDR** started on **this** PC?
4. Does the console show `Local GUI on this PC: aether` (or `smartsdr`)?
4a. A **Simulator** tab in the browser means Hercules does not see the Starlight (USB, device name `DJControl Starlight`).
4b. Send `hercules.log` (next to the EXE, max 5 files kept) with your question.
5. Did you read the **[manual](https://github.com/dm5xx/xxFlexController/raw/master/public/newmanual.pdf)**?
6. Still stuck? Email me (see FAQ).

---

## Current version

**1.51** (Build in overlay / `public/global.json`) — AetherSDR, auto local GUI bind, browser config editor + Import, soft-start without MIDI/Flex, packaging: `rh.zip` = EXE + `public/`.

Build 2026121601 — Starlight simulator starts automatically without a console (Simulator tab in the browser UI); VFO step by jog turning speed (`Vfo*` in `global.json`), jog ticks no longer dropped; Import also for renamed files and nested fields; `hercules.log` keeps at most 5 files; manual and screenshots updated.

Build 2026121501 — local GUI found automatically via its TCP session to the radio (no `StationName`, no UDP discovery needed); new optional keys `FlexDiscovery`, `GuiClientID`, `GuiProgram`, `SmartSDRClientID`, `AetherSDRClientID` visible in every config.

Older notes:  
1.1.0 — XIT, multi public dirs, MultiFlex multi-instance (breaking — see manual) ·  
1.0.6 — RitFreq in defaults · [Old 1.0.6 zip](https://www.hamradioland.de/rh106.zip) ·  
1.0.5 / 1.0.3 / 1.0.2 — see history in git

Thanks to **FlexRadio** for the SDR and the open API, and to **Stephen Houser** for the Flex-in-JS groundwork (this app is **not** Node-RED).

---

### Where to buy the hardware?

Amazon, eBay — even used. It’s cheap.

- Hercules USA: https://eshop.hercules.com/en_us/djcontrol-starlight.html  
- Thomann (EU): https://www.thomann.de/intl/hercules_dj_control_starlight.htm  

### What else?

More ham radio hardware: [HAMPARTS.SHOP](http://hamparts.shop)

### FAQ

**Q: SmartSDR only — or AetherSDR too?**  
A: Both. Same Flex TCP / MultiFlex path. Hercules follows SmartSDR or AetherSDR on **this PC**. Other network MultiFlex GUIs are ignored.

**Q: Which controllers?**  
A: Only Hercules DJControl Starlight USB so far.

**Q: Can you support controller xyz?**  
A: Donate one, or implement it (GPL-3.0) and open a PR.

**Q: Why Excel for the midimap?**  
A: Easiest common way to map controls. LibreOffice / Google Sheets / Office web work too.

**Q: Help / bugs?**  
A: dm5xx @ gmx.de · [remoteswitch.de](http://www.remoteswitch.de)

### Known issues

none
