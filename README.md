# ST-TavernDirector

**English** | **[简体中文](README.zh-CN.md)**

A **zero-build, zero-CORS, zero-Server-Plugin, zero-custom-gallery** SillyTavern extension designed as the thin roleplay director frontend for **[ComfyUI-TavernSocket](https://github.com/lepetitprince716-prog/comfyui-tavern-socket)** (and optional `civitai.red` Cloudflare Workers).

## Features

- **⚡ One-Click Socket Auto-Bind**: Automatically saves the `00_TavernSocket.json` bridge template via SillyTavern's native workflow API, verifies socket connectivity, populates SFW/NSFW preset selectors, and loads 800+ local LoRAs with zero manual file copying.
- **✨ 1-Click Drift-Free Character Blueprint (`tavern-card-architect`)**: Extracts a structured 3-layer visual blueprint directly from character card prose and World Info (**Text Over Avatar** truth, explicit adult/physique anchors, anti-color-bleed negative locks, `keep_when_nude` accessories, and positive-only `{ outer, inner }` outfits). Works with a dedicated SillyTavern `Connection Manager` profile or seamlessly falls back to your active chat LLM.
- **👔 Dual-Sticky State & 4-State Undressing Compiler**: Locks both `location_lighting` and character outfit state across turns (`intact` → `disheveled` → `half_undressed` → `nude`), deterministically stripping `outer` garments in code instead of emitting `"coat removed"` tokens that backfire in diffusion models. Mirrors state & media into `mes.swipe_info[mes.swipe_id].extra` so swiping never loses illustrations.
- **🧩 Searchable 800+ LoRA Combobox & Fully Customizable Preset Routing**:
  - Debounced search input normalizing Windows `\` paths for instant filtering while preserving raw ComfyUI filenames, plus First-Match-Wins `mutex_group` dynamic LoRA rules (`0–5` max dynamic slots).
  - **100% Free Model & Architecture Choice**: Mix and match any workflow presets for SFW and NSFW (Anima Fast/HD, SDXL Illustrious/NoobAI `eps` & `v-pred`/Pony, MOSS-Image, Krea-2, Qwen-Image 2.1, Flux, or `00_Live_Canvas`), override the preset per-message inside the Director Strip, **and swap any on-disk Checkpoint or UNET weight directly inside SillyTavern** via searchable `Model Override` inputs—zero manual JSON editing when adding new models!
  - **Custom Resolution & Global Tags**: Choose between `Preset Native Size`, `ST Panel WxH`, or `Force 16:9`, and customize global positive prefix (kept empty by default for Anima flow-matching models; per-preset `.prefix.txt` handles Illustrious/Pony quality tags automatically) and base negative tags.
- **🎬 Inline Director Strip**: Mounted cleanly below each message's native media attachment with instant controls and `🎞️ <used_preset>` provenance badge:
  - `🔄 Reroll`: Re-render the current frame with a fresh seed.
  - `✏️ Edit Outfit/Mood`: Inline 2-row override for **per-message preset**, outfit, undressing state, SFW/NSFW rating, and expression/action—switch engines or cure LLM misreads in 1 second.
  - `📌 Pin Face Ref`: Zero-CORS `TavernPinRef` upload pinning the current illustration to `ComfyUI/input/tavern_chars/<sha8>/ref.png` (invariant to future character card text edits).
  - `🖼️ Set Chat BG`: Locks any rendered scene or empty-scene landscape (`shot_type === "scene_bg"`) as the current chat's custom background.
- **🌐 Automatic Bilingual UI (`EN` / `简体中文`)**: Auto-detects SillyTavern / browser locale with a manual toggle in the panel.

## 1-Click Installation in SillyTavern

1. Install **[ComfyUI-TavernSocket](https://github.com/lepetitprince716-prog/comfyui-tavern-socket)** in `ComfyUI/custom_nodes/` and start ComfyUI.
2. In SillyTavern (v1.14+ / v1.18+), open **Extensions** → **Install Extension** and paste:
   ```text
   https://github.com/lepetitprince716-prog/st-tavern-director
   ```
3. Open **Extensions** → **🎬 Tavern Director**, verify your ComfyUI URL (`http://127.0.0.1:8188/tavern` on the same PC, or `http://<LAN-IP>:8188` + LAN Token), and click **⚡ One-Click Bind & Sync LoRAs**.
4. Open any character chat, click **✨ Extract from Card/Worldbook** once, then click the **✨ magic wand** button on any message bubble!

## Standalone Agent Skill (`skills/tavern-card-architect/SKILL.md`)

This repository also includes `skills/tavern-card-architect/SKILL.md` for coding/creative agents (Claude Code, Gemini CLI / Antigravity, Codex, Cursor) to pre-author drift-proof character blueprints offline from Chub/SillyTavern cards.

## Testing

```bash
./check
```

## License

Apache-2.0
