// Pure state machine, prompt compiler, LoRA mutex router, and Card Architect prompts for ST-TavernDirector.
export const CARD_ARCHITECT_SYSTEM_PROMPT = `You are TavernCardArchitect. Extract a drift-proof 3-layer visual blueprint from character card prose and worldbook.
STRICT 5 IRON RULES:
1. TEXT OVER AVATAR: Prose (description/first_mes/worldbook) wins over avatar; note conflicts in avatar_note.
2. EXPLICIT AGE & PHYSIQUE: Pin adult/body tags (e.g. "mature female, adult, sharp facial features, tall, slender, medium breasts") and counter-priors in negative_locks ("child, loli, chibi").
3. ANTI-BLEED & ANTI-GARBLED: Pin exact hair/eye hues; add cross-color bleed & text locks in negative_locks (e.g. "green hair, multicolored hair, text, letters, garbled text").
4. L1 IDENTITY vs L2 OUTFITS: identity_tags holds permanent biology ONLY; keep_when_nude holds signature items retained when nude (glasses, collar, tattoo, dog tags).
5. TWO-PART POSITIVE OUTFITS: Split outfits into {"outer":"...","inner":"..."} using positive nouns ONLY. NEVER write "removed", "without", or "no X".
Return strict JSON ONLY: {"identity_tags":"...","negative_locks":"...","keep_when_nude":"...","default_outfit":"default","avatar_note":"...","outfits":{"default":{"outer":"...","inner":"..."}}}`;

export const DIRECTOR_EXTRACT_SYSTEM_PROMPT = `You are TavernDirector, an incremental visual tracker for roleplay messages (prose + GM/MVU status blocks). Never rewrite L1 traits. Output strict JSON ONLY:
{"shot_type":"character|scene_bg","present_chars":["Name"],"focus_char":"Name","location_lighting_change":"","outfit_change_to":"","outfit_state":"intact|disheveled|half_undressed|nude|keep","partial_notes":"","expression":"","action_scene":"","rating":"sfw|nsfw","matched_lora_ids":[]}`;

export function normalizeEndpointUrl(rawUrl, token = "") {
  let base = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!base) return "";
  const tok = String(token || "").trim();
  if (tok && !base.includes("/tavern/t/")) base = `${base.replace(/\/tavern$/, "")}/tavern/t/${tok}`;
  else if (!/\/tavern(\/t\/[^/]+)?$/.test(base)) base += "/tavern";
  return base.replace(/\/+$/, "");
}

