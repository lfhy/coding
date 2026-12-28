import { readFile } from "node:fs/promises";

import { createSessionResolver } from "./session.mjs";
import { CURSOR_STATE_FILE } from "./paths.mjs";

/**
 * Agent 光标在目标文档的独立覆盖层内绘制，永不接收页面输入。
 * 不依赖额外的工具调用来收起光标，保留任务标注和指针可见性开关。
 * EGO_LINUX_CURSOR=0 可关闭整个功能，EGO_LINUX_CURSOR_NAME 控制名称。
 */

const HOST_ID = "ego-agent-cursor-overlay";
// 指针只跟随真正的操作。淡出由页面计时，工具没有下一次调用时也会生效。
const IDLE_MS = 1500;
const MIN_PRESS_MS = 130;

/** 输入态可以先结束，不延长指针自身的空闲计时。 */
const TYPING_IDLE_MS = 700;

/**
 * 绑定当前运行时的指针与已选页面，只有收到操作或显隐指令时才提交绘制。
 * @param cdp 所属浏览器的事件与会话通道。
 * @param options 当前任务空间内的标签列表入口。
 * @returns 移动、点击、阅读、键入、标记及显隐动作。
 */
export function createCursorApi(cdp, { listTabs }) {
  const enabled = process.env.EGO_LINUX_CURSOR !== "0";
  const name = process.env.EGO_LINUX_CURSOR_NAME || "DeepSeek";
  const sessionForActiveTab = createSessionResolver(cdp, {
    listTabs,
    op: "cursor",
  });

  const state = {
    x: 0,
    y: 0,
    label: "",
    visible: true,
    placed: false,
    pressed: false,
    typing: false,
    note: "",
    highlight: null,
    read: null,
  };
  // 新页面尚未有落点时，从左上角短暂提示当前操作。
  const RESTING_X = 28;
  const RESTING_Y = 28;
  let previousLabel = "";
  let dirty = false;
  let wakePending = false;
  let pendingPulse = false;
  let inFlight = false;
  let pressedAt = 0;
  let releaseTimer = null;
  let typingTimer = null;
  let labelX = null;
  let labelY = null;
  let highlightId = 0;
  let readId = 0;

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * The user's switch, shared by every process that can draw the overlay.
   *
   * The overlay is painted by whichever process last acted on the page — the
   * resident `--serve` process in this host's default assembly — so an
   * in-process flag could only ever hide the copies drawn by that one process:
   * the next action from another one would put the cursor right back. The host
   * writes this file, and every render re-reads it, which also covers a document
   * replaced by navigation. A missing or unreadable file means "visible": the
   * switch is off by default, so a broken file must not hide the cursor for
   * someone who never asked.
   */
  async function userVisible() {
    try {
      const raw = JSON.parse(await readFile(CURSOR_STATE_FILE, "utf8"));
      return raw?.visible !== false;
    } catch {
      return true;
    }
  }

  /** 换页时之前的坐标、点击和选区都已失效。 */
  function pageReplaced() {
    if (!enabled) return;
    clearTimeout(releaseTimer);
    clearTimeout(typingTimer);
    state.pressed = false;
    state.typing = false;
    state.highlight = null;
    state.note = "";
    labelX = labelY = null;
    endRead();
    state.x = RESTING_X;
    state.y = RESTING_Y;
    state.placed = true;
    schedule();
  }

  // Events only reach the shim for sessions it has claimed, and only for domains
  // enabled on them — see claimSession/onShimEvent in transport.mjs. Registered
  // once here; flush() does the per-session claim as targets come and go.
  cdp.onShimEvent?.("Page.loadEventFired", () => pageReplaced());

  /** Sessions already claimed and told to report loads. */
  const watchedSessions = new Set();

  async function watchLoads(sessionId) {
    if (!sessionId || watchedSessions.has(sessionId)) return;
    watchedSessions.add(sessionId);
    cdp.claimSession?.(sessionId);
    // Without Page.enable the load event never fires on this session. Failure is
    // cosmetic, exactly like every other render step here.
    await cdp.call("Page.enable", {}, sessionId).catch(() => {});
  }

  /**
   * A read sweep narrates the snapshot that started it, so any real input makes
   * it stale. Dropping the read from the payload is how the page is told to stop
   * — the sweep owns the cursor only while the id it began with keeps arriving.
   */
  function endRead() {
    state.read = null;
  }

  function placeAt(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    state.x = x;
    state.y = y;
    state.placed = true;
  }

  /** 合并连续移动；清除输入态或旧提示时不延长显示时间。 */
  function schedule(wake = true) {
    dirty = true;
    wakePending ||= wake;
    if (inFlight) return;
    void flush();
  }

  async function flush() {
    if (!dirty || inFlight) return;
    inFlight = true;
    try {
      while (dirty) {
        dirty = false;
        // 用户关掉指针后，无论哪个进程重画，都按同一个状态文件隐藏。
        const wake = wakePending;
        wakePending = false;
        const userShows = await userVisible();
        const payload = {
          x: state.x,
          y: state.y,
          // 切到新位置后不再显示已经过期的任务标签。
          label: state.label,
          labelStale: !(state.x === labelX && state.y === labelY),
          name,
          idleMs: IDLE_MS,
          wake,
          hostId: HOST_ID,
          // Typing counts as something to show even before the cursor has been
          // placed, because fill() never places it.
          visible: userShows && state.visible && (state.placed || state.typing),
          placed: state.placed,
          pressed: state.pressed,
          typing: state.typing,
          note: state.note,
          highlight: state.highlight,
          read: state.read,
          pulse: pendingPulse,
        };
        pendingPulse = false;
        const sessionId = await sessionForActiveTab();
        await watchLoads(sessionId);
        await cdp.call(
          "Runtime.evaluate",
          {
            expression: `(${renderOverlay.toString()})(${JSON.stringify(payload)})`,
            returnByValue: false,
            awaitPromise: false,
            userGesture: false,
          },
          sessionId,
        );
      }
    } catch {
      // Cosmetic only: a closed tab, a page mid-navigation or a target that
      // rejected the evaluate must never surface as an automation failure.
    } finally {
      inFlight = false;
      if (dirty) void flush();
    }
  }

  return {
    /**
     * Arm the load watcher ahead of a navigation the overlay has to survive.
     *
     * flush() claims the session as a side effect of rendering, so a process
     * whose very first act is a goto has claimed nothing yet and misses its own
     * first load — leaving the window blank for exactly the shape of task that
     * navigates and then works through page.evaluate or a site tool. Called on
     * Page.navigate, which the harness sends before the document is replaced.
     */
    async watchPage() {
      if (!enabled) return { done: false, reason: "cursor disabled" };
      try {
        await watchLoads(await sessionForActiveTab());
      } catch {
        // No tab yet, or a target that refused the attach: cosmetic, like every
        // other step here.
      }
      return { done: true };
    },

    /**
     * Re-draw the active page from the current value of the user's switch.
     *
     * The host writes {@link CURSOR_STATE_FILE} and then calls this through the
     * shim, so the cursor on screen disappears the moment the user flips the
     * switch instead of waiting for the next agent action. It re-renders rather
     * than hiding in-process: the page that is visible now may have been drawn
     * by another process, and only a render from here repaints it.
     */
    refresh() {
      if (!enabled) return { done: false, reason: "cursor disabled" };
      schedule();
      return { done: true };
    },

    /** Back ego.animationHighlightMouseToPosition(x, y). */
    moveTo(x, y) {
      if (!enabled) return { done: false, reason: "cursor disabled" };
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { done: false };
      // 停手后同一点的新操作也要唤醒指针。
      endRead();
      placeAt(x, y);
      schedule();
      return { done: true };
    },

    /** 每次主动阅读启动一次限时扫描，后续清理不重新启动动画。 */
    reading(label = "reading") {
      if (!enabled) return { done: false, reason: "cursor disabled" };
      if (!state.placed) {
        state.x = RESTING_X;
        state.y = RESTING_Y;
        state.placed = true;
      }
      previousLabel = state.label;
      if (state.label !== label) state.label = label;
      readId += 1;
      state.read = { id: readId };
      schedule();
      return { done: true };
    },

    /** 恢复动作前的标签，不唤醒已经淡出的指针。 */
    clearReadingLabel() {
      if (state.label !== "reading") return;
      state.label = previousLabel === "reading" ? "" : previousLabel || "";
      schedule(false);
    },

    /** 提示只跟随设置它的动作位置，不带到下一个控件。 */
    setTaskState(taskState) {
      if (!enabled) return { done: false, reason: "cursor disabled" };
      const label = labelOf(taskState);
      state.label = label;
      labelX = state.x;
      labelY = state.y;
      schedule();
      return { done: true };
    },

    /** A button went down here: hold the cursor pressed, and ripple. */
    press(x, y) {
      if (!enabled) return;
      endRead();
      placeAt(x, y);
      clearTimeout(releaseTimer);
      state.pressed = true;
      pressedAt = Date.now();
      pendingPulse = true;
      schedule();
    },

    /**
     * The button came back up. A click's press and release are 25ms apart, which
     * is too short to read as anything, so the pressed look is held for a floor
     * of MIN_PRESS_MS. A drag releases long after that floor and springs back at
     * once.
     */
    release(x, y) {
      if (!enabled) return;
      endRead();
      placeAt(x, y);
      if (!state.pressed) {
        schedule();
        return;
      }
      const remaining = MIN_PRESS_MS - (Date.now() - pressedAt);
      if (remaining <= 0) {
        state.pressed = false;
        schedule();
        return;
      }
      schedule(); // the new position now; the spring back on its own schedule
      clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => {
        state.pressed = false;
        schedule();
      }, remaining);
      // A heredoc is a short-lived process; never hold it open for a flourish.
      releaseTimer.unref?.();
    },

    /**
     * A key went to the page. Typing has no coordinates, so this is a state
     * with a tail rather than an event: it stays on until the keystrokes stop.
     * Called per key event, but the render coalescer collapses a burst into a
     * couple of draws, and re-drawing is what lets the ring follow focus from
     * one field to the next.
     */
    typed() {
      if (!enabled) return;
      endRead();
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => {
        state.typing = false;
        // 只输入过文字时还没有鼠标落点，沿用页面已安排的淡出。
        if (state.placed) schedule(false);
      }, TYPING_IDLE_MS);
      typingTimer.unref?.();
      state.typing = true;
      schedule();
    },

    /**
     * Draw a marker over some text, the way you would to explain it.
     *
     * `target` is a CSS selector, or the text itself — a string is tried as a
     * selector first and searched for as text if that finds nothing, so both
     * `highlight("#total")` and `highlight("free shipping")` do the obvious
     * thing. `{selector}` or `{text}` forces one.
     *
     * The bands are an overlay, never a real selection: selecting text for the
     * look of it would fight the agent's own work on the page.
     *
     * @param {string|{selector?: string, text?: string}} target
     * @param {{note?: string}} [options] Text to show next to the cursor while drawing.
     * @returns {Promise<{done: boolean, lines: number}>}
     */
    async highlight(target, options = {}) {
      if (!enabled) return { done: false, lines: 0, reason: "cursor disabled" };
      const request =
        typeof target === "string"
          ? { selector: target, text: target }
          : { selector: target?.selector || "", text: target?.text || "" };

      let found;
      try {
        const sessionId = await sessionForActiveTab();
        const { result } = await cdp.call(
          "Runtime.evaluate",
          {
            expression: `(${resolveHighlight.toString()})(${JSON.stringify(request)})`,
            returnByValue: true,
            awaitPromise: false,
          },
          sessionId,
        );
        found = result?.value;
      } catch {
        return { done: false, lines: 0 };
      }
      if (!found || !found.rects?.length) return { done: false, lines: 0 };

      // An explicit marker replaces the automatic sweep: both drive the cursor,
      // and the agent's own explanation is the one worth watching.
      endRead();
      state.note = String(options.note ?? "").slice(0, 120);
      highlightId += 1;
      state.highlight = { id: highlightId, rects: found.rects, upTo: -1 };

      // Walk the cursor along each line as its band draws, so the marker looks
      // drawn rather than pasted. The caller awaits this: it is an explanation,
      // and an explanation you cannot see happen is just a screenshot.
      for (let index = 0; index < found.rects.length; index += 1) {
        const rect = found.rects[index];
        const baseline = rect.y + rect.height - found.scrollY;
        state.x = rect.x - found.scrollX;
        state.y = baseline;
        state.placed = true;
        state.highlight.upTo = index;
        schedule();
        await wait(Math.round(rect.ms * 0.2));
        state.x = rect.x + rect.width - found.scrollX;
        state.y = baseline;
        schedule();
        await wait(rect.ms);
      }
      return { done: true, lines: found.rects.length };
    },

    /** Wipe the marker off again. */
    clearHighlight() {
      if (!enabled) return { done: false, reason: "cursor disabled" };
      state.highlight = null;
      state.note = "";
      schedule(false);
      return { done: true };
    },

    /** Hidden while the space belongs to the user (handOffTaskSpace). */
    hide() {
      if (!enabled) return;
      if (!state.visible) return;
      state.visible = false;
      schedule();
    },

    /** Shown again when the agent resumes (takeOverTaskSpace). */
    show() {
      if (!enabled) return;
      if (state.visible) return;
      state.visible = true;
      schedule();
    },
  };
}

