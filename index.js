// ST-TavernDirector: Zero-build, zero-CORS SillyTavern extension paired with ComfyUI-TavernSocket.
import { mountLoraCombobox, parseLoraCatalogEntry } from "./combobox.js";
import {
  CARD_ARCHITECT_SYSTEM_PROMPT, DIRECTOR_EXTRACT_SYSTEM_PROMPT, UI_I18N, applyDirectorDelta, buildGenerateRequestBody,
  compileFinalPrompt, mirrorSwipeExtra, normalizeEndpointUrl, resolveStickyState, resolveUiLang, selectDynamicLoras, sha8Hex,
} from "./state.js";

const EXT_KEY = "tavern_director", BRIDGE_WORKFLOW_FILE = "00_TavernSocket.json";
const BRIDGE_TEMPLATE = {
  "1": {
    class_type: "TavernSocketBridge",
    inputs: {
      prompt: "%prompt%", negative_prompt: "%negative_prompt%", preset: "%model%", seed: "%seed%",
      width: "%width%", height: "%height%", char_avatar: "%char_avatar%", user_avatar: "%user_avatar%",
      char_key: "", extra_loras: [], model_override: "", prompt_mode: "append_after_prefix", resolution_mode: "preset",
    },
  },
};
const DEFAULT_SETTINGS = {
  lang: "auto", mode: "local", local_url: "http://127.0.0.1:8188/tavern", local_token: "", cloud_url: "", cloud_token: "",
  sfw_preset: "00_Live_Canvas.preset", nsfw_preset: "", sfw_model: "", nsfw_model: "", resolution_mode: "preset", nsfw_lora_mode: "auto", max_dynamic_loras: 3,
  auto_gen: false, director_profile_id: "", fallback_generate_raw: true, base_prefix: "",
  base_negative: "lowres, worst quality, bad anatomy, bad hands, extra digits", blueprints: {}, lora_rules: [],
};

let loraCatalog = [], modelCatalog = [], presetCatalog = ["00_Live_Canvas.preset"], booted = false;
const ctx = () => globalThis.SillyTavern.getContext();
const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function getSettings() {
  const es = ctx().extensionSettings;
  if (!es[EXT_KEY]) es[EXT_KEY] = structuredClone(DEFAULT_SETTINGS);
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) if (es[EXT_KEY][k] === undefined) es[EXT_KEY][k] = structuredClone(v);
  return es[EXT_KEY];
}

function tr() {
  const s = getSettings(), loc = ctx().getCurrentLocale?.() || globalThis.navigator?.language || "en";
  return UI_I18N[resolveUiLang(s.lang, loc)];
}

function activeEndpoint() {
  const s = getSettings();
  return s.mode === "cloud" ? normalizeEndpointUrl(s.cloud_url, s.cloud_token) : normalizeEndpointUrl(s.local_url, s.local_token);
}

function currentCharInfo() {
  const c = ctx(), ch = c.characterId !== undefined ? c.characters?.[c.characterId] : null;
  return { name: ch?.name || c.name2 || "Character", avatar: ch?.avatar || "", card: ch };
}

function ensureBlueprint(charName) {
  const s = getSettings();
  return (s.blueprints[charName] ||= {
    identity_tags: "", negative_locks: "child, loli, chibi", keep_when_nude: "", default_outfit: "default", avatar_note: "",
    avatar_anchor: true, char_lora: { name: "", civitai_air: "", strength: 0.8, triggers: "", model_only: false },
    outfits: { default: { outer: "", inner: "" } },
  });
}

async function apiPost(path, payload) {
  const res = await fetch(path, { method: "POST", headers: ctx().getRequestHeaders(), body: JSON.stringify(payload) });
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  return (res.headers.get("Content-Type") || "").includes("application/json") ? res.json() : res.text();
}

function parseLooseJson(raw) {
  const txt = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const a = txt.indexOf("{"), b = txt.lastIndexOf("}");
  return a >= 0 && b > a ? JSON.parse(txt.slice(a, b + 1)) : null;
}

async function callDirectorLLM(systemPrompt, userText) {
  const s = getSettings(), c = ctx();
  if (!s.director_profile_id) {
    const profiles = c.extensionSettings?.connectionManager?.profiles || [];
    const pref = profiles.find((p) => /director|flash/i.test(p.name || "")) || profiles[0];
    if (pref?.id) { s.director_profile_id = pref.id; c.saveSettingsDebounced(); }
  }
  if (s.director_profile_id) {
    try {
      const { ConnectionManagerRequestService } = await import("/scripts/extensions/shared.js");
      const res = await ConnectionManagerRequestService.sendRequest(
        s.director_profile_id, [{ role: "system", content: systemPrompt }, { role: "user", content: userText }], 600,
        { stream: false, extractData: true, includePreset: false, includeInstruct: false },
        { response_format: { type: "json_object" }, temperature: 0 },
      );
      if (res?.content) return parseLooseJson(res.content);
    } catch (err) { console.warn("[TavernDirector] CM call failed:", err); }
  }
  if (s.fallback_generate_raw && typeof c.generateRaw === "function") {
    return parseLooseJson(await c.generateRaw({ prompt: userText, systemPrompt, responseLength: 600 }));
  }
  return null;
}