export async function sha8Hex(text) {
  const val = String(text || "").trim();
  if (!val) return "";
  if (globalThis.crypto?.subtle) {
    const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(val));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 8);
  }
  let h1 = 0xdeadbeef ^ val.length, h2 = 0x41c6ce57 ^ val.length;
  for (let i = 0; i < val.length; i++) { h1 = Math.imul(h1 ^ val.charCodeAt(i), 2654435761); h2 = Math.imul(h2 ^ val.charCodeAt(i), 1597334677); }
  return ((h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0")).slice(0, 8);
}

const stripNeg = (s) => String(s || "").split(",").map((t) => t.trim()).filter((t) => t && !/\b(removed|taken off|without|no\s+\w+)\b/i.test(t)).join(", ");

export function compileOutfitTags(bp, charState) {
  const outfits = bp?.outfits || {};
  const key = (charState?.outfit_key && outfits[charState.outfit_key]) ? charState.outfit_key : (bp?.default_outfit || Object.keys(outfits)[0] || "default");
  const entry = outfits[key] || { outer: "", inner: "" };
  const outer = typeof entry === "string" ? "" : stripNeg(entry.outer);
  const inner = typeof entry === "string" ? stripNeg(entry) : stripNeg(entry.inner);
  const mode = charState?.outfit_state || "intact", notes = stripNeg(charState?.partial_notes || ""), keepNude = stripNeg(bp?.keep_when_nude || "");
  if (mode === "nude") return [keepNude, "nude", notes].filter(Boolean).join(", ");
  if (mode === "half_undressed") return [outer ? inner : [inner, "partially undressed, clothes pull"].filter(Boolean).join(", "), notes].filter(Boolean).join(", ");
  if (mode === "disheveled") return [outer, inner, "disheveled clothes, unbuttoned, loose", notes].filter(Boolean).join(", ");
  return [outer, inner, notes].filter(Boolean).join(", ");
}

export function resolveStickyState(chatArr, upToMesId, charName, bp) {
  const fbKey = bp?.default_outfit || Object.keys(bp?.outfits || {})[0] || "default";
  let loc = "", cSnap = null;
  for (let i = Math.min(upToMesId, chatArr.length - 1); i >= 0 && (!loc || !cSnap); i--) {
    const st = chatArr[i]?.extra?.tavern_director_state;
    if (st) {
      if (!loc && st.location_lighting) loc = st.location_lighting;
      if (!cSnap && st.chars?.[charName]) cSnap = { ...st.chars[charName] };
    }
  }
  return { location_lighting: loc || "indoors, cinematic lighting", char: cSnap || { outfit_key: fbKey, outfit_state: "intact", partial_notes: "" } };
}

export function applyDirectorDelta(prevSticky, delta, charName, bp) {
  const outfits = bp?.outfits || {};
  const nextKey = (delta?.outfit_change_to && outfits[delta.outfit_change_to]) ? delta.outfit_change_to : prevSticky.char.outfit_key;
  const nextState = ["intact", "disheveled", "half_undressed", "nude"].includes(delta?.outfit_state) ? delta.outfit_state : prevSticky.char.outfit_state;
  return {
    shot_type: delta?.shot_type === "scene_bg" ? "scene_bg" : "character",
    rating: delta?.rating === "nsfw" ? "nsfw" : "sfw",
    location_lighting: String(delta?.location_lighting_change || "").trim() || prevSticky.location_lighting,
    expression: stripNeg(delta?.expression || ""),
    action_scene: stripNeg(delta?.action_scene || ""),
    matched_lora_ids: Array.isArray(delta?.matched_lora_ids) ? delta.matched_lora_ids : [],
    chars: { [charName]: { outfit_key: nextKey, outfit_state: nextState, partial_notes: delta?.partial_notes !== undefined ? stripNeg(delta.partial_notes) : (prevSticky.char.partial_notes || "") } },
  };
}

export function selectDynamicLoras({ charBlueprint: bp, rules = [], messageText = "", snapState, nsfwMode = "auto", maxDynamic = 3 }) {
  const out = [], triggers = [], isNsfw = snapState?.rating === "nsfw";
  if (snapState?.shot_type !== "scene_bg" && bp?.char_lora?.name) {
    const cl = bp.char_lora;
    out.push({ name: cl.name, civitai_air: cl.civitai_air || "", strength_model: Number(cl.strength ?? 0.8), strength_clip: Number(cl.strength ?? 0.8), model_only: Boolean(cl.model_only) });
    if (cl.triggers) triggers.push(cl.triggers);
  }
  const usedMutex = new Set(), explicitIds = new Set(snapState?.matched_lora_ids || []);
  const hay = `${messageText} ${snapState?.action_scene || ""} ${snapState?.expression || ""}`.toLowerCase();
  for (const r of rules) {
    if (out.length >= maxDynamic || !r?.enabled || !r?.name) continue;
    if (r.nsfw && (nsfwMode === "off" || (nsfwMode === "auto" && !isNsfw))) continue;
    if (r.mutex_group && usedMutex.has(r.mutex_group)) continue;
    const kws = String(r.keywords || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!(explicitIds.has(r.id) || (nsfwMode === "on" && r.nsfw && !kws.length) || kws.some((k) => hay.includes(k)))) continue;
    if (r.mutex_group) usedMutex.add(r.mutex_group);
    out.push({ name: r.name, civitai_air: r.civitai_air || "", strength_model: Number(r.strength ?? 0.75), strength_clip: Number(r.strength ?? 0.75), model_only: Boolean(r.model_only), id: r.id });
    if (r.triggers) triggers.push(r.triggers);
  }
  return { extra_loras: out, trigger_tags: triggers.filter(Boolean).join(", ") };
}

export function compileFinalPrompt({ charName, charBlueprint: bp, snapState, loraSelection, basePrefix = "", baseNegative = "", defaultResMode = "preset" }) {
  if (snapState.shot_type === "scene_bg") {
    return { positive: [basePrefix, "scenery, no humans, background art", snapState.location_lighting, snapState.action_scene].map((s) => String(s || "").trim()).filter(Boolean).join(", "), negative: [baseNegative, "1girl, 1boy, person, character"].filter(Boolean).join(", "), resolution_mode: "landscape" };
  }
  const cState = snapState.chars?.[charName] || { outfit_key: bp?.default_outfit, outfit_state: "intact", partial_notes: "" };
  const ratingTag = snapState.rating === "nsfw" ? "nsfw" : "";
  const pos = [basePrefix, ratingTag, "1girl, solo", loraSelection?.trigger_tags || "", bp?.identity_tags || charName, compileOutfitTags(bp, cState), snapState.expression, snapState.action_scene, snapState.location_lighting].map((s) => String(s || "").trim()).filter(Boolean).join(", ");
  return { positive: pos, negative: [baseNegative, bp?.negative_locks || ""].map((s) => String(s || "").trim()).filter(Boolean).join(", "), resolution_mode: snapState.resolution_override || defaultResMode || "preset" };
}

export function mirrorSwipeExtra(mes) {
  if (mes && Array.isArray(mes.swipe_info) && typeof mes.swipe_id === "number" && mes.swipe_info[mes.swipe_id]) {
    mes.swipe_info[mes.swipe_id].extra = structuredClone(mes.extra || {});
  }
}

export function buildGenerateRequestBody(endpointUrl, bridgeInputs) {
  return JSON.stringify({ url: endpointUrl, prompt: JSON.stringify({ prompt: { "1": { class_type: "TavernSocketBridge", inputs: bridgeInputs } } }) });
}

export function resolveUiLang(pref = "auto", envLocale = "") {
  if (pref === "zh" || pref === "en") return pref;
  return String(envLocale || "").toLowerCase().startsWith("zh") ? "zh" : "en";
}

export const UI_I18N = {
  zh: {
    bind: "⚡ 一键接通插座 & 同步 LoRA", pending: "⚪ 待检测", ok: "🟢 已接通", off: "⚪ 未连接",
    localMode: "🖥️ 本地 ComfyUI", cloudMode: "☁️ 云端 civitai.red", localUrl: "本地地址", cloudUrl: "云端地址",
    presets: "日常 / 成人预设", noSwitch: "(跟随日常线 / 不切换)", modelOv: "底模权重覆盖", modelPh: "默认用预设自带底模 (可搜 ckpt / unet 覆盖)...", subLlm: "副模型/R18", autoProf: "(自动选副模型或回退主模型)",
    resLabel: "尺寸 / 词头", resPreset: "沿用预设尺寸", resSt: "用酒馆面板尺寸", resLand: "强制横屏16:9",
    prePh: "全局正向词头(Anima留空)", negPh: "全局通用负向词", followPanel: "(跟随面板路由)",
    autoGen: "自动画", bpTitle: "当前角色蓝图：", extract: "✨ 从角色卡/世界书一键建档",
    l1: "L1 本体锁", l1Ph: "发色/瞳色/年龄体态（永不被LLM改写）", neg: "负向防串色", nudeKeep: "裸体保留物",
    outfits: "L2 服装JSON", charLora: "角色 LoRA", searchPh: "搜索 LoRA（子目录 / 触发词）...",
    pool: "动态概念/NSFW LoRA 触发池", addRule: "+ 新增规则", exp: "📤 导出", imp: "📥 导入",
    kwPh: "触发关键词", mxPh: "互斥组", sceneBg: "空镜场景", defExpr: "默认", noLora: "无额外LoRA",
    reroll: "🔄 重画", edit: "✏️ 修正衣/情", pin: "📌 钉为参考脸", setBg: "🖼️ 设为背景",
    outfitSt: "服装/状态", exprAct: "表情/动作", apply: "✅ 应用并重画", genTip: "TavernDirector 一键出图",
    mode: "运行模式", lang: "界面语言", sfwPre: "日常预设", nsfwPre: "成人预设", sfwMod: "日常底模", nsfwMod: "成人底模", nsfwMode: "R18 LoRA 模式", strength: "强度",
    ruleOn: "启用此规则", ruleLora: "LoRA", del: "删除此规则", edPreset: "预设", edOutfit: "服装", edState: "状态", edRating: "分级", edExpr: "表情", edAct: "动作",
    genStart: "正在生成图像…", genDone: "图像生成完成", genFail: "图像生成失败", outfitsErr: "服装 JSON 格式错误", importErr: "配置导入失败", jsonObjErr: "需要 JSON 对象",
  },
  en: {
    bind: "⚡ One-Click Bind & Sync LoRAs", pending: "⚪ Unchecked", ok: "🟢 Connected", off: "⚪ Disconnected",
    localMode: "🖥️ Local ComfyUI", cloudMode: "☁️ Cloud civitai.red", localUrl: "Local URL", cloudUrl: "Cloud URL",
    presets: "SFW / NSFW", noSwitch: "(Same as SFW / No switch)", modelOv: "Model Override", modelPh: "Preset default (search ckpt / unet to override)...", subLlm: "Director/R18", autoProf: "(Auto Profile or Main LLM)",
    resLabel: "Size / Tags", resPreset: "Preset Native Size", resSt: "ST Panel WxH", resLand: "Force 16:9",
    prePh: "Global Pos Prefix (empty for Anima)", negPh: "Global Base Negative", followPanel: "(Follow Panel Route)",
    autoGen: "Auto-Gen", bpTitle: "Character Blueprint: ", extract: "✨ Extract from Card/Worldbook",
    l1: "L1 Identity", l1Ph: "Immutable hair/eye/age/body tags", neg: "Neg Locks", nudeKeep: "Keep Nude",
    outfits: "L2 Outfits", charLora: "Char LoRA", searchPh: "Search LoRA (folder / trigger)...",
    pool: "Dynamic Concept / NSFW LoRA Pool", addRule: "+ Add Rule", exp: "📤 Export", imp: "📥 Import",
    kwPh: "Keywords", mxPh: "Mutex", sceneBg: "Scene BG", defExpr: "default", noLora: "no extra LoRA",
    reroll: "🔄 Reroll", edit: "✏️ Edit Outfit/Mood", pin: "📌 Pin Face Ref", setBg: "🖼️ Set Chat BG",
    outfitSt: "Outfit/State", exprAct: "Mood/Action", apply: "✅ Apply & Reroll", genTip: "TavernDirector Generate",
    mode: "Mode", lang: "Language", sfwPre: "SFW preset", nsfwPre: "NSFW preset", sfwMod: "SFW model", nsfwMod: "NSFW model", nsfwMode: "R18 LoRA mode", strength: "Strength",
    ruleOn: "Rule enabled", ruleLora: "LoRA", del: "Delete rule", edPreset: "Preset", edOutfit: "Outfit", edState: "State", edRating: "Rating", edExpr: "Mood", edAct: "Action",
    genStart: "Generating image…", genDone: "Image generated", genFail: "Image generation failed", outfitsErr: "Invalid outfits JSON", importErr: "Config import failed", jsonObjErr: "Expected a JSON object",
  },
};
