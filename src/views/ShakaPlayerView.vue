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
import { attachPlayerDiagnostics } from "../plugins/playerDiagnostics";
import { nudgeVideoLayout } from "../plugins/commonUtils";

window.shaka = shaka;

// 尽早安装：这样才能捕获 initApp 里（如 playData 解码）抛出的未捕获异常
installConsoleForward();

const viewName = "ShakaPlayerView";
console.log(viewName);
const videoElement = ref(null);
const audioElement = ref(null);
const players = {};
// 仅音频：不显示画面，实际播放交给 audio 元素（点播时 video 播放器不再加载视频流）
const isAudioOnly = ref(false);
let dashObjectUrl = null;
let isEnded = false;

let playerController = null;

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

const initApp = async () => {
  shaka.polyfill.installAll();
  if (!shaka.Player.isBrowserSupported()) {
    console.error("Browser not supported!");
    return;
  }

  const sample = {
    video: { url: "", contentType: "video/mp4" },
    audio: { url: "", contentType: "audio/mp3" },
  };

  const queryData = getPlayDataFromQuery();
  const audioOnly = queryData.audioOnly === true;
  const dashManifest = queryData.dashManifest || null;
  const playData = {
    video: { ...sample.video, ...(queryData.video || {}) },
    audio: { ...sample.audio, ...(queryData.audio || {}) },
  };

  isAudioOnly.value = audioOnly;

  if (dashObjectUrl) {
    URL.revokeObjectURL(dashObjectUrl);
    dashObjectUrl = null;
  }

  if (dashManifest) {
    // Dash 模式：单个 shaka 实例播放生成的静态 MPD，音轨在 MPD 内，audio 路不再单独加载
    dashObjectUrl = URL.createObjectURL(
      new Blob([dashManifest], { type: "application/dash+xml" })
    );
    playData.video.url = dashObjectUrl;
    playData.video.contentType = "application/dash+xml";
    playData.audio.url = "";
  } else if (audioOnly) {
    // 仅音频：不加载视频流，音频交给 audio 元素（src= 原生播放，无需 CORS）
    playData.video.url = "";
  }

  const playerConfig = {
    streaming: { bufferingGoal: 30 },
  };

  if (players.videoPlayer != null) {
    players.videoPlayer.dispose();
    players.videoPlayer = null;
  }
  if (players.audioPlayer != null) {
    players.audioPlayer.dispose();
    players.audioPlayer = null;
  }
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
  isEnded = false;

  // 打开日志转发时输出媒体元素的时间轴快照（排查卡住/进度异常）
  attachPlayerDiagnostics(videoElement.value, "video");
  attachPlayerDiagnostics(audioElement.value, "audio");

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
  // 仅切换画面显示，不重建播放器（直播切换仅音频用，避免重连直播流）
  window.setAudioOnly = (enabled) => {
    isAudioOnly.value = !!enabled;
  };

  let videoLoaded = false;
  let audioLoaded = false;

  const checkLoaded = () => {
    if (videoLoaded && audioLoaded) {
      emitEvent("loaded", { duration: playerController.getDuration() });
      playerController.reportStats();
    }
  };

  await Promise.all([
    players.videoPlayer.init(playData.video, () => {
      videoLoaded = true;
      checkLoaded();
    }),
    players.audioPlayer.init(playData.audio, () => {
      audioLoaded = true;
      checkLoaded();
    }),
  ]);

  // If both are disabled (no URLs), still emit loaded
  if (!players.videoPlayer.isEnabled && !players.audioPlayer.isEnabled) {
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
}
</style>
