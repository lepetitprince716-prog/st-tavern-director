import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { filterLoraCatalog, mountLoraCombobox, parseLoraCatalogEntry } from "../combobox.js";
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

const attrsOf = (raw) => Object.fromEntries([...raw.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const tagsOf = (html) => [...html.matchAll(/<(input|select|textarea|button|label|div|span)\b([^>]*)>/g)].map((m) => ({ tag: m[1], attrs: attrsOf(m[2]) }));

// Minimal stand-in for the DOM surface the extension touches: markup assigned to innerHTML is indexed
// by tag, class and id so that querySelector / getElementById find the elements the template declares.
class FakeEl {
  constructor(registry) {
    Object.assign(this, { registry, attrs: {}, kids: [], listeners: {}, classes: new Set(), dataset: {}, byKey: {}, style: {}, value: "", textContent: "", html: "" });
  }
  get id() { return this.attrs.id ?? ""; }
  set id(v) { this.attrs.id = v; }
  get children() { return this.kids; }
  set className(v) { this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get classList() {
    const set = this.classes;
    return { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c), toggle: (c, force) => { const on = force ?? !set.has(c); if (on) set.add(c); else set.delete(c); return on; } };
  }
  get innerHTML() { return this.html; }
  set innerHTML(html) {
    Object.assign(this, { html, kids: [], byKey: {} });
    for (const { tag, attrs } of tagsOf(html)) {
      const el = new FakeEl(this.registry);
      el.attrs = { ...attrs };
      el.className = attrs.class || "";
      for (const key of [tag, ...el.classes].map((k) => (k === tag ? k : `.${k}`)).concat(attrs.id ? [`#${attrs.id}`] : [])) this.byKey[key] ||= el;
      if (attrs.id) this.registry[attrs.id] = el;
    }
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type, ev = {}) { return (this.listeners[type] || []).map((fn) => fn(ev)); }
  appendChild(el) { this.kids.push(el); return el; }
  focus() { if (this.registry._doc) this.registry._doc.activeElement = this; }
  querySelector(sel) { return (this.byKey[sel] ||= new FakeEl(this.registry)); }
  querySelectorAll(sel) { return this.kids.map((k) => k.byKey[sel]).filter(Boolean); }
  insertAdjacentHTML() {}
  remove() {}
  after() {}
}

function fakeDocument(registry) {
  const doc = { activeElement: null, createElement: () => new FakeEl(registry), getElementById: (id) => registry[id] ?? null, querySelector: (sel) => registry[sel] ?? registry.mesBlock ?? null, querySelectorAll: () => [] };
  registry._doc = doc;
  return doc;
}

function unnamedControls(html) {
  const labelled = new Set(tagsOf(html).filter((t) => t.tag === "label" && t.attrs.for).map((t) => t.attrs.for));
  const out = [];
  let inLabel = false;
  for (const m of html.matchAll(/<label\b|<\/label>|<(input|select|textarea)\b([^>]*)>/g)) {
    if (m[0] === "</label>") inLabel = false;
    else if (m[0] === "<label") inLabel = true;
    else {
      const a = attrsOf(m[2]);
      if (a.type === "hidden" || /display:\s*none/.test(a.style || "")) continue;
      if (!inLabel && !a["aria-label"] && !a["aria-labelledby"] && !a.title && !labelled.has(a.id)) out.push(a.id || a.class);
    }
  }
  return out;
}

test("LoRA combobox exposes combobox and listbox semantics and moves through options with the arrow keys", () => {
  const registry = {}, previous = globalThis.document, doc = fakeDocument(registry);
  globalThis.document = doc;
  try {
    const catalog = ["a\\one.safetensors|t1", "b\\two.safetensors|t2", "c\\three.safetensors|t3"].map(parseLoraCatalogEntry);
    const picked = [], container = new FakeEl(registry);
    mountLoraCombobox(container, () => catalog, "", (m) => picked.push(m.rawName), "Search LoRA...", "Char LoRA");
    const input = container.querySelector("input"), list = container.querySelector(".td-combo-list");
    assert.equal(input.getAttribute("role"), "combobox");
    assert.equal(input.getAttribute("aria-label"), "Char LoRA");
    assert.equal(input.getAttribute("aria-expanded"), "false");
    assert.equal(input.getAttribute("aria-controls"), list.id);
    assert.equal(list.getAttribute("role"), "listbox");
    assert.equal(list.getAttribute("aria-label"), "Char LoRA");

    doc.activeElement = input;
    input.fire("focus");
    assert.equal(input.getAttribute("aria-expanded"), "true");
    assert.deepEqual(list.children.map((o) => o.getAttribute("role")), ["option", "option", "option"]);
    const press = (key) => {
      const ev = { key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
      input.fire("keydown", ev);
      return ev;
    };
    assert.ok(press("ArrowDown").defaultPrevented);
    assert.equal(input.getAttribute("aria-activedescendant"), list.children[0].id);
    assert.equal(list.children[0].getAttribute("aria-selected"), "true");
    press("ArrowDown");
    assert.equal(input.getAttribute("aria-activedescendant"), list.children[1].id);
    assert.equal(list.children[0].getAttribute("aria-selected"), "false");
    press("ArrowUp");
    press("ArrowUp");
    assert.equal(input.getAttribute("aria-activedescendant"), list.children[0].id);
    press("ArrowDown");
    assert.ok(press("Enter").defaultPrevented);
    assert.deepEqual(picked, ["b\\two.safetensors"]);
    assert.equal(input.value, "b\\two.safetensors");
    assert.equal(input.getAttribute("aria-expanded"), "false");

    press("ArrowDown");
    assert.equal(input.getAttribute("aria-expanded"), "true");
    press("Escape");
    assert.equal(input.getAttribute("aria-expanded"), "false");
    assert.equal(input.getAttribute("aria-activedescendant"), null);
    assert.equal(press("Enter").defaultPrevented, false);
  } finally {
    globalThis.document = previous;
  }
});

const originalGlobals = { document: globalThis.document, fetch: globalThis.fetch, SillyTavern: globalThis.SillyTavern };
test.after(() => {
  for (const [key, value] of Object.entries(originalGlobals)) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
});

let extension;
async function loadExtension() {
  if (extension) return extension;
  const registry = {}, handlers = {}, doc = fakeDocument(registry);
  const blueprint = { identity_tags: "", negative_locks: "", keep_when_nude: "", default_outfit: "default", avatar_note: "", avatar_anchor: false, char_lora: { name: "", civitai_air: "", strength: 0.8, triggers: "" }, outfits: { default: { outer: "", inner: "" } } };
  const context = {
    name2: "Ana", chat: [], saveSettingsDebounced() {}, getRequestHeaders: () => ({}),
    extensionSettings: { tavern_director: { lang: "en", blueprints: { Ana: blueprint }, lora_rules: [{ id: "r1", enabled: true, name: "x.safetensors", keywords: "k", mutex_group: "", nsfw: false, strength: 0.75, triggers: "", civitai_air: "" }] } },
    eventTypes: { APP_READY: "app_ready", CHAT_CHANGED: "chat_changed" },
    eventSource: { on: (name, fn) => (handlers[name] ||= []).push(fn), emit: async () => {} },
  };
  Object.assign(globalThis, { document: doc, SillyTavern: { getContext: () => context }, fetch: async () => { throw new Error("offline"); } });
  registry.extensions_settings2 = new FakeEl(registry);
  const mod = await import("../index.js");
  registry.chat = new FakeEl(registry);
  handlers.app_ready[0]();
  extension = { registry, handlers, context, doc, mod };
  return extension;
}

test("importing a config file cannot write markup through a numeric blueprint field", async () => {
  const { registry, doc } = await loadExtension();
  globalThis.document = doc;
  const importFile = async (strength) => {
    const input = registry.td_import_file;
    const imported = { identity_tags: "", negative_locks: "", keep_when_nude: "", outfits: {}, char_lora: { name: "", civitai_air: "", strength } };
    input.files = [{ text: async () => JSON.stringify({ blueprints: { Ana: imported } }) }];
    await Promise.all(input.fire("change"));
    return tagsOf(registry.td_char_box.html).find((t) => t.attrs.id === "td_bp_lora_w");
  };
  const crafted = await importFile('0.8" onfocus="boom" x="');
  assert.ok(crafted, "strength field is rendered");
  assert.deepEqual(Object.keys(crafted.attrs).filter((k) => k.startsWith("on") || k === "x"), []);
  assert.equal((await importFile(0)).attrs.value, "0");
  assert.equal((await importFile(0.55)).attrs.value, "0.55");
});

test("settings, blueprint, rule and strip controls all carry a name and the delete button says what it deletes", async () => {
  const { registry, context, doc, mod } = await loadExtension();
  globalThis.document = doc;
  context.chat[1] = { extra: { media: [{ url: "/x.png" }], tavern_director_state: { chars: { Ana: { outfit_key: "default", outfit_state: "intact" } }, expression: "smile", action_scene: "wave", used_preset: "p", rating: "sfw", matched_lora_ids: [] } } };
  registry.mesBlock = new FakeEl(registry);
  mod.syncDirectorStrip(1);
  const panel = registry.extensions_settings2.kids[0].html, row = registry.td_rules_list.kids[0];
  const strip = registry.mesBlock.byKey[":scope > .tavern-director-strip"].html;
  for (const [name, html] of [["panel", panel], ["blueprint", registry.td_char_box.html], ["rule row", row.html], ["strip", strip]]) {
    assert.deepEqual(unnamedControls(html), [], `${name} has controls without a name`);
  }
  const del = tagsOf(row.html).find((t) => t.tag === "button" && /td-r-del/.test(t.attrs.class));
  assert.ok(del.attrs["aria-label"], "delete button has a text name");
  const combos = ["td_char_lora_combo", "td_sfw_model_combo", "td_nsfw_model_combo"].map((id) => registry[id].querySelector("input").getAttribute("aria-label"));
  combos.push(row.querySelector(".td-r-combo").querySelector("input").getAttribute("aria-label"));
  assert.ok(combos.every(Boolean) && new Set(combos).size === combos.length, `combobox names ${JSON.stringify(combos)}`);
});

test("the strip edit toggle reports whether the editor is open", async () => {
  const { registry, context, doc } = await loadExtension();
  globalThis.document = doc;
  const stripEl = registry.mesBlock.byKey[":scope > .tavern-director-strip"], editor = stripEl.byKey[".td-strip-editor"];
  const button = new FakeEl(registry);
  button.dataset.tdAct = "toggle-edit";
  button.attrs = { ...tagsOf(stripEl.html).find((t) => t.attrs["data-td-act"] === "toggle-edit").attrs };
  button.closest = (sel) => (sel === ".tavern-director-strip" ? stripEl : null);
  const click = () => registry.chat.fire("click", { target: { closest: (sel) => (sel === "[data-td-act]" ? button : null) } });
  assert.equal(button.getAttribute("aria-expanded"), "false");
  click();
  assert.ok(editor.classes.has("open"));
  assert.equal(button.getAttribute("aria-expanded"), "true");
  click();
  assert.ok(!editor.classes.has("open"));
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.ok(context.chat[1]);
});

test("listbox names, status live region, aria-busy, JSON error alerts, and focus restoration work end-to-end", async () => {
  const { registry, context, doc, mod } = await loadExtension();
  globalThis.document = doc;

  // 1. Listbox accessible names and status badge live region
  for (const id of ["td_char_lora_combo", "td_sfw_model_combo", "td_nsfw_model_combo"]) {
    const lb = registry[id].querySelector(".td-combo-list");
    assert.equal(lb.getAttribute("role"), "listbox");
    assert.ok(lb.getAttribute("aria-label"), `${id} listbox has aria-label`);
  }
  const badge = registry.td_status_badge;
  assert.equal(badge.getAttribute("role"), "status");
  assert.equal(badge.getAttribute("aria-live"), "polite");
  assert.equal(badge.getAttribute("aria-atomic"), "true");

  // 2. .td-r-on checkbox is wrapped in .td-check-target label
  const rowHtml = registry.td_rules_list.kids[0].html;
  assert.match(rowHtml, /<label class="td-check-target"><input type="checkbox" class="td-r-on"/);

  // 3. Invalid and valid #td_bp_outfits JSON validation
  const bpOut = registry.td_bp_outfits, bpErr = registry.td_bp_outfits_err;
  const origOutfits = structuredClone(context.extensionSettings.tavern_director.blueprints.Ana.outfits);
  assert.equal(bpErr.getAttribute("role"), "alert");
  bpOut.value = "{bad json";
  bpOut.fire("change");
  assert.equal(bpOut.getAttribute("aria-invalid"), "true");
  assert.equal(bpOut.getAttribute("aria-describedby"), "td_bp_outfits_err");
  assert.ok(bpErr.textContent.length > 0);
  assert.deepEqual(context.extensionSettings.tavern_director.blueprints.Ana.outfits, origOutfits);

  bpOut.value = JSON.stringify({ casual: { outer: "hoodie", inner: "tee" } });
  bpOut.fire("change");
  assert.equal(bpOut.getAttribute("aria-invalid"), null);
  assert.equal(bpOut.getAttribute("aria-describedby"), null);
  assert.equal(bpErr.textContent, "");
  assert.equal(context.extensionSettings.tavern_director.blueprints.Ana.outfits.casual.outer, "hoodie");

  // 4. Invalid #td_import_file triggers #td_import_err alert, toastr.error, and resets value
  const toastErrors = [];
  const prevToastr = globalThis.toastr;
  globalThis.toastr = { error: (m) => toastErrors.push(m), success() {}, warning() {}, info() {} };
  try {
    const fileIn = registry.td_import_file, importErr = registry.td_import_err;
    assert.equal(importErr.getAttribute("role"), "alert");
    fileIn.value = "broken.json";
    fileIn.files = [{ text: async () => "not-json" }];
    await Promise.all(fileIn.fire("change"));
    assert.ok(importErr.textContent.length > 0);
    assert.equal(toastErrors.length, 1);
    assert.equal(fileIn.value, "");
  } finally {
    globalThis.toastr = prevToastr;
  }

  // 5. generateForMessage toggles aria-busy and announces via #td_live_status
  const genBtn = new FakeEl(registry), strip = new FakeEl(registry);
  registry['.mes[mesid="1"] .tavern_director_gen'] = genBtn;
  registry['.mes[mesid="1"] .tavern-director-strip'] = strip;
  let busyDuringFetch = null;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (url === "/api/sd/comfy/generate") {
      busyDuringFetch = { btn: genBtn.getAttribute("aria-busy"), strip: strip.getAttribute("aria-busy"), live: registry.td_live_status.textContent };
      return { ok: true, json: async () => ({ data: "abc", format: "png" }) };
    }
    return { ok: true, headers: { get: () => "application/json" }, json: async () => ({ path: "/img/1.png" }) };
  };
  context.saveChat = async () => {};
  try {
    await mod.generateForMessage(1, structuredClone(context.chat[1].extra.tavern_director_state));
    assert.equal(busyDuringFetch.btn, "true");
    assert.equal(busyDuringFetch.strip, "true");
    assert.ok(busyDuringFetch.live.length > 0);
    assert.equal(genBtn.getAttribute("aria-busy"), "false");
    assert.equal(strip.getAttribute("aria-busy"), "false");
    assert.ok(registry.td_live_status.textContent.length > 0);
    assert.notEqual(registry.td_live_status.textContent, busyDuringFetch.live);
  } finally {
    globalThis.fetch = prevFetch;
    delete registry['.mes[mesid="1"] .tavern_director_gen'];
    delete registry['.mes[mesid="1"] .tavern-director-strip'];
  }

  // 6. Focus restoration on rule deletion (first, middle, last, empty)
  const rules = context.extensionSettings.tavern_director.lora_rules;
  rules.push(
    { id: "r2", enabled: true, name: "y.safetensors", keywords: "k2", mutex_group: "", nsfw: false, strength: 0.75, triggers: "", civitai_air: "" },
    { id: "r3", enabled: true, name: "z.safetensors", keywords: "k3", mutex_group: "", nsfw: false, strength: 0.75, triggers: "", civitai_air: "" },
  );
  registry.td_add_rule.fire("click"); // adds 4th rule and re-renders
  assert.equal(registry.td_rules_list.kids.length, 4);
  registry.td_rules_list.kids[1].querySelector(".td-r-del").fire("click"); // delete middle (idx 1)
  assert.equal(doc.activeElement, registry.td_rules_list.kids[1].querySelector(".td-r-del"));
  registry.td_rules_list.kids[2].querySelector(".td-r-del").fire("click"); // delete last (idx 2 -> focuses new idx 1)
  assert.equal(doc.activeElement, registry.td_rules_list.kids[1].querySelector(".td-r-del"));
  registry.td_rules_list.kids[0].querySelector(".td-r-del").fire("click"); // delete first (idx 0 -> focuses new idx 0)
  assert.equal(doc.activeElement, registry.td_rules_list.kids[0].querySelector(".td-r-del"));
  registry.td_rules_list.kids[0].querySelector(".td-r-del").fire("click"); // delete last remaining -> focuses #td_add_rule
  assert.equal(doc.activeElement, registry.td_add_rule);

  // 7. Focus and drawer open state restoration on #td_lang change
  const drawer = registry.extensions_settings2.kids.at(-1);
  drawer.querySelector(".inline-drawer-content").classList.add("open");
  registry.td_lang.fire("change", { target: { value: "zh" } });
  const rebuilt = registry.extensions_settings2.kids.at(-1);
  assert.ok(rebuilt.querySelector(".inline-drawer-content").classList.contains("open"));
  assert.equal(doc.activeElement, registry.td_lang);
});
