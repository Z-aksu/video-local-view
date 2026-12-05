const path = require("node:path")

module.exports = {
  apps: [{
    name: "video-local-view",
    script: path.join(__dirname, "bin/video-view.js"),
    cwd: "D:/macbit-store/本地视频",
    args: ["--no-open"],
  }],
}
