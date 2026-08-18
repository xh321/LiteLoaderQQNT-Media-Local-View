const fs = require("fs");
const path = require("path");
const net = require("net");
const os = require("os");
const exec = require("child_process").exec;
const { shell, dialog, ipcMain, app } = require("electron");

var configFilePath = "";
var pipePath = null;
var pluginDataDir = path.join(LiteLoader.path.data, "media_local_view");

var sampleConfig = {
  localVideo: true,
  localPic: true,
  macOSBuiltinPreview: true,
  windowsQuickLook: false,
};

var nowConfig = {};

function initConfig() {
  if (!fs.existsSync(pluginDataDir)) {
    fs.mkdirSync(pluginDataDir, { recursive: true });
  }
  fs.writeFileSync(
    configFilePath,
    JSON.stringify(sampleConfig, null, 2),
    "utf-8"
  );
}

function loadConfig() {
  if (!fs.existsSync(configFilePath)) {
    initConfig();
    return sampleConfig;
  } else {
    return JSON.parse(fs.readFileSync(configFilePath, "utf-8"));
  }
}

function saveConfig() {
  if (!fs.existsSync(configFilePath)) {
    initConfig();
  }
  fs.writeFileSync(configFilePath, JSON.stringify(nowConfig, null, 2), "utf-8");
}

async function useWindowsQuickLookInner(url) {
  return new Promise(async (accept, reject) => {
    //适配Windows QuickLook
    try {
      pipePath =
        process.platform === "win32"
          ? path.join(
            "\\\\.\\pipe\\",
            `QuickLook.App.Pipe.${await getUserSid()}`
          )
          : null;

      if (pipePath != null) {
        var pipeClient = net.createConnection(pipePath, () => {
          pipeClient.write(`QuickLook.App.PipeMessages.Toggle|${url}`);
        });
        pipeClient.on("connect", () => {
          output("Windows QuickLook pipe connected");
          accept();
        });
        pipeClient.on("error", (err) => {
          output("Error: Windows QuickLook pipe error occured", err);
          reject(
            "连接 Windows QuickLook 出现错误，请确保它已经在后台运行：" +
            JSON.stringify(err)
          );
        });
        pipeClient.on("close", () => {
          // output("Windows QuickLook pipe disconnected");
        });
      } else {
        output("Error: Only support Windows");
        reject("仅支持Windows系统");
      }
    } catch (err) {
      output("Windows QuickLook pipe error occured", err);
      reject(
        "连接 Windows QuickLook 出现错误，请确保它已经在后台运行：" +
        JSON.stringify(err)
      );
    }
  });
}

async function useWindowsQuickLook(url) {
  try {
    await useWindowsQuickLookInner(url);
  } catch (err) {
    nowConfig.windowsQuickLook = false;
    saveConfig();
    app.whenReady().then(() => {
      dialog.showMessageBox({
        type: "error",
        title: "错误",
        message:
          err +
          "。因为出错，已自动关闭 Windows QuickLook 支持，请检查环境后手动重新开启。",
        buttons: ["确定"],
      });
    });
  }
}

async function getUserSid() {
  return new Promise((accept, reject) => {
    const timer = setTimeout(() => reject(new Error("获取用户SID超时")), 3000);
    exec("whoami /user", (error, stdout, stderr) => {
      clearTimeout(timer);
      if (error) {
        return reject(error);
      }
      var match = stdout.match(/S-\d-\d+-(\d+-){1,14}\d+/);
      if (!match) {
        return reject(new Error("无法解析用户SID"));
      }
      accept(match[0]);
    });
  });
}

// 在缩略图目录（Ori/）中按 md5 前缀查找已下载的原图。模块级函数，
// 供 onLoad 的 openLocal 与 onBrowserWindowCreated 的 video-thumb 分支共用。
function findOriginal(md5, oriDir) {
  try {
    var files = fs.readdirSync(oriDir);
    for (var i = 0; i < files.length; i++) {
      if (files[i].indexOf(md5) === 0) {
        var original = oriDir + files[i];
        if (fs.existsSync(original)) return original;
      }
    }
  } catch (e) {}
  return null;
}