export async function oneClickBindAndSync({ quiet = false } = {}) {
  const s = getSettings(), endpoint = activeEndpoint();
  if (!endpoint) throw new Error("Missing socket endpoint URL");
  await apiPost("/api/sd/comfy/save-workflow", { file_name: BRIDGE_WORKFLOW_FILE, workflow: JSON.stringify(BRIDGE_TEMPLATE, null, 2) });
  await apiPost("/api/sd/comfy/ping", { url: endpoint });
  const [models, rawLoras, rawModels] = await Promise.all([
    apiPost("/api/sd/comfy/models", { url: endpoint }),
    apiPost("/api/sd/comfy/vaes", { url: `${endpoint.replace(/\/+$/, "")}/loras` }),
    apiPost("/api/sd/comfy/vaes", { url: `${endpoint.replace(/\/+$/, "")}/models` }).catch(() => []),
  ]);
  loraCatalog = Array.isArray(rawLoras) ? rawLoras.map(parseLoraCatalogEntry) : [];
  modelCatalog = Array.isArray(rawModels) ? rawModels.map(parseLoraCatalogEntry) : [];
  const sd = (ctx().extensionSettings.sd ||= {});
  sd.source = "comfy"; sd.comfy_url = endpoint; sd.comfy_workflow = BRIDGE_WORKFLOW_FILE;
  if (Array.isArray(models) && models.length && !s.sfw_preset) s.sfw_preset = models[0].value;
  ctx().saveSettingsDebounced();
  presetCatalog = Array.isArray(models) && models.length ? models.map((m) => m.value) : ["00_Live_Canvas.preset"];
  refreshPresetSelects(presetCatalog);
  syncAllVisibleStrips();
  const detail = `${presetCatalog.length}P · ${modelCatalog.length}M · ${loraCatalog.length}L`;
  updateStatusBadge(true, detail);
  if (!quiet) globalThis.toastr?.success(`${tr().ok} (${detail})`);
  return { presets: models, modelCount: modelCatalog.length, loraCount: loraCatalog.length };
}

async function autoExtractBlueprint() {
  const { name, card } = currentCharInfo();
  if (!card) return;
  const wb = (card.data?.character_book?.entries || []).slice(0, 12).map((e) => e.content).join("\n");
  const payload = `Character: ${name}\nDescription:\n${card.description || card.data?.description || ""}\nFirst Message:\n${card.first_mes || ""}\nWorldbook:\n${wb}`.slice(0, 9000);
  globalThis.toastr?.info(`${tr().extract}...`);
  const parsed = await callDirectorLLM(CARD_ARCHITECT_SYSTEM_PROMPT, payload);
  if (!parsed) return globalThis.toastr?.warning("No LLM response available for blueprint extraction");
  const bp = ensureBlueprint(name);
  Object.assign(bp, {
    identity_tags: parsed.identity_tags || bp.identity_tags, negative_locks: parsed.negative_locks || bp.negative_locks,
    keep_when_nude: parsed.keep_when_nude || bp.keep_when_nude, default_outfit: parsed.default_outfit || "default", avatar_note: parsed.avatar_note || "",
  });
  if (parsed.outfits && typeof parsed.outfits === "object") bp.outfits = parsed.outfits;
  ctx().saveSettingsDebounced();
  renderCharacterForm();
  globalThis.toastr?.success(`${name}: OK`);
}

