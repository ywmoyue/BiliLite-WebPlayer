<template>
  <video
    v-show="!isAudioOnly"
    ref="videoElement"
    id="videoElement"
    width="100%"
    height="100%"
    crossorigin="anonymous"
    @timeupdate="onTimeupdate"
    @volumechange="onVolumechange"
    @ended="onEnded"
  ></video>
  <video
    ref="audioElement"
    id="audioElement"
    width="0"
    height="0"
    @timeupdate="onTimeupdate"
    @volumechange="onVolumechange"
    @ended="onEnded"
  ></video>
</template>

<script setup>
import { onMounted, ref } from "vue";
import shaka from "shaka-player";
import { emitEvent } from "../plugins/iframeEvents";
import ShakaMediaPlayer from "../plugins/shakaPlayer/ShakaMediaPlayer";
import ShakaPlayerController from "../plugins/shakaPlayer/ShakaPlayerController";
import AVSyncManager from "../plugins/AVSyncManager";
import { installConsoleForward } from "../plugins/consoleForward";
import { attachPlayerDiagnostics, attachFrameWatchdog } from "../plugins/playerDiagnostics";
import { nudgeVideoLayout } from "../plugins/commonUtils";

window.shaka = shaka;

// 尽早安装：这样才能捕获 initApp 里（如 playData 解码）抛出的未捕获异常
installConsoleForward();

const viewName = "ShakaPlayerView";
console.log(viewName);
const videoElement = ref(null);
const audioElement = ref(null);
const players = {};
// 仅音频：不显示画面，播放交给 audio 元素；video 被暂停并冻结，切回前不再对它下发任何指令
const isAudioOnly = ref(false);
let dashObjectUrl = null;
let isEnded = false;
let playerController = null;
let currentPlayData = null;

// 宿主尺寸变化（如高度从 0 恢复、铺满、全屏）后重建画面层，规避 WebView2 偶发黑屏
let resizeNudgeTimer = null;
let lastVideoSize = "";
window.addEventListener("resize", () => {
  if (resizeNudgeTimer) clearTimeout(resizeNudgeTimer);
  resizeNudgeTimer = setTimeout(() => {
    resizeNudgeTimer = null;
    const element = videoElement.value;
    if (!element) return;
    const size = `${element.clientWidth}x${element.clientHeight}`;
    if (size === lastVideoSize) return;
    lastVideoSize = size;
    nudgeVideoLayout(element);
  }, 300);
});

document.addEventListener("visibilitychange", function () {
  if (document.visibilityState === "visible") {
    console.log("页面恢复前台");
    // 仅音频模式下视频被冻结，不要动它
    if (!isAudioOnly.value) {
      // 如果存在音视频两个播放器，则将视频进度设置为音频进度
      if (
        players.videoPlayer &&
        players.audioPlayer &&
        players.videoPlayer.isEnabled &&
        players.audioPlayer.isEnabled
      ) {
        const audioTime = players.audioPlayer.getCurrentTime();
        players.videoPlayer.setCurrentTime(audioTime);
      }
    }
    // 恢复音视频进度同步计时器
    if (playerController) {
      playerController.checkAVSync();
    }
  } else {
    console.log("页面进入后台");
    // 暂停音视频进度同步计时器
    // if (playerController && playerController.avSyncManager) {
    //   playerController.avSyncManager.resetSyncState();
    // }
  }
});

const getPlayDataFromQuery = () => {
  const urlParams = new URLSearchParams(window.location.search);
  const mpdUrlBase64 = urlParams.get("playData");

  console.log("playDataBase64：", mpdUrlBase64);
  const binaryStr = atob(mpdUrlBase64);
  const bytes = Uint8Array.from(binaryStr, (m) => m.codePointAt(0));
  const playDataStr = new TextDecoder("utf-8").decode(bytes);
  const parseData = JSON.parse(playDataStr);
  console.log("playData:", parseData);
  return parseData;
};

// 只处理当前实际播放元素的进度/结束事件，避免双元素重复上报
const isActiveElement = (event) => {
  const activePlayer = playerController?.getActivePlayer();
  const activeElement = activePlayer?.elementRef?.value;
  return !activeElement || activeElement === event?.target;
};

const onTimeupdate = (e) => {
  if (isEnded || !playerController || !isActiveElement(e)) return;
  emitEvent("positionChanged", playerController.getCurrentTime());
  playerController.checkAVSync();
};

const onEnded = (e) => {
  if (isEnded || !isActiveElement(e)) return;
  emitEvent("ended");
  isEnded = true;
};

const onVolumechange = (e) => {
  const volume = playerController
    ? playerController.getVolume()
    : audioElement.value.volume;
  console.log("volumeChanged", volume);
  emitEvent("volumeChanged", volume);
};

// ---------- 播放器装载：支持运行时在 video / audio 之间切换，不重新导航页面 ----------

let initialLoadedEmitted = false;
let videoLoaded = false;
let audioLoaded = false;

