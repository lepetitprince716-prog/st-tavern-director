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

let comboSeq = 0;
export function mountLoraCombobox(container, getCatalog, initialValue, onSelect, placeholder = "Search LoRA (folder / trigger)...", label = placeholder) {
  const uid = `td-combo-${++comboSeq}`, attr = (v) => v.replace(/"/g, "&quot;");
  container.classList.add("td-combobox");
  container.innerHTML = `<input type="search" class="text_pole" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${uid}" aria-label="${attr(label)}" placeholder="${attr(placeholder)}" /><div class="td-combo-list" id="${uid}" role="listbox" aria-label="${attr(label)}"></div>`;
  const input = container.querySelector("input"), listEl = container.querySelector(".td-combo-list");
  input.value = initialValue || "";
  let timer = null, matches = [], active = -1;
  const setActive = (i) => {
    listEl.children[active]?.setAttribute("aria-selected", "false");
    active = i;
    const row = listEl.children[i];
    row?.setAttribute("aria-selected", "true");
    row?.scrollIntoView?.({ block: "nearest" });
    if (row) input.setAttribute("aria-activedescendant", row.id); else input.removeAttribute("aria-activedescendant");
  };
  const setOpen = (open) => {
    listEl.classList.toggle("open", open);
    input.setAttribute("aria-expanded", String(open));
    if (!open) setActive(-1);
  };
  const choose = (m) => { input.value = m.rawName; setOpen(false); onSelect(m); };
  const render = () => {
    matches = filterLoraCatalog(getCatalog(), input.value, 50);
    listEl.innerHTML = "";
    active = -1;
    input.removeAttribute("aria-activedescendant");
    matches.forEach((m, i) => {
      const row = document.createElement("div");
      row.className = "td-combo-item";
      row.id = `${uid}-${i}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", "false");
      row.textContent = m.displayName;
      if (m.triggers) row.insertAdjacentHTML("beforeend", `<span class="td-combo-trig">⚡ ${m.triggers.replace(/</g, "&lt;")}</span>`);
      row.addEventListener("mousedown", (ev) => { ev.preventDefault(); choose(m); });
      listEl.appendChild(row);
    });
    setOpen(matches.length > 0 && document.activeElement === input);
  };
  input.addEventListener("focus", render);
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(render, 120); });
  input.addEventListener("keydown", (ev) => {
    const open = listEl.classList.contains("open");
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!open) render();
      if (matches.length) setActive(Math.max(0, Math.min(matches.length - 1, active + (ev.key === "ArrowDown" ? 1 : -1))));
    } else if (ev.key === "Enter" && open && active >= 0) { ev.preventDefault(); choose(matches[active]); }
    else if (ev.key === "Escape" && open) { ev.preventDefault(); ev.stopPropagation(); setOpen(false); }
  });
  input.addEventListener("change", () => onSelect({ rawName: input.value.trim(), triggers: "" }));
  input.addEventListener("blur", () => setTimeout(() => setOpen(false), 150));
  return { getValue: () => input.value.trim(), setValue: (v) => { input.value = v || ""; } };
}