onLoad();

function onLoad() {
  ipcMain.handle(
    "LiteLoader.media_local_view.getNowConfig",
    async (event, message) => {
      return nowConfig;
    }
  );

  ipcMain.handle(
    "LiteLoader.media_local_view.saveConfig",
    async (event, config) => {
      nowConfig = config;
      saveConfig();
    }
  );

  ipcMain.handle(
    "LiteLoader.media_local_view.openLocal",
    async (event, localPath) => {
      if (typeof localPath == "string" && fs.existsSync(localPath)) {
        // 若为缩略图（Thumb/<md5>_...），找同目录 Ori/<md5>.* 原图打开，避免清晰度过低。
        // 原图可能尚未下载，运行时 renderer 已不再 preventDefault，QQ 正在后台下载原图，
        // 这里轮询等待其出现，等到后打开高清原图；超过约 8 秒仍未出现则退回缩略图。
        var md5Match = localPath.match(/[\\/]Thumb[\\/]([^\\/]+?)_\d+\.[a-zA-Z0-9]+$/);
        if (md5Match) {
          var md5 = md5Match[1];
          var oriDir = localPath.substring(0, localPath.lastIndexOf("Thumb")) + "Ori/";
          var original = findOriginal(md5, oriDir);
          if (!original) {
            var waited = 0;
            while (waited < 8000) {
              await new Promise(function (r) { setTimeout(r, 400); });
              waited += 400;
              original = findOriginal(md5, oriDir);
              if (original) break;
            }
          }
          if (original && fs.existsSync(original)) {
            return await shell.openPath(original);
          }
        }
        return await shell.openPath(localPath);
      }
      return "路径不存在";
    }
  );

  configFilePath = path.join(pluginDataDir, "config.json");
  nowConfig = loadConfig();

  if (nowConfig.localVideo == null) {
    nowConfig.localVideo = true;
  }
  if (nowConfig.localPic == null) {
    nowConfig.localPic = true;
  }
  if (nowConfig.macOSBuiltinPreview == null) {
    nowConfig.macOSBuiltinPreview = true;
  }

  fs.writeFileSync(configFilePath, JSON.stringify(nowConfig, null, 2), "utf-8");
}