const checkLoaded = () => {
  if (initialLoadedEmitted || !videoLoaded || !audioLoaded) return;
  initialLoadedEmitted = true;
  emitEvent("loaded", { duration: playerController.getDuration() });
  playerController.reportStats();
};

const onVideoLoaded = () => {
  videoLoaded = true;
  checkLoaded();
};

const onAudioLoaded = () => {
  audioLoaded = true;
  checkLoaded();
};

// 视频侧：DASH 模式装生成的 MPD，否则装直链
const loadVideoSide = async () => {
  const mediaData = currentPlayData?.hasManifest
    ? { url: currentPlayData.dashUrl, contentType: "application/dash+xml" }
    : currentPlayData?.video;
  if (!mediaData || !mediaData.url) {
    players.videoPlayer.isEnabled = false;
    onVideoLoaded();
    return false;
  }
  await players.videoPlayer.init(mediaData, onVideoLoaded);
  return players.videoPlayer.isEnabled;
};

// 音频侧：独立音轨直链（m4s/fMP4 等），分离模式与仅音频模式共用
const loadAudioSide = async () => {
  const mediaData = currentPlayData?.audio;
  if (!mediaData || !mediaData.url) {
    players.audioPlayer.isEnabled = false;
    onAudioLoaded();
    return false;
  }
  await players.audioPlayer.init(mediaData, onAudioLoaded);
  return players.audioPlayer.isEnabled;
};

/**
 * 运行时切换仅音频（不重新加载页面）：
 * - 打开：暂停并冻结 video（之后控制器只对 audio 下发指令），音频交给 audio 元素并从当前进度续播；
 * - 关闭：暂停 audio，视频侧按需懒加载（DASH 装 MPD、直链装 URL），从同一进度恢复画面。
 * 没有独立音轨的场景（直播复用流）退化为只切换画面显示，避免重连。
 */
const applyAudioOnly = async (enabled) => {
  if (!playerController || isAudioOnly.value === enabled) return;

  const hasSeparateAudio = !!currentPlayData?.audio?.url;
  if (!hasSeparateAudio) {
    isAudioOnly.value = enabled;
    console.log(enabled ? "仅音频：隐藏画面（无独立音轨）" : "恢复画面");
    return;
  }

  const activePlayer = playerController.getActivePlayer();
  const activeElement = activePlayer?.elementRef?.value;
  const position = activePlayer ? activePlayer.getCurrentTime() : 0;
  const wasPlaying = activeElement ? !activeElement.paused : false;
  const volume = activePlayer ? activePlayer.getVolume() : 1;
  const rate = activePlayer ? activePlayer.getPlaybackRate() : 1;

  if (enabled) {
    isAudioOnly.value = true;
    playerController.audioOnly = true;
    // 冻结视频：暂停后不再对 video 下发任何指令（控制器只作用于 audio）
    players.videoPlayer?.pause();
    nudgeVideoLayout(videoElement.value);

    const audioReady = players.audioPlayer?.isEnabled || (await loadAudioSide());
    if (!audioReady) {
      console.warn("仅音频切换失败：音频装载失败");
      isAudioOnly.value = false;
      playerController.audioOnly = false;
      return;
    }

    const audio = players.audioPlayer;
    audio.setVolume(volume);
    audio.setPlaybackRate(rate);
    audio.setCurrentTime(position);
    if (wasPlaying) audio.play();
    console.log(`切换到仅音频 position=${position.toFixed(2)}`);
    return;
  }

  const audioTime = players.audioPlayer?.isEnabled
    ? players.audioPlayer.getCurrentTime()
    : position;
  isAudioOnly.value = false;
  playerController.audioOnly = false;
  players.audioPlayer?.pause();

  const videoReady = players.videoPlayer?.isEnabled || (await loadVideoSide());
  if (!videoReady) {
    console.warn("切回视频失败：视频侧装载失败");
    return;
  }

  const video = players.videoPlayer;
  video.setVolume(volume);
  video.setPlaybackRate(rate);
  video.setCurrentTime(audioTime);
  if (wasPlaying) video.play();

  // 分离模式下 audio 也回到同一进度并恢复；DASH 模式音轨在 video 里，audio 保持暂停
  if (players.audioPlayer?.isEnabled) {
    players.audioPlayer.setCurrentTime(audioTime);
    players.audioPlayer.setPlaybackRate(rate);
    if (wasPlaying) players.audioPlayer.play();
  }
  console.log(`切换到视频模式 position=${audioTime.toFixed(2)}`);
};

