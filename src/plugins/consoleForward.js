import { emitEvent } from "./iframeEvents";

// 应用通过 ?log=1 打开日志转发：把播放器页面的 console 输出和未捕获异常回传宿主，
// 宿主写进自己的日志文件，方便排查播放器问题（默认关闭，避免无谓的跨进程消息）。
const FORWARD_PARAM = "log";
const MAX_MESSAGES = 2000;

const forwardedLevels = ["log", "info", "warn", "error", "debug"];

function isForwardEnabled() {
  try {
    return new URLSearchParams(window.location.search).get(FORWARD_PARAM) === "1";
  } catch (ex) {
    return false;
  }
}

function formatArgument(argument) {
  if (typeof argument === "string") return argument;
  if (argument instanceof Error) {
    return `${argument.name}: ${argument.message}`;
  }
  try {
    return JSON.stringify(argument);
  } catch (ex) {
    return String(argument);
  }
}

export function installConsoleForward() {
  if (!isForwardEnabled()) return;
  if (window.__bililiteConsoleForwarded) return;
  window.__bililiteConsoleForwarded = true;

  let sent = 0;
  const send = (level, message) => {
    if (!message) return;
    if (sent >= MAX_MESSAGES) {
      if (sent === MAX_MESSAGES) {
        sent++;
        try {
          emitEvent("consoleLog", {
            level: "warn",
            message: "日志过多，后续 WebView 日志不再转发",
          });
        } catch (ex) {
          /* ignore */
        }
      }
      return;
    }
    sent++;
    try {
      emitEvent("consoleLog", { level, message });
    } catch (ex) {
      /* 宿主未就绪时忽略 */
    }
  };

  for (const level of forwardedLevels) {
    const original = console[level] ? console[level].bind(console) : null;
    console[level] = (...args) => {
      if (original) original(...args);
      send(level, args.map(formatArgument).join(" "));
    };
  }

  window.addEventListener("error", (event) => {
    send(
      "error",
      `[uncaught] ${event?.message || "unknown"} @ ${event?.filename || ""}:${
        event?.lineno || 0
      }:${event?.colno || 0}`
    );
  });

  window.addEventListener("unhandledrejection", (event) => {
    send(
      "error",
      `[unhandledrejection] ${formatArgument(event?.reason || "unknown")}`
    );
  });

  send("info", "WebView 日志转发已开启");
}