function onBrowserWindowCreated(window) {
  window.webContents.on("did-navigate-in-page", () => {
    try {
      var _url = window.webContents.getURL();
      if (
        _url.indexOf("#/image-viewer") != -1 ||
        _url.indexOf("#/video-viewer") != -1 ||
        _url.indexOf("#/preview") != -1
      ) {
        window.setOpacity(0);
      }
    } catch (e) {}
  });

  window.webContents.on("did-stop-loading", () => {
    var _url = window.webContents.getURL();

    if (
      _url.indexOf("#/image-viewer") != -1 ||
      _url.indexOf("#/video-viewer") != -1 ||
      _url.indexOf("#/preview") != -1
    ) {
      var isPic = _url.indexOf("#/image-viewer") != -1;
      try { window.setOpacity(0); } catch (e) {}
      [30, 80, 150, 300, 600].forEach(function (delay) {
        setTimeout(function () {
          try { window.setOpacity(0); } catch (e) {}
        }, delay);
      });

      var tryTimes = 0;
      var scanTimer = setInterval(() => {
        tryTimes++;
        if (tryTimes > 30) { clearInterval(scanTimer); return; }
        window.webContents.executeJavaScript(
          `(function(){
             try {
               var href = location.href;
               var imgs = document.querySelectorAll('img');
               for (var i = 0; i < imgs.length; i++) {
                 var s = imgs[i].currentSrc || imgs[i].src;
                 if (s && s.length > 10 && s.indexOf('data:') !== 0) {
                   return JSON.stringify({ type: 'pic', src: s });
                 }
               }
               var vids = document.querySelectorAll('video');
               for (var j = 0; j < vids.length; j++) {
                 var v = vids[j].currentSrc || vids[j].src;
                 if (v && v.length > 10) return JSON.stringify({ type: 'video', src: v });
                 var so = vids[j].querySelector('source');
                 if (so && so.src && so.src.length > 10) return JSON.stringify({ type: 'video', src: so.src });
               }
               return JSON.stringify({ type: 'none' });
             } catch (e) { return JSON.stringify({ type: 'none', err: e.message }); }
           })()`
        ).then(function (json) {
          try {
            var m = JSON.parse(json);
            if (m.type === 'pic' || m.type === 'video') {
              clearInterval(scanTimer);
              handleMediaSrc(m.src, isPic);
            }
          } catch (e) {}
        }).catch(function (err) {});
      }, 100);
    }

    function handleMediaSrc(src, isPic) {
      try {
        var localPath = null;
        var raw = src;

        if (!/^appimg:\/\/|^appvid:\/\/|^file:\/\//.test(raw)) {
          return;
        }

        var qidx = raw.indexOf('?');
        if (qidx != -1) raw = raw.substring(0, qidx);

        if (raw.indexOf("appimg://") === 0) {
          localPath = raw.substring("appimg://".length);
        } else if (raw.indexOf("appvid://") === 0) {
          localPath = raw.substring("appvid://".length);
        } else if (raw.indexOf("file://") === 0) {
          localPath = raw.substring("file://".length);
        }

        localPath = decodeURIComponent(localPath);
        localPath = localPath.replace(/^\/+/g, "");

        var isVideoThumb =
          /[\\/]Thumb[\\/][^\\/]+_0\.\w+$/.test(localPath) &&
          /[\\/]Video[\\/]/.test(localPath);
        if (isVideoThumb) {
          try {
            var m = localPath.match(/[\\/]Thumb[\\/]([^\\/]+)_0\.\w+$/);
            if (m && nowConfig.localVideo) {
              var md5 = m[1];
              var dir = localPath.substring(0, localPath.lastIndexOf("Thumb"));
              var oriDir = dir + "Ori/";
              var found = findOriginal(md5, oriDir);
              if (found && fs.existsSync(found)) {
                try { window.setOpacity(0); } catch (e) {}
                setTimeout(function () {
                  try {
                    if (!window.isDestroyed()) window.close();
                  } catch (e) {}
                }, 250);
                shell.openPath(found);
                return;
              }
              // 未找到原视频时不再提前 return，继续走底部的通用清理，
              // 确保内置 video-viewer 空壳窗口被透明化并关闭。
            }
          } catch (e) {}
        }

        try { window.setOpacity(0); } catch (e) {}
        try {
          if (!window.isDestroyed()) window.close();
        } catch (e) {}
        setTimeout(function () {
          try {
            if (!window.isDestroyed()) window.close();
          } catch (e) {}
        }, 250);
      } catch (e) {}
    }
  });
}

function output(...args) {
  console.log("\x1b[32m%s\x1b[0m", "Image-Local-View:", ...args);
}

// 全局兜底守护：周期扫描所有窗口，把残留的 image/video/preview 查看器窗口清掉，
// 防止偶发情况下任务栏残留透明空窗口。
function startResidualWindowSweeper() {
  const isViewerUrl = url =>
    url != null &&
    (url.indexOf("#/image-viewer") != -1 ||
      url.indexOf("#/video-viewer") != -1 ||
      url.indexOf("#/preview") != -1);

  const sweep = () => {
    try {
      const { BrowserWindow } = require("electron");
      const wins = BrowserWindow.getAllWindows();
      for (const w of wins) {
        try {
          if (w.isDestroyed()) continue;
          if (!isViewerUrl(w.webContents.getURL())) continue;
          // 查看器窗口一律压成透明，并关闭，绝不残留任务栏条目
          try {
            w.setOpacity(0);
          } catch (e) {}
          try {
            if (!w.isDestroyed()) w.close();
          } catch (e) {}
        } catch (e) {}
      }
    } catch (e) {}
  };

  // 立即跑一次，之后每 800ms 扫一轮，持续清守护
  sweep();
  setInterval(sweep, 800);
}

startResidualWindowSweeper();

module.exports = {
  onBrowserWindowCreated,
};