const initApp = async () => {
  shaka.polyfill.installAll();
  if (!shaka.Player.isBrowserSupported()) {
    console.error("Browser not supported!");
    return;
  }

  const sample = {
    video: { url: "", contentType: "video/mp4" },
    audio: { url: "", contentType: "audio/mp4" },
  };

  const queryData = getPlayDataFromQuery();
  const audioOnly = queryData.audioOnly === true;
  const dashManifest = queryData.dashManifest || null;
  const playData = {
    video: { ...sample.video, ...(queryData.video || {}) },
    audio: { ...sample.audio, ...(queryData.audio || {}) },
  };

  if (dashObjectUrl) {
    URL.revokeObjectURL(dashObjectUrl);
    dashObjectUrl = null;
  }

  if (dashManifest) {
    // Dash 模式：单个 shaka 实例播放生成的静态 MPD。
    // 音频地址仍然保留在 playData 里，切到仅音频时把音轨交给 audio 元素，不必重新导航页面。
    dashObjectUrl = URL.createObjectURL(
      new Blob([dashManifest], { type: "application/dash+xml" })
    );
  }

  currentPlayData = {
    video: playData.video,
    audio: playData.audio,
    hasManifest: !!dashManifest,
    dashUrl: dashObjectUrl,
  };

  const playerConfig = {
    streaming: { bufferingGoal: 30 },
  };

  players.videoPlayer?.dispose();
  players.audioPlayer?.dispose();
  players.videoPlayer = new ShakaMediaPlayer(
    videoElement,
    "video",
    new shaka.Player(),
    playerConfig
  );
  players.audioPlayer = new ShakaMediaPlayer(
    audioElement,
    "audio",
    new shaka.Player(),
    playerConfig
  );

  const avSyncManager = new AVSyncManager(
    players.videoPlayer,
    players.audioPlayer
  );
  playerController = new ShakaPlayerController(
    players.videoPlayer,
    players.audioPlayer,
    avSyncManager
  );
  playerController.audioOnly = audioOnly;
  isAudioOnly.value = audioOnly;
  isEnded = false;
  initialLoadedEmitted = false;
  videoLoaded = false;
  audioLoaded = false;

  // 打开日志转发时输出媒体元素的时间轴快照（排查卡住/进度异常）
  attachPlayerDiagnostics(videoElement.value, "video");
  attachPlayerDiagnostics(audioElement.value, "audio");

  // 帧呈现看门狗：播放推进却没有新帧输出（有声音黑屏）时自动重建视频层
  attachFrameWatchdog(videoElement.value);

  // 起播后再重建一次视频画面层，规避 WebView2 偶发黑屏（有声音无画面）
  videoElement.value.addEventListener(
    "playing",
    () => nudgeVideoLayout(videoElement.value),
    { once: true }
  );

  window.playerController = playerController;

  // 将控制器方法暴露给window
  window.resume = () => {
    if (isEnded) {
      playerController.seek(0);
      isEnded = false;
    }
    playerController.play();
  };
  window.seek = (time) => playerController.seek(time);
  window.setVolume = (volume) => playerController.setVolume(volume);
  window.getVolume = () => playerController.getVolume();
  window.setRate = (speed) => playerController.setPlaybackRate(speed);
  window.pause = () => playerController.pause();
  window.setCheckAVSyncDiff = (smallDiff, largeDiff) =>
    avSyncManager.setSyncThresholds(smallDiff, largeDiff);

  window.flipVertical = () => playerController.flipVertical();
  window.flipHorizontal = () => playerController.flipHorizontal();
  window.zoom = (scaleFactor) => playerController.zoom(scaleFactor);
  window.move = (x, y) => playerController.move(x, y);
  window.resetTransforms = () => playerController.resetTransforms();
  window.togglePictureInPicture = () =>
    playerController.togglePictureInPicture();
  window.captureVideo = () => playerController.capture();
  // 宿主切换仅音频：运行时切换，不重新加载页面（视频会被暂停并冻结）
  window.setAudioOnly = (enabled) => {
    applyAudioOnly(!!enabled).catch((ex) =>
      console.warn("setAudioOnly failed", ex)
    );
  };

  // 首次装载：仅音频起播时完全不加载视频流
  if (audioOnly) {
    players.videoPlayer.isEnabled = false;
    onVideoLoaded();
    await loadAudioSide();
  } else if (currentPlayData.hasManifest) {
    // Dash 模式：音轨在 MPD 内，audio 侧暂不加载（切仅音频时再懒加载）
    players.audioPlayer.isEnabled = false;
    onAudioLoaded();
    await loadVideoSide();
  } else {
    await Promise.all([loadVideoSide(), loadAudioSide()]);
  }

  // If both are disabled (no URLs), still emit loaded
  if (!players.videoPlayer.isEnabled && !players.audioPlayer.isEnabled) {
    initialLoadedEmitted = true;
    emitEvent("loaded", { duration: 0 });
  }
};

onMounted(() => {
  initApp();
});

window.initApp = initApp;
</script>

<style>
#videoElement {
  width: 100%;
  height: 100%;
  background: black;
  object-fit: contain;
  transition: transform 0.2s ease;
  /* 提示浏览器把视频放进独立合成层：WebView2 里硬件覆盖层偶发丢画面（有声音黑屏） */
  will-change: transform;
}
</style>
