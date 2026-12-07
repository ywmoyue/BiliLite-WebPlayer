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
import mpegts from "mpegts.js";
import { emitEvent } from "../plugins/iframeEvents";
import MpegtsMediaPlayer from "../plugins/mpegts/MpegtsMediaPlayer";
import MpegtsPlayerController from "../plugins/mpegts/MpegtsPlayerController";
import AVSyncManager from "../plugins/AVSyncManager";
import { installConsoleForward } from "../plugins/consoleForward";

// 尽早安装：这样才能捕获 initApp 里（如 playData 解码）抛出的未捕获异常
installConsoleForward();

const viewName = "MpegtsPlayerView";
console.log(viewName);
const videoElement = ref(null);
const audioElement = ref(null);
const players = {};
// 仅音频：不显示画面（直播为复用流，只切换画面显示，不重连）
const isAudioOnly = ref(false);

let playerController = null;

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
  if (!playerController || !isActiveElement(e)) return;
  emitEvent("positionChanged", playerController.getCurrentTime());
  playerController.checkAVSync();
};

const onEnded = (e) => {
  if (!isActiveElement(e)) return;
  emitEvent("ended");
};

const onVolumechange = (e) => {
  const volume = playerController
    ? playerController.getVolume()
    : audioElement.value.volume;
  console.log("volumeChanged", volume);
  emitEvent("volumeChanged", volume);
};

const initApp = async () => {
  if (!mpegts.isSupported()) {
    console.error("Browser not supported!");
    return;
  }

  const sample = {
    video: { url: "", contentType: "video/mp4" },
    audio: { url: "", contentType: "audio/mp3" },
  };

  const queryData = getPlayDataFromQuery();
  const audioOnly = queryData.audioOnly === true;
  const playData = {
    video: { ...sample.video, ...(queryData.video || {}) },
    audio: { ...sample.audio, ...(queryData.audio || {}) },
  };

  isAudioOnly.value = audioOnly;

  if (audioOnly) {
    // 仅音频：复用流（HLS/FLV）交给 audio 元素播放，video 元素不显示
    playData.video.url = "";
  }

  if (players.videoPlayer != null) {
    players.videoPlayer.dispose();
    players.videoPlayer = null;
  }
  if (players.audioPlayer != null) {
    players.audioPlayer.dispose();
    players.audioPlayer = null;
  }
  players.videoPlayer = new MpegtsMediaPlayer(
    videoElement,
    "video",
    null,
    null // No config needed for mpegts.js
  );

  players.audioPlayer = new MpegtsMediaPlayer(
    audioElement,
    "audio",
    null,
    null // No config needed for mpegts.js
  );

  const avSyncManager = new AVSyncManager(
    players.videoPlayer,
    players.audioPlayer
  );
  playerController = new MpegtsPlayerController(
    players.videoPlayer,
    players.audioPlayer,
    avSyncManager
  );

  window.playerController = playerController;

  // Expose controller methods to window
  window.resume = () => playerController.play();
  window.seek = (time) => playerController.seek(time);
  window.setVolume = (volume) => playerController.setVolume(volume);
  window.getVolume = () => playerController.getVolume();
  window.setRate = (speed) => playerController.setPlaybackRate(speed);
  window.pause = () => playerController.pause();
  window.reload = () => {
    initApp();
  };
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
  // 仅切换画面显示，不重建播放器（避免重连直播流）
  window.setAudioOnly = (enabled) => {
    isAudioOnly.value = !!enabled;
  };

  let videoLoaded = false;
  let audioLoaded = false;
  const checkLoaded = () => {
    if (videoLoaded && audioLoaded) {
      emitEvent("loaded", { duration: playerController.getDuration() });
    }
  };

  await Promise.all([
    players.videoPlayer.init(
      playData.video,
      () => {
        videoLoaded = true;
        checkLoaded();
      },
      () => {
        window.reload();
      }
    ),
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
