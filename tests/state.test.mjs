import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { filterLoraCatalog, parseLoraCatalogEntry } from "../combobox.js";
import {
  applyDirectorDelta,
  buildGenerateRequestBody,
  compileFinalPrompt,
  compileOutfitTags,
  mirrorSwipeExtra,
  normalizeEndpointUrl,
  resolveStickyState,
  resolveUiLang,
  selectDynamicLoras,
  sha8Hex,
} from "../state.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("ESM total LOC stays <= 700 and i18n locale detection resolves EN/ZH cleanly", () => {
  const files = ["index.js", "state.js", "combobox.js"];
  const total = files.reduce((acc, f) => acc + fs.readFileSync(path.join(ROOT, f), "utf8").split("\n").length, 0);
  assert.ok(total <= 700, `ESM LOC ${total} exceeds 700 cap`);
  assert.equal(resolveUiLang("auto", "zh-CN"), "zh");
  assert.equal(resolveUiLang("auto", "en-US"), "en");
  assert.equal(resolveUiLang("en", "zh-CN"), "en");
  assert.equal(resolveUiLang("zh", "en-US"), "zh");
});

test("endpoint URL normalization strips trailing slashes and appends /tavern or /tavern/t/<token>", () => {
  assert.equal(normalizeEndpointUrl("http://127.0.0.1:8188///"), "http://127.0.0.1:8188/tavern");
  assert.equal(normalizeEndpointUrl("http://192.0.2.10:8388/tavern/", "tok99"), "http://192.0.2.10:8388/tavern/t/tok99");
  assert.equal(normalizeEndpointUrl("http://192.0.2.10:8388/tavern/t/tok99///", "tok99"), "http://192.0.2.10:8388/tavern/t/tok99");
});

test("4-state outfit compiler deterministically strips outer clothes without emitting 'removed' negation", () => {
  const bp = {
    identity_tags: "mature female, adult, tall, black hair, green eyes",
    negative_locks: "child, loli, green hair",
    keep_when_nude: "silver dog tags, cheek scar",
    default_outfit: "duty",
    outfits: {
      duty: {
        outer: "dark grey trench coat, black tactical vest",
        inner: "white button-up shirt, dark slacks",
      },
    },
  };

  const intact = compileOutfitTags(bp, { outfit_key: "duty", outfit_state: "intact" });
  assert.ok(intact.includes("dark grey trench coat"));
  assert.ok(intact.includes("white button-up shirt"));

  const half = compileOutfitTags(bp, {
    outfit_key: "duty",
    outfit_state: "half_undressed",
    partial_notes: "trench coat removed, collar open",
  });
  assert.ok(!half.includes("trench coat"), `half_undressed leaked trench coat: ${half}`);
  assert.ok(!half.includes("removed"));
  assert.ok(half.includes("white button-up shirt"));
  assert.ok(half.includes("collar open"));

  const nude = compileOutfitTags(bp, { outfit_key: "duty", outfit_state: "nude" });
  assert.equal(nude, "silver dog tags, cheek scar, nude");
});