/**
 * Find what to draw the marker over, and measure it line by line.
 *
 * Serialized into the page like the renderer. A Range is what gives one box per
 * *line* rather than one for the whole paragraph — which is the difference
 * between a pen stroke and a coloured rectangle.
 */
function resolveHighlight(request) {
  let range = null;

  if (request.selector) {
    let element = null;
    try {
      element = document.querySelector(request.selector);
    } catch {
      element = null; // a text query is rarely also valid CSS
    }
    if (element) {
      range = document.createRange();
      range.selectNodeContents(element);
    }
  }

  if (!range && request.text) {
    const needle = request.text.trim().toLowerCase();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      if (!parent || !parent.getClientRects().length) continue;
      const at = (node.nodeValue || "").toLowerCase().indexOf(needle);
      if (at === -1) continue;
      range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      break;
    }
  }

  if (!range) return { rects: [], scrollX: window.scrollX, scrollY: window.scrollY };

  // A marker nobody can see explains nothing, so bring it on screen first.
  const first = range.getBoundingClientRect();
  if (first.bottom < 0 || first.top > window.innerHeight) {
    const anchor = range.startContainer.parentElement;
    anchor?.scrollIntoView({ block: "center" });
  }

  const rects = [];
  for (const rect of range.getClientRects()) {
    if (rect.width < 2 || rect.height < 2) continue;
    rects.push({
      x: rect.left + window.scrollX,
      y: rect.top + window.scrollY,
      width: rect.width,
      height: rect.height,
      // Long lines take longer to draw, the way a real stroke would.
      ms: Math.min(700, Math.max(160, Math.round(rect.width * 1.7))),
    });
  }
  return { rects, scrollX: window.scrollX, scrollY: window.scrollY };
}

