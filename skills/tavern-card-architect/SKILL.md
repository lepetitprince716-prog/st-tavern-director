---
name: tavern-card-architect
description: Build drift-proof 3-layer SillyTavern character visual blueprints (L1 Immutable Identity, L2 Structural Outfits, Negative Anti-Bleed Locks) from character card prose and worldbooks before roleplay or inside ST-TavernDirector. Enforces Text-Over-Avatar truth, explicit mature/physique anchors against anime loli/bust priors, eye-to-hair anti-color-bleed locks, keep_when_nude accessories, and zero-negation two-part outfits.
---

# Tavern Card Architect (`tavern-card-architect`)

Use this skill whenever preparing a SillyTavern / Chub.ai character card (`V2 PNG` or `JSON` + World Info) for consistent visual generation across Illustrious, Anima, Flux, or SDXL models, or when tuning `ST-TavernDirector` blueprints.

## Why Cards Drift Without Pre-Architecture (Empirical Findings)

1. **Avatar vs. Prose Conflict**: Card cover avatars on Chub/Civitai are often quick AI renders made before the author finished writing the prose (for example, `Evelyn Voss` wears a black turtleneck in her avatar PNG while her `W++` prose defines a dark trench coat, kevlar vest, and shoulder holster). Treating the avatar as ground truth corrupts the character's actual costume.
2. **Anime Checkpoint Priors (Loli & Bust Drift)**: Checkpoints like Illustrious-XL default toward teenage faces and exaggerated proportions unless explicit adult/physique anchors and negative locks are pinned in L1.
3. **Eye-to-Hair Color Bleed & Uniform Gibberish**: Vivid eye tags (e.g., `emerald green eyes`) bleed into ambiguous `dark hair` unless pinned to `black hair` with negative `green hair, multicolored hair`; police/military gear spawns garbled `POJICE` text without negative `text, letters, garbled text`.
4. **Per-Turn LLM Rewrites Drop Anchors**: Letting an LLM rewrite character appearance every turn drops `mature female, tall` by turn 2.
5. **Positive Negation Backfire**: Writing `"trench coat removed"` or `"no jacket"` in positive diffusion tags activates the `trench coat` token and draws the coat anyway. Undressing states MUST delete `outer` tokens deterministically in code.

## The 5 Mandatory Iron Rules

1. **Text Over Avatar (Prose First)**:
   - Parse `description`, `personality`, `first_mes`, `mes_example`, and linked `character_book` entries first.
   - If the avatar visually contradicts the written canon, follow the written canon and surface a 1-sentence `avatar_note` warning the player before pinning a reference face.
2. **Explicit Age & Physique Anchors**:
   - Translate numerical age and build into concrete Danbooru/natural tags:
     - `25–45 yo` -> `mature female` (or `mature male`), `adult`, `sharp facial features`, `tall` (if applicable).
     - `lean / athletic / slender` -> `slender, athletic build, medium breasts` (prevents default huge-bust drift) + `negative_locks`: `child, loli, chibi, gigantic breasts`.
3. **Anti-Color-Bleed & Anti-Text Locks**:
   - Replace vague shades (`dark hair`, `light eyes`) with exact hues (`black hair`, `pale green eyes`).
   - Add cross-channel color locks to `negative_locks` whenever eye and hair colors contrast strongly.
   - Add `text, letters, watermark, garbled text` when outfits involve badges, tactical vests, or streetwear logos.
4. **Strict L1 Identity vs. L2 Outfit Separation (`keep_when_nude`)**:
   - `identity_tags`: Permanent biology, hair, eyes, facial marks, scars, ears/tail ONLY. Zero coats, shirts, or skirts.
   - `keep_when_nude`: Signature body-hugging items retained even in `nude` state (glasses, choker/collar, wedding ring, shoulder tattoo, cybernetic limb).
5. **Two-Part Positive-Only Outfit Dictionary**:
   - Every outfit in `outfits` MUST be `{ "outer": "...", "inner": "..." }` using strictly positive noun phrases:
     - `intact` -> `outer + inner`
     - `disheveled` -> `outer + inner + disheveled clothes, unbuttoned, loose`
     - `half_undressed` -> `inner + partial_notes` (`outer` deterministically stripped in code)
     - `nude` -> `keep_when_nude + nude + partial_notes` (all daily clothing stripped in code)
   - **Forbidden words in any positive field**: `removed`, `taken off`, `no <item>`, `without <item>`, `bare` (when paired with clothing nouns).

## Output Schema (`ST-TavernDirector` Blueprint JSON)

```json
{
  "identity_tags": "mature female, adult, sharp facial features, tall, slender, medium breasts, pointed elf ears, long black hair, emerald green eyes, faint scar on left cheek",
  "negative_locks": "child, loli, chibi, gigantic breasts, green hair, multicolored hair, text, letters, garbled text",
  "keep_when_nude": "silver dog tags, shoulder scar",
  "default_outfit": "detective_duty",
  "avatar_note": "卡面头像为黑色高领毛衣，与正文设定的深色风衣+战术防弹背心冲突，已按文字设定建档。",
  "outfits": {
    "detective_duty": {
      "outer": "dark grey trench coat, black tactical kevlar vest, leather shoulder holster",
      "inner": "white button-up shirt, dark slacks, leather belt"
    },
    "off_duty": {
      "outer": "black knit cardigan",
      "inner": "grey camisole, dark jeans"
    }
  }
}
```
