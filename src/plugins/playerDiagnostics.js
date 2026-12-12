// 播放器状态诊断：仅在打开「转发 WebView 日志」(?log=1) 时输出，
// 用来排查 MSE/DASH 模式下"卡住/进度异常"这类只看宿主日志判断不了的问题。
// 另外提供常驻的"帧呈现看门狗"：播放推进但没有新帧提交合成时（有声音黑屏），自动重建视频层。
import { nudgeVideoLayout } from "./commonUtils";

const FORWARD_PARAM = "log";

function isEnabled() {
  try {
    return new URLSearchParams(window.location.search).get(FORWARD_PARAM) === "1";
  } catch (ex) {
    return false;
  }
}

function formatRanges(buffered) {
  const ranges = [];
  try {
    for (let i = 0; i < buffered.length; i++) {
      ranges.push(`${buffered.start(i).toFixed(2)}-${buffered.end(i).toFixed(2)}`);
    }
  } catch (ex) {
    return "?";
  }
  return ranges.join(",");
}

/**
 * 给媒体元素挂诊断输出：关键事件各打一次，另外每 2 秒打一次快照。
 * @param {HTMLVideoElement} element 承载播放的元素
 * @param {string} tag 日志前缀，区分 video/audio
 */
export function attachPlayerDiagnostics(element, tag) {
  if (!element || !isEnabled()) return;

  const dump = (reason) => {
    try {
      console.log(
        `[diag:${tag}:${reason}] t=${element.currentTime.toFixed(2)} d=${element.duration} ` +
          `rs=${element.readyState} ns=${element.networkState} paused=${element.paused} ` +
          `seeking=${element.seeking} vw=${element.videoWidth}x${element.videoHeight} ` +
          `cw=${element.clientWidth}x${element.clientHeight} ` +
          `pf=${element.__bililitePresentedFrames ?? "-"} buf=[${formatRanges(element.buffered)}]`
      );
    } catch (ex) {
      console.warn(`[diag:${tag}:${reason}] dump failed`, ex);
    }
  };

  [
    "loadedmetadata",
    "durationchange",
    "seeked",
    "playing",
    "waiting",
    "stalled",
    "ended",
    "error",
  ].forEach((eventName) => {
    element.addEventListener(eventName, () => dump(eventName));
  });

  if (element.__bililiteDiagTimer) {
    clearInterval(element.__bililiteDiagTimer);
  }
  element.__bililiteDiagTimer = setInterval(() => dump("tick"), 2000);
}

/**
 * 当前元素是否"本应该呈现画面"。
 * 仅音频模式下 video 被隐藏/暂停、页面切到后台、或没有视频轨时，
 * 不应该因为没有新帧就判定为黑屏（否则会误触发重建，仅音频/直播会平白抖动）。
 */
function isPresentationRelevant(element) {
  if (document.visibilityState !== "visible") return false;
  if (element.style.display === "none" || element.style.visibility === "hidden") return false;
  if (element.clientWidth <= 0 || element.clientHeight <= 0) return false;
  if (element.videoWidth <= 0 || element.videoHeight <= 0) return false;
  return true;
}

/**
 * 重建一次视频呈现层：先切 visibility 再切 display，逼浏览器重新创建视频层。
 * 用于"播放进度在走、但没有新帧提交合成"（有声音黑屏）的自愈。
 */
function recoverFramePresentation(element) {
  try {
    const visibility = element.style.visibility;
    element.style.visibility = "hidden";
    // 触发一次同步布局，让旧的视频层失效
    void element.offsetWidth;
    requestAnimationFrame(() => {
      element.style.visibility = visibility || "";
      nudgeVideoLayout(element);
    });
    if (isEnabled()) {
      console.warn("[frame-watchdog] 检测到播放推进但画面未呈现，已重建视频层");
    }
  } catch (ex) {
    console.warn("recoverFramePresentation failed", ex);
  }
}

/**
 * 帧呈现看门狗（始终开启，不依赖日志开关）：
 * 每秒对比 currentTime 与 requestVideoFrameCallback 的帧计数，
 * 若播放进度在前进但帧计数不增长，说明画面没有被合成输出（典型表现是黑屏但有声音），
 * 此时自动重建视频层，最多每 4 秒一次。
 */
export function attachFrameWatchdog(element) {
  if (!element || typeof element.requestVideoFrameCallback !== "function") return;
  if (element.__bililiteFrameWatchdog) return;
  element.__bililiteFrameWatchdog = true;
  element.__bililitePresentedFrames = 0;

  const onFrame = () => {
    element.__bililitePresentedFrames++;
    element.requestVideoFrameCallback(onFrame);
  };
  element.requestVideoFrameCallback(onFrame);

  let lastTime = element.currentTime;
  let lastFrames = 0;
  let lastRecoverAt = 0;

  element.__bililiteFrameWatchTimer = setInterval(() => {
    try {
      const frames = element.__bililitePresentedFrames;
      const time = element.currentTime;
      const timeAdvanced = time - lastTime > 0.2;
      const framesAdvanced = frames > lastFrames;
      lastTime = time;
      lastFrames = frames;

      if (element.paused || element.seeking || !timeAdvanced || framesAdvanced) {
        return;
      }

      if (!isPresentationRelevant(element)) {
        // 画面本来就不该呈现（仅音频隐藏、页面在后台、没有视频轨），不算黑屏
        return;
      }

      const now = Date.now();
      if (now - lastRecoverAt < 4000) return;
      lastRecoverAt = now;
      recoverFramePresentation(element);
    } catch (ex) {
      console.warn("frame watchdog failed", ex);
    }
  }, 1000);
}