/**
 * Read the overlay back out of a page: where the cursor is, what it is doing,
 * and how long ago it last moved. The Spaces overview runs this in its own
 * process — the page is the only state the two share, since each heredoc is a
 * separate Node process with its own CDP connection.
 *
 * Returns null when no agent has acted in that page.
 */
export const CURSOR_PROBE_EXPRESSION = `(${probeOverlay.toString()})(${JSON.stringify(HOST_ID)})`;

function probeOverlay(hostId) {
  const host = document.getElementById(hostId);
  const state = host && host.__egoState;
  if (!state || host.__egoIdle) return null;
  return {
    // Where the cursor is *now*: it is anchored to the page, so a scroll since
    // the last action has moved it on screen. Reporting the stale viewport
    // position would crop an active card to the wrong place.
    x: state.pageX - window.scrollX,
    y: state.pageY - window.scrollY,
    label: state.label || "",
    name: state.name || "",
    ageMs: Date.now() - state.at,
    // Newest last, ages rather than timestamps: the reader is in another
    // process and has no business trusting this page's clock.
    trail: (host.__egoLog || []).map((entry) => ({
      text: entry.text,
      ageMs: Date.now() - entry.at,
    })),
    // A screenshot clip is in page coordinates; hand back what converts it.
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  };
}

