// Searchable vanilla ESM combobox for 800+ ComfyUI LoRAs (normalizes "\" -> "/" for search, preserves raw value).
export function parseLoraCatalogEntry(rawEntry) {
  const s = String(rawEntry || ""), idx = s.indexOf("|");
  const rawName = idx >= 0 ? s.slice(0, idx) : s, triggers = idx >= 0 ? s.slice(idx + 1) : "";
  return { rawName, displayName: rawName.replace(/\\/g, "/"), triggers, searchKey: `${rawName.replace(/\\/g, "/")} ${triggers}`.toLowerCase() };
}

export function filterLoraCatalog(entries, query, limit = 50) {
  const tokens = String(query || "").replace(/^(ckpt|unet):/i, "$1 ").replace(/\\/g, "/").toLowerCase().trim().split(/\s+/).filter(Boolean);
  const out = [];
  for (const item of entries) {
    if (tokens.every((t) => item.searchKey.includes(t)) && out.push(item) >= limit) break;
  }
  return out;
}

export function mountLoraCombobox(container, getCatalog, initialValue, onSelect, placeholder = "Search LoRA (folder / trigger)...") {
  container.classList.add("td-combobox");
  container.innerHTML = `<input type="search" class="text_pole" placeholder="${placeholder.replace(/"/g, "&quot;")}" /><div class="td-combo-list"></div>`;
  const input = container.querySelector("input"), listEl = container.querySelector(".td-combo-list");
  input.value = initialValue || "";
  let timer = null;
  const render = () => {
    const matches = filterLoraCatalog(getCatalog(), input.value, 50);
    listEl.innerHTML = "";
    for (const m of matches) {
      const row = document.createElement("div");
      row.className = "td-combo-item";
      row.textContent = m.displayName;
      if (m.triggers) row.insertAdjacentHTML("beforeend", `<span class="td-combo-trig">⚡ ${m.triggers.replace(/</g, "&lt;")}</span>`);
      row.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        input.value = m.rawName;
        listEl.classList.remove("open");
        onSelect(m);
      });
      listEl.appendChild(row);
    }
    listEl.classList.toggle("open", matches.length > 0 && document.activeElement === input);
  };
  input.addEventListener("focus", render);
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(render, 120); });
  input.addEventListener("change", () => onSelect({ rawName: input.value.trim(), triggers: "" }));
  input.addEventListener("blur", () => setTimeout(() => listEl.classList.remove("open"), 150));
  return { getValue: () => input.value.trim(), setValue: (v) => { input.value = v || ""; } };
}