async function fetchImageAsBase64(url) {
  if (!url) return "";
  try {
    const r = await fetch(url, { credentials: "same-origin" });
    if (!r.ok) return "";
    const bytes = new Uint8Array(await r.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  } catch { return ""; }
}

export async function generateForMessage(mesId, overrideSnap = null) {
  const c = ctx(), mes = c.chat?.[mesId];
  if (!mes) return;
  const s = getSettings(), endpoint = activeEndpoint(), { name, avatar } = currentCharInfo(), bp = ensureBlueprint(name);
  const prevSticky = resolveStickyState(c.chat, mesId - 1, name, bp);
  let snap = overrideSnap;
  if (!snap) {
    const picMatch = String(mes.mes || "").match(/<pic>([\s\S]*?)<\/pic>/i);
    if (picMatch) snap = applyDirectorDelta(prevSticky, { action_scene: picMatch[1].trim() }, name, bp);
    else {
      const recent = c.chat.slice(Math.max(0, mesId - 2), mesId + 1).map((m) => `${m.name}: ${m.mes}`).join("\n---\n").slice(-4500);
      const loraSum = s.lora_rules.filter((r) => r.enabled).map((r) => `${r.id}:${r.keywords}`).join("; ");
      const delta = await callDirectorLLM(DIRECTOR_EXTRACT_SYSTEM_PROMPT, `Active Character: ${name} (outfits: ${Object.keys(bp.outfits || {}).join(", ")})\nPrevious Sticky: ${JSON.stringify(prevSticky)}\nLoRAs: ${loraSum}\nMessages:\n${recent}`);
      snap = applyDirectorDelta(prevSticky, delta || {}, name, bp);
    }
  }
  const loraSel = selectDynamicLoras({ charBlueprint: bp, rules: s.lora_rules, messageText: mes.mes || "", snapState: snap, nsfwMode: s.nsfw_lora_mode, maxDynamic: Number(s.max_dynamic_loras || 3) });
  snap.matched_lora_ids = loraSel.extra_loras.map((l) => l.id || l.name);
  const compiled = compileFinalPrompt({ charName: name, charBlueprint: bp, snapState: snap, loraSelection: loraSel, basePrefix: s.base_prefix, baseNegative: s.base_negative, defaultResMode: s.resolution_mode });
  const useNsfwRoute = snap.rating === "nsfw" && Boolean(s.nsfw_preset);
  const chosenPreset = snap.preset_override || (useNsfwRoute ? s.nsfw_preset : (s.sfw_preset || "00_Live_Canvas.preset"));
  const chosenModel = snap.preset_override ? (snap.model_override || "") : (snap.model_override ?? ((snap.rating === "nsfw" && s.nsfw_model) ? s.nsfw_model : (s.sfw_model || "")));
  snap.used_preset = chosenModel ? `${chosenPreset} [${chosenModel.replace(/^(ckpt|unet):/, "").split(/[\\/]/).pop()}]` : chosenPreset;
  const charKey = await sha8Hex(avatar || name);
  const avatarB64 = bp.avatar_anchor && avatar ? await fetchImageAsBase64(`/characters/${encodeURIComponent(avatar)}`) : "";
  const reqBody = buildGenerateRequestBody(endpoint, {
    prompt: compiled.positive, negative_prompt: compiled.negative, preset: chosenPreset, model_override: chosenModel,
    seed: Math.floor(Math.random() * 2147483647), width: c.extensionSettings?.sd?.width || 832, height: c.extensionSettings?.sd?.height || 1216,
    char_avatar: avatarB64, user_avatar: "", char_key: charKey, extra_loras: loraSel.extra_loras, prompt_mode: "append_after_prefix", resolution_mode: compiled.resolution_mode,
  });

  const genBtn = document.querySelector(`.mes[mesid="${mesId}"] .tavern_director_gen`), stripEl = document.querySelector(`.mes[mesid="${mesId}"] .tavern-director-strip`);
  genBtn?.classList.add("fa-spin"); genBtn?.setAttribute("aria-busy", "true"); stripEl?.setAttribute("aria-busy", "true");
  announceStatus(tr().genStart);
  try {
    const genRes = await fetch("/api/sd/comfy/generate", { method: "POST", headers: c.getRequestHeaders(), body: reqBody });
    if (!genRes.ok) throw new Error(await genRes.text());
    const { data, format } = await genRes.json();
    const saved = await apiPost("/api/images/upload", { image: data, format: format || "png", ch_name: name, filename: `td_${Date.now()}` });
    mes.extra ||= {};
    c.ensureMessageMediaIsArray?.(mes);
    if (!Array.isArray(mes.extra.media)) mes.extra.media = [];
    mes.extra.media.push({ url: saved.path, type: "image", title: compiled.positive });
    mes.extra.media_index = mes.extra.media.length - 1;
    mes.extra.inline_image = true;
    mes.extra.tavern_director_state = snap;
    mirrorSwipeExtra(mes);
    const mesEl = globalThis.jQuery?.(`.mes[mesid="${mesId}"]`);
    if (mesEl?.length) c.appendMediaToMessage(mes, mesEl);
    syncDirectorStrip(mesId);
    announceStatus(tr().genDone);
    await c.saveChat();
    if (snap.shot_type === "scene_bg") await setAsChatBackground(saved.path);
  } catch (err) {
    console.error("[TavernDirector]", err);
    announceStatus(`${tr().genFail}: ${err.message || err}`);
    globalThis.toastr?.error(String(err.message || err), "TavernDirector");
  } finally {
    genBtn?.classList.remove("fa-spin"); genBtn?.setAttribute("aria-busy", "false");
    stripEl?.setAttribute("aria-busy", "false");
    document.querySelector(`.mes[mesid="${mesId}"] .tavern-director-strip`)?.setAttribute("aria-busy", "false");
  }
}

async function pinMessageMediaAsRef(mesId) {
  if (getSettings().mode === "cloud") return globalThis.toastr?.warning("Pinning local ref.png requires Local ComfyUI mode");
  const c = ctx(), mes = c.chat?.[mesId], media = mes?.extra?.media;
  if (!Array.isArray(media) || !media.length) return;
  const b64 = await fetchImageAsBase64((media[mes.extra.media_index ?? (media.length - 1)] || media[0]).url);
  if (!b64) return;
  const { name, avatar } = currentCharInfo(), charKey = await sha8Hex(avatar || name);
  const res = await fetch("/api/sd/comfy/generate", {
    method: "POST", headers: c.getRequestHeaders(),
    body: JSON.stringify({ url: activeEndpoint(), prompt: JSON.stringify({ prompt: { "1": { class_type: "TavernPinRef", inputs: { char_key: charKey, ref_image: b64 } } } }) }),
  });
  if (!res.ok) throw new Error(await res.text());
  globalThis.toastr?.success(`${name}: ref.png pinned`);
}

async function setAsChatBackground(imagePath) {
  if (!imagePath) return;
  const c = ctx(), list = c.chatMetadata?.chat_backgrounds || [];
  if (list.includes(imagePath)) list.splice(list.indexOf(imagePath), 1);
  await c.eventSource.emit(c.eventTypes.FORCE_SET_BACKGROUND, { url: `url("${encodeURI(imagePath)}")`, path: imagePath });
  globalThis.toastr?.success(tr().setBg);
}

export function syncDirectorStrip(mesId) {
  const mesBlock = document.querySelector(`#chat .mes[mesid="${mesId}"] .mes_block`);
  if (!mesBlock) return;
  const mes = ctx().chat?.[mesId], snap = mes?.extra?.tavern_director_state, t = tr();
  let strip = mesBlock.querySelector(":scope > .tavern-director-strip");
  if (!snap || !Array.isArray(mes?.extra?.media) || !mes.extra.media.length) return strip?.remove();
  if (!strip) {
    strip = document.createElement("div");
    strip.className = "tavern-director-strip";
    mesBlock.querySelector(":scope > .mes_media_wrapper")?.after(strip);
  }
  strip.dataset.mesid = String(mesId);
  const { name } = currentCharInfo(), bp = ensureBlueprint(name);
  const cSnap = snap.chars?.[name] || Object.values(snap.chars || {})[0] || { outfit_key: "default", outfit_state: "intact" };
  const outfitOpts = Object.keys(bp.outfits || { default: {} }).map((k) => `<option value="${esc(k)}" ${k === cSnap.outfit_key ? "selected" : ""}>${esc(k)}</option>`).join("");
  const stateOpts = ["intact", "disheveled", "half_undressed", "nude"].map((st) => `<option value="${st}" ${st === cSnap.outfit_state ? "selected" : ""}>${st}</option>`).join("");
  const lorasTxt = (snap.matched_lora_ids || []).length ? esc(snap.matched_lora_ids.join(", ")) : t.noLora;
  const presetOpts = [`<option value="">${esc(t.followPanel)}</option>`, ...presetCatalog.map((p) => `<option value="${esc(p)}" ${p === (snap.preset_override || "") ? "selected" : ""}>${esc(p)}</option>`)].join("");
  strip.innerHTML = `<div class="td-strip-bar">
    <div class="td-strip-meta"><span>👤 ${snap.shot_type === "scene_bg" ? t.sceneBg : esc(name)}</span><span>· 🎞️ ${esc(snap.used_preset || "auto")}</span><span>· 👔 ${esc(cSnap.outfit_key)}(${esc(cSnap.outfit_state)})</span><span>· 😊 ${esc(snap.expression || t.defExpr)}</span><span>· 🧩 ${lorasTxt}</span></div>
    <div class="td-strip-actions">
      <button type="button" class="td-btn-xs" data-td-act="reroll">${t.reroll}</button><button type="button" class="td-btn-xs" data-td-act="toggle-edit" aria-expanded="false">${t.edit}</button>
      <button type="button" class="td-btn-xs" data-td-act="pin-ref">${t.pin}</button><button type="button" class="td-btn-xs" data-td-act="set-bg">${t.setBg}</button>
    </div></div>
    <div class="td-strip-editor"><div class="td-row"><label>${t.outfitSt}</label><select class="text_pole td-ed-preset" aria-label="${t.edPreset}">${presetOpts}</select><select class="text_pole td-ed-outfit" aria-label="${t.edOutfit}">${outfitOpts}</select><select class="text_pole td-ed-state" aria-label="${t.edState}">${stateOpts}</select>
      <select class="text_pole td-ed-rating" aria-label="${t.edRating}"><option value="sfw" ${snap.rating !== "nsfw" ? "selected" : ""}>SFW</option><option value="nsfw" ${snap.rating === "nsfw" ? "selected" : ""}>NSFW</option></select></div>
      <div class="td-row"><label>${t.exprAct}</label><input type="text" class="text_pole td-grow td-ed-expr" aria-label="${t.edExpr}" value="${esc(snap.expression)}" /><input type="text" class="text_pole td-grow td-ed-act" aria-label="${t.edAct}" value="${esc(snap.action_scene)}" />
      <button type="button" class="td-btn-xs" data-td-act="apply-edit">${t.apply}</button></div></div>`;
}

const syncAllVisibleStrips = () => document.querySelectorAll("#chat > .mes[mesid]").forEach((el) => syncDirectorStrip(Number(el.getAttribute("mesid"))));
const injectMessageButtons = () => document.querySelectorAll("#message_template .extraMesButtons, #chat .mes .extraMesButtons").forEach((b) => {
  if (!b.querySelector(".tavern_director_gen")) b.insertAdjacentHTML("afterbegin", `<div title="${esc(tr().genTip)}" class="mes_button tavern_director_gen fa-solid fa-wand-magic-sparkles interactable"></div>`);
});
const updateStatusBadge = (ok, detail = "") => { const el = document.getElementById("td_status_badge"); if (el) { el.textContent = ok ? `${tr().ok} (${detail})` : tr().off; el.classList.toggle("ok", Boolean(ok)); } };
function announceStatus(msg) {
  let el = document.getElementById("td_live_status");
  if (!el) { el = document.createElement("div"); el.id = "td_live_status"; el.className = "td-sr-only"; el.setAttribute("role", "status"); el.setAttribute("aria-live", "polite"); el.setAttribute("aria-atomic", "true"); (document.getElementById("chat") || document.body)?.appendChild?.(el); }
  el.textContent = String(msg || "");
}

function refreshPresetSelects(list) {
  const t = tr();
  for (const id of ["td_sfw_preset", "td_nsfw_preset"]) {
    const sel = document.getElementById(id);
    if (!sel) continue;
    const cur = id === "td_sfw_preset" ? getSettings().sfw_preset : getSettings().nsfw_preset;
    sel.innerHTML = (id === "td_nsfw_preset" ? ["", ...list] : list).map((v) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(v || t.noSwitch)}</option>`).join("");
  }
}

function renderLoraRules() {
  const host = document.getElementById("td_rules_list");
  if (!host) return;
  const rules = getSettings().lora_rules, t = tr();
  host.innerHTML = "";
  rules.forEach((r, idx) => {
    const row = document.createElement("div");
    row.className = "td-row";
    row.innerHTML = `<label class="td-check-target"><input type="checkbox" class="td-r-on" aria-label="${t.ruleOn}" ${r.enabled !== false ? "checked" : ""}/></label><div class="td-r-combo"></div>
      <input class="text_pole td-r-kw" style="width:105px" aria-label="${t.kwPh}" placeholder="${t.kwPh}" value="${esc(r.keywords)}"/><input class="text_pole td-r-mx" style="width:68px" aria-label="${t.mxPh}" placeholder="${t.mxPh}" value="${esc(r.mutex_group)}"/>
      <input class="text_pole td-r-air" style="width:92px" aria-label="Civitai AIR" placeholder="Civitai AIR" value="${esc(r.civitai_air)}"/><label style="min-width:auto"><input type="checkbox" class="td-r-nsfw" ${r.nsfw ? "checked" : ""}/>R18</label>
      <button type="button" class="td-btn-xs td-r-del" aria-label="${t.del}">✕</button>`;
    host.appendChild(row);
    mountLoraCombobox(row.querySelector(".td-r-combo"), () => loraCatalog, r.name || "", (m) => { r.name = m.rawName; if (m.triggers && !r.triggers) r.triggers = m.triggers; ctx().saveSettingsDebounced(); }, t.searchPh, t.ruleLora);
    row.querySelector(".td-r-on").addEventListener("change", (e) => { r.enabled = e.target.checked; ctx().saveSettingsDebounced(); });
    row.querySelector(".td-r-kw").addEventListener("change", (e) => { r.keywords = e.target.value.trim(); ctx().saveSettingsDebounced(); });
    row.querySelector(".td-r-mx").addEventListener("change", (e) => { r.mutex_group = e.target.value.trim(); ctx().saveSettingsDebounced(); });
    row.querySelector(".td-r-air").addEventListener("change", (e) => { r.civitai_air = e.target.value.trim(); ctx().saveSettingsDebounced(); });
    row.querySelector(".td-r-nsfw").addEventListener("change", (e) => { r.nsfw = e.target.checked; ctx().saveSettingsDebounced(); });
    row.querySelector(".td-r-del").addEventListener("click", () => {
      rules.splice(idx, 1); ctx().saveSettingsDebounced(); renderLoraRules();
      const dels = host.querySelectorAll(".td-r-del");
      (dels[Math.min(idx, rules.length - 1)] || document.getElementById("td_add_rule"))?.focus?.({ preventScroll: true });
    });
  });
}

function renderCharacterForm() {
  const box = document.getElementById("td_char_box");
  if (!box) return;
  const { name } = currentCharInfo(), bp = ensureBlueprint(name), t = tr();
  box.innerHTML = `<div class="td-row"><strong>${t.bpTitle}${esc(name)}</strong><button type="button" class="menu_button" id="td_btn_extract">${t.extract}</button></div>
    ${bp.avatar_note ? `<div class="td-badge">⚠️ ${esc(bp.avatar_note)}</div>` : ""}
    <div class="td-row"><label for="td_bp_id">${t.l1}</label><input id="td_bp_id" class="text_pole td-grow" value="${esc(bp.identity_tags)}" placeholder="${t.l1Ph}" /></div>
    <div class="td-row"><label for="td_bp_neg">${t.neg}</label><input id="td_bp_neg" class="text_pole td-grow" value="${esc(bp.negative_locks)}" /></div>
    <div class="td-row"><label for="td_bp_nude">${t.nudeKeep}</label><input id="td_bp_nude" class="text_pole td-grow" value="${esc(bp.keep_when_nude)}" /></div>
    <div class="td-row"><label for="td_bp_outfits">${t.outfits}</label><textarea id="td_bp_outfits" class="text_pole td-grow" rows="2">${esc(JSON.stringify(bp.outfits))}</textarea></div>
    <div id="td_bp_outfits_err" class="td-field-err" role="alert"></div>
    <div class="td-row"><label>${t.charLora}</label><div id="td_char_lora_combo"></div><input id="td_bp_air" class="text_pole" style="width:92px" aria-label="Cloud AIR" placeholder="Cloud AIR" value="${esc(bp.char_lora?.civitai_air)}"/><input id="td_bp_lora_w" type="number" step="0.05" style="width:62px" class="text_pole" aria-label="${t.strength}" value="${Number(bp.char_lora?.strength ?? 0.8)}" /></div>`;
  mountLoraCombobox(box.querySelector("#td_char_lora_combo"), () => loraCatalog, bp.char_lora?.name || "", (m) => { bp.char_lora.name = m.rawName; if (m.triggers) bp.char_lora.triggers = m.triggers; ctx().saveSettingsDebounced(); }, t.searchPh, t.charLora);
  box.querySelector("#td_btn_extract")?.addEventListener("click", () => autoExtractBlueprint());
  const saveBp = () => {
    bp.identity_tags = box.querySelector("#td_bp_id").value.trim(); bp.negative_locks = box.querySelector("#td_bp_neg").value.trim();
    bp.keep_when_nude = box.querySelector("#td_bp_nude").value.trim(); bp.char_lora.civitai_air = box.querySelector("#td_bp_air").value.trim();
    bp.char_lora.strength = Number(box.querySelector("#td_bp_lora_w").value || 0.8);
    const outEl = box.querySelector("#td_bp_outfits"), errEl = box.querySelector("#td_bp_outfits_err");
    try {
      const parsed = JSON.parse(outEl.value);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(tr().jsonObjErr);
      bp.outfits = parsed;
      outEl.removeAttribute("aria-invalid"); outEl.removeAttribute("aria-describedby");
      if (errEl) errEl.textContent = "";
    } catch (err) {
      outEl.setAttribute("aria-invalid", "true"); outEl.setAttribute("aria-describedby", "td_bp_outfits_err");
      if (errEl) errEl.textContent = `${tr().outfitsErr}: ${err.message || err}`;
    }
    ctx().saveSettingsDebounced();
  };
  ["#td_bp_id", "#td_bp_neg", "#td_bp_nude", "#td_bp_outfits", "#td_bp_air", "#td_bp_lora_w"].forEach((sel) => box.querySelector(sel)?.addEventListener("change", saveBp));
}

function mountSettingsPanel({ restoreFocusId = null, wasOpen = false } = {}) {
  const host = document.getElementById("extensions_settings2") || document.getElementById("extensions_settings");
  if (!host) return;
  document.getElementById("tavern_director_drawer")?.remove();
  const s = getSettings(), t = tr(), profiles = ctx().extensionSettings?.connectionManager?.profiles || [];
  const profOpts = [`<option value="">${esc(t.autoProf)}</option>`, ...profiles.map((p) => `<option value="${esc(p.id)}" ${p.id === s.director_profile_id ? "selected" : ""}>${esc(p.name)}</option>`)].join("");
  const wrap = document.createElement("div");
  wrap.id = "tavern_director_drawer"; wrap.className = "inline-drawer";
  wrap.innerHTML = `<div class="inline-drawer-toggle inline-drawer-header"><b>🎬 Tavern Director (ComfyUI Socket)</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
    <div class="inline-drawer-content tavern-director-panel">
      <div class="td-row"><button type="button" class="menu_button" id="td_btn_oneclick">${t.bind}</button><span id="td_status_badge" class="td-badge" role="status" aria-live="polite" aria-atomic="true">${t.pending}</span>
        <select id="td_mode" class="text_pole" aria-label="${t.mode}"><option value="local" ${s.mode === "local" ? "selected" : ""}>${t.localMode}</option><option value="cloud" ${s.mode === "cloud" ? "selected" : ""}>${t.cloudMode}</option></select>
        <select id="td_lang" class="text_pole" style="width:78px" aria-label="${t.lang}"><option value="auto" ${s.lang === "auto" ? "selected" : ""}>🌐 Auto</option><option value="zh" ${s.lang === "zh" ? "selected" : ""}>中文</option><option value="en" ${s.lang === "en" ? "selected" : ""}>EN</option></select></div>
      <div class="td-row"><label for="td_local_url">${t.localUrl}</label><input id="td_local_url" class="text_pole td-grow" value="${esc(s.local_url)}" /><input id="td_local_tok" class="text_pole" style="width:105px" aria-label="LAN Token" placeholder="LAN Token" value="${esc(s.local_token)}" /></div>
      <div class="td-row"><label for="td_cloud_url">${t.cloudUrl}</label><input id="td_cloud_url" class="text_pole td-grow" placeholder="https://worker.example.com" value="${esc(s.cloud_url)}" /><input id="td_cloud_tok" class="text_pole" style="width:105px" aria-label="Worker Token" placeholder="Worker Token" value="${esc(s.cloud_token)}" /></div>
      <div class="td-row"><label>${t.presets}</label><select id="td_sfw_preset" class="text_pole td-grow" aria-label="${t.sfwPre}"><option value="${esc(s.sfw_preset)}">${esc(s.sfw_preset)}</option></select><select id="td_nsfw_preset" class="text_pole td-grow" aria-label="${t.nsfwPre}"><option value="${esc(s.nsfw_preset)}">${esc(s.nsfw_preset || t.noSwitch)}</option></select></div>
      <div class="td-row"><label>${t.modelOv}</label><div id="td_sfw_model_combo" class="td-grow"></div><div id="td_nsfw_model_combo" class="td-grow"></div></div>
      <div class="td-row"><label for="td_res_mode">${t.resLabel}</label><select id="td_res_mode" class="text_pole"><option value="preset" ${s.resolution_mode === "preset" ? "selected" : ""}>${t.resPreset}</option><option value="st_override" ${s.resolution_mode === "st_override" ? "selected" : ""}>${t.resSt}</option><option value="landscape" ${s.resolution_mode === "landscape" ? "selected" : ""}>${t.resLand}</option></select><input id="td_base_pre" class="text_pole td-grow" aria-label="${t.prePh}" placeholder="${t.prePh}" value="${esc(s.base_prefix)}"/><input id="td_base_neg" class="text_pole td-grow" aria-label="${t.negPh}" placeholder="${t.negPh}" value="${esc(s.base_negative)}"/></div>
      <div class="td-row"><label for="td_profile">${t.subLlm}</label><select id="td_profile" class="text_pole td-grow">${profOpts}</select><select id="td_nsfw_mode" class="text_pole" aria-label="${t.nsfwMode}"><option value="auto" ${s.nsfw_lora_mode === "auto" ? "selected" : ""}>R18: Auto</option><option value="on" ${s.nsfw_lora_mode === "on" ? "selected" : ""}>R18: On</option><option value="off" ${s.nsfw_lora_mode === "off" ? "selected" : ""}>R18: Off</option></select><input id="td_max_loras" type="number" min="0" max="5" style="width:52px" class="text_pole" title="Max Dynamic LoRAs (0-5)" value="${s.max_dynamic_loras ?? 3}"/><label style="min-width:auto"><input type="checkbox" id="td_auto_gen" ${s.auto_gen ? "checked" : ""}/>${t.autoGen}</label></div>
      <div id="td_char_box" class="td-card-box"></div>
      <div class="td-lora-box"><div class="td-row"><strong>${t.pool}</strong><button type="button" class="td-btn-xs" id="td_add_rule">${t.addRule}</button><button type="button" class="td-btn-xs" id="td_export_json">${t.exp}</button><button type="button" class="td-btn-xs" id="td_import_json">${t.imp}</button><input type="file" id="td_import_file" accept=".json" style="display:none"/></div><div id="td_import_err" class="td-field-err" role="alert"></div><div id="td_rules_list"></div></div>
      <div id="td_live_status" class="td-sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
    </div>`;
  host.appendChild(wrap);
  wrap.querySelector("#td_btn_oneclick").addEventListener("click", () => oneClickBindAndSync({ quiet: false }).catch((e) => globalThis.toastr?.error(e.message)));
  wrap.querySelector("#td_lang").addEventListener("change", (ev) => {
    s.lang = ev.target.value; ctx().saveSettingsDebounced();
    const content = wrap.querySelector(".inline-drawer-content");
    const open = Boolean(content && (content.classList.contains("open") || content.style?.display === "block" || (typeof getComputedStyle === "function" && typeof Element !== "undefined" && content instanceof Element && getComputedStyle(content).display !== "none")));
    mountSettingsPanel({ restoreFocusId: "td_lang", wasOpen: open });
    syncAllVisibleStrips();
  });
  wrap.querySelector("#td_add_rule").addEventListener("click", () => { s.lora_rules.push({ id: `r_${Date.now().toString(36)}`, enabled: true, name: "", keywords: "", mutex_group: "", nsfw: false, strength: 0.75, triggers: "", civitai_air: "" }); ctx().saveSettingsDebounced(); renderLoraRules(); });
  wrap.querySelector("#td_export_json").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify({ blueprints: s.blueprints, lora_rules: s.lora_rules }, null, 2)], { type: "application/json" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "tavern-director-config.json" }); a.click(); URL.revokeObjectURL(a.href);
  });
  const fileIn = wrap.querySelector("#td_import_file"), importErr = wrap.querySelector("#td_import_err");
  wrap.querySelector("#td_import_json").addEventListener("click", () => fileIn.click());
  fileIn.addEventListener("change", async () => {
    if (!fileIn.files?.[0]) return;
    try {
      const data = JSON.parse(await fileIn.files[0].text());
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(tr().jsonObjErr);
      if (data.blueprints && typeof data.blueprints === "object" && !Array.isArray(data.blueprints)) Object.assign(s.blueprints, data.blueprints);
      if (Array.isArray(data.lora_rules)) s.lora_rules = data.lora_rules;
      if (importErr) importErr.textContent = "";
      ctx().saveSettingsDebounced(); renderCharacterForm(); renderLoraRules();
    } catch (err) {
      const msg = `${tr().importErr}: ${err.message || err}`;
      if (importErr) importErr.textContent = msg;
      globalThis.toastr?.error(msg, "TavernDirector");
    } finally { fileIn.value = ""; }
  });
  const bind = (id, key, bool = false) => wrap.querySelector(id)?.addEventListener("change", (ev) => { s[key] = bool ? ev.target.checked : ev.target.value.trim(); ctx().saveSettingsDebounced(); });
  bind("#td_mode", "mode"); bind("#td_local_url", "local_url"); bind("#td_local_tok", "local_token"); bind("#td_cloud_url", "cloud_url"); bind("#td_cloud_tok", "cloud_token");
  bind("#td_sfw_preset", "sfw_preset"); bind("#td_nsfw_preset", "nsfw_preset"); bind("#td_res_mode", "resolution_mode"); bind("#td_base_pre", "base_prefix"); bind("#td_base_neg", "base_negative"); bind("#td_max_loras", "max_dynamic_loras"); bind("#td_profile", "director_profile_id"); bind("#td_nsfw_mode", "nsfw_lora_mode"); bind("#td_auto_gen", "auto_gen", true);
  const fmtMod = (m) => !m.rawName ? "" : (m.triggers === "ckpt" || m.triggers === "unet" ? `${m.triggers}:${m.rawName}` : m.rawName);
  mountLoraCombobox(wrap.querySelector("#td_sfw_model_combo"), () => modelCatalog, s.sfw_model || "", (m) => { s.sfw_model = fmtMod(m); ctx().saveSettingsDebounced(); }, t.modelPh, t.sfwMod);
  mountLoraCombobox(wrap.querySelector("#td_nsfw_model_combo"), () => modelCatalog, s.nsfw_model || "", (m) => { s.nsfw_model = fmtMod(m); ctx().saveSettingsDebounced(); }, t.modelPh, t.nsfwMod);
  renderCharacterForm(); renderLoraRules();
  if (wasOpen) {
    const content = wrap.querySelector(".inline-drawer-content"), icon = wrap.querySelector(".inline-drawer-icon");
    content?.classList.add("open"); if (content?.style) content.style.display = "block";
    icon?.classList.remove("down", "fa-circle-chevron-down"); icon?.classList.add("up", "fa-circle-chevron-up");
  }
  if (restoreFocusId) wrap.querySelector(`#${restoreFocusId}`)?.focus?.({ preventScroll: true });
}

function initExtension() {
  if (booted || !globalThis.SillyTavern || typeof document === "undefined") return;
  booted = true;
  const c = ctx(), et = c.eventTypes;
  mountSettingsPanel(); injectMessageButtons(); syncAllVisibleStrips();
  oneClickBindAndSync({ quiet: true }).catch(() => updateStatusBadge(false));
  document.getElementById("chat")?.addEventListener("click", (ev) => {
    const genBtn = ev.target.closest(".tavern_director_gen");
    if (genBtn) { const m = Number(genBtn.closest(".mes")?.getAttribute("mesid")); if (!Number.isNaN(m)) generateForMessage(m); return; }
    const actBtn = ev.target.closest("[data-td-act]");
    if (!actBtn) return;
    const strip = actBtn.closest(".tavern-director-strip"), mesId = Number(strip?.dataset.mesid), mes = c.chat?.[mesId];
    if (!mes) return;
    const act = actBtn.dataset.tdAct;
    if (act === "reroll") generateForMessage(mesId, structuredClone(mes.extra.tavern_director_state));
    else if (act === "toggle-edit") actBtn.setAttribute("aria-expanded", String(strip.querySelector(".td-strip-editor")?.classList.toggle("open") === true));
    else if (act === "pin-ref") pinMessageMediaAsRef(mesId).catch((e) => globalThis.toastr?.error(e.message));
    else if (act === "set-bg") { const media = mes.extra?.media || []; setAsChatBackground((media[mes.extra.media_index ?? (media.length - 1)] || media[0])?.url); }
    else if (act === "apply-edit") {
      const snap = structuredClone(mes.extra.tavern_director_state), { name } = currentCharInfo();
      (snap.chars ||= {})[name] = { outfit_key: strip.querySelector(".td-ed-outfit").value, outfit_state: strip.querySelector(".td-ed-state").value, partial_notes: snap.chars[name]?.partial_notes || "" };
      snap.preset_override = strip.querySelector(".td-ed-preset").value;
      snap.rating = strip.querySelector(".td-ed-rating").value; snap.expression = strip.querySelector(".td-ed-expr").value.trim(); snap.action_scene = strip.querySelector(".td-ed-act").value.trim();
      generateForMessage(mesId, snap);
    }
  });
  [et.CHAT_CHANGED, et.MORE_MESSAGES_LOADED, et.MEDIA_ATTACHMENT_DELETED].forEach((ev) => ev && c.eventSource.on(ev, () => { injectMessageButtons(); renderCharacterForm(); syncAllVisibleStrips(); }));
  [et.USER_MESSAGE_RENDERED, et.MESSAGE_UPDATED, et.MESSAGE_SWIPED].forEach((ev) => ev && c.eventSource.on(ev, (id) => syncDirectorStrip(Number(id))));
  if (et.IMAGE_SWIPED) c.eventSource.on(et.IMAGE_SWIPED, ({ message }) => syncDirectorStrip(c.chat.indexOf(message)));
  if (et.CHARACTER_MESSAGE_RENDERED) c.eventSource.on(et.CHARACTER_MESSAGE_RENDERED, (id) => { syncDirectorStrip(Number(id)); if (getSettings().auto_gen) setTimeout(() => generateForMessage(Number(id)), 10); });
}

if (typeof document !== "undefined" && globalThis.SillyTavern) {
  ctx().eventSource.on(ctx().eventTypes.APP_READY, initExtension);
  if (document.getElementById("chat")) setTimeout(initExtension, 50);
}