test("dual-sticky state resolution, swipe mirror, mutex First-Match-Wins LoRA, and double JSON serialization", async () => {
  const bp = {
    identity_tags: "mature female, black hair",
    negative_locks: "child, loli",
    keep_when_nude: "collar",
    default_outfit: "duty",
    char_lora: { name: "chars/evelyn.safetensors", strength: 0.85, triggers: "evvoss" },
    outfits: { duty: { outer: "trench coat", inner: "white shirt" } },
  };

  const chat = [
    {
      mes: "Night rain.",
      extra: {
        tavern_director_state: {
          location_lighting: "rainy neon alley at night",
          chars: { Evelyn: { outfit_key: "duty", outfit_state: "half_undressed", partial_notes: "wet shirt" } },
        },
      },
    },
    { mes: "She blushes slightly.", swipe_id: 0, swipe_info: [{ extra: {} }], extra: {} },
  ];

  const sticky = resolveStickyState(chat, 0, "Evelyn", bp);
  assert.equal(sticky.location_lighting, "rainy neon alley at night");
  assert.equal(sticky.char.outfit_state, "half_undressed");

  const nextSnap = applyDirectorDelta(sticky, { expression: "blushing", rating: "nsfw" }, "Evelyn", bp);
  assert.equal(nextSnap.location_lighting, "rainy neon alley at night");
  assert.equal(nextSnap.chars.Evelyn.outfit_state, "half_undressed");

  chat[1].extra.tavern_director_state = nextSnap;
  chat[1].extra.media = [{ url: "/user/images/Evelyn/1.png", type: "image" }];
  mirrorSwipeExtra(chat[1]);
  assert.deepEqual(chat[1].swipe_info[0].extra.tavern_director_state, nextSnap);
  assert.equal(chat[1].swipe_info[0].extra.media.length, 1);

  const rules = [
    { id: "pose1", enabled: true, name: "nsfw/pose_a.safetensors", keywords: "blushes, kiss", mutex_group: "pose", nsfw: true, strength: 0.7, triggers: "pose_a_trig" },
    { id: "pose2", enabled: true, name: "nsfw/pose_b.safetensors", keywords: "blushes", mutex_group: "pose", nsfw: true, strength: 0.7 },
  ];
  const selAuto = selectDynamicLoras({ charBlueprint: bp, rules, messageText: chat[1].mes, snapState: nextSnap, nsfwMode: "auto", maxDynamic: 3 });
  assert.equal(selAuto.extra_loras.length, 2);
  assert.equal(selAuto.extra_loras[0].name, "chars/evelyn.safetensors");
  assert.equal(selAuto.extra_loras[1].name, "nsfw/pose_a.safetensors");

  const selOff = selectDynamicLoras({ charBlueprint: bp, rules, messageText: chat[1].mes, snapState: nextSnap, nsfwMode: "off", maxDynamic: 3 });
  assert.equal(selOff.extra_loras.length, 1);

  const compiled = compileFinalPrompt({ charName: "Evelyn", charBlueprint: bp, snapState: nextSnap, loraSelection: selAuto, baseNegative: "lowres", defaultResMode: "st_override" });
  assert.ok(compiled.positive.includes("nsfw, 1girl, solo"));
  assert.ok(compiled.positive.includes("evvoss"));
  assert.ok(!compiled.positive.includes("trench coat"));
  assert.equal(compiled.resolution_mode, "st_override");

  const sfwAnima = compileFinalPrompt({
    charName: "Evelyn",
    charBlueprint: bp,
    snapState: { ...nextSnap, rating: "sfw", resolution_override: "preset" },
    loraSelection: selOff,
    basePrefix: "",
    baseNegative: "lowres",
    defaultResMode: "st_override",
  });
  assert.ok(!sfwAnima.positive.includes("nsfw"));
  assert.ok(!sfwAnima.positive.includes("masterpiece"));
  assert.equal(sfwAnima.resolution_mode, "preset");

  const bgCompiled = compileFinalPrompt({ charName: "Evelyn", charBlueprint: bp, snapState: { ...nextSnap, shot_type: "scene_bg" }, loraSelection: { extra_loras: [] } });
  assert.equal(bgCompiled.resolution_mode, "landscape");
  assert.ok(!bgCompiled.positive.includes("mature female"));

  const bodyStr = buildGenerateRequestBody("http://127.0.0.1:8188/tavern", { prompt: compiled.positive });
  const outer = JSON.parse(bodyStr);
  assert.equal(typeof outer.prompt, "string");
  const inner = JSON.parse(outer.prompt);
  assert.equal(inner.prompt["1"].class_type, "TavernSocketBridge");

  const h = await sha8Hex("Evelyn Voss.png");
  assert.match(h, /^[0-9a-f]{8}$/);
});

test("801+ LoRA catalog combobox normalizes Windows backslashes and caps top 50 results", () => {
  const entries = Array.from({ length: 820 }, (_, i) =>
    parseLoraCatalogEntry(`Anima\\sub_${i}\\style_${i}.safetensors|trig_${i}`),
  );
  const top = filterLoraCatalog(entries, "anima/sub_1", 50);
  assert.equal(top.length, 50);
  const exact = filterLoraCatalog(entries, "anima/sub_805 trig_805", 50);
  assert.equal(exact.length, 1);
  assert.equal(exact[0].rawName, "Anima\\sub_805\\style_805.safetensors");

  const models = [
    parseLoraCatalogEntry("Illustrious\\anime\\hassaku.safetensors|ckpt"),
    parseLoraCatalogEntry("Anima\\anime\\anima_aestheticV11.safetensors|unet"),
  ];
  assert.equal(filterLoraCatalog(models, "ckpt:Illustrious\\anime\\hassaku", 10).length, 1);
  assert.equal(filterLoraCatalog(models, "unet aesthetic", 10)[0].rawName, "Anima\\anime\\anima_aestheticV11.safetensors");
});
