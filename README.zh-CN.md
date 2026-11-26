# ST-TavernDirector

**[English](README.md)** | **简体中文**

专为 **[ComfyUI-TavernSocket](https://github.com/lepetitprince716-prog/comfyui-tavern-socket)**（及可选 `civitai.red` 云端 Worker）打造的 **零构建、零 CORS、零 Server Plugin、零自定义画廊** SillyTavern 原生导演扩展。

## 核心亮点

- **⚡ 一键接通插座 & 同步 LoRA**：自动将 `00_TavernSocket.json` 桥接模板写入酒馆工作流目录、检测连通状态、拉取快慢双预设与 800+ 本机 LoRA（带触发词与 Windows 子目录归一化实时搜索），全程零手动拷文件。
- **✨ 从角色卡/世界书一键建档（内置 `tavern-card-architect` 五条铁律）**：自动以文字设定为第一真相源（识别封面头像与正文冲突并提醒），提取 L1 永恒本体锁、防幼态/防串色/防衣着乱码负向词、`keep_when_nude` 裸体保留配饰，以及纯正向 `{ outer, inner }` 二分服装词典。支持指定便宜副模型（`Connection Manager`），未配副模型时自动无缝回退当前主聊天模型。
- **👔 地点+服装双粘性锁定 & 四态确定性脱衣**：跨楼层自动锁定光影场景与衣着状态（`intact` 常服 → `disheveled` 凌乱 → `half_undressed` 半脱 → `nude` 全裸），半脱/全裸由代码确定性剔除外套词，彻底消灭 LLM 写出 `"coat removed"` 反而把外套画出来的通病；插图与状态自动镜像同步至 `swipe_info`，左右切 Swipe 绝不丢图。
- **🧩 互斥动态 LoRA 池 & 100% 自由可配预设路由**：
  - 支持同组首命中胜出（First-Match-Wins）的概念/姿势/R18 LoRA 关键词触发与最大挂载数（`0–5`）调节。
  - **全架构预设 + 底模权重直接覆盖**：日常线与成人线可任意搭配全家族预设（Anima 快慢线、SDXL Illustrious / NoobAI `eps` & `v-pred` / Pony、MOSS-Image、Krea-2、Qwen-Image 2.1、Flux 或 `00_Live_Canvas`），单条消息可独立换预设，且面板内置 **Checkpoint / UNET 实时搜索覆盖框**——往 ComfyUI 新拷任何同架构底模无需再建 `.json`，直接在酒馆点选即用！
  - **尺寸策略与全局词头可控**：支持「沿用预设尺寸 / 用酒馆面板尺寸 / 强制横屏 16:9」切换，全局正向词头默认留空（原生适配 Anima 禁质量词规范，Illustrious 等模型可通过预设同名 `.prefix.txt` 自动按需挂载质量词），全局负向词可自由增删。
- **🎬 插图下挂「导演小条（Director Strip）」1 秒闭环**（自带 `🎞️ 实际所用预设` 徽标）：
  - `🔄 重画`：保持当前状态换随机种子重刷；
  - `✏️ 修正衣/情`：展开极简两行表单，1 秒切换**单图专属预设**、衣服档位、SFW/NSFW 分级与表情动作并重画；
  - `📌 钉为参考脸`：零跨域将满意插图钉为该角色专属 `ref.png`（后续修改角色卡文案亦不失效）；
  - `🖼️ 设为背景`：将场景图或自动横屏空镜（`scene_bg`）一键锁为当前聊天室专属背景。
- **🌐 中英双语自适应界面**：自动识别酒馆/浏览器语言，并支持面板一键切换中英文。

## 一键安装步骤

1. 在 ComfyUI 安装并启动 **[ComfyUI-TavernSocket](https://github.com/lepetitprince716-prog/comfyui-tavern-socket)**。
2. 打开 SillyTavern → 右上角 **扩展（Extensions）** → **安装扩展（Install Extension）**，粘贴仓库地址：
   ```text
   https://github.com/lepetitprince716-prog/st-tavern-director
   ```
3. 展开 **🎬 Tavern Director** 面板（同机默认 `http://127.0.0.1:8188/tavern` 免填令牌；局域网填 IP 与宿主机 `/tavern/setup` 显示的 Token），点击 **⚡ 一键接通插座 & 同步 LoRA**。
4. 打开任意角色卡点一次 **✨ 从角色卡/世界书一键建档**，之后点击任意消息右上角的 **✨ 魔棒按钮** 即可一键出图！

## 独立 Agent 技能包

仓库内附 `skills/tavern-card-architect/SKILL.md`，可供 Claude Code、Antigravity / Gemini CLI、Codex 等 Agent 在开卡前离线编排防漂移三层角色视觉蓝图。

## 运行测试

```bash
./check
```

## 开源协议

Apache-2.0