/**
 * The harness passes a label string, but the native surface is documented only
 * as "task state" — accept the object form rather than printing [object Object].
 */
function labelOf(taskState) {
  if (taskState === null || taskState === undefined) return "";
  if (typeof taskState === "string") return taskState.slice(0, 120);
  if (typeof taskState === "object") {
    const text = taskState.label ?? taskState.state ?? taskState.text;
    return typeof text === "string" ? text.slice(0, 120) : "";
  }
  return String(taskState).slice(0, 120);
}

/** 通过函数源码整体送入目标页，不能引用模块自由变量。 */
function renderOverlay(payload) {
  const contentType = document.contentType || "";
  let host = document.getElementById(payload.hostId);
  // 同名节点可能来自页面。只管理运行时创建、持有自己 ShadowRoot 的覆盖层。
  if (host && host.__egoShadow?.host !== host) return;
  if (!payload.visible || (contentType !== "text/html" && contentType !== "application/xhtml+xml")) {
    host?.__egoDispose?.();
    host?.remove();
    return;
  }
  // 用户可能在另一栏重新打开了指针。只移除 Host 当初写在该页的专用隐藏规则。
  const hiddenRule = document.getElementById("dsh-agent-pointer-style");
  if (hiddenRule?.tagName === "STYLE" &&
      hiddenRule.textContent === "#" + payload.hostId + " { display: none !important }") {
    hiddenRule.remove();
  }
  const parent = document.body || document.documentElement;
  if (!parent) return;
  if (host && !host.__egoDispose) {
    // 已加载的旧版覆盖层可能继续存在于同一页面中。
    host.remove();
    host = null;
  }
  if (!host) {
    if (!payload.wake) return;
    host = document.createElement("div");
    host.id = payload.hostId;
    host.setAttribute("aria-hidden", "true");
    host.style.cssText =
      "all:initial;position:fixed;left:0;top:0;width:0;height:0;" +
      "z-index:2147483647;pointer-events:none!important;user-select:none;" +
      "overflow:visible;isolation:isolate;";
    const shadow = host.attachShadow({ mode: "closed" });
    // 只注入固定模板，任务名称与页面信息始终作为纯文本写入。
    shadow.innerHTML = `
      <style>
        * { pointer-events:none; box-sizing:border-box }
        #layer, #bands, #marker, #pointer, #ring, #badge, .band {
          position:absolute; top:0; left:0;
        }
        .band {
          width:0; border-radius:3px;
          background:rgba(255,201,75,.34);
          transition:width 260ms cubic-bezier(.33,.9,.5,1);
        }
        .band.read {
          background:rgba(66,153,246,.16);
          transition-property:width,opacity; transition-timing-function:linear;
        }
        #marker { opacity:1; transition:opacity 95ms ease-out }
        #marker.idle { opacity:0; transition:opacity 180ms ease-in }
        #pointer, #badge {
          transform-origin:0 0;
          transition:transform 160ms cubic-bezier(.2,.8,.25,1);
        }
        #arrow {
          position:absolute; left:-2px; top:-2px; transform-origin:2px 2px;
          filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.25)) drop-shadow(0 3px 5px rgba(0,0,0,.09));
          transition:transform 180ms cubic-bezier(.2,1.5,.4,1);
        }
        #pointer.press #arrow { transform:scale(.8); transition:transform 70ms ease-out }
        #badge {
          display:flex; gap:5px; align-items:center;
          max-width:min(240px,calc(100vw - 16px)); padding:5px 10px;
          border-radius:999px; color:#fff; background:rgba(12,12,13,.97);
          font:500 12px/16px -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
          box-shadow:0 0 0 .75px rgba(255,255,255,.48),0 2px 5px rgba(0,0,0,.14),0 5px 12px rgba(0,0,0,.08);
          white-space:nowrap;
        }
        #text { min-width:0; overflow:hidden; text-overflow:ellipsis; unicode-bidi:plaintext }
        #hint:empty { display:none }
        #hint { opacity:.8; font-size:11px }
        #ring {
          border:1.5px solid rgba(68,144,240,.9); border-radius:7px;
          box-shadow:0 0 0 3px rgba(68,144,240,.13); opacity:0;
          transition:opacity 120ms ease-out,transform 160ms ease-out;
        }
        #ring.on { opacity:1 }
        #pulse {
          position:absolute; width:34px; height:34px; left:-17px; top:-17px;
          border-radius:50%; border:1.5px solid rgba(15,15,15,.65);
          box-shadow:0 0 0 1px rgba(255,255,255,.74); opacity:0;
        }
        #pulse.on { animation:ego-pulse 390ms cubic-bezier(.15,.65,.25,1) }
        @keyframes ego-pulse {
          from { transform:scale(.15); opacity:.85 }
          to { transform:scale(1); opacity:0 }
        }
        @media (prefers-reduced-motion:reduce) {
          * { transition:none!important; animation:none!important }
        }
      </style>
      <div id="layer">
        <div id="bands"></div>
        <div id="marker" class="idle">
          <div id="ring"></div>
          <div id="pointer">
            <div id="pulse"></div>
            <svg id="arrow" width="23" height="23" viewBox="0 0 23 23" fill="none">
              <path d="M2.1 4.04C1.62 2.66 2.66 1.62 4.04 2.1L19.2 7.47C20.69 8 20.68 9.77 19.14 10.27L13.18 12.22C12.72 12.37 12.37 12.72 12.22 13.18L10.27 19.14C9.77 20.68 8 20.69 7.47 19.2Z"
                fill="#0b0b0c" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/>
            </svg>
          </div>
          <div id="badge"><span id="hint"></span><span id="text"></span></div>
        </div>
      </div>`;
    host.__egoShadow = shadow;
    const sync = () => {
      if (!host.isConnected) { host.__egoDispose(); return; }
      const layer = shadow.getElementById("layer");
      layer.style.transform = `translate3d(${-window.scrollX}px,${-window.scrollY}px,0)`;
      const at = host.__egoState;
      if (at && !host.__egoIdle) placeBadge(at.pageX - window.scrollX, at.pageY - window.scrollY);
    };
    if (window.__egoCursorSync) {
      window.removeEventListener("scroll", window.__egoCursorSync);
      window.removeEventListener("resize", window.__egoCursorSync);
    }
    window.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", sync, { passive: true });
    window.__egoCursorSync = sync;
    host.__egoSync = sync;
    host.__egoIdle = true;
    host.__egoDispose = () => {
      clearTimeout(host.__egoIdleTimer);
      if (host.__egoSweep) host.__egoSweep.done = true;
      host.__egoState = null;
      window.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      if (window.__egoCursorSync === sync) delete window.__egoCursorSync;
    };
    parent.appendChild(host);
  }

  const shadow = host.__egoShadow;
  const marker = shadow.getElementById("marker");
  const badge = shadow.getElementById("badge");
  const hint = shadow.getElementById("hint");
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  // 空闲由页面自己计时，短命工具进程退出后仍会淡出。保留有意添加的高亮与用户的开关设置。
  function showForAction(pressed) {
    clearTimeout(host.__egoIdleTimer);
    host.__egoIdle = false;
    marker.classList.remove("idle");
    if (pressed) return;
    host.__egoIdleTimer = setTimeout(() => {
      host.__egoIdle = true;
      marker.classList.add("idle");
    }, payload.idleMs);
  }
  const wasIdle = host.__egoIdle;
  host.__egoSync?.();

  // The harness speaks in viewport coordinates, but the cursor lives in page
  // ones. Convert only when the viewport point actually changed: re-deriving it
  // on a label-only render would walk the cursor across the page on every
  // scroll, since the same viewport point is a different page point by then.
  const previous = host.__egoState;
  const moved = wasIdle || !previous || previous.x !== payload.x || previous.y !== payload.y;
  let pageX = moved ? payload.x + window.scrollX : previous.pageX;
  let pageY = moved ? payload.y + window.scrollY : previous.pageY;

  // fill() focuses its target and inserts text without dispatching a single
  // pointer event, so an agent can fill a whole form having never placed the
  // cursor. Park it on the field it is typing into rather than at the origin.
  if (!payload.placed) {
    const target = focusedRect();
    if (!target) return;
    pageX = target.right + window.scrollX - 8;
    pageY = target.bottom + window.scrollY - 6;
  }

  // Where it sits on screen right now, which is not payload.x/y once the page
  // has scrolled under it.
  const viewX = pageX - window.scrollX;
  const viewY = pageY - window.scrollY;

  // A read sweep drives the cursor from inside the page, line by line, so a
  // render belonging to the same read must not drag it back to where the sweep
  // began. Anything else — a click, a keystroke, the next read — ends it.
  const pointer = shadow.getElementById("pointer");
  const running = host.__egoSweep;
  const readId = payload.read ? payload.read.id : 0;
  const sweeping = Boolean(running) && running.id === readId && !running.done;
  if (running && !running.done && !sweeping) {
    // 真实操作接管扫描，停止后续异步步骤并还原正常的移动节奏。
    running.done = true;
    pointer.style.transitionDuration = "";
    pointer.style.transitionTimingFunction = "";
  }
  if (!sweeping) {
    const far = previous ? Math.hypot(pageX - previous.pageX, pageY - previous.pageY) : 0;
    // 初次显示和离开静止状态时直接落在目标上，连续移动才插值。箭头和气泡始终同步。
    const duration = wasIdle ? 0 : Math.round(Math.min(280, Math.max(70, far * 0.36)));
    pointer.style.transitionDuration = duration + "ms";
    badge.style.transitionDuration = duration + "ms";
    pointer.style.transform = "translate3d(" + pageX + "px," + pageY + "px,0)";
  }
  pointer.classList.toggle("press", Boolean(payload.pressed));

  // 只为点击历史查询命中目标，普通移动不读取页面内容。
  const subject = payload.pulse ? document.elementFromPoint(viewX, viewY) : null;
  // 气泡只显示当前任务和动作状态，不复述页面正文、悬停元素或表单内容。
  const chinese = navigator.language?.startsWith("zh");
  const readingNow = Boolean(payload.read) && !payload.typing;
  const current = payload.note || (payload.labelStale ? "" : payload.label);
  const detail = payload.typing ? (chinese ? "正在输入" : "Typing")
    : readingNow ? (chinese ? "正在阅读" : "Reading") : current;
  setBadgeText(detail ? payload.name + " · " + snip(detail) : payload.name);
  if (payload.wake || payload.pressed) showForAction(payload.pressed);
  placeBadge(viewX, viewY);

  // A short trail of what happened, kept in the page for the same reason the
  // cursor's position is: the Spaces panel runs in another process and this is
  // the only state the two share. Recorded on transitions, so a burst of
  // keystrokes is one entry rather than sixty.
  const log = host.__egoLog || (host.__egoLog = []);
  const remember = (text) => {
    if (!text) return;
    if (log.length && log[log.length - 1].text === text) return;
    log.push({ text, at: Date.now() });
    if (log.length > 6) log.shift();
  };
  if (payload.pulse) {
    const target = subject?.closest("a,button,input,select,textarea,label,summary,[role]");
    remember("clicked " + (describe(target) || "the page"));
  }
  if (payload.typing && !previous?.typing) {
    remember("typed into " + (describe(document.activeElement) || "a field"));
  }
  if (payload.highlight && payload.highlight.id !== previous?.highlightId) {
    remember("highlighted " + (payload.note || "a passage"));
  }

  // Typing has no pointer to follow, so the field being typed into is what the
  // overlay marks instead — otherwise text simply appears with nothing to say
  // where it came from.
  const ring = shadow.getElementById("ring");
  const focused = payload.typing ? focusedRect() : null;
  ring.classList.toggle("on", Boolean(focused));
  if (focused) {
    ring.style.width = focused.width + "px";
    ring.style.height = focused.height + "px";
    ring.style.transform =
      "translate3d(" +
      (focused.left + window.scrollX) +
      "px," +
      (focused.top + window.scrollY) +
      "px,0)";
  }

  // Marker bands. Each is created at zero width and given its real width on the
  // same frame, so the CSS transition draws it on rather than snapping it in.
  // They are created only as the sweep reaches them, which is what makes the
  // cursor look like it is doing the drawing.
  const bands = shadow.getElementById("bands");
  const marks = payload.highlight ? payload.highlight.rects : [];
  if (!marks.length) {
    // A sweep in flight puts its own bands in here; only a render that ended it
    // is entitled to wipe them.
    if (!sweeping) {
      bands.replaceChildren();
      bands.__egoId = 0;
    }
  } else {
    // A new highlight replaces the old one. Without the generation check the
    // previous stroke's bands would be reused for it, and the second highlight
    // of a session would silently draw nothing.
    if (bands.__egoId !== payload.highlight.id) {
      bands.replaceChildren();
      bands.__egoId = payload.highlight.id;
    }
    for (let index = 0; index < marks.length; index += 1) {
      if (index > payload.highlight.upTo || bands.children[index]) continue;
      const rect = marks[index];
      const band = document.createElement("div");
      band.className = "band";
      band.style.height = rect.height + "px";
      band.style.transform =
        "translate3d(" + rect.x + "px," + rect.y + "px,0)";
      band.style.transitionDuration = rect.ms + "ms";
      bands.appendChild(band);
      void band.offsetWidth; // let the zero width land before the real one
      band.style.width = rect.width + "px";
    }
  }

  if (payload.pulse) {
    const pulse = shadow.getElementById("pulse");
    pulse.classList.remove("on");
    void pulse.offsetWidth; // restart the animation rather than ignore a re-click
    pulse.classList.add("on");
  }

  // Left for anything reading the page from outside — the Spaces overview uses
  // it to tell a space being worked in from one sitting idle.
  host.__egoState = {
    x: payload.x,
    y: payload.y,
    pageX,
    pageY,
    label: detail,
    name: payload.name,
    typing: Boolean(payload.typing),
    highlightId: payload.highlight ? payload.highlight.id : 0,
    at: Date.now(),
  };

  // 阅读扫描期间继续延长指针可见期。减少动态效果时只显示静态状态。
  if (!reduced && readId && (!running || running.id !== readId)) startReadSweep(readId);

  function startReadSweep(id) {
    const sweep = { id, done: false };
    host.__egoSweep = sweep;
    const lines = readableLines();
    if (!lines.length) {
      sweep.done = true;
      return;
    }
    remember("read " + snip(lines[0].text));

    let index = 0;
    let spent = 0;

    const step = () => {
      if (sweep.done) return;
      // A budget rather than a line count: reading is constant, and a sweep
      // still going when the agent acts again would only ever be interrupted.
      if (index >= lines.length || spent > 2400) {
        sweep.done = true;
        showForAction(false);
        pointer.style.transitionDuration = "";
        pointer.style.transitionTimingFunction = "";
        return;
      }
      const line = lines[index];
      index += 1;
      const scanMs = Math.min(360, Math.max(130, Math.round(line.width * 0.8)));
      spent += scanMs + 110;
      const baseline = line.y + line.height - 2;

      // Onto the start of the line first, then along it: the two legs are what
      // make it read as following the words rather than sliding to a spot.
      pointer.style.transitionTimingFunction = "ease-out";
      pointer.style.transitionDuration = "100ms";
      pointer.style.transform =
        "translate3d(" + line.x + "px," + baseline + "px,0)";
      showForAction(false);
      badge.style.transitionDuration = "100ms";
      placeBadge(line.x - window.scrollX, baseline - window.scrollY);

      setTimeout(() => {
        if (sweep.done) return;
        pointer.style.transitionTimingFunction = "linear";
        pointer.style.transitionDuration = scanMs + "ms";
        pointer.style.transform =
          "translate3d(" + (line.x + line.width) + "px," + baseline + "px,0)";

        badge.style.transitionDuration = scanMs + "ms";
        placeBadge(line.x + line.width - window.scrollX, baseline - window.scrollY);
        const band = document.createElement("div");
        band.className = "band read";
        band.style.height = line.height + "px";
        band.style.transform = "translate3d(" + line.x + "px," + line.y + "px,0)";
        band.style.transitionDuration = scanMs + "ms";
        bands.appendChild(band);
        void band.offsetWidth; // let the zero width land before the real one
        band.style.width = line.width + "px";
        setTimeout(() => {
          band.style.opacity = "0";
          setTimeout(() => band.remove(), scanMs + 60);
        }, scanMs + 320);

        // Keep the state the Spaces overview polls moving: a card whose agent is
        // reading should not look like a card whose agent walked away.
        host.__egoState.pageX = line.x + line.width;
        host.__egoState.pageY = baseline;
        host.__egoState.label = "reading " + snip(line.text);
        host.__egoState.at = Date.now();

        setTimeout(step, scanMs + 10);
      }, 110);
    };

    step();
  }

  /**
   * The lines of text actually on screen, in reading order.
   *
   * Line boxes rather than elements: a Range hands back one rect per line, which
   * is what lets the cursor travel a paragraph the way a reader does. Only the
   * first few rects of any one node, so a long paragraph cannot spend the whole
   * sweep while the rest of the page goes unread.
   */
  function readableLines() {
    const root = document.body;
    if (!root) return [];
    const found = [];
    // Measuring is what costs, and an agent scrolled halfway down a long page
    // has thousands of text nodes above it that can never be swept. Dropping a
    // container that is entirely off screen drops everything inside it in one
    // test — but only when it has a box of its own to judge by, since an empty
    // rect (display:contents, a zero-height wrapper) says nothing about the
    // children. The count is the backstop for what pruning cannot reach.
    let measured = 0;
    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (node.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
          const box = node.getBoundingClientRect();
          const offScreen = box.bottom < 4 || box.top > window.innerHeight - 4;
          if (box.width > 0 && box.height > 0 && offScreen) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_SKIP; // an element is not a line; its text is
        },
      },
    );
    while (found.length < 12 && measured < 400 && walker.nextNode()) {
      const node = walker.currentNode;
      const text = (node.nodeValue || "").replace(/\s+/g, " ").trim();
      if (text.length < 12) continue;
      const parent = node.parentElement;
      if (!parent || parent.closest("script,style,noscript,svg")) continue;
      measured += 1;
      const range = document.createRange();
      range.selectNodeContents(node);
      let taken = 0;
      for (const rect of range.getClientRects()) {
        if (taken >= 3 || found.length >= 12) break;
        if (rect.width < 80 || rect.height < 9 || rect.height > 96) continue;
        if (rect.bottom < 4 || rect.top > window.innerHeight - 4) continue;
        taken += 1;
        found.push({
          x: rect.left + window.scrollX,
          y: rect.top + window.scrollY,
          width: rect.width,
          height: rect.height,
          text,
        });
      }
    }
    // Document order is close to reading order but not the same thing under
    // absolute positioning, and a cursor that jumps back up the page reads as a
    // glitch rather than as reading.
    return found.sort((a, b) => a.y - b.y || a.x - b.x);
  }

  /** 限制提示长度，避免长任务占满整行。 */
  function snip(text) {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    return value.length > 44 ? value.slice(0, 43) + "…" : value;
  }

  function setBadgeText(next) {
    const text = shadow.getElementById("text");
    if (text.textContent !== next) text.textContent = next;
  }

  // 量实际气泡宽高，优先放在箭头右下。窄栏中不够放时翻到另一侧，再限制在视口以内。
  function placeBadge(atX, atY) {
    const outY = atY < 0 ? "↑" : atY > window.innerHeight ? "↓" : "";
    const outX = atX < 0 ? "←" : atX > window.innerWidth ? "→" : "";
    hint.textContent = outY || outX;
    const width = badge.offsetWidth;
    const height = badge.offsetHeight;
    const edge = 8;
    const x = atX + 18 + width + edge <= window.innerWidth ? atX + 18 : atX - width - 10;
    const y = atY + 17 + height + edge <= window.innerHeight ? atY + 17 : atY - height - 10;
    const left = Math.max(edge, Math.min(window.innerWidth - width - edge, x));
    const top = Math.max(edge, Math.min(window.innerHeight - height - edge, y));
    badge.style.transform = `translate3d(${Math.round(left + window.scrollX)}px,${Math.round(top + window.scrollY)}px,0)`;
  }

  // 仅历史记录使用操作目标的简短描述，不读取输入值。
  function describe(element) {
    if (!element) return "";
    const candidates = [
      element.getAttribute("aria-label"),
      // A form control's own <label> beats its placeholder: "typed into Your
      // name" reads like a sentence, "typed into type a name" does not.
      element.labels?.[0]?.textContent,
      element.getAttribute("alt"),
      element.getAttribute("placeholder"),
      element.getAttribute("title"),
      element.tagName === "INPUT" || element.tagName === "TEXTAREA"
        ? ""
        : element.textContent,
    ];
    for (const candidate of candidates) {
      const text = String(candidate || "")
        .replace(/\s+/g, " ")
        .trim();
      if (text) return text.length > 40 ? text.slice(0, 39) + "…" : text;
    }
    return "";
  }

  function focusedRect() {
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) {
      return null;
    }
    const rect = active.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? rect : null;
  }
}
